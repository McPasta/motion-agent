// Авторизация через Claude Code CLI (auth status / login --claudeai / logout).
(function (global) {
  'use strict';

  var fs = cep_node.require('fs');
  var path = cep_node.require('path');
  var cp = cep_node.require('child_process');
  var Config = global.AEAgentConfig;
  var Bootstrap = global.AEAgentBootstrap;
  var L10n = global.AEAgentL10n;

  var LOGIN_TIMEOUT_MS = 180 * 1000;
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

  // Возвращает Promise: резолвится при появлении валидной авторизации, отклоняется по таймауту/ошибке.
  function triggerLogin(onProgress) {
    return new Promise(function (resolve, reject) {
      var settled = false;
      function settle(fn) { if (settled) return; settled = true; cleanup(); fn(); }

      var initialMtime = 0;
      try {
        if (fs.existsSync(Config.CREDS_FILE)) {
          initialMtime = fs.statSync(Config.CREDS_FILE).mtimeMs;
        }
      } catch (e) { /* ignore */ }

      var claudeDir = path.dirname(Config.CREDS_FILE);
      try {
        if (!fs.existsSync(claudeDir)) fs.mkdirSync(claudeDir, { recursive: true });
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
          try { newMtime = fs.statSync(Config.CREDS_FILE).mtimeMs; } catch (e) {}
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
        watcher = fs.watch(claudeDir, { persistent: false }, function (eventType, filename) {
          if (filename && filename.indexOf('credentials') !== -1) {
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
          reject(new Error(L10n.t('auth.login_timeout_error', { timeout_seconds: LOGIN_TIMEOUT_MS / 1000 })));
        });
      }, LOGIN_TIMEOUT_MS);

      var earlyExit = false;
      try {
        var child = spawnLoginSilent(function (line) {
          if (onProgress) onProgress({ kind: 'cli', stream: line.stream, text: line.text });
        });
        if (onProgress) onProgress({ kind: 'spawned', pid: child.pid, mode: 'silent' });

        // Выход за <3с => silent не сработал, фолбэк на видимое окно.
        earlyExitTimer = setTimeout(function () { earlyExitTimer = null; }, 3000);
        function startConsoleFallback() {
          try {
            var fb = spawnLoginConsoleFallback();
            if (onProgress) onProgress({ kind: 'spawned', pid: fb.pid, mode: 'console-fallback' });
          } catch (e2) {
            settle(function () { reject(new Error(L10n.t('errors.fallback_spawn_failed') + e2.message)); });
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
            var fb = spawnLoginConsoleFallback();
            if (onProgress) onProgress({ kind: 'spawned', pid: fb.pid, mode: 'console-fallback' });
          } catch (e2) {
            settle(function () { reject(new Error(L10n.t('errors.failed_to_launch_claude') + e2.message)); });
          }
        });
      } catch (e) {
        settle(function () { reject(new Error(L10n.t('errors.failed_to_launch_claude') + e.message)); });
      }
    });
  }

  // Предпочитаем `claude auth logout` (чистит токены корректно); фолбэк — rename credentials.json.
  function logout() {
    var claudePath;
    try { claudePath = getClaudePath(); } catch (e) {}
    if (claudePath) {
      try {
        cp.execFileSync(claudePath, ['auth', 'logout'], {
          encoding: 'utf8',
          timeout: STATUS_TIMEOUT_MS,
          windowsHide: true
        });
        log('claude auth logout OK');
        return { ok: true, method: 'cli' };
      } catch (e) {
        log('claude auth logout failed, fallback to file rename:', e.message);
      }
    }
    if (fs.existsSync(Config.CREDS_FILE)) {
      var backup = Config.CREDS_FILE + '.bak.' + Date.now();
      try {
        fs.renameSync(Config.CREDS_FILE, backup);
        return { ok: true, method: 'file', backup: backup };
      } catch (e) {
        return { ok: false, error: e.message };
      }
    }
    return { ok: true, method: 'noop' };
  }

  global.AEAgentAuth = {
    detectAuth: detectAuth,
    triggerLogin: triggerLogin,
    logout: logout
  };
})(window);
