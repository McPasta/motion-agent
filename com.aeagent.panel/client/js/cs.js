// CSInterface-обёртка: промис-evalScript + вызов диспатчера bridge.jsx через AEAgentCs.call().
(function (global) {
  'use strict';

  var Config = global.AEAgentConfig;
  var cs = new CSInterface();

  function log() {
    if (!Config.DEBUG) return;
    var args = ['[cs]'].concat(Array.prototype.slice.call(arguments));
    console.log.apply(console, args);
  }

  function evalScript(code) {
    return new Promise(function (resolve, reject) {
      cs.evalScript(code, function (raw) {
        if (raw === 'EvalScript error.') {
          return reject(new Error('EvalScript error: ' + code));
        }
        resolve(raw);
      });
    });
  }

  // isMutation === true → bridge оборачивает вызов в beginUndoGroup.
  function call(method, args, isMutation) {
    var argsJson = (args === undefined || args === null) ? '' : JSON.stringify(args);
    // Эскейп для вставки в одинарные кавычки JSX-литерала.
    var escaped = argsJson
      .replace(/\\/g, '\\\\')
      .replace(/'/g, "\\'")
      .replace(/\r/g, '\\r')
      .replace(/\n/g, '\\n')
      .replace(/\u2028/g, '\\u2028')
      .replace(/\u2029/g, '\\u2029');
    // Whitelist method name: it is interpolated raw into the single-quoted JSX literal.
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(method)) {
      return Promise.reject(new Error('Invalid bridge method name: ' + method));
    }
    var code = "aeagent_call('" + method + "', '" + escaped + "', " + (isMutation ? 'true' : 'false') + ")";
    log('call', method, args || '', '(mutation=' + !!isMutation + ')');
    return evalScript(code).then(function (raw) {
      log('raw[' + method + ']:', JSON.stringify(raw));
      if (!raw || raw === 'undefined') {
        throw new Error('Bridge empty result for ' + method +
                        ' (raw=' + JSON.stringify(raw) + '). bridge.jsx not loaded?');
      }
      var parsed;
      try { parsed = JSON.parse(raw); }
      catch (e) { throw new Error('JSX returned non-JSON: ' + raw); }
      if (!parsed.ok) throw new Error(parsed.error || 'JSX error');
      return parsed.data;
    });
  }

  global.AEAgentCs = {
    csInterface: cs,
    evalScript: evalScript,
    call: call
  };
})(window);
