// Error-report collector + privacy scrubber. Assembles a structured report
// object from data the plugin already holds (logs, diag pane, host env,
// versions, active chat) and renders a privacy-scrubbed human-readable text
// version for a .txt attachment / on-screen preview.
//
// NO UI, NO network sending here — only collection + scrubbing.
//
// Everything is LAZY and FAIL-SAFE: source modules/globals may be missing,
// load later, or throw — in every such case we substitute 'unknown'/'' and
// continue. buildReport must never throw.
(function (global) {
  'use strict';

  // ── ID generators ──────────────────────────────────────────────────────
  function hex8() {
    // 8 hex chars from Math.random — for dedup/correlation, not security.
    var s = '';
    for (var i = 0; i < 8; i++) {
      s += Math.floor(Math.random() * 16).toString(16);
    }
    return s;
  }

  function uuidV4ish() {
    // v4-style layout, Math.random based (good enough for an anon install id).
    function seg(n) {
      var s = '';
      for (var i = 0; i < n; i++) s += Math.floor(Math.random() * 16).toString(16);
      return s;
    }
    return seg(8) + '-' + seg(4) + '-4' + seg(3) + '-' +
      ((8 + Math.floor(Math.random() * 4)).toString(16)) + seg(3) + '-' + seg(12);
  }

  // session_id: generated once per panel load.
  var sessionId = 's-' + hex8();

  // install_id: persistent anonymous id (localStorage-backed via Settings).
  // Fall back to a per-session id if Settings is unavailable.
  var installId = (function () {
    try {
      var S = global.AEAgentSettings;
      if (S && typeof S.get === 'function') {
        var existing = S.get('reportInstallId', null);
        if (existing) return existing;
        var fresh = 'i-' + uuidV4ish();
        try { if (typeof S.set === 'function') S.set('reportInstallId', fresh); } catch (e) {}
        return fresh;
      }
    } catch (e) {}
    return 'i-' + uuidV4ish();   // session-scoped fallback (not persisted)
  })();

  // ── Lazy cep_node helpers (config.js loads first, but stay defensive) ────
  function reqNode(mod) {
    try {
      if (typeof cep_node !== 'undefined' && cep_node && cep_node.require) {
        return cep_node.require(mod);
      }
    } catch (e) {}
    return null;
  }

  // ── Source accessors (all guarded, all return 'unknown'/'') ──────────────

  function getPluginVersion() {
    try {
      var cs = getCsInterface();
      if (!cs || typeof cs.getSystemPath !== 'function') return 'unknown';
      var ext = cs.getSystemPath('extension');
      if (!ext) return 'unknown';
      var fs = reqNode('fs');
      var path = reqNode('path');
      if (!fs || !path) return 'unknown';
      var manifest = path.join(ext, 'CSXS', 'manifest.xml');
      var xml = fs.readFileSync(manifest, 'utf8');
      var m = xml.match(/ExtensionBundleVersion\s*=\s*"([^"]+)"/);
      return (m && m[1]) ? m[1] : 'unknown';
    } catch (e) { return 'unknown'; }
  }

  function getClaudeCli() {
    try {
      var B = global.AEAgentBootstrap;
      if (!B) return 'unknown';
      var ver = (typeof B.getResolvedClaudeVersion === 'function')
        ? B.getResolvedClaudeVersion() : null;
      return ver || 'unknown';
    } catch (e) { return 'unknown'; }
  }

  // Reuse the existing CSInterface instance if cs.js exposed one; else make our own.
  function getCsInterface() {
    try {
      if (global.AEAgentCs && global.AEAgentCs.csInterface) return global.AEAgentCs.csInterface;
    } catch (e) {}
    try {
      if (typeof CSInterface !== 'undefined') return new CSInterface();
    } catch (e) {}
    return null;
  }

  function getHostAe() {
    try {
      var cs = getCsInterface();
      if (!cs || typeof cs.getHostEnvironment !== 'function') return 'unknown';
      var info = cs.getHostEnvironment();
      if (!info) return 'unknown';
      return (info.appName || '?') + ' ' + (info.appVersion || '?') +
        ' (' + (info.appLocale || '?') + ')';
    } catch (e) { return 'unknown'; }
  }

  function getHostOs() {
    try {
      var os = reqNode('os');
      if (!os) return 'unknown';
      var arch = '';
      try { arch = process.arch || os.arch(); } catch (eA) { try { arch = os.arch(); } catch (eB) {} }
      return os.platform() + ' ' + os.release() + ' ' + (arch || '?');
    } catch (e) { return 'unknown'; }
  }

  function getHostNode() {
    try {
      if (typeof process !== 'undefined' && process.versions && process.versions.node) {
        return process.versions.node;
      }
    } catch (e) {}
    return 'unknown';
  }

  function getLogs() {
    try {
      var R = global.AEAgentReportLog;
      if (R && typeof R.getText === 'function') return R.getText() || '';
    } catch (e) {}
    return '';
  }

  function getDiag() {
    try {
      var el = document.getElementById('diag');   // hidden <pre id="diag">, no exposed accessor
      if (el) return el.textContent || '';
    } catch (e) {}
    return '';
  }

  // ── Active-chat serialization ────────────────────────────────────────────

  var CHAT_TAIL_CAP = 2000000;   // keep the most recent ~2 MB (only Discord's ~25 MB file limit really constrains us)

  function eventLine(ev) {
    if (!ev) return '';
    if (ev.kind === 'text') {
      return (ev.error ? '[error] ' : '') + (ev.text || '');
    }
    // tool event
    var label = ev.toolName || ev.doneLabel || ev.activeLabel || 'tool';
    var line = '[tool] ' + label;
    if (ev.state) line += ' (' + ev.state + ')';
    if (ev.errorText) line += ' — ' + ev.errorText;   // surface tool errors
    // For FAILED calls only, attach the call arguments so the report is
    // self-contained (the actual JSX/inputs that failed, no telemetry lookup).
    if ((ev.state === 'error' || ev.errorText) && ev.args != null) {
      var argsStr;
      try { argsStr = JSON.stringify(ev.args); } catch (eA) { argsStr = String(ev.args); }
      if (argsStr) line += '\n         args: ' + argsStr;
    }
    return line;
  }

  function serializeChat() {
    try {
      var CS = global.AEAgentChatStore;
      if (!CS || typeof CS.getActive !== 'function') return '';
      var chat = CS.getActive();
      if (!chat || !chat.messages || !chat.messages.length) return '';

      var lines = [];
      var msgs = chat.messages;
      for (var i = 0; i < msgs.length; i++) {
        var m = msgs[i];
        if (!m) continue;
        if (m.role === 'user') {
          lines.push('USER: ' + (m.text || ''));
        } else if (m.role === 'turn') {
          var parts = [];
          var evs = m.events || [];
          for (var j = 0; j < evs.length; j++) {
            var l = eventLine(evs[j]);
            if (l) parts.push(l);
          }
          lines.push('ASSISTANT: ' + parts.join('\n'));
        } else if (m.role === 'ask') {
          var qParts = [];
          var qs = m.questions || [];
          for (var k = 0; k < qs.length; k++) {
            if (qs[k] && qs[k].question) qParts.push(qs[k].question);
          }
          lines.push('ASK: ' + qParts.join(' | ') +
            (m.answer != null ? '\nANSWER: ' + m.answer : ''));
        }
      }
      var text = lines.join('\n');
      // Keep the TAIL when over the cap (most recent context matters most).
      if (text.length > CHAT_TAIL_CAP) text = text.slice(text.length - CHAT_TAIL_CAP);
      return text;
    } catch (e) { return ''; }
  }

  // ── buildReport ────────────────────────────────────────────────────────

  function str(v) { return (typeof v === 'string') ? v : (v == null ? '' : String(v)); }

  function buildReport(opts) {
    opts = opts || {};
    var report;
    try {
      report = {
        meta: {
          report_id: 'r-' + hex8(),
          session_id: sessionId,
          install_id: installId,
          created_at: new Date().toISOString(),
          schema: 1
        },
        app: {
          plugin_version: getPluginVersion(),
          claude_cli: getClaudeCli()
        },
        host: {
          ae: getHostAe(),
          os: getHostOs(),
          node: getHostNode()
        },
        error: str(opts.error),
        user: {
          description: str(opts.description),
          email: str(opts.email)   // kept RAW on purpose — user typed it intentionally
        },
        logs: getLogs(),
        diag: getDiag(),
        chat: (opts.includeChat === true) ? serializeChat() : ''
      };
    } catch (e) {
      // Last-resort skeleton: buildReport must never throw.
      report = {
        meta: {
          report_id: 'r-' + hex8(),
          session_id: sessionId,
          install_id: installId,
          created_at: new Date().toISOString(),
          schema: 1
        },
        app: { plugin_version: 'unknown', claude_cli: 'unknown' },
        host: { ae: 'unknown', os: 'unknown', node: 'unknown' },
        error: str(opts.error),
        user: { description: str(opts.description), email: str(opts.email) },
        logs: '', diag: '', chat: ''
      };
    }
    return report;
  }

  // ── Scrubber ─────────────────────────────────────────────────────────────
  // Applied to every field EXCEPT user.email. Fail-safe: a throwing replace is
  // skipped, the rest still run. Rules applied IN ORDER.

  function lazyHomeUser() {
    var home = '', user = '';
    try {
      var os = reqNode('os');
      if (os) {
        try { home = os.homedir() || ''; } catch (eH) {}
        try { var ui = os.userInfo(); user = (ui && ui.username) || ''; } catch (eU) {}
      }
    } catch (e) {}
    if (!user) { try { user = process.env.USERNAME || ''; } catch (eE) {} }
    return { home: home, user: user };
  }

  function escapeRe(s) {
    return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function safeReplace(text, re, repl) {
    try { return text.replace(re, repl); } catch (e) { return text; }
  }

  function scrub(text) {
    var s = (text == null) ? '' : String(text);
    if (!s) return s;

    var hu = lazyHomeUser();

    // 1) Home path / username.
    if (hu.home) {
      s = safeReplace(s, new RegExp(escapeRe(hu.home), 'gi'), '%HOME%');
    }
    if (hu.user) {
      s = safeReplace(s, new RegExp('\\b' + escapeRe(hu.user) + '\\b', 'gi'), '%USER%');
    }
    // Generic Windows user-folder catch-all.
    s = safeReplace(s, /([A-Za-z]:\\Users\\)[^\\\/\r\n"']+/g, '$1%USER%');

    // 2) Secrets / tokens.
    s = safeReplace(s, /sk-ant-[A-Za-z0-9_\-]{12,}/g, '[REDACTED]');
    s = safeReplace(s, /sk-[A-Za-z0-9_\-]{16,}/g, '[REDACTED]');
    s = safeReplace(s, /gh[pousr]_[A-Za-z0-9]{20,}/g, '[REDACTED]');
    s = safeReplace(s, /AKIA[0-9A-Z]{16}/g, '[REDACTED]');
    s = safeReplace(s, /eyJ[A-Za-z0-9_\-]{8,}\.[A-Za-z0-9_\-]{8,}\.[A-Za-z0-9_\-]{8,}/g, '[REDACTED]'); // JWT
    s = safeReplace(s, /Bearer\s+[A-Za-z0-9._\-]+/gi, 'Bearer [REDACTED]');
    s = safeReplace(s, /(api[_\-]?key|token|secret|password|authorization|access[_\-]?token|refresh[_\-]?token)(["']?\s*[:=]\s*["']?)[^\s"',}]+/gi, '$1$2[REDACTED]');

    // 3) Emails (last, so token rules above run first).
    s = safeReplace(s, /[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}/g, '[email]');

    return s;
  }

  // ── toText (scrubbed) ──────────────────────────────────────────────────

  function dash(v) { return (v && String(v).length) ? v : '—'; }

  function toText(report) {
    var r = report || {};
    var meta = r.meta || {};
    var app = r.app || {};
    var host = r.host || {};
    var user = r.user || {};

    var lines = [];
    lines.push('Motion Agent — отчёт об ошибке');
    lines.push('────────────────────────────');
    lines.push('id:        ' + str(meta.report_id) +
      '   session:' + str(meta.session_id) +
      '   install:' + str(meta.install_id));
    lines.push('время:     ' + str(meta.created_at));
    lines.push('плагин:    ' + str(app.plugin_version) + '   Claude CLI: ' + str(app.claude_cli));
    lines.push('AE:        ' + str(host.ae));
    lines.push('ОС:        ' + str(host.os) + '   Node: ' + str(host.node));
    // Contact email is the ONE field shown RAW (user chose to give it).
    if (user.email) lines.push('контакт:   ' + str(user.email));
    lines.push('');

    lines.push('[Что делал пользователь]');
    lines.push(dash(scrub(user.description)));
    lines.push('');

    lines.push('[Ошибка]');
    lines.push(dash(scrub(r.error)));
    lines.push('');

    lines.push('[Диагностика]');
    lines.push(scrub(r.diag));
    lines.push('');

    lines.push('[Логи (последние строки)]');
    lines.push(scrub(r.logs));

    // Chat section only when present.
    if (r.chat && String(r.chat).length) {
      lines.push('');
      lines.push('[Переписка]');
      lines.push(scrub(r.chat));
    }

    return lines.join('\n');
  }

  // ── buildSendPayload ───────────────────────────────────────────────────
  // The exact data to transmit, PII already handled. buildReport runs ONCE so
  // report_id/install_id stay consistent between the structured part and the
  // text. The structured copy is trimmed + scrubbed for a clean Discord embed;
  // logs/diag/chat live ONLY in reportText (keeps the JSON small). Fail-safe.
  function buildSendPayload(opts) {
    try {
      var report = buildReport(opts);
      var user = report.user || {};
      var sendReport = {
        meta: report.meta,                 // ids/timestamp — safe
        app: report.app,                   // versions — safe
        host: report.host,                 // AE/OS/Node — safe
        error: scrub(report.error),        // free text → scrub
        user: {
          description: scrub(user.description),
          email: user.email               // RAW on purpose — user typed it
        }
      };
      return { report: sendReport, reportText: toText(report) };
    } catch (e) {
      // Minimal payload with whatever is available; never throw.
      var o = opts || {};
      return {
        report: {
          meta: { report_id: 'r-' + hex8(), session_id: sessionId, install_id: installId, created_at: new Date().toISOString(), schema: 1 },
          app: { plugin_version: 'unknown', claude_cli: 'unknown' },
          host: { ae: 'unknown', os: 'unknown', node: 'unknown' },
          error: scrub(str(o.error)),
          user: { description: scrub(str(o.description)), email: str(o.email) }
        },
        reportText: ''
      };
    }
  }

  global.AEAgentReportData = {
    buildReport: buildReport,
    buildSendPayload: buildSendPayload,
    toText: toText,
    getInstallId: function () { return installId; },
    // Reused by the telemetry module (privacy scrubber + ids + env getters).
    scrubText: scrub,
    getSessionId: function () { return sessionId; },
    getPluginVersion: getPluginVersion,
    getHostAe: getHostAe,
    getHostOs: getHostOs,
    getClaudeCli: getClaudeCli
  };
})(window);
