// Гарантирует наличие claude-бинаря: probe → download если нужно → возвращает {path, version}.
(function (global) {
  'use strict';

  var fs = cep_node.require('fs');
  var cp = cep_node.require('child_process');
  var Config = global.AEAgentConfig;

  var resolvedPath = null;
  var resolvedVersion = null;

  function log() {
    if (!Config.DEBUG) return;
    var args = ['[bootstrap]'].concat(Array.prototype.slice.call(arguments));
    console.log.apply(console, args);
  }

  // semver-lite сравнение: только мажор.минор.патч.
  function compareVersions(a, b) {
    var pa = a.split('.').map(function (x) { return parseInt(x, 10) || 0; });
    var pb = b.split('.').map(function (x) { return parseInt(x, 10) || 0; });
    for (var i = 0; i < 3; i++) {
      var d = (pa[i] || 0) - (pb[i] || 0);
      if (d !== 0) return d < 0 ? -1 : 1;
    }
    return 0;
  }

  // Async (execFile, not execFileSync): a hung binary must not freeze the CEF UI thread.
  function tryGetVersion(binPath) {
    return new Promise(function (resolve) {
      cp.execFile(binPath, ['--version'], {
        encoding: 'utf8',
        timeout: 5000,
        windowsHide: true
      }, function (err, out) {
        if (err) {
          log('execFile failed for', binPath, err.message);
          resolve(null);
          return;
        }
        var m = out.match(/(\d+\.\d+\.\d+)/);
        resolve(m ? m[1] : null);
      });
    });
  }

  function resolveWhereClaude() {
    return new Promise(function (resolve) {
      cp.exec('where claude', {
        encoding: 'utf8',
        timeout: 5000,
        windowsHide: true
      }, function (err, out) {
        if (err) { resolve(null); return; }
        var lines = out.split(/\r?\n/).map(function (s) { return s.trim(); }).filter(Boolean);
        resolve(lines[0] || null);
      });
    });
  }

  // Walks PROBE_PATHS sequentially (first valid hit wins); resolves {path, version} or null.
  function probe() {
    function tryAt(i) {
      if (i >= Config.PROBE_PATHS.length) return Promise.resolve(null);
      var raw = Config.PROBE_PATHS[i];
      var resolveP = (raw === null) ? resolveWhereClaude() : Promise.resolve(raw);
      return resolveP.then(function (p) {
        if (!p) return tryAt(i + 1);
        if (!fs.existsSync(p)) { log('skip (not exists):', p); return tryAt(i + 1); }
        return tryGetVersion(p).then(function (ver) {
          if (!ver) { log('skip (no version):', p); return tryAt(i + 1); }
          if (compareVersions(ver, Config.MIN_CLAUDE_VERSION) < 0) {
            log('skip (too old):', p, ver, '< MIN', Config.MIN_CLAUDE_VERSION);
            return tryAt(i + 1);
          }
          log('found:', p, 'version:', ver);
          return { path: p, version: ver };
        });
      });
    }
    return tryAt(0);
  }

  // install.ps1 кладёт бинарь в %USERPROFILE%\.local\bin\; вызывающий делает re-probe чтобы его подобрать.
  // CLAUDE_INSTALL_DIR передаём best-effort — install.ps1 может его игнорировать.
  function downloadClaude(progressCb) {
    return new Promise(function (resolve, reject) {
      try {
        fs.mkdirSync(Config.BIN_DIR, { recursive: true });
      } catch (e) { /* ignore */ }

      var psCmd =
        "$env:CLAUDE_INSTALL_DIR='" + Config.BIN_DIR.replace(/'/g, "''") + "'; " +
        "Invoke-RestMethod " + Config.CLAUDE_INSTALL_PS1_URL + " | Invoke-Expression";

      // Absolute path: immune to PATH tampering / stripped PATH in the AE host process.
      var psExe = (process.env.SystemRoot || 'C:\\Windows') +
        '\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';

      var ps = cp.spawn(psExe, [
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy', 'Bypass',
        '-Command', psCmd
      ], { windowsHide: true });

      var stderrBuf = '';
      ps.stdout.on('data', function (chunk) {
        var text = chunk.toString();
        if (progressCb) progressCb({ kind: 'log', text: text });
      });
      ps.stderr.on('data', function (chunk) {
        // keep only the tail so a chatty installer can't bloat memory
        stderrBuf = (stderrBuf + chunk.toString()).slice(-4000);
      });
      // stream errors must hit the failure path, otherwise the promise hangs forever
      ps.stdout.on('error', function (err) { reject(err); });
      ps.stderr.on('error', function (err) { reject(err); });
      ps.on('error', function (err) { reject(err); });
      ps.on('exit', function (code) {
        if (code === 0) resolve();
        else reject(new Error('install.ps1 exited with code ' + code +
                              (stderrBuf ? '\n' + stderrBuf : '')));
      });
    });
  }

  function ensureClaudeBinary(progressCb) {
    if (resolvedPath) {
      return Promise.resolve({ path: resolvedPath, version: resolvedVersion });
    }
    if (progressCb) progressCb({ kind: 'state', state: 'PROBING' });
    return probe().then(function (hit) {
      if (hit) {
        resolvedPath = hit.path;
        resolvedVersion = hit.version;
        if (progressCb) progressCb({ kind: 'state', state: 'READY' });
        return hit;
      }
      if (progressCb) progressCb({ kind: 'state', state: 'DOWNLOADING' });
      log('no binary found, downloading');
      return downloadClaude(progressCb).then(function () {
        return probe();
      }).then(function (afterInstall) {
        if (!afterInstall) {
          if (progressCb) progressCb({ kind: 'state', state: 'FAILED' });
          throw new Error('Bootstrap failed: claude binary not found after install');
        }
        resolvedPath = afterInstall.path;
        resolvedVersion = afterInstall.version;
        if (progressCb) progressCb({ kind: 'state', state: 'READY' });
        return afterInstall;
      });
    });
  }

  function getResolvedClaudePath() {
    if (!resolvedPath) throw new Error('ensureClaudeBinary() not called yet');
    return resolvedPath;
  }

  function getResolvedClaudeVersion() {
    return resolvedVersion;
  }

  global.AEAgentBootstrap = {
    ensureClaudeBinary: ensureClaudeBinary,
    getResolvedClaudePath: getResolvedClaudePath,
    getResolvedClaudeVersion: getResolvedClaudeVersion,
    // exposed for diagnostics (async, resolves {path, version} or null):
    _probe: probe
  };
})(window);
