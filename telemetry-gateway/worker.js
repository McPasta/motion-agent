// Telemetry gateway Worker — receives anonymous tool-error batches from the
// plugin and writes them to D1 (events + per-day tool_counts). Separate from
// report-gateway on purpose: telemetry iterates often, reports must never break.
//
// Runtime: Cloudflare Workers (modern V8). This file is a STANDALONE deploy
// artifact — NOT part of the plugin ES5 code.
//
// SYNC NOTE: CORS/json()/bump() and the auth flow are twins of
// report-gateway/worker.js — if you change them here, mirror there.

const MAX_BODY = 1000000; // ~1 MB — a full 50-event batch is well under this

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

// KV-backed counter. Returns true if allowed, false if the limit is reached.
// TTL semantics: each write resets expiry to `windowSec` (acceptable sliding
// approximation). Shares the RL namespace with report-gateway; keys are
// prefixed 't:' so the two flows never collide.
async function bump(env, key, limit, windowSec) {
  const raw = await env.RL.get(key);
  const count = raw === null ? 0 : parseInt(raw, 10) || 0;
  if (count >= limit) return false;
  await env.RL.put(key, String(count + 1), { expirationTtl: windowSec });
  return true;
}

// Coerce to string and hard-truncate to `max` chars; null/undefined -> ''.
function cap(value, max) {
  if (value === undefined || value === null) return '';
  const s = String(value);
  return s.length > max ? s.slice(0, max) : s;
}

// Same as cap() but preserves null so it lands as SQL NULL, not ''.
function capOrNull(value, max) {
  if (value === undefined || value === null) return null;
  const s = String(value);
  return s.length > max ? s.slice(0, max) : s;
}

// Non-negative integer within [0, hi], else null. Rejects NaN/floats/negatives.
function intOrNull(value, hi) {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) return null;
  return value > hi ? hi : value;
}

