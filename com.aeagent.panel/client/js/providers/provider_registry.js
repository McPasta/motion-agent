// Provider registry — a tiny store of turn providers keyed by id. The active
// provider is persisted in settings ('activeProvider', default 'anthropic').
(function (global) {
  'use strict';

  var Settings = global.AEAgentSettings;

  var providers = {};
  var listeners = [];

  // In-memory cache of the active id. activeId() is read on the hot path (every
  // t() resolves the active provider's brand tokens), and Settings.get hits
  // localStorage + JSON.parse each call — so cache it. setActive() is the only
  // writer of 'activeProvider', so the cache can't go stale behind our back.
  var activeIdCache = null;

  function register(p) { providers[p.id] = p; }

  function get(id) { return providers[id] || null; }

  function list() {
    var out = [];
    for (var id in providers) {
      if (Object.prototype.hasOwnProperty.call(providers, id)) out.push(providers[id]);
    }
    return out;
  }

  function activeId() {
    if (activeIdCache === null) activeIdCache = Settings.get('activeProvider', 'anthropic');
    // A persisted provider id that isn't registered (e.g. a provider that was
    // removed) must never leave active() null — fall back to the default.
    if (!providers[activeIdCache]) activeIdCache = 'anthropic';
    return activeIdCache;
  }

  function active() { return get(activeId()); }

  function fire() {
    for (var i = 0; i < listeners.length; i++) {
      try { listeners[i](); } catch (e) {}
    }
  }

  function setActive(id) { activeIdCache = id; Settings.set('activeProvider', id); fire(); }

  function onChange(fn) { listeners.push(fn); }

  global.AEAgentProviders = {
    register: register,
    get:      get,
    list:     list,
    activeId: activeId,
    active:   active,
    setActive: setActive,
    onChange: onChange
  };
})(window);
