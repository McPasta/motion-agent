// Async pending bus for ae_ask_user_* tools: emit() returns a Promise that
// answer(id, value) resolves once the user picks.
//
// A panel reload drops any pending Promise along with the CLI process — no resume.
(function (global) {
  'use strict';

  var pending = {};
  var listeners = [];
  var nextId = 0;

  function emit(payload) {
    var id = 'ask_' + Date.now() + '_' + (++nextId);
    return new Promise(function (resolve) {
      pending[id] = { resolve: resolve };
      var enriched = { id: id };
      for (var k in payload) {
        if (Object.prototype.hasOwnProperty.call(payload, k)) {
          enriched[k] = payload[k];
        }
      }
      var claimed = false;
      for (var i = 0; i < listeners.length; i++) {
        try { if (listeners[i](enriched) === true) claimed = true; }
        catch (e) { console.error('[ask-bus] listener threw:', e); }
      }
      // No handler rendered the ask (e.g. it fired while no chat was processing)
      // → resolve with a marker so the CLI turn finishes instead of hanging forever.
      if (!claimed && pending[id]) {
        delete pending[id];
        resolve('[ask dropped]');
      }
    });
  }

  function answer(id, value) {
    var item = pending[id];
    if (!item) {
      // Surfaces double-answer races (e.g. timeout vs user click) for debugging.
      console.warn('[ask-bus] answer() for unknown/already answered id:', id);
      return false;
    }
    delete pending[id];
    try { item.resolve(value); } catch (e) { console.error('[ask-bus]', e); }
    return true;
  }

  function on(handler) {
    listeners.push(handler);
    return function off() {
      var idx = listeners.indexOf(handler);
      if (idx >= 0) listeners.splice(idx, 1);
    };
  }

  global.AEAgentAskBus = {
    emit: emit,
    answer: answer,
    on: on
  };
})(window);