// Finite number (int or float), else null. Used for fps/duration ctx fields.
function numOrNull(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

// Current UTC calendar date as 'YYYY-MM-DD' (server-side day bucket for counts).
function utcDay() {
  return new Date().toISOString().slice(0, 10);
}

async function handleTelemetry(env, body, ip) {
  // 1. Shape validation — strict on types/structure; over-long strings are
  //    truncated later rather than rejected (per contract).
  const batch = body.batch;
  if (typeof batch !== 'object' || batch === null) {
    return json(400, { error: 'bad_batch' });
  }
  const meta = batch.meta;
  if (typeof meta !== 'object' || meta === null) {
    return json(400, { error: 'bad_meta' });
  }
  const turn = batch.turn;
  if (typeof turn !== 'object' || turn === null) {
    return json(400, { error: 'bad_turn' });
  }
  const turnId = turn.turn_id;
  if (typeof turnId !== 'string' || turnId.length === 0) {
    return json(400, { error: 'bad_turn' });
  }
  const outcome = turn.outcome;
  if (outcome !== 'ok' && outcome !== 'failed' && outcome !== 'aborted') {
    return json(400, { error: 'bad_outcome' });
  }
  const events = batch.events;
  if (!Array.isArray(events) || events.length > 50) {
    return json(400, { error: 'bad_events' });
  }
  const counts = batch.counts;
  if (typeof counts !== 'object' || counts === null) {
    return json(400, { error: 'bad_counts' });
  }
  const countKeys = Object.keys(counts);
  if (countKeys.length > 60) {
    return json(400, { error: 'bad_counts' });
  }
  // Validate each counts entry: { calls, errors } non-negative ints <= 100000.
  for (const k of countKeys) {
    const c = counts[k];
    if (typeof c !== 'object' || c === null) {
      return json(400, { error: 'bad_counts' });
    }
    if (intOrNull(c.calls, 100000) === null || intOrNull(c.errors, 100000) === null) {
      return json(400, { error: 'bad_counts' });
    }
  }

  // 2. Denormalized meta fields (truncated to contract caps), shared by every row.
  const installId = cap(meta.install_id, 64);
  const sessionId = cap(meta.session_id, 64);
  const turnIdC = cap(turnId, 64);
  const pluginVer = capOrNull(meta.plugin_ver, 128);
  const aeVer = capOrNull(meta.ae_ver, 128);
  const os = capOrNull(meta.os, 128);
  const model = capOrNull(meta.model, 128);
  const cliVer = capOrNull(meta.cli_ver, 128);
  const lang = capOrNull(meta.lang, 128);

  // 3. Rate limit — fail-open, keys/limits separate from reports ('t:' prefix).
  const rlInstallKey = installId || 'unknown';
  try {
    const okInstall = await bump(env, 't:i:' + rlInstallKey, 120, 3600);  // 120 / 1 h per install
    const okIp = await bump(env, 't:ip:' + ip, 600, 3600);                // 600 / 1 h per IP
    if (!okInstall || !okIp) {
      return json(429, { error: 'rate_limited' });
    }
  } catch {
    // KV down — proceed without rate limiting.
  }

  // 4. Persist to D1. Missing binding -> 500 (do not silently drop telemetry).
  if (!env.DB || typeof env.DB.prepare !== 'function') {
    return json(500, { ok: false });
  }

  const stmts = [];

  // 4a. One INSERT per event; ts comes from the event, outcome from the turn.
  const evInsert = env.DB.prepare(
    'INSERT INTO events (ts, install_id, session_id, turn_id, tool, error_raw, args, ' +
    'layer_kind, comp_w, comp_h, comp_fps, comp_dur, comp_layers, outcome, ' +
    'plugin_ver, ae_ver, os, model, cli_ver, lang) ' +
    'VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)'
  );
  for (const e of events) {
    const ev = (typeof e === 'object' && e !== null) ? e : {};
    const ctx = (ev.ctx && typeof ev.ctx === 'object') ? ev.ctx : {};
    stmts.push(evInsert.bind(
      capOrNull(ev.ts, 64),
      installId,
      sessionId,
      turnIdC,
      cap(ev.tool, 64),
      capOrNull(ev.error_raw, 4000),
      capOrNull(ev.args, 2000),
      capOrNull(ctx.layer_kind, 64),
      intOrNull(ctx.comp_w, 1000000),
      intOrNull(ctx.comp_h, 1000000),
      numOrNull(ctx.comp_fps),
      numOrNull(ctx.comp_dur),
      intOrNull(ctx.comp_layers, 1000000),
      outcome,
      pluginVer,
      aeVer,
      os,
      model,
      cliVer,
      lang
    ));
  }

  // 4b. Per-tool counts accumulated into today's UTC bucket.
  const day = utcDay();
  const countInsert = env.DB.prepare(
    'INSERT INTO tool_counts (day, tool, calls, errors) VALUES (?,?,?,?) ' +
    'ON CONFLICT(day, tool) DO UPDATE SET calls = calls + excluded.calls, ' +
    'errors = errors + excluded.errors'
  );
  for (const k of countKeys) {
    const c = counts[k];
    stmts.push(countInsert.bind(
      day,
      cap(k, 64),
      intOrNull(c.calls, 100000),
      intOrNull(c.errors, 100000)
    ));
  }

  // 5. Atomic batch write. Any D1 error -> 500 (never leak internals).
  if (stmts.length > 0) {
    try {
      await env.DB.batch(stmts);
    } catch {
      return json(500, { ok: false });
    }
  }

  return json(200, { ok: true, events: events.length });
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

    // 5. Auth — exact token match (same APP_TOKEN secret as report-gateway).
    if (body.token !== env.APP_TOKEN) {
      return json(401, { error: 'unauthorized' });
    }

    // 6. Type guard.
    switch (body.type) {
      case 'telemetry': {
        const ip = request.headers.get('CF-Connecting-IP') || 'noip';
        return handleTelemetry(env, body, ip);
      }
      default:
        return json(400, { error: 'bad_type' });
    }
  },
};
