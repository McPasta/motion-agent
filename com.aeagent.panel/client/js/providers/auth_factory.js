// Generic CLI-auth engine: detect → login-watch (silent spawn + console fallback) → logout.
// The delicate login-watch machinery (fs.watch + poller + early-exit + mtime guard + timeout)
// lives here so any provider can reuse it. Provider-specific bits are injected via opts.
(function (global) {
  'use strict';

  var fs = cep_node.require('fs');
  var path = cep_node.require('path');
  var cp = cep_node.require('child_process');

  // opts:
  //   label               — log prefix (e.g. 'claude' / 'codex')
  //   getBin()            — returns binary path; throws if not bootstrapped
  //   detect()            — Promise<{state:'LOGGED_IN'|'LOGGED_OUT', ...}>; provider-supplied
  //   credsFile           — full path to credentials file (mtime + dir watch + logout fallback)
  //   credsFilenameHint   — substring matched against changed filenames (e.g. 'credentials')
  //   loginSpawn(onLine)  — returns silent-login child; factory wires stdout/stderr + fallbacks
  //   consoleFallbackSpawn() — returns visible-console fallback child (detached+unref)
  //   logoutArgs          — argv for CLI logout (e.g. ['auth','logout'])
  //   l10nKeys            — { timeout, fallbackSpawnFailed, failedToLaunch } l10n keys
  //   loginTimeoutMs      — default 180000
  //   statusTimeoutMs     — default 5000 (used for logout execFileSync timeout)
  function makeAuth(opts) {
    var label = opts.label;
    var getBin = opts.getBin;
    var detect = opts.detect;
    var credsFile = opts.credsFile;
    var credsFilenameHint = opts.credsFilenameHint;
    var loginSpawn = opts.loginSpawn;
    var consoleFallbackSpawn = opts.consoleFallbackSpawn;
    var logoutArgs = opts.logoutArgs;
    var l10nKeys = opts.l10nKeys;
    var LOGIN_TIMEOUT_MS = opts.loginTimeoutMs || 180000;
    var STATUS_TIMEOUT_MS = opts.statusTimeoutMs || 5000;

    var L10n = global.AEAgentL10n;

    function log() {
      if (!global.AEAgentConfig.DEBUG) return;
      var args = ['[auth:' + label + ']'].concat(Array.prototype.slice.call(arguments));
      console.log.apply(console, args);
    }

    var detectAuth = detect;

    // Возвращает Promise: резолвится при появлении валидной авторизации, отклоняется по таймауту/ошибке.
    function triggerLogin(onProgress) {
      return new Promise(function (resolve, reject) {
        var settled = false;
        function settle(fn) { if (settled) return; settled = true; cleanup(); fn(); }

        var initialMtime = 0;
        try {
          if (fs.existsSync(credsFile)) {
            initialMtime = fs.statSync(credsFile).mtimeMs;
          }
        } catch (e) { /* ignore */ }

        var credsDir = path.dirname(credsFile);
        try {
          if (!fs.existsSync(credsDir)) fs.mkdirSync(credsDir, { recursive: true });
        } catch (e) { /* ignore */ }

        var watcher = null;
        var pollInterval = null;
        var timeoutId = null;
        var earlyExitTimer = null;
        var recheckInFlight = false; // in-flight guard: skip tick if previous hasn't resolved

        function recheck() {
          if (settled || recheckInFlight) return;
          recheckInFlight = true;
          detectAuth().then(function (info) {
            recheckInFlight = false;
            if (settled) return;
            if (info.state !== 'LOGGED_IN') return;
            // Guard against false positives: require the credentials file to be fresh.
            var newMtime = 0;
            try { newMtime = fs.statSync(credsFile).mtimeMs; } catch (e) {}
            if (newMtime === 0 && initialMtime === 0) {
              // No file but CLI says LOGGED_IN — trust the CLI.
              settle(function () { resolve(info); });
              return;
            }
            if (newMtime > initialMtime) {
              settle(function () { resolve(info); });
            }
          }).catch(function (err) {
            recheckInFlight = false;
            log('recheck detectAuth error:', err && err.message || err);
          });
        }

        function cleanup() {
          if (watcher) { try { watcher.close(); } catch (e) {} watcher = null; }
          if (pollInterval) { clearInterval(pollInterval); pollInterval = null; }
          if (timeoutId) { clearTimeout(timeoutId); timeoutId = null; }
          if (earlyExitTimer) { clearTimeout(earlyExitTimer); earlyExitTimer = null; }
        }

        try {
          watcher = fs.watch(credsDir, { persistent: false }, function (eventType, filename) {
            if (filename && filename.indexOf(credsFilenameHint) !== -1) {
              log('watch event:', eventType, filename);
              // Файл может писаться частями — даём 300мс на финализацию.
              setTimeout(recheck, 300);
            }
          });
        } catch (e) {
          log('fs.watch failed:', e.message);
        }

        // Поллер-подстраховка; 2с, а не 1с — auth status дороговат для частого вызова.
        pollInterval = setInterval(recheck, 2000);

        timeoutId = setTimeout(function () {
          settle(function () {
            reject(new Error(L10n.t(l10nKeys.timeout, { timeout_seconds: LOGIN_TIMEOUT_MS / 1000 })));
          });
        }, LOGIN_TIMEOUT_MS);

        var earlyExit = false;
        try {
          var child = loginSpawn(function (line) {
            if (onProgress) onProgress({ kind: 'cli', stream: line.stream, text: line.text });
          });
          if (onProgress) onProgress({ kind: 'spawned', pid: child.pid, mode: 'silent' });

          // Выход за <3с => silent не сработал, фолбэк на видимое окно.
          earlyExitTimer = setTimeout(function () { earlyExitTimer = null; }, 3000);
          function startConsoleFallback() {
            try {
              var fb = consoleFallbackSpawn();
              if (onProgress) onProgress({ kind: 'spawned', pid: fb.pid, mode: 'console-fallback' });
            } catch (e2) {
              settle(function () { reject(new Error(L10n.t(l10nKeys.fallbackSpawnFailed) + e2.message)); });
            }
          }
          child.on('exit', function (code) {
            if (settled) return;
            if (!earlyExitTimer) return;   // вышел после 3с — дальше решает watcher/таймаут
            if (code !== 0) {
              // Явный сбой silent-входа — сразу видимое окно (как было раньше).
              log('silent spawn early-exit code=' + code + ', falling back to console');
              startConsoleFallback();
              return;
            }
            // code===0, но учётные данные могли не записаться: ждём недолго их
            // появления; если не появились — фолбэк, а не вечное ожидание до таймаута.
            log('silent spawn early-exit code=0, waiting briefly for credentials');
            setTimeout(function () {
              if (settled) return;   // успех: watcher/recheck уже подхватил creds
              log('no credentials after code=0 early-exit, falling back to console');
              startConsoleFallback();
            }, 1500);
          });
          child.on('error', function (err) {
            if (settled) return;
            log('silent spawn error:', err.message, '— falling back to console');
            try {
              var fb = consoleFallbackSpawn();
              if (onProgress) onProgress({ kind: 'spawned', pid: fb.pid, mode: 'console-fallback' });
            } catch (e2) {
              settle(function () { reject(new Error(L10n.t(l10nKeys.failedToLaunch) + e2.message)); });
            }
          });
        } catch (e) {
          settle(function () { reject(new Error(L10n.t(l10nKeys.failedToLaunch) + e.message)); });
        }
      });
    }

    // Предпочитаем CLI logout (чистит токены корректно); фолбэк — rename credentials file.
    function logout() {
      var bin;
      try { bin = getBin(); } catch (e) {}
      if (bin) {
        try {
          cp.execFileSync(bin, logoutArgs, {
            encoding: 'utf8',
            timeout: STATUS_TIMEOUT_MS,
            windowsHide: true
          });
          log('cli logout OK');
          return { ok: true, method: 'cli' };
        } catch (e) {
          log('cli logout failed, fallback to file rename:', e.message);
        }
      }
      if (fs.existsSync(credsFile)) {
        var backup = credsFile + '.bak.' + Date.now();
        try {
          fs.renameSync(credsFile, backup);
          return { ok: true, method: 'file', backup: backup };
        } catch (e) {
          return { ok: false, error: e.message };
        }
      }
      return { ok: true, method: 'noop' };
    }

    return {
      detectAuth: detectAuth,
      triggerLogin: triggerLogin,
      logout: logout
    };
  }

  global.AEAgentAuthFactory = {
    makeAuth: makeAuth
  };
})(window);
