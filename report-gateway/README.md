# report-gateway

A small Cloudflare Worker that acts as a spam-protected gateway between the
desktop plugin and a private Discord channel. The plugin must not ship the
Discord webhook URL (extractable → channel spam), so it POSTs the report here;
the Worker holds the webhook as a secret, validates + rate-limits, then forwards
to Discord (attaching the full report as a `.txt` file).

## Bindings / secrets

| Name              | Type         | Purpose                                              |
| ----------------- | ------------ | ---------------------------------------------------- |
| `APP_TOKEN`       | secret       | Shared token; requests must send an exact match.     |
| `DISCORD_WEBHOOK` | secret       | Discord webhook URL. Never logged, never returned.   |
| `RL`              | KV namespace | Rate-limit counters.                                 |

Set secrets via the dashboard (Settings → Variables and Secrets) or
`wrangler secret put APP_TOKEN` / `wrangler secret put DISCORD_WEBHOOK`.

## Request contract

`POST /` with `Content-Type: application/json`:

```json
{
  "type": "report",
  "token": "<must equal APP_TOKEN>",
  "report": {
    "meta": { "report_id", "session_id", "install_id", "created_at", "schema" },
    "app":  { "plugin_version", "claude_cli" },
    "host": { "ae", "os", "node" },
    "error": "<string>",
    "user": { "description": "<string>", "email": "<string>" }
  },
  "reportText": "<full pre-scrubbed human-readable report (string)>"
}
```

The plugin scrubs PII before sending; the Worker forwards as-is.

## Responses

`200 {ok:true,id}` · `400` bad json/type/report · `401` bad token ·
`405` non-POST · `413` body > 200 KB · `429 {error:'rate_limited'}` ·
`502 {error:'forward_failed'}`. All responses include `Access-Control-Allow-Origin: *`.

## Rate limits

- Per `install_id`: 5 requests / 600 s.
- Per client IP: 30 requests / 3600 s.

Both must pass. **Fail-open on KV outage** — if KV is unreachable the request is
allowed rather than dropping a real report (token + size caps still apply).
