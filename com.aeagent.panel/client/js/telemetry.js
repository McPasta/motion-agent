// Anonymous error telemetry. Collects tool-call errors during one agent turn,
// counts ALL tool calls (the denominator), and flushes ONE batch at turn end
// to the report gateway. NO UI, NO chat names, NO comp/layer names (privacy).
//
// HARD INVARIANT: every public method is wrapped so it can NEVER throw into the
// caller — telemetry must never break the chat. Disabled = silent no-ops.
//
// Wire from chat.js: beginTurn() at turn start, recordToolUse(name) on each
// tool use, recordToolResult(name,args,errText) after errText is computed,
// endTurn(outcome, {model,lang}) when the turn is fully over.
(function (global) {
  'use strict';

  // ── Caps (must match the shared contract) ────────────────────────────────
  var MAX_EVENTS      = 50;
  var CAP_ERROR_RAW   = 4000;
  var CAP_ARGS        = 2000;
  var MAX_COUNTS      = 60;
  var CAP_TOOL_NAME   = 64;
  var CAP_ID          = 64;
  var CAP_META        = 128;

  // ── Per-turn state ────────────────────────────────────────────────────────
  var turnId   = null;
  var counts   = {};   // { toolName: { calls, errors } }
  var events   = [];   // [ { ts, tool, error_raw, args, ctx } ]
  var toolCalls = 0;   // total tool USE calls this turn (across all tools)

  function getConfig() {
    try { return global.AEAgentConfig || null; } catch (e) { return null; }
  }

  // Active only when telemetry is enabled AND a gateway+token are configured.
  // Own gateway (telemetry-gateway Worker), shared token with reports.
  function enabled() {
    var C = getConfig();
    return !!(C && C.TELEMETRY_ENABLED && C.TELEMETRY_GATEWAY_URL && C.REPORT_TOKEN);
  }

  function hex8() {
    var s = '';
    for (var i = 0; i < 8; i++) s += Math.floor(Math.random() * 16).toString(16);
    return s;
  }

  function cap(s, n) {
    s = (s == null) ? '' : String(s);
    return (s.length > n) ? s.slice(0, n) : s;
  }

  function lazyNode(mod) {
    try {
      if (typeof cep_node !== 'undefined' && cep_node && cep_node.require) {
        return cep_node.require(mod);
      }
    } catch (e) {}
    return null;
  }

  // ── ctx parser ────────────────────────────────────────────────────────────
  // Bridge appends a suffix to the error text, e.g.
  //   " [ctx kind=text idx=3 comp=1920x1080@30fps dur=12.5s layers=8]"
  // We parse the k=v pairs into the structured ctx object. Parts are omitted
  // when unknown. The suffix stays inside error_raw too (we don't strip it).
  function parseCtx(errText) {
    try {
      var m = String(errText).match(/\[ctx ([^\]]+)\]/);
      if (!m) return null;
      var ctx = {
        layer_kind:  null,
        comp_w:      null,
        comp_h:      null,
        comp_fps:    null,
        comp_dur:    null,
        comp_layers: null
      };
      var pairs = m[1].split(/\s+/);
      for (var i = 0; i < pairs.length; i++) {
        var p = pairs[i];
        var eq = p.indexOf('=');
        if (eq < 0) continue;
        var k = p.slice(0, eq);
        var v = p.slice(eq + 1);
        if (k === 'kind') {
          ctx.layer_kind = v || null;
        } else if (k === 'comp') {
          var cm = v.match(/^(\d+)x(\d+)(?:@([\d.]+)fps)?$/);
          if (cm) {
            ctx.comp_w = parseInt(cm[1], 10);
            ctx.comp_h = parseInt(cm[2], 10);
            if (cm[3] != null) ctx.comp_fps = parseFloat(cm[3]);
          }
        } else if (k === 'dur') {
          var dm = v.match(/^([\d.]+)s?$/);
          if (dm) ctx.comp_dur = parseFloat(dm[1]);
        } else if (k === 'layers') {
          var lm = v.match(/^(\d+)$/);
          if (lm) ctx.comp_layers = parseInt(lm[1], 10);
        }
        // idx is parsed by contract but not stored (not in the ctx shape).
      }
      return ctx;
    } catch (e) { return null; }
  }

  // ── meta builder ──────────────────────────────────────────────────────────
  function getData() {
    try { return global.AEAgentReportData || null; } catch (e) { return null; }
  }

  function callOr(fn, fallback) {
    try { return (typeof fn === 'function') ? fn() : fallback; } catch (e) { return fallback; }
  }

  function buildMeta(extras) {
    var D = getData();
    var meta = {
      install_id: cap(D ? callOr(D.getInstallId, '') : '', CAP_ID),
      session_id: cap(D ? callOr(D.getSessionId, '') : '', CAP_ID),
      plugin_ver: cap(D ? callOr(D.getPluginVersion, 'unknown') : 'unknown', CAP_META),
      ae_ver:     cap(D ? callOr(D.getHostAe, 'unknown') : 'unknown', CAP_META),
      os:         cap(D ? callOr(D.getHostOs, 'unknown') : 'unknown', CAP_META),
      model:      cap(extras && extras.model, CAP_META),
      cli_ver:    cap(D ? callOr(D.getClaudeCli, 'unknown') : 'unknown', CAP_META),
      lang:       cap(extras && extras.lang, CAP_META)
    };
    return meta;
  }

  // Apply the privacy scrubber (lives in report_data) to a string. Fail-safe.
  function scrub(s) {
    try {
      var D = getData();
      if (D && typeof D.scrubText === 'function') return D.scrubText(s);
    } catch (e) {}
    return (s == null) ? '' : String(s);
  }

  // ── tiny sender (modeled on report_send.js; no retry, all failures silent) ──
  function post(payload) {
    var C = getConfig();
    var url = (C && C.TELEMETRY_GATEWAY_URL) ? String(C.TELEMETRY_GATEWAY_URL) : '';
    if (!url) return;

    var urlMod = lazyNode('url');
    var parsed = null;
    try { if (urlMod && urlMod.parse) parsed = urlMod.parse(url); } catch (e) {}
    if (!parsed || !parsed.hostname) return;

    var isHttp = parsed.protocol === 'http:';
    var transport = isHttp ? lazyNode('http') : lazyNode('https');
    if (!transport) return;

    var body;
    try { body = JSON.stringify(payload); } catch (e) { return; }

    var options = {
      method: 'POST',
      hostname: parsed.hostname,
      port: parsed.port || (isHttp ? 80 : 443),
      path: parsed.path || '/',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(body)
      }
    };

    var req;
    try {
      req = transport.request(options, function (res) {
        // Drain so the socket can close; we don't care about the response.
        try { res.on('data', function () {}); res.on('error', function () {}); } catch (e) {}
      });
    } catch (e) { return; }
    try { req.on('error', function () {}); } catch (e) {}     // network error → silent
    try {
      req.setTimeout(10000, function () { try { req.destroy(); } catch (e) {} });
    } catch (e) {}
    try { req.write(body); req.end(); } catch (e) {}
  }

  // ── public API (each body fully guarded) ───────────────────────────────────

  function beginTurn() {
    try {
      if (!enabled()) return;
      turnId    = 't-' + hex8();
      counts    = {};
      events    = [];
      toolCalls = 0;
    } catch (e) {}
  }

  function recordToolUse(name) {
    try {
      if (!enabled() || !name) return;
      var key = cap(name, CAP_TOOL_NAME);
      toolCalls++;
      var c = counts[key];
      if (!c) {
        // Honor the tool-count cap; over-cap tools still raise toolCalls so the
        // batch still flushes, they just aren't broken out per-tool.
        var n = 0;
        for (var k in counts) { if (counts.hasOwnProperty(k)) n++; }
        if (n >= MAX_COUNTS) return;
        c = counts[key] = { calls: 0, errors: 0 };
      }
      c.calls++;
    } catch (e) {}
  }

  function recordToolResult(name, args, errText) {
    try {
      if (!enabled() || !errText) return;   // only errors are events
      var key = cap(name || 'unknown', CAP_TOOL_NAME);
      var c = counts[key];
      if (c) c.errors++;   // if over the tool-count cap there's no row to bump

      // Event storage is capped; extras are still counted above.
      if (events.length >= MAX_EVENTS) return;

      var argsStr = null;
      if (args != null) {
        try { argsStr = JSON.stringify(args); } catch (e) { argsStr = String(args); }
        argsStr = cap(argsStr, CAP_ARGS);
      }

      events.push({
        ts:        new Date().toISOString(),
        tool:      key,
        error_raw: cap(errText, CAP_ERROR_RAW),
        args:      argsStr,
        ctx:       parseCtx(errText)
      });
    } catch (e) {}
  }

  function endTurn(outcome, extras) {
    try {
      if (!enabled()) return;
      if (toolCalls <= 0) return;   // nothing happened this turn → no batch

      var C = getConfig();

      // Scrub free-text fields just before send (error_raw + args).
      var outEvents = [];
      for (var i = 0; i < events.length; i++) {
        var ev = events[i];
        outEvents.push({
          ts:        ev.ts,
          tool:      ev.tool,
          error_raw: cap(scrub(ev.error_raw), CAP_ERROR_RAW),
          args:      (ev.args == null) ? null : cap(scrub(ev.args), CAP_ARGS),
          ctx:       ev.ctx
        });
      }

      var oc = (outcome === 'failed' || outcome === 'aborted') ? outcome : 'ok';

      var payload = {
        type:  'telemetry',
        token: String(C.REPORT_TOKEN),
        batch: {
          meta:   buildMeta(extras),
          turn:   { turn_id: cap(turnId || ('t-' + hex8()), CAP_ID), outcome: oc },
          counts: counts,
          events: outEvents
        }
      };

      post(payload);
    } catch (e) {}
  }

  global.AEAgentTelemetry = {
    beginTurn:        beginTurn,
    recordToolUse:    recordToolUse,
    recordToolResult: recordToolResult,
    endTurn:          endTurn
  };
})(window);
