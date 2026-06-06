// Resolves Russian status-line labels from tools_catalog.js, with a fallback.
// New tools add their `labels` block to their catalog entry, NOT here.
(function (global) {
  'use strict';

  function stripPrefix(toolName) {
    // MCP names come as "mcp__aebridge__ae_create_solid" — strip the prefix.
    var m = /^mcp__[^_]+__(.+)$/.exec(toolName || '');
    return m ? m[1] : (toolName || '');
  }

  function resolve(toolName) {
    var key = stripPrefix(toolName);
    var entry = (global.AEAgentToolsByName || {})[key];
    return { key: key, labels: entry && entry.labels };
  }

  function activeLabel(toolName, args) {
    var r = resolve(toolName);
    if (r.labels && typeof r.labels.active === 'function') return r.labels.active(args);
    return AEAgentL10n.t('tools.active_label_default', { name: r.key });
  }

  function doneLabel(toolName, args) {
    var r = resolve(toolName);
    if (r.labels && typeof r.labels.done === 'function') return r.labels.done(args);
    return AEAgentL10n.t('tools.done_label_default', { name: r.key });
  }

  global.AEAgentToolLabels = {
    active: activeLabel,
    done: doneLabel,
    stripPrefix: stripPrefix
  };
})(window);
