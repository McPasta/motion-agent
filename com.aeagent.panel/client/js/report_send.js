// Error-report TRANSPORT: takes the data AEAgentReportData.buildSendPayload
// produces and either POSTs it to the configured gateway (Cloudflare Worker)
// or — when no gateway is set / on any failure — saves a local .txt copy so a
// report is never lost. NO dialog UI, NO button wiring here.
//
// Everything is LAZY and FAIL-SAFE: cep_node / modules / globals may be missing
// or throw; in every such path the callback still fires EXACTLY ONCE.
(function (global) {
  'use strict';

  // Lazy cep_node require (mirrors report_data's reqNode): returns null if the
  // module or cep_node itself is unavailable, so callers can guard on null.
  function reqNode(mod) {
    try {
      if (typeof cep_node !== 'undefined' && cep_node && cep_node.require) {
        return cep_node.require(mod);
      }
    } catch (e) {}
    return null;
  }

  function getConfig() {
    try { return global.AEAgentConfig || null; } catch (e) { return null; }
  }

  // ── saveToFile ───────────────────────────────────────────────────────────
  // Writes reportText to PLUGIN_DATA_DIR/reports/report-<safeId>.txt (async).
  // cb(err, file). Fail-safe: cb(err) with a clear message if Config/fs missing.
  function saveToFile(reportText, reportId, cb) {
    var fs = reqNode('fs');
    var path = reqNode('path');
    var Config = getConfig();
    if (!fs || !path || !Config || !Config.PLUGIN_DATA_DIR) {
      cb(new Error('report_send: fs/Config unavailable — cannot save report'), null);
      return;
    }

    var dir = path.join(Config.PLUGIN_DATA_DIR, 'reports');
    var safeId = String(reportId || 'report').replace(/[^A-Za-z0-9_\-]/g, '_');
    var file = path.join(dir, 'report-' + safeId + '.txt');

    fs.mkdir(dir, { recursive: true }, function (mkErr) {
      // EEXIST is fine; with {recursive:true} Node won't report it anyway.
      if (mkErr && mkErr.code !== 'EEXIST') { cb(mkErr, null); return; }
      fs.writeFile(file, String(reportText == null ? '' : reportText), 'utf8', function (wErr) {
        cb(wErr || null, wErr ? null : file);
      });
    });
  }

  // ── send ───────────────────────────────────────────────────────────────
  // opts = { error, description, email, includeChat }.
  // cb fires once with { status:'sent' } | { status:'saved', file } |
  // { status:'failed', file:<path|null>, message }.
  function send(opts, cb) {
    var done = false;
    function finish(result) {
      if (done) return;            // guarantee single fire across every path
      done = true;
      try { cb(result); } catch (e) {}
    }

    var payload;
    try {
      payload = global.AEAgentReportData.buildSendPayload(opts);
    } catch (e) {
      finish({ status: 'failed', file: null, message: String(e && e.message || e) });
      return;
    }

    var reportId = (payload && payload.report && payload.report.meta &&
                    payload.report.meta.report_id) || 'report';

    // Helper: persist locally and report 'saved' (or 'failed' if the write dies).
    function saveAndReport() {
      saveToFile(payload.reportText, reportId, function (err, file) {
        if (err) finish({ status: 'failed', file: null, message: String(err && err.message || err) });
        else finish({ status: 'saved', file: file });
      });
    }

    var Config = getConfig();
    var url = (Config && Config.REPORT_GATEWAY_URL) ? String(Config.REPORT_GATEWAY_URL) : '';
    var token = (Config && Config.REPORT_TOKEN) ? String(Config.REPORT_TOKEN) : '';

    // No gateway configured → save only. This is NOT an error: cb gets the file.
    if (!url) { saveAndReport(); return; }

    var urlMod = reqNode('url');
    var parsed = null;
    try { if (urlMod && urlMod.parse) parsed = urlMod.parse(url); } catch (e) {}
    if (!parsed || !parsed.hostname) { saveAndReport(); return; }   // bad URL → fall back to file

    var isHttp = parsed.protocol === 'http:';
    var transport = isHttp ? reqNode('http') : reqNode('https');
    if (!transport) { saveAndReport(); return; }

    var body;
    try {
      body = JSON.stringify({
        type: 'report',
        token: token,
        report: payload.report,
        reportText: payload.reportText
      });
    } catch (e) { saveAndReport(); return; }

    var options = {
      method: 'POST',
      hostname: parsed.hostname,
      port: parsed.port || (isHttp ? 80 : 443),
      path: parsed.path || '/',   // url.parse's `path` already includes `search`
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(body)
      }
    };

    var req;
    try {
      req = transport.request(options, function (res) {
        var code = res.statusCode;
        // Drain the body so the socket can be reused/closed; we don't need it.
        res.on('data', function () {});
        res.on('end', function () {
          if (code >= 200 && code < 300) finish({ status: 'sent' });
          else saveAndReport();   // server rejected → keep a local copy
        });
        res.on('error', function () { saveAndReport(); });
      });
    } catch (e) { saveAndReport(); return; }

    req.on('error', function () { saveAndReport(); });   // network error

    // On timeout, destroy AND fall back explicitly — don't assume req.destroy()
    // will emit a later 'error' event (not guaranteed on older Node). finish()'s
    // `done` flag makes a possible double trigger harmless (cb still fires once).
    req.setTimeout(30000, function () {
      try { req.destroy(); } catch (e) {}
      saveAndReport();
    });

    try { req.write(body); req.end(); } catch (e) { saveAndReport(); }
  }

  // ── openFolder ───────────────────────────────────────────────────────────
  // Reveal the file in Windows Explorer. explorer.exe returns a non-zero exit
  // even on success → ignore the error/exit code. Fallback: open the parent dir
  // as a file:// URL via CSInterface. Guarded; never throws.
  function openFolder(filePath) {
    if (!filePath) return;
    try {
      var cp = reqNode('child_process');
      if (cp && cp.execFile) {
        // '/select,<path>' selects the file in a new Explorer window.
        cp.execFile('explorer.exe', ['/select,' + filePath], function () {});   // ignore err/exit
        return;
      }
    } catch (e) {}
    // Fallback: reveal the containing folder via the default file handler.
    try {
      var path = reqNode('path');
      var dir = path ? path.dirname(filePath) : filePath;
      var cs = global.AEAgentCs && global.AEAgentCs.csInterface;
      if (cs && typeof cs.openURLInDefaultBrowser === 'function') {
        cs.openURLInDefaultBrowser('file:///' + String(dir).replace(/\\/g, '/'));
      }
    } catch (e) {}
  }

  global.AEAgentReportSend = {
    send: send,
    saveToFile: saveToFile,
    openFolder: openFolder
  };
})(window);
