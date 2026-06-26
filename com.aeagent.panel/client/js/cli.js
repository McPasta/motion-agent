// Temporary compatibility alias: the turn logic moved to AEAgentRunner (see
// js/providers/provider_runner.js). Kept so existing AEAgentCli callers keep
// working; removed in a later cleanup step. Must load AFTER provider_runner.js.
(function (global) {
  'use strict';
  global.AEAgentCli = global.AEAgentRunner;
})(window);
