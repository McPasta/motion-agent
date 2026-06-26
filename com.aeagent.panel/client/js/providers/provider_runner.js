// Provider-agnostic turn runner. Renders the system prompt, asks the active
// provider for a spawn descriptor + parser, spawns the process, and dispatches
// normalized parser events to the caller's callbacks. One turn at a time.
(function (global) {
  'use strict';

  var cp = cep_node.require('child_process');
  var fs = cep_node.require('fs');
  var Config = global.AEAgentConfig;

  var currentChild = null;

  function log() {
    if (!Config.DEBUG) return;
    var args = ['[runner]'].concat(Array.prototype.slice.call(arguments));
    console.log.apply(console, args);
  }

  function isBusy() { return !!currentChild; }

  // opts:      { userText, attachments?, mcpConfigPath?, model?, effort?, sessionId?, hasMentions?, promptLang? }
  // callbacks: { onText, onToolUse, onToolResult, onAssistantDone, onResult, onError, onExit, onSessionId }
  //
  // attachments — array of {kind, name, type, file}. When present the provider
  // switches to a stdin-piped multimodal message instead of `-p text`.
  function runTurn(opts, callbacks) {
    if (currentChild) {
      throw new Error('cli busy: previous turn not finished');
    }
    var cb = callbacks || {};
    var userText      = (typeof opts === 'string') ? opts : opts.userText;
    var mcpConfigPath = (typeof opts === 'object' && opts) ? opts.mcpConfigPath : null;
    var model         = (typeof opts === 'object' && opts) ? opts.model         : null;
    var effort        = (typeof opts === 'object' && opts) ? opts.effort        : null;
    var sessionId     = (typeof opts === 'object' && opts) ? opts.sessionId     : null;
    var hasMentions   = (typeof opts === 'object' && opts) ? !!opts.hasMentions  : false;
    var promptLangOpt = (typeof opts === 'object' && opts) ? opts.promptLang     : null;
    var attachments   = (typeof opts === 'object' && opts && opts.attachments) ? opts.attachments : [];

    var systemPrompt = global.AEAgentPrompt.renderSystemPrompt({ hasMentions: hasMentions, promptLang: promptLangOpt });

    var prov = global.AEAgentProviders.active();
    var descriptor = prov.buildTurn({
      systemPrompt:  systemPrompt,
      userText:      userText,
      attachments:   attachments,
      mcpConfigPath: mcpConfigPath,
      model:         model,
      effort:        effort,
      sessionId:     sessionId
    });
    var parser = prov.makeParser();

    // cwd may not exist yet (first launch) — the provider pins it to a stable dir.
    try { fs.mkdirSync(descriptor.cwd, { recursive: true }); } catch (e) {}

    log('spawn', descriptor.bin, descriptor.logArgs.join(' '));

    // stdin = 'pipe' only to feed a piped (multimodal) message, else 'ignore'.
    var child = cp.spawn(descriptor.bin, descriptor.args, {
      shell: false,
      windowsHide: true,
      cwd: descriptor.cwd,
      env: descriptor.env || undefined,
      stdio: [descriptor.stdin ? 'pipe' : 'ignore', 'pipe', 'pipe']
    });
    currentChild = child;

    if (descriptor.stdin) {
      descriptor.stdin.buildMessage().then(function (line) {
        // Turn was aborted while the message was building — don't write to a dead pipe.
        if (currentChild !== child) return;
        try {
          child.stdin.write(line);
          child.stdin.end();
        } catch (e) {
          log('stdin write failed:', e.message);
          if (cb.onError) cb.onError(e);
        }
      }).catch(function (e) {
        log('buildMessage failed:', e && e.message);
        if (cb.onError) cb.onError(e);
        try { child.kill(); } catch (eK) {}
      });
    }

    var buf = '';
    var stderrBuf = '';

    child.stdout.on('data', function (chunk) {
      // Ignore late events from a killed child draining its pipe — abort() sets
      // this flag so a stopped turn can't fire callbacks into the new turn.
      if (child._aeDead) return;
      buf += chunk.toString('utf8');
      var nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        if (child._aeDead) break;
        var line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        var evs = parser.push(line);
        for (var i = 0; i < evs.length; i++) dispatch(evs[i], cb);
      }
    });

    child.stderr.on('data', function (chunk) {
      var t = chunk.toString('utf8');
      // Cap the buffer: only the last 500 chars are used in the exit handler.
      stderrBuf = (stderrBuf + t).slice(-4000);
      log('stderr:', t.replace(/\n$/, ''));
    });

    child.on('error', function (err) {
      // Only clear the ref if this child is still the active one — a stale
      // child (Stop-then-Send) must not wipe the reference to the new turn.
      if (currentChild === child) currentChild = null;
      log('spawn error:', err.message);
      if (cb.onError) cb.onError(err);
    });

    child.on('exit', function (code) {
      if (currentChild === child) currentChild = null;
      log('exit code=' + code);
      if (code !== 0 && cb.onError) {
        cb.onError(new Error(descriptor.procName + ' exited with code ' + code +
                             (stderrBuf ? '\n' + stderrBuf.slice(-500) : '')));
      }
      if (cb.onExit) cb.onExit(code);
    });

    return child;
  }

  // Normalized event -> existing callback, preserving the exact payload shapes
  // the old cli.js handleEvent produced.
  function dispatch(ev, cb) {
    switch (ev.type) {
      case 'session':
        if (cb.onSessionId) cb.onSessionId(ev.sessionId);
        break;
      case 'text':
        if (cb.onText) cb.onText(ev.text);
        break;
      case 'tool_use':
        if (cb.onToolUse) cb.onToolUse({ id: ev.id, name: ev.name, input: ev.input });
        break;
      case 'tool_result':
        if (cb.onToolResult) cb.onToolResult({
          tool_use_id: ev.tool_use_id,
          is_error: ev.is_error,
          content: ev.content
        });
        break;
      case 'assistant_done':
        if (cb.onAssistantDone) cb.onAssistantDone(ev.raw);
        break;
      case 'result':
        if (cb.onResult) cb.onResult(ev.raw);
        break;
      case 'error':
        if (cb.onError) cb.onError(new Error(ev.message));
        break;
    }
  }

  function abort() {
    if (!currentChild) return;
    // Mark dead before killing so the draining pipe's late stdout 'data' events
    // are ignored (see the guard in the stdout handler).
    currentChild._aeDead = true;
    try { currentChild.kill(); } catch (e) {}
    currentChild = null;
  }

  global.AEAgentRunner = {
    runTurn: runTurn,
    isBusy:  isBusy,
    abort:   abort
  };
})(window);
