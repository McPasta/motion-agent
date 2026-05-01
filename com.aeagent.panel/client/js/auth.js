// Авторизация через Claude Code CLI:
//   - detectAuth() запускает `claude auth status --json` и читает результат
//   - triggerLogin() стартует `claude auth login --claudeai` в отдельной консоли
//     (CLI сам открывает браузер) и поллит auth status до 180с
//   - logout() запускает `claude auth logout` (надёжнее чем переименование файла)
(function (global) {
  'use strict';

  var fs = cep_node.require('fs');
  var path = cep_node.require('path');
  var cp = cep_node.require('child_process');
  var Config = global.AEAgentConfig;
  var Bootstrap = global.AEAgentBootstrap;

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

  // Синхронный вызов `claude auth status --json`. Возвращает распарсенный объект или null.
  function getStatus() {
    var claudePath;
    try { claudePath = getClaudePath(); } catch (e) { return null; }
    try {
      var out = cp.execFileSync(claudePath, ['auth', 'status', '--json'], {
        encoding: 'utf8',
        timeout: STATUS_TIMEOUT_MS,
        windowsHide: true
      });
      return JSON.parse(out);
    } catch (e) {
      log('auth status failed:', e.message);
      return null;
    }
  }

  // Возвращает { state: 'LOGGED_IN' | 'LOGGED_OUT', email?, subscriptionType?, orgId?, orgName? }.
  function detectAuth() {
    var s = getStatus();
    if (!s || !s.loggedIn) return { state: 'LOGGED_OUT' };
    return {
      state: 'LOGGED_IN',
      email: s.email || null,
      subscriptionType: s.subscriptionType || null,
      orgId: s.orgId || null,
      orgName: s.orgName || null,
      authMethod: s.authMethod || null
    };
  }

  // Спавн `claude auth login --claudeai` без видимого окна.
  // Ключ: stdio: 'pipe' + windowsHide: true + БЕЗ detached.
  // Без detached child остаётся привязан к панели и наследует "input boost" —
  // Windows позволяет ему поднять окно браузера на передний план без анти-focus-steal.
  // С 'pipe' у CLI есть куда писать stdout, но физической консоли не появляется.
  function spawnLoginSilent(onLine) {
    var claudePath = getClaudePath();
    log('spawn silent:', claudePath, 'auth login --claudeai');
    var child = cp.spawn(claudePath, ['auth', 'login', '--claudeai'], {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true
      // detached: НЕТ — иначе child вылетает из foreground-цепочки.
    });

    // CLI сам откроет браузер. Мы только пишем stdout/stderr в лог для диагностики.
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
      windowsHide: true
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

      function recheck() {
        var info = detectAuth();
        if (info.state !== 'LOGGED_IN') return;
        // Защита от ложного срабатывания: убедимся что файл свежее (или появился вновь).
        var newMtime = 0;
        try { newMtime = fs.statSync(Config.CREDS_FILE).mtimeMs; } catch (e) {}
        if (newMtime === 0 && initialMtime === 0) {
          // Файла не было и нет — но статус говорит LOGGED_IN? Доверяем CLI.
          settle(function () { resolve(info); });
          return;
        }
        if (newMtime > initialMtime) {
          settle(function () { resolve(info); });
        }
      }

      function cleanup() {
        if (watcher) { try { watcher.close(); } catch (e) {} watcher = null; }
        if (pollInterval) { clearInterval(pollInterval); pollInterval = null; }
        if (timeoutId) { clearTimeout(timeoutId); timeoutId = null; }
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

      // Подстраховочный поллер каждые 2с (вызывает claude auth status — дороговато для 1с).
      pollInterval = setInterval(recheck, 2000);

      timeoutId = setTimeout(function () {
        settle(function () {
          reject(new Error('Таймаут логина (' + (LOGIN_TIMEOUT_MS / 1000) + 'с). ' +
                           'Если консольное окно не появилось или браузер не открылся — ' +
                           'попробуйте ещё раз.'));
        });
      }, LOGIN_TIMEOUT_MS);

      var earlyExit = false;
      try {
        var child = spawnLoginSilent(function (line) {
          if (onProgress) onProgress({ kind: 'cli', stream: line.stream, text: line.text });
        });
        if (onProgress) onProgress({ kind: 'spawned', pid: child.pid, mode: 'silent' });

        // Если CLI выходит за <3с с ненулевым кодом — silent-спавн не работает,
        // делаем фолбэк на видимое окно.
        var earlyExitTimer = setTimeout(function () { earlyExitTimer = null; }, 3000);
        child.on('exit', function (code) {
          if (settled) return;
          if (earlyExitTimer && code !== 0) {
            log('silent spawn early-exit code=' + code + ', falling back to console');
            try {
              var fb = spawnLoginConsoleFallback();
              if (onProgress) onProgress({ kind: 'spawned', pid: fb.pid, mode: 'console-fallback' });
            } catch (e2) {
              settle(function () { reject(new Error('Фолбэк-спавн упал: ' + e2.message)); });
            }
          }
          // Если успех — credentials появятся, watcher/recheck подхватит.
        });
        child.on('error', function (err) {
          if (settled) return;
          // Спавн не запустился вообще — пробуем фолбэк
          log('silent spawn error:', err.message, '— falling back to console');
          try {
            var fb = spawnLoginConsoleFallback();
            if (onProgress) onProgress({ kind: 'spawned', pid: fb.pid, mode: 'console-fallback' });
          } catch (e2) {
            settle(function () { reject(new Error('Не удалось запустить claude: ' + e2.message)); });
          }
        });
      } catch (e) {
        settle(function () { reject(new Error('Не удалось запустить claude: ' + e.message)); });
      }
    });
  }

  // Логаут: предпочитаем `claude auth logout` (CLI чистит токены корректно).
  // Фолбэк — переименование credentials.json.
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
