// Async pending bus for asking tools.
//
// MCP handler for ae_ask_user_* calls Bus.emit({type, question, options}) and
// awaits the returned Promise. UI subscribes via Bus.on(handler), renders the
// ask-block, and resolves the Promise via Bus.answer(id, value) once the user
// has chosen.
//
// If the panel reloads while an ask is pending, the Promise is dropped along
// with the CLI process — there is no resume.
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
      for (var i = 0; i < listeners.length; i++) {
        try { listeners[i](enriched); }
        catch (e) { console.error('[ask-bus] listener threw:', e); }
      }
    });
  }

  function answer(id, value) {
    var item = pending[id];
    if (!item) return false;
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

  function isPending() {
    for (var k in pending) {
      if (Object.prototype.hasOwnProperty.call(pending, k)) return true;
    }
    return false;
  }

  function reset() {
    pending = {};
  }

  global.AEAgentAskBus = {
    emit: emit,
    answer: answer,
    on: on,
    isPending: isPending,
    reset: reset
  };
})(window);
