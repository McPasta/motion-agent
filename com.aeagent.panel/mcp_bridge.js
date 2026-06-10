// stdio-to-HTTP MCP proxy. Claude CLI spawns this script as its MCP server
// (stdio transport), and we forward each JSON-RPC message to the panel's
// internal HTTP server (which holds the actual tool registry / handlers).
//
// Why: Claude Code's Streamable HTTP transport hard-times-out tool calls at
// ~60s, breaking long-running tools like ae_ask_user. Stdio has no such
// limit. Panel keeps its HTTP server (internal), but Claude only sees stdio.
//
// Args:  node mcp_bridge.js --panel-url http://127.0.0.1:<port>/mcp
'use strict';

var http = require('http');
var url  = require('url');

var panelUrl = null;
for (var i = 0; i < process.argv.length - 1; i++) {
  if (process.argv[i] === '--panel-url') { panelUrl = process.argv[i + 1]; break; }
}
if (!panelUrl) {
  process.stderr.write('mcp_bridge: --panel-url is required\n');
  process.exit(2);
}
var parsed = url.parse(panelUrl);
if (!parsed.hostname || !parsed.port) {
  // Without this check a missing port silently targets port 80 (ECONNREFUSED).
  process.stderr.write('mcp_bridge: --panel-url must include host and port, got "' + panelUrl + '"\n');
  process.exit(2);
}

function forward(body) {
  return new Promise(function (resolve, reject) {
    var req = http.request({
      hostname: parsed.hostname,
      port:     parsed.port,
      path:     parsed.pathname || '/',
      method:   'POST',
      headers: {
        'Content-Type':   'application/json',
        'Accept':         'application/json, text/event-stream',
        'Content-Length': Buffer.byteLength(body)
      }
    }, function (res) {
      var chunks = [];
      res.on('data', function (c) { chunks.push(c); });
      res.on('end',  function ()  {
        var bodyText = Buffer.concat(chunks).toString('utf8');
        var code = res.statusCode;
        if (code >= 200 && code < 300) { resolve(bodyText); }
        // Non-2xx: reject so the request id gets a proper JSON-RPC error
        // (raw error body has no jsonrpc/id and would never answer the CLI).
        else { reject(new Error('HTTP ' + code + ': ' + bodyText)); }
      });
    });
    req.on('error', reject);
    // Deliberately NO request timeout: ae_ask_user waits for the user
    // indefinitely and frame renders can be silent for a long time —
    // this stdio bridge exists precisely to avoid the CLI's HTTP timeout.
    req.write(body);
    req.end();
  });
}

function emitLine(s) { process.stdout.write(s + '\n'); }

function emitResponse(text) {
  // Panel runs the SDK with enableJsonResponse:true → response is a single
  // JSON object. But also tolerate SSE-style "data: …" framing just in case.
  var parts = text.split(/\r?\n/);
  for (var i = 0; i < parts.length; i++) {
    var line = parts[i].trim();
    if (!line) continue;
    if (line.indexOf('data: ') === 0)      emitLine(line.slice(6));
    else if (line.charAt(0) === '{')       emitLine(line);
  }
}

function emitJsonRpcError(originalLine, err) {
  try {
    var parsed = JSON.parse(originalLine);
    if (parsed.id !== undefined && parsed.id !== null) {
      emitLine(JSON.stringify({
        jsonrpc: '2.0',
        id: parsed.id,
        error: { code: -32603, message: 'mcp_bridge: ' + (err && err.message || err) }
      }));
    }
  } catch (e) {}
}

// Graceful teardown: an EPIPE (CLI closed the pipe) is normal, not a crash.
process.stdout.on('error', function (err) {
  if (err && err.code === 'EPIPE') { process.exit(0); }
});
process.stdin.on('error', function () { process.exit(0); });
process.on('uncaughtException', function (err) {
  if (err && err.code === 'EPIPE') { process.exit(0); }
  try { process.stderr.write('mcp_bridge: ' + (err && err.stack || err) + '\n'); } catch (e) {}
  process.exit(1);
});
process.on('unhandledRejection', function () {});

var buf = '';
process.stdin.setEncoding('utf8'); // buffer partial multibyte seqs across chunks
process.stdin.on('data', function (chunk) {
  buf += chunk;
  var nl;
  while ((nl = buf.indexOf('\n')) >= 0) {
    var line = buf.slice(0, nl).trim();
    buf = buf.slice(nl + 1);
    if (!line) continue;
    (function (msg) {
      forward(msg).then(emitResponse).catch(function (err) { emitJsonRpcError(msg, err); });
    })(line);
  }
});

process.stdin.on('end', function () { process.exit(0); });
