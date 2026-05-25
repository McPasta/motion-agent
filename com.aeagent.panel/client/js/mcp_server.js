// MCP-сервер плагина. Внутри панели крутится HTTP-сервер на 127.0.0.1, но
// Claude CLI к нему НЕ коннектится напрямую — у HTTP-транспорта в Claude
// Code хардкод-таймаут 60с на tool-call (issue #20335). Вместо этого CLI
// спаунит mcp_bridge.js по stdio, а тот проксирует JSON-RPC в наш HTTP.
// Stdio-транспорт таймаута на tool-call не имеет, ae_ask_user может ждать
// ответа юзера сколько угодно.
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

  // Names whose registration depends on settings.vision.enabled.
  var VISION_TOOLS = { ae_render_comp_frames: 1 };

  function getVisionSettings() {
    var s = (global.AEAgentSettings && global.AEAgentSettings.get('vision', null)) || {};
    return {
      enabled: s.enabled === true,
      quality: (typeof s.quality === 'number' && s.quality > 0 && s.quality <= 100) ? s.quality : 50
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

  // Closure-safe handler factory — captures jsxMethod + mutation flag into its
  // own scope so a forEach over the catalog doesn't end up with all handlers
  // calling the last method's name.
  function makeHandler(jsxMethod, isMutation) {
    return async function (args) {
      var data = await Cs.call(jsxMethod, args, isMutation);
      return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
    };
  }

  // Vision handler: renders frames via the JSX bridge, reads back the PNG(s),
  // base64-encodes for the MCP image content block, deletes the temp files.
  // Quality is server-side (read from user settings), never exposed to Claude.
  // No frame budget — model is trusted to call this sparingly per its description.
  function makeVisionHandler() {
    return async function (args) {
      var s = getVisionSettings();
      if (!s.enabled) {
        // Defensive — disabled vision tools are filtered at registration; this
        // only fires if settings flip between registration and call.
        return { content: [{ type: 'text', text: '[error] vision disabled by user' }] };
      }
      var jsxArgs = {};
      if (args) {
        if (Object.prototype.toString.call(args.times) === '[object Array]') jsxArgs.times = args.times;
        if (typeof args.compIndex === 'number') jsxArgs.compIndex = args.compIndex;
        if (typeof args.compName  === 'string') jsxArgs.compName  = args.compName;
      }
      jsxArgs.scaleFactor = s.quality / 100;

      var visionDir = path.join(Config.PLUGIN_DATA_DIR, 'vision-tmp');
      try { fs.mkdirSync(visionDir, { recursive: true }); } catch (eMk) {}
      jsxArgs.outputDir = visionDir;

      var data;
      try { data = await Cs.call('renderCompFrames', jsxArgs, false); }
      catch (e) { return { content: [{ type: 'text', text: 'Render failed: ' + (e && e.message || String(e)) }] }; }

      var paths = (data && data.paths) || [];
      var blocks = [];
      for (var i = 0; i < paths.length; i++) {
        try {
          var buf = fs.readFileSync(paths[i]);
          blocks.push({ type: 'image', data: buf.toString('base64'), mimeType: 'image/png' });
        } catch (eR) {
          blocks.push({ type: 'text', text: '[error] failed to read frame ' + (i + 1) + ': ' + eR.message });
        }
        try { fs.unlinkSync(paths[i]); } catch (eU) {}
      }
      var info = 'Rendered ' + paths.length + ' frame(s) from comp "' + (data.compName || '?') + '" ' +
                 'at ' + (data.width || '?') + '×' + (data.height || '?') + 'px, ' +
                 't=[' + (data.times || []).join(', ') + ']s.';
      blocks.push({ type: 'text', text: info });
      return { content: blocks };
    };
  }

  // Asking tool routes through AEAgentAskBus instead of the JSX bridge: the
  // handler emits one event for the whole batch of questions, then awaits the
  // user's combined answer.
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
    var registered = 0;
    for (var i = 0; i < catalog.length; i++) {
      var t = catalog[i];
      if (typeof t.mutation !== 'boolean') {
        // Loud failure — every tool MUST declare mutation explicitly.
        throw new Error('Tool ' + t.name + ' is missing mutation:bool field in tools_catalog.js');
      }
      // Vision tools are hidden from Claude entirely when the user has the
      // eye-toggle off — saves prompt tokens on the schema and prevents Claude
      // from trying to call them in a disabled state.
      if (VISION_TOOLS[t.name] && !visionOn) continue;

      var schema = (typeof t.inputSchema === 'function') ? t.inputSchema(z) : (t.inputSchema || {});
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
        { title: t.title, description: t.description, inputSchema: schema },
        handler
      );
      registered++;
    }
    log('registered tools:', registered, '(of', catalog.length, '; vision=' + (visionOn ? 'on' : 'off') + ')');
  }

  // Парсим body POST-запроса — handleRequest принимает pre-parsed body вторым опц. аргументом.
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

  // Каждый HTTP-запрос обслуживается СВЕЖЕЙ парой server+transport.
  // Это требование SDK для stateless-режима (см. webStandardStreamableHttp.js:142-143):
  //   "Stateless transport cannot be reused across requests."
  // Иначе initialize проходит, а tools/list падает.
  function handleOneRequest(sdk, req, res) {
    var server = new sdk.McpServer({ name: 'aebridge', version: '0.1.0' });
    registerTools(server);
    var transport = new sdk.StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true
    });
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

  function start() {
    if (started) {
      return Promise.resolve({ port: port, mcpConfigPath: mcpConfigPath });
    }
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
        port = httpServer.address().port;

        // Resolve absolute path to mcp_bridge.js (lives in the extension root).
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
            try { fs.unlinkSync(cfgPath); } catch (e) {}
          });
        } catch (e) {}

        resolve({ port: port, mcpConfigPath: mcpConfigPath });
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
