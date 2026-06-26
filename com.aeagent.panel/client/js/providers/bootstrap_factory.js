// Generic binary-bootstrap engine: probe → download (install.ps1) if needed → {path, version}.
// Parameterized so any provider (claude / codex / ...) can reuse the delicate probe+install logic.
(function (global) {
  'use strict';

  var fs = cep_node.require('fs');
  var cp = cep_node.require('child_process');

  // opts:
  //   label            — log prefix + "<label> binary not found after install" string (e.g. 'claude')
  //   probePaths       — array; entry === null means resolve via `where <whereName>` at runtime
  //   whereName        — binary name for `where` (e.g. 'claude')
  //   minVersion       — minimum acceptable version (semver-lite "M.m.p")
  //   binDir           — dir to mkdir before install
  //   installPs1Url    — install.ps1 URL
  //   installDirEnvVar — env var the installer reads for its target dir (e.g. 'CLAUDE_INSTALL_DIR')
  //   notCalledError   — (optional) exact message for getResolvedPath() when unresolved;
  //                       defaults to "ensure<Label>Binary() not called yet"
  function makeBootstrap(opts) {
    var label = opts.label;
    var probePaths = opts.probePaths;
    var whereName = opts.whereName;
    var minVersion = opts.minVersion;
    var binDir = opts.binDir;
    var installPs1Url = opts.installPs1Url;
    var installDirEnvVar = opts.installDirEnvVar;
    var notCalledError = opts.notCalledError ||
      ('ensure' + label.charAt(0).toUpperCase() + label.slice(1) + 'Binary() not called yet');

    var resolvedPath = null;
    var resolvedVersion = null;

    function log() {
      if (!global.AEAgentConfig.DEBUG) return;
      var args = ['[bootstrap:' + label + ']'].concat(Array.prototype.slice.call(arguments));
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

    function resolveWhere() {
      return new Promise(function (resolve) {
        cp.exec('where ' + whereName, {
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

    // Walks probePaths sequentially (first valid hit wins); resolves {path, version} or null.
    function probe() {
      function tryAt(i) {
        if (i >= probePaths.length) return Promise.resolve(null);
        var raw = probePaths[i];
        var resolveP = (raw === null) ? resolveWhere() : Promise.resolve(raw);
        return resolveP.then(function (p) {
          if (!p) return tryAt(i + 1);
          if (!fs.existsSync(p)) { log('skip (not exists):', p); return tryAt(i + 1); }
          return tryGetVersion(p).then(function (ver) {
            if (!ver) { log('skip (no version):', p); return tryAt(i + 1); }
            if (compareVersions(ver, minVersion) < 0) {
              log('skip (too old):', p, ver, '< MIN', minVersion);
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
    // installDirEnvVar передаём best-effort — install.ps1 может его игнорировать.
    function download(progressCb) {
      return new Promise(function (resolve, reject) {
        try {
          fs.mkdirSync(binDir, { recursive: true });
        } catch (e) { /* ignore */ }

        var psCmd =
          "$env:" + installDirEnvVar + "='" + binDir.replace(/'/g, "''") + "'; " +
          "Invoke-RestMethod " + installPs1Url + " | Invoke-Expression";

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

    function ensure(progressCb) {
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
        return download(progressCb).then(function () {
          return probe();
        }).then(function (afterInstall) {
          if (!afterInstall) {
            if (progressCb) progressCb({ kind: 'state', state: 'FAILED' });
            throw new Error('Bootstrap failed: ' + label + ' binary not found after install');
          }
          resolvedPath = afterInstall.path;
          resolvedVersion = afterInstall.version;
          if (progressCb) progressCb({ kind: 'state', state: 'READY' });
          return afterInstall;
        });
      });
    }

    function getResolvedPath() {
      if (!resolvedPath) throw new Error(notCalledError);
      return resolvedPath;
    }

    function getResolvedVersion() {
      return resolvedVersion;
    }

    return {
      ensure: ensure,
      getResolvedPath: getResolvedPath,
      getResolvedVersion: getResolvedVersion,
      // exposed for diagnostics (async, resolves {path, version} or null):
      _probe: probe
    };
  }

  global.AEAgentBootstrapFactory = {
    makeBootstrap: makeBootstrap
  };
})(window);
