// CSInterface-обёртка: глобальный инстанс + промис-evalScript + вызов диспатчера bridge.jsx.
// Все методы из bridge.jsx вызываются через AEAgentCs.call(method, args)
// и возвращают распарсенные data (или throw на ошибке).
(function (global) {
  'use strict';

  var Config = global.AEAgentConfig;
  var cs = new CSInterface();

  function log() {
    if (!Config.DEBUG) return;
    var args = ['[cs]'].concat(Array.prototype.slice.call(arguments));
    console.log.apply(console, args);
  }

  // Возвращает Promise<string> — сырой результат evalScript.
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

  // Вызов aeagent_call(method, argsJson, isMutation) с авто-сериализацией args
  // и парсингом ответа. isMutation === true → bridge оборачивает в beginUndoGroup.
  function call(method, args, isMutation) {
    var argsJson = (args === undefined || args === null) ? '' : JSON.stringify(args);
    // Эскейп для вставки в JSX-литерал (одинарные кавычки).
    var escaped = argsJson
      .replace(/\\/g, '\\\\')
      .replace(/'/g, "\\'")
      .replace(/\r/g, '\\r')
      .replace(/\n/g, '\\n');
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
