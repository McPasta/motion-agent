// Standalone smoke-test для MCP-сервера. Не требует CEP.
// Запустить: node scripts/smoke-mcp.js
// Requires Node 18+ (uses global fetch).
const http = require('http');
const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
const { StreamableHTTPServerTransport } = require('@modelcontextprotocol/sdk/server/streamableHttp.js');

function buildServer() {
  const s = new McpServer({ name: 'aebridge', version: '0.1.0' });
  s.registerTool(
    'ae_get_project_summary',
    { title: 'AE: проект', description: 'test', inputSchema: {} },
    async () => ({ content: [{ type: 'text', text: '{"items":[]}' }] })
  );
  return s;
}

const MAX_BODY_BYTES = 1024 * 1024; // 1 MB cap against unbounded buffering

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', c => {
      total += c.length;
      if (total > MAX_BODY_BYTES) {
        reject(new Error(`Request body exceeds ${MAX_BODY_BYTES} bytes`));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) return resolve(undefined);
      try { resolve(JSON.parse(raw)); } catch (e) { reject(e); }
    });
    req.on('error', reject);
  });
}

const server = http.createServer(async (req, res) => {
  console.log(req.method, req.url);
  const mcp = buildServer();
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true
  });
  res.on('close', () => { try { transport.close(); } catch {} try { mcp.close(); } catch {} });
  try {
    await mcp.connect(transport);
    const body = req.method === 'POST' ? await readBody(req) : undefined;
    await transport.handleRequest(req, res, body);
  } catch (e) {
    console.error('request handler error:', e);
    if (!res.headersSent) {
      try {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: String(e && e.message || e) }));
      } catch {}
    } else {
      try { res.end(); } catch {}
    }
  }
});

server.listen(0, '127.0.0.1', async () => {
  const port = server.address().port;
  console.log('listening on', port);

  async function call(body) {
    const url = `http://127.0.0.1:${port}/mcp`;
    const r = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json, text/event-stream' },
      body: JSON.stringify(body)
    });
    const text = await r.text();
    console.log(`→ ${body.method} | status=${r.status} | body=${text.slice(0,400)}`);
    return text;
  }

  try {
    await call({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'test', version: '0' }
    }});
    await call({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });
    await call({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: {
      name: 'ae_get_project_summary', arguments: {}
    }});
    console.log('SMOKE TEST OK');
  } catch (e) {
    console.error('SMOKE TEST FAILED:', e);
  } finally {
    server.close();
  }
});
