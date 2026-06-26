// Гарантирует наличие claude-бинаря: probe → download если нужно → возвращает {path, version}.
// Тонкая обёртка над AEAgentBootstrapFactory: вся логика — в фабрике, здесь только Claude-конфиг.
(function (global) {
  'use strict';

  var Config = global.AEAgentConfig;

  var instance = global.AEAgentBootstrapFactory.makeBootstrap({
    label: 'claude',
    probePaths: Config.PROBE_PATHS,
    whereName: 'claude',
    minVersion: Config.MIN_CLAUDE_VERSION,
    binDir: Config.BIN_DIR,
    installPs1Url: Config.CLAUDE_INSTALL_PS1_URL,
    installDirEnvVar: 'CLAUDE_INSTALL_DIR',
    notCalledError: 'ensureClaudeBinary() not called yet'
  });

  global.AEAgentBootstrap = {
    ensureClaudeBinary: instance.ensure,
    getResolvedClaudePath: instance.getResolvedPath,
    getResolvedClaudeVersion: instance.getResolvedVersion,
    // exposed for diagnostics (async, resolves {path, version} or null):
    _probe: instance._probe
  };
})(window);
