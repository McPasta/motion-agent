// Centralized settings store on top of localStorage['ae_settings_v1'].
// Uses read-modify-write per key, so unrelated fields written by other parts
// of the panel (vision, mode, etc. added in later stages) survive updates.
(function (global) {
  'use strict';

  var KEY = 'ae_settings_v1';

  function readAll() {
    try {
      var raw = localStorage.getItem(KEY);
      if (!raw) return {};
      var parsed = JSON.parse(raw);
      return (parsed && typeof parsed === 'object') ? parsed : {};
    } catch (e) { return {}; }
  }

  function writeAll(obj) {
    try { localStorage.setItem(KEY, JSON.stringify(obj || {})); }
    catch (e) {}
  }

  global.AEAgentSettings = {
    get: function (key, fallback) {
      var all = readAll();
      return (Object.prototype.hasOwnProperty.call(all, key)) ? all[key] : fallback;
    },
    set: function (key, value) {
      var all = readAll();
      all[key] = value;
      writeAll(all);
    },
    setMany: function (patch) {
      var all = readAll();
      if (patch && typeof patch === 'object') {
        for (var k in patch) {
          if (Object.prototype.hasOwnProperty.call(patch, k)) all[k] = patch[k];
        }
      }
      writeAll(all);
    },
    // mapper(currentObj) -> newObj. For shape migrations on schema bumps.
    migrate: function (mapper) {
      writeAll(mapper(readAll()) || {});
    },
    _readAll: readAll,
    _writeAll: writeAll
  };
})(window);
