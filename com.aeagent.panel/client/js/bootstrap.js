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

  function tryGetVersion(binPath) {
    try {
      var out = cp.execFileSync(binPath, ['--version'], {
        encoding: 'utf8',
        timeout: 5000,
        windowsHide: true
      });
      var m = out.match(/(\d+\.\d+\.\d+)/);
      return m ? m[1] : null;
    } catch (e) {
      log('execFileSync failed for', binPath, e.message);
      return null;
    }
  }

  function resolveWhereClaude() {
    try {
      var out = cp.execSync('where claude', {
        encoding: 'utf8',
        timeout: 5000,
        windowsHide: true
      });
      var lines = out.split(/\r?\n/).map(function (s) { return s.trim(); }).filter(Boolean);
      return lines[0] || null;
    } catch (e) {
      return null;
    }
  }

  function probe() {
    for (var i = 0; i < Config.PROBE_PATHS.length; i++) {
      var p = Config.PROBE_PATHS[i];
      if (p === null) p = resolveWhereClaude();
      if (!p) continue;
      if (!fs.existsSync(p)) { log('skip (not exists):', p); continue; }
      var ver = tryGetVersion(p);
      if (!ver) { log('skip (no version):', p); continue; }
      if (compareVersions(ver, Config.MIN_CLAUDE_VERSION) < 0) {
        log('skip (too old):', p, ver, '< MIN', Config.MIN_CLAUDE_VERSION);
        continue;
      }
      log('found:', p, 'version:', ver);
      return { path: p, version: ver };
    }
    return null;
  }

  // Скачивание через subprocess install.ps1.
  // Strategy v1: запускаем `irm <url> | iex`, install.ps1 кладёт бинарь в %USERPROFILE%\.local\bin\.
  // После запуска делаем re-probe — он подберёт новый бинарь по PROBE_PATHS[2].
  // Опциональный CLAUDE_INSTALL_DIR может работать или нет — пробуем как best-effort.
  function downloadClaude(progressCb) {
    return new Promise(function (resolve, reject) {
      try {
        fs.mkdirSync(Config.BIN_DIR, { recursive: true });
      } catch (e) { /* ignore */ }

      var psCmd =
        "$env:CLAUDE_INSTALL_DIR='" + Config.BIN_DIR.replace(/'/g, "''") + "'; " +
        "Invoke-RestMethod " + Config.CLAUDE_INSTALL_PS1_URL + " | Invoke-Expression";

      var ps = cp.spawn('powershell', [
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy', 'Bypass',
        '-Command', psCmd
      ], { windowsHide: true });

      var stderrBuf = '';
      var lastLine = '';
      ps.stdout.on('data', function (chunk) {
        var text = chunk.toString();
        lastLine = text.split(/\r?\n/).filter(Boolean).pop() || lastLine;
        if (progressCb) progressCb({ kind: 'log', text: text });
      });
      ps.stderr.on('data', function (chunk) {
        stderrBuf += chunk.toString();
      });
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
    var hit = probe();
    if (hit) {
      resolvedPath = hit.path;
      resolvedVersion = hit.version;
      if (progressCb) progressCb({ kind: 'state', state: 'READY' });
      return Promise.resolve(hit);
    }
    if (progressCb) progressCb({ kind: 'state', state: 'DOWNLOADING' });
    log('no binary found, downloading');
    return downloadClaude(progressCb).then(function () {
      var afterInstall = probe();
      if (!afterInstall) {
        if (progressCb) progressCb({ kind: 'state', state: 'FAILED' });
        throw new Error('Bootstrap failed: claude binary not found after install');
      }
      resolvedPath = afterInstall.path;
      resolvedVersion = afterInstall.version;
      if (progressCb) progressCb({ kind: 'state', state: 'READY' });
      return afterInstall;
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
    // exposed for diagnostics:
    _probe: probe
  };
})(window);
