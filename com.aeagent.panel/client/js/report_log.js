// In-memory ring buffer of recent console/error lines. A future "Report a problem"
// feature reads the tail to attach context. Loads first (only needs window/console),
// must NOT depend on Config — we capture even when DEBUG is off, and config.js may
// load later. Fail-open: never break the app.
(function (global) {
  'use strict';

  // The only real ceiling is Discord's ~25 MB attachment limit; anything below
  // that costs us nothing, so keep logs with a big margin. Size-based, not count.
  var MAX_TOTAL = 10000000; // ~10 MB of recent log text retained
  var MAX_LINE  = 1000000;  // safety cap on ONE entry (normal logs are far smaller)

  var buffer = [];     // [{ t, level, text }], oldest -> newest
  var totalChars = 0;  // running sum of buffer text lengths, for size-based eviction

  function normLevel(level) {
    return (level === 'warn' || level === 'error') ? level : 'log';
  }

  function store(level, text) {
    var s = String(text);
    if (s.length > MAX_LINE) s = s.slice(0, MAX_LINE);
    buffer.push({ t: Date.now(), level: normLevel(level), text: s });
    totalChars += s.length;
    // Evict oldest until back under the size budget (always keep at least one).
    while (totalChars > MAX_TOTAL && buffer.length > 1) {
      totalChars -= buffer[0].text.length;
      buffer.shift();
    }
  }

  // One arg -> a printable string. Strings as-is; Errors -> message + stack;
  // other objects -> JSON, falling back to String().
  function fmtArg(arg) {
    if (typeof arg === 'string') return arg;
    if (arg instanceof Error) {
      return (arg.message || String(arg)) + (arg.stack ? '\n' + arg.stack : '');
    }
    if (arg && typeof arg === 'object') {
      try { return JSON.stringify(arg); } catch (e) { return String(arg); }
    }
    return String(arg);
  }

  function fmtArgs(args) {
    var parts = [];
    for (var i = 0; i < args.length; i++) parts.push(fmtArg(args[i]));
    return parts.join(' ');
  }

  function pad2(n) { return n < 10 ? '0' + n : '' + n; }
  function pad3(n) { return n < 10 ? '00' + n : (n < 100 ? '0' + n : '' + n); }

  function fmtTime(t) {
    var d = new Date(t);
    return pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' +
           pad2(d.getSeconds()) + '.' + pad3(d.getMilliseconds());
  }

  // Wrap one console method: call the original first (DevTools keeps working),
  // then capture. The wrapper must never throw.
  function wrap(orig, level) {
    return function () {
      if (orig) { try { orig.apply(console, arguments); } catch (e) {} }
      try { store(level, fmtArgs(arguments)); } catch (e2) {}
    };
  }

  // Patch console; on any failure restore originals and bail out — don't break logging.
  var origLog   = (typeof console !== 'undefined') ? console.log   : null;
  var origWarn  = (typeof console !== 'undefined') ? console.warn  : null;
  var origError = (typeof console !== 'undefined') ? console.error : null;
  if (typeof console !== 'undefined') {
    try {
      console.log   = wrap(origLog,   'log');
      console.warn  = wrap(origWarn,  'warn');
      console.error = wrap(origError, 'error');
    } catch (e) {
      try {
        if (origLog)   console.log   = origLog;
        if (origWarn)  console.warn  = origWarn;
        if (origError) console.error = origError;
      } catch (e2) {}
    }
  }

  // Uncaught errors and rejected promises — capture independently of console.
  try {
    global.addEventListener('error', function (event) {
      try {
        var txt = (event.message || 'Error') +
          ' (' + (event.filename || '?') + ':' + (event.lineno || 0) + ')';
        if (event.error && event.error.stack) txt += '\n' + event.error.stack;
        store('error', txt);
      } catch (e) {}
    });
  } catch (e) {}

  try {
    global.addEventListener('unhandledrejection', function (event) {
      try {
        var reason = event ? event.reason : undefined;
        var txt = String(reason);
        if (reason instanceof Error && reason.stack) txt = reason.message + '\n' + reason.stack;
        store('error', txt);
      } catch (e) {}
    });
  } catch (e) {}

  global.AEAgentReportLog = {
    push: function (level, text) { store(level, text); },

    getEntries: function () {
      var out = [];
      for (var i = 0; i < buffer.length; i++) {
        out.push({ t: buffer[i].t, level: buffer[i].level, text: buffer[i].text });
      }
      return out;
    },

    getText: function () {
      var lines = [];
      for (var i = 0; i < buffer.length; i++) {
        var e = buffer[i];
        lines.push(fmtTime(e.t) + ' [' + e.level + '] ' + e.text);
      }
      return lines.join('\n');
    },

    clear: function () { buffer.length = 0; totalChars = 0; },

    count: function () { return buffer.length; }
  };
})(window);
