// MCP-сервер плагина: HTTP на 127.0.0.1. Claude CLI коннектится НЕ напрямую —
// у HTTP-транспорта в Claude Code хардкод-таймаут 60с на tool-call (issue #20335).
// Вместо этого CLI спаунит mcp_bridge.js по stdio (без таймаута), тот проксирует
// JSON-RPC в наш HTTP — чтобы ae_ask_user мог ждать ответа юзера сколько угодно.
(function (global) {
  'use strict';

  var fs = cep_node.require('fs');
  var os = cep_node.require('os');
  var path = cep_node.require('path');
  var http = cep_node.require('http');
  var Cs = global.AEAgentCs;
  var Config = global.AEAgentConfig;

  var started = false;
  var port = null;
  var mcpConfigPath = null;
  var httpServer = null;
  var cleanupTimer = null;  // handle for the deferred cleanupStaleConfigs call

  // Names whose registration depends on settings.vision.enabled.
  var VISION_TOOLS = { ae_render_comp_frames: 1 };

  function getVisionSettings() {
    var s = (global.AEAgentSettings && global.AEAgentSettings.get('vision', null)) || {};
    return {
      enabled: s.enabled === true,
      quality: (typeof s.quality === 'number' && s.quality > 0 && s.quality <= 100) ? s.quality : 80
    };
  }

  function log() {
    if (!Config.DEBUG) return;
    var args = ['[mcp]'].concat(Array.prototype.slice.call(arguments));
    console.log.apply(console, args);
  }

  function loadSdk() {
    try {
      var mcpModule = cep_node.require('@modelcontextprotocol/sdk/server/mcp.js');
      var transportModule = cep_node.require('@modelcontextprotocol/sdk/server/streamableHttp.js');
      return {
        McpServer: mcpModule.McpServer,
        StreamableHTTPServerTransport: transportModule.StreamableHTTPServerTransport
      };
    } catch (e) {
      throw new Error('MCP SDK не найден: ' + e.message +
                      '\nЗапусти install-dev.ps1 (он сделает npm install).');
    }
  }

  function loadZod() {
    try { return cep_node.require('zod'); }
    catch (e) { throw new Error('zod not installed: ' + e.message); }
  }

  // Factory captures jsxMethod + mutation per-handler so the catalog loop doesn't
  // leave every handler pointing at the last method's name.
  function makeHandler(jsxMethod, isMutation) {
    return async function (args) {
      var data = await Cs.call(jsxMethod, args, isMutation);
      return { content: [{ type: 'text', text: JSON.stringify(data) }] };
    };
  }

  // Quality is read from user settings, never exposed to Claude. No frame budget —
  // model is trusted to call this sparingly per its tool description.
  function makeVisionHandler() {
    return async function (args) {
      var s = getVisionSettings();
      if (!s.enabled) {
        // Only fires if vision toggles off between registration and call.
        return { content: [{ type: 'text', text: '[error] vision disabled by user' }] };
      }
      var jsxArgs = {};
      if (args) {
        if (Object.prototype.toString.call(args.times) === '[object Array]') jsxArgs.times = args.times;
        if (typeof args.compIndex === 'number') jsxArgs.compIndex = args.compIndex;
        if (typeof args.compName  === 'string') jsxArgs.compName  = args.compName;
        if (typeof args.compId    === 'number') jsxArgs.compId    = args.compId;
      }
      jsxArgs.scaleFactor = s.quality / 100;

      var visionDir = path.join(Config.PLUGIN_DATA_DIR, 'vision-tmp');
      try { fs.mkdirSync(visionDir, { recursive: true }); } catch (eMk) {}
      jsxArgs.outputDir = visionDir;

      var data;
      try { data = await Cs.call('renderCompFrames', jsxArgs, false); }
      catch (e) { return { content: [{ type: 'text', text: 'Render failed: ' + (e && e.message || String(e)) }] }; }
      // Success always yields an object (bridge.jsx renderCompFrames); guard once anyway.
      data = data || {};

      var paths = data.paths || [];
      // Read all frames concurrently, then delete them — avoids blocking the event loop.
      var frameResults = await Promise.all(paths.map(function (p, i) {
        return new Promise(function (resolve) {
          fs.readFile(p, function (eR, buf) {
            var block;
            if (eR) {
              block = { type: 'text', text: '[error] failed to read frame ' + (i + 1) + ': ' + eR.message };
            } else {
              block = { type: 'image', data: buf.toString('base64'), mimeType: 'image/png' };
            }
            fs.unlink(p, function () {});  // best-effort delete, ignore errors
            resolve({ block: block, ok: !eR });
          });
        });
      }));
      var blocks = [];
      var imageCount = 0;
      for (var i = 0; i < frameResults.length; i++) {
        blocks.push(frameResults[i].block);
        if (frameResults[i].ok) imageCount++;
      }
      var info = 'Rendered ' + imageCount + ' frame(s) from comp "' + (data.compName || '?') + '" ' +
                 'at ' + (data.width || '?') + '×' + (data.height || '?') + 'px, ' +
                 't=[' + (data.times || []).join(', ') + ']s.';
      blocks.push({ type: 'text', text: info });
      return { content: blocks };
    };
  }

  // Routes through AEAgentAskBus, not the JSX bridge: one event per question batch,
  // then awaits the user's combined answer.
  function makeAskHandler() {
    return async function (args) {
      var Bus = global.AEAgentAskBus;
      if (!Bus) {
        return { content: [{ type: 'text', text: '[error] ask bus not initialised' }] };
      }
      var answer = await Bus.emit({ questions: (args && args.questions) || [] });
      var text;
      if (answer == null) text = '[no answer]';
      else if (typeof answer === 'string') text = answer;
      else text = JSON.stringify(answer);
      return { content: [{ type: 'text', text: text }] };
    };
  }

  function registerTools(server) {
    var z = loadZod();
    var catalog = global.AEAgentTools;
    if (!catalog || !catalog.length) {
      throw new Error('AEAgentTools missing — load tools_catalog.js before mcp_server.js');
    }
    var visionOn = getVisionSettings().enabled;
    // ae_ask_user carries a localized description/schema. The language is pinned
    // per chat (chat.promptLang, set at first send) so agent-visible text stays
    // stable for the whole session and never invalidates the prompt cache.
    var store = global.AEAgentChatStore;
    var activeChat = (store && store.getActive) ? store.getActive() : null;
    var lang = (activeChat && activeChat.promptLang) ||
               (global.AEAgentL10n ? AEAgentL10n.getLang() : 'ru');
    var registered = 0;
    for (var i = 0; i < catalog.length; i++) {
      var t = catalog[i];
      if (typeof t.mutation !== 'boolean') {
        // Every tool MUST declare mutation explicitly — fail loud, don't default.
        throw new Error('Tool ' + t.name + ' is missing mutation:bool field in tools_catalog.js');
      }
      // Hide vision tools from Claude when the eye-toggle is off: saves schema
      // tokens and stops Claude calling them in a disabled state.
      if (VISION_TOOLS[t.name] && !visionOn) continue;

      var schema = (typeof t.inputSchema === 'function') ? t.inputSchema(z, lang) : (t.inputSchema || {});
      var desc = (typeof t.description === 'function') ? t.description(lang) : t.description;
      var handler;
      if (t.category === 'asking') {
        handler = makeAskHandler();
      } else if (VISION_TOOLS[t.name]) {
        handler = makeVisionHandler();
      } else {
        handler = makeHandler(t.jsxMethod, t.mutation);
      }
      server.registerTool(
        t.name,
        { title: t.title, description: desc, inputSchema: schema },
        handler
      );
      registered++;
    }
    log('registered tools:', registered, '(of', catalog.length, '; vision=' + (visionOn ? 'on' : 'off') + ')');
  }

  // transport.handleRequest принимает pre-parsed body вторым опц. аргументом.
  function readBody(req) {
    return new Promise(function (resolve, reject) {
      var chunks = [];
      req.on('data', function (c) { chunks.push(c); });
      req.on('end', function () {
        var raw = Buffer.concat(chunks).toString('utf8');
        if (!raw) return resolve(undefined);
        try { resolve(JSON.parse(raw)); }
        catch (e) { reject(new Error('Bad JSON in request body: ' + e.message)); }
      });
      req.on('error', reject);
    });
  }

  // СВЕЖАЯ пара server+transport на каждый запрос — требование SDK для stateless
  // (webStandardStreamableHttp.js:142-143 "Stateless transport cannot be reused
  // across requests"). Иначе initialize проходит, а tools/list падает.
  function handleOneRequest(sdk, req, res) {
    var server, transport;
    try {
      // Synchronous setup (registerTools can throw on a bad catalog) must reject
      // the promise, not escape past the .catch at the call site → hung request.
      server = new sdk.McpServer({ name: 'aebridge', version: '0.1.0' });
      registerTools(server);
      transport = new sdk.StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true
      });
    } catch (e) {
      return Promise.reject(e);
    }
    res.on('close', function () {
      try { transport.close(); } catch (e) {}
      try { server.close(); }    catch (e) {}
    });
    return server.connect(transport).then(function () {
      function dispatch(parsedBody) {
        return transport.handleRequest(req, res, parsedBody);
      }
      if (req.method === 'POST') {
        return readBody(req).then(dispatch);
      }
      return dispatch();
    });
  }

  // Best-effort sweep of configs left behind by crashed/reloaded sessions
  // (beforeunload cleanup is unreliable in CEP). Only files older than 7 days
  // are removed — newer ones may belong to a live session in another AE
  // instance (the config is re-read on every CLI spawn).
  // Async scan so tmpdir iteration never blocks the UI thread.
  function cleanupStaleConfigs() {
    var dir = os.tmpdir();
    var cutoff = Date.now() - 7 * 24 * 60 * 60 * 1000;
    fs.readdir(dir, function (eDir, names) {
      if (eDir || !names) return;
      for (var i = 0; i < names.length; i++) {
        if (!/^aeagent-mcp-.*\.json$/.test(names[i])) continue;
        (function (full) {
          fs.stat(full, function (eSt, st) {
            if (eSt || !st) return;
            if (st.mtimeMs < cutoff) fs.unlink(full, function () {});
          });
        })(path.join(dir, names[i]));
      }
    });
  }

  function start() {
    if (started) {
      return Promise.resolve({ port: port, mcpConfigPath: mcpConfigPath });
    }
    // Defer so start() itself is not blocked at boot; cleanup is best-effort anyway.
    cleanupTimer = setTimeout(function () { cleanupTimer = null; cleanupStaleConfigs(); }, 1000);
    var sdk = loadSdk();

    httpServer = http.createServer(function (req, res) {
      // Защита: только loopback
      var ip = req.socket.remoteAddress;
      if (ip !== '127.0.0.1' && ip !== '::1' && ip !== '::ffff:127.0.0.1') {
        res.writeHead(403);
        res.end('Forbidden');
        return;
      }
      log(req.method + ' ' + req.url);
      handleOneRequest(sdk, req, res).catch(function (err) {
        log('handleRequest error:', err && err.message);
        if (!res.headersSent) {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: err && err.message || 'internal error' }));
        }
      });
    });

    return new Promise(function (resolve, reject) {
      httpServer.on('error', reject);
      httpServer.listen(0, '127.0.0.1', function () {
        // Unguarded callback: any throw below (path.join / writeFileSync) would
        // leave start() pending forever, so reject() instead of letting it escape.
        try {
          port = httpServer.address().port;

          // mcp_bridge.js lives in the extension root.
          var extPath = (Cs && Cs.csInterface && typeof Cs.csInterface.getSystemPath === 'function')
            ? Cs.csInterface.getSystemPath('extension')
            : null;
          if (!extPath) {
            reject(new Error('Cannot resolve extension path for mcp_bridge.js'));
            return;
          }
          var bridgePath = path.join(extPath, 'mcp_bridge.js');

          var cfgPath = path.join(
            os.tmpdir(),
            'aeagent-mcp-' + process.pid + '-' + Date.now() + '.json'
          );
          var cfg = {
            mcpServers: {
              aebridge: {
                command: 'node',
                args: [bridgePath, '--panel-url', 'http://127.0.0.1:' + port + '/mcp']
              }
            }
          };
          fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2), 'utf8');
          mcpConfigPath = cfgPath;
          started = true;
          log('listening on 127.0.0.1:' + port);
          log('bridge:', bridgePath);
          log('mcp config:', mcpConfigPath);

          try {
            window.addEventListener('beforeunload', function () {
              if (cleanupTimer !== null) { clearTimeout(cleanupTimer); cleanupTimer = null; }
              try { fs.unlinkSync(cfgPath); } catch (e) {}
            });
          } catch (e) {}

          resolve({ port: port, mcpConfigPath: mcpConfigPath });
        } catch (e) {
          reject(e);
        }
      });
    });
  }

  function getMcpConfigPath() { return mcpConfigPath; }
  function isStarted() { return started; }

  global.AEAgentMcp = {
    start: start,
    getMcpConfigPath: getMcpConfigPath,
    isStarted: isStarted
  };
})(window);
