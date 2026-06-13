// Report gateway Worker — spam-protected bridge between the desktop plugin
// and a private Discord channel. The plugin POSTs a pre-scrubbed report here;
// this Worker validates + rate-limits, then forwards it to a Discord webhook
// whose URL is kept server-side as a secret (never shipped in the plugin).
//
// Runtime: Cloudflare Workers (modern V8). ES modules, fetch, FormData, Blob OK.
// This file is a STANDALONE deploy artifact — NOT part of the plugin ES5 code.

const MAX_BODY = 24000000; // ~24 MB — just under Discord's 25 MB attachment limit (our only real ceiling)

// Permissive CORS — the plugin uses Node https (CORS moot), but this future-proofs
// any fetch-based client and is harmless for a token-gated endpoint.
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'content-type',
};

function json(status, obj) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { 'Content-Type': 'application/json', ...CORS },
  });
}

// Coerce any value to a non-empty trimmed string, truncated to `max` chars.
// Discord rejects empty field values and values over the per-field limit.
function field(value, max) {
  let s = (value === undefined || value === null) ? '' : String(value);
  s = s.trim();
  if (!s) s = '—';
  if (s.length > max) s = s.slice(0, max);
  return s;
}

// KV-backed counter. Returns true if allowed, false if the limit is reached.
// TTL semantics: each write resets expiry to `windowSec` (acceptable sliding
// approximation per spec). On the first write within a window the key is created
// with ttl=windowSec; while requests keep arriving the ttl is refreshed.
// SYNC NOTE: CORS/json()/bump() have twins in telemetry-gateway/worker.js —
// mirror any change there.
async function bump(env, key, limit, windowSec) {
  const raw = await env.RL.get(key);
  const count = raw === null ? 0 : parseInt(raw, 10) || 0;
  if (count >= limit) return false;
  await env.RL.put(key, String(count + 1), { expirationTtl: windowSec });
  return true;
}

export default {
  async fetch(request, env) {
    // 1. CORS preflight.
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS });
    }

    // 2. Only POST.
    if (request.method !== 'POST') {
      return json(405, { error: 'method_not_allowed' });
    }

    // 3a. Size cap via Content-Length (cheap, before reading the body).
    const cl = parseInt(request.headers.get('Content-Length') || '0', 10);
    if (cl > MAX_BODY) {
      return json(413, { error: 'too_large' });
    }

    // 3b. Read body and re-check actual length (Content-Length may be absent/lying).
    const text = await request.text();
    if (text.length > MAX_BODY) {
      return json(413, { error: 'too_large' });
    }

    // 4. Parse JSON.
    let body;
    try {
      body = JSON.parse(text);
    } catch {
      return json(400, { error: 'bad json' });
    }
    if (typeof body !== 'object' || body === null) {
      return json(400, { error: 'bad json' });
    }

    // 5. Auth — exact token match. Do not reveal which check failed.
    if (body.token !== env.APP_TOKEN) {
      return json(401, { error: 'unauthorized' });
    }

    // 6. Type guard — written as a switch so new types are easy to add later.
    // Telemetry is NOT here on purpose — it lives in telemetry-gateway/worker.js.
    switch (body.type) {
      case 'report':
        break;
      default:
        return json(400, { error: 'bad_type' });
    }

    // 7. Shape validation.
    const report = body.report;
    if (typeof report !== 'object' || report === null) {
      return json(400, { error: 'bad_report' });
    }
    if (typeof body.reportText !== 'string' || body.reportText.length === 0) {
      return json(400, { error: 'bad_report_text' });
    }
    const reportText = body.reportText.slice(0, MAX_BODY); // defensive cap

    // Safe nested accessors — missing objects must not throw.
    const meta = (report.meta && typeof report.meta === 'object') ? report.meta : {};
    const app = (report.app && typeof report.app === 'object') ? report.app : {};
    const host = (report.host && typeof report.host === 'object') ? report.host : {};
    const user = (report.user && typeof report.user === 'object') ? report.user : {};

    const installId = meta.install_id ? String(meta.install_id) : 'unknown';
    const ip = request.headers.get('CF-Connecting-IP') || 'noip';

    // 8. Rate limit — both limits must pass.
    // FAIL OPEN: if KV is unavailable we allow the request rather than drop a
    // real report. A KV outage must not silence error reporting; the token gate
    // and size caps still protect against casual abuse.
    try {
      const okInstall = await bump(env, 'i:' + installId, 5, 600);    // 5 / 10 min per install
      const okIp = await bump(env, 'ip:' + ip, 30, 3600);             // 30 / 1 h per IP
      if (!okInstall || !okIp) {
        return json(429, { error: 'rate_limited' });
      }
    } catch {
      // KV down — proceed without rate limiting.
    }

    // 9. Build Discord message and forward as multipart/form-data.
    const reportId = String(meta.report_id || 'unknown');
    const safeId = reportId.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 80) || 'unknown';

    const embed = {
      title: '🔴 Error report',
      color: 15158332,
      fields: [
        { name: 'Plugin', value: field(app.plugin_version, 1000), inline: true },
        { name: 'Claude CLI', value: field(app.claude_cli, 1000), inline: true },
        { name: 'AE', value: field(host.ae, 1000), inline: false },
        { name: 'OS', value: field(host.os, 1000), inline: true },
        { name: 'Install', value: field(meta.install_id, 1000), inline: true },
      ],
      description: user.description ? field(String(user.description).slice(0, 400), 4000) : '—',
      footer: { text: 'id ' + field(meta.report_id, 1000) },
    };
    // Discord requires a valid ISO timestamp; only set it when present to avoid rejection.
    if (meta.created_at) embed.timestamp = String(meta.created_at);

    const form = new FormData();
    // allowed_mentions parse:[] — report text can contain "@everyone"/@role/@user;
    // disable ALL mentions so a malicious report can't ping-spam the channel.
    form.append('payload_json', JSON.stringify({ embeds: [embed], allowed_mentions: { parse: [] } }));
    form.append(
      'files[0]',
      new Blob([reportText], { type: 'text/plain' }),
      'report-' + safeId + '.txt'
    );

    let discordRes;
    try {
      // Do NOT set Content-Type — fetch sets the multipart boundary itself.
      // ?wait=true makes Discord return a real status instead of 204.
      discordRes = await fetch(env.DISCORD_WEBHOOK + '?wait=true', {
        method: 'POST',
        body: form,
      });
    } catch {
      // Network/exception — never echo the webhook URL or internals.
      return json(502, { error: 'forward_failed' });
    }

    if (!discordRes.ok) {
      return json(502, { error: 'forward_failed' });
    }

    // 10. Success.
    return json(200, { ok: true, id: reportId });
  },
};
