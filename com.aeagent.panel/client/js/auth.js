// Авторизация через Claude Code CLI (auth status / login --claudeai / logout).
// Тонкая обёртка над AEAgentAuthFactory: login-watch машинерия — в фабрике, здесь Claude-специфика.
(function (global) {
  'use strict';

  var cp = cep_node.require('child_process');
  var Config = global.AEAgentConfig;
  var Bootstrap = global.AEAgentBootstrap;

  var STATUS_TIMEOUT_MS = 5000;

  function log() {
    if (!Config.DEBUG) return;
    var args = ['[auth]'].concat(Array.prototype.slice.call(arguments));
    console.log.apply(console, args);
  }

  function getClaudePath() {
    return Bootstrap.getResolvedClaudePath();
  }

  // Async: resolves to the parsed JSON object or null (timeout / non-zero exit / parse error).
  function getStatus() {
    return new Promise(function (resolve) {
      var claudePath;
      try { claudePath = getClaudePath(); } catch (e) { return resolve(null); }

      var done = false;
      var timer = setTimeout(function () {
        if (done) return;
        done = true;
        log('auth status timeout');
        resolve(null);
      }, STATUS_TIMEOUT_MS);

      cp.execFile(claudePath, ['auth', 'status', '--json'], {
        encoding: 'utf8',
        windowsHide: true
      }, function (err, stdout) {
        if (done) return;
        done = true;
        clearTimeout(timer);
        if (err) {
          log('auth status exec failed:', err.message);
          return resolve(null);
        }
        try {
          resolve(JSON.parse(stdout));
        } catch (e) {
          log('auth status parse failed:', e.message, 'raw:', String(stdout).slice(0, 200));
          resolve(null);
        }
      });
    });
  }

  // Returns a Promise resolving to the same info-object shape as before.
  function detectAuth() {
    return getStatus().then(function (s) {
      if (!s || !s.loggedIn) return { state: 'LOGGED_OUT' };
      return {
        state: 'LOGGED_IN',
        email: s.email || null,
        subscriptionType: s.subscriptionType || null,
        orgId: s.orgId || null,
        orgName: s.orgName || null,
        authMethod: s.authMethod || null
      };
    });
  }

  // Login без видимого окна. Ключ: stdio 'pipe' + windowsHide + БЕЗ detached.
  // Без detached child наследует "input boost" панели — Windows даёт ему поднять
  // браузер на передний план без анти-focus-steal. 'pipe' даёт stdout без консоли.
  function spawnLoginSilent(onLine) {
    var claudePath = getClaudePath();
    log('spawn silent:', claudePath, 'auth login --claudeai');
    var child = cp.spawn(claudePath, ['auth', 'login', '--claudeai'], {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true
      // detached: НЕТ — иначе child вылетает из foreground-цепочки.
    });

    if (child.stdout) {
      child.stdout.on('data', function (chunk) {
        var text = chunk.toString();
        log('stdout:', text.replace(/\n$/, ''));
        if (onLine) onLine({ stream: 'stdout', text: text });
      });
    }
    if (child.stderr) {
      child.stderr.on('data', function (chunk) {
        var text = chunk.toString();
        log('stderr:', text.replace(/\n$/, ''));
        if (onLine) onLine({ stream: 'stderr', text: text });
      });
    }
    return child;
  }

  // Фолбэк: если silent-спавн не работает, поднимаем видимое консольное окно.
  function spawnLoginConsoleFallback() {
    var claudePath = getClaudePath();
    var quoted = '"' + claudePath.replace(/"/g, '\\"') + '"';
    var cmdline = 'start "AE-AI-Agent Login" ' + quoted + ' auth login --claudeai';
    log('spawn fallback:', cmdline);
    var child = cp.spawn(cmdline, [], {
      shell: true,
      stdio: 'ignore',
      detached: true,
      windowsHide: false
    });
    child.unref();
    return child;
  }

  var instance = global.AEAgentAuthFactory.makeAuth({
    label: 'claude',
    getBin: getClaudePath,
    detect: detectAuth,
    credsFile: Config.CREDS_FILE,
    credsFilenameHint: 'credentials',
    loginSpawn: spawnLoginSilent,
    consoleFallbackSpawn: spawnLoginConsoleFallback,
    logoutArgs: ['auth', 'logout'],
    l10nKeys: {
      timeout: 'auth.login_timeout_error',
      fallbackSpawnFailed: 'errors.fallback_spawn_failed',
      failedToLaunch: 'errors.failed_to_launch_claude'
    },
    loginTimeoutMs: 180 * 1000,
    statusTimeoutMs: STATUS_TIMEOUT_MS
  });

  global.AEAgentAuth = {
    detectAuth: instance.detectAuth,
    triggerLogin: instance.triggerLogin,
    logout: instance.logout
  };
})(window);
