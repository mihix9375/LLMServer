import { createInterface } from 'node:readline';
import { MCP_TOOLS } from './mcp-schema.mjs';
import { createMcpHandler } from './mcp-tools.mjs';

const SUPPORTED_VERSIONS = new Set(['2024-11-05', '2025-03-26', '2025-06-18']);

export async function handleJsonRpc(msg, handler)
{
  if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string')
    return { jsonrpc: '2.0', id: msg?.id ?? null, error: { code: -32600, message: 'Invalid Request' } };
  const hasId = Object.prototype.hasOwnProperty.call(msg, 'id') && msg.id !== undefined;
  try
  {
    if (msg.method === 'initialize')
    {
      const reqVer = msg.params?.protocolVersion;
      const protocolVersion = SUPPORTED_VERSIONS.has(reqVer) ? reqVer : '2024-11-05';
      const result = { protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'qwen27-framework', version: '0.1.0' } };
      return hasId ? { jsonrpc: '2.0', id: msg.id, result } : null;
    }
    if (msg.method.startsWith('notifications/')) return null;
    if (msg.method === 'ping') return hasId ? { jsonrpc: '2.0', id: msg.id, result: {} } : null;
    if (msg.method === 'tools/list') return hasId ? { jsonrpc: '2.0', id: msg.id, result: { tools: MCP_TOOLS } } : null;
    if (msg.method === 'tools/call')
    {
      const name = msg.params?.name;
      const args = msg.params?.arguments || {};
      try
      {
        const value = await handler.callTool(name, args);
        const result = { content: [{ type: 'text', text: JSON.stringify(value, null, 2) }], isError: false };
        return hasId ? { jsonrpc: '2.0', id: msg.id, result } : null;
      }
      catch (e)
      {
        const result = { content: [{ type: 'text', text: JSON.stringify({ error: e.message }, null, 2) }], isError: true };
        return hasId ? { jsonrpc: '2.0', id: msg.id, result } : null;
      }
    }
    return hasId ? { jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: `Method not found: ${msg.method}` } } : null;
  }
  catch (e)
  {
    return hasId ? { jsonrpc: '2.0', id: msg.id, error: { code: -32603, message: e.message || 'Internal error' } } : null;
  }
}

export function serveMcp({ input = process.stdin, output = process.stdout, errOut = process.stderr, handlerOpts = {} } = {})
{
  const handler = createMcpHandler(handlerOpts);
  const rl = createInterface({ input, crlfDelay: Infinity });
  const write = obj => output.write(JSON.stringify(obj) + '\n');
  const inFlight = new Set();
  rl.on('line', line => {
    if (!line.trim()) return;
    const p = (async () => {
      let msg;
      try { msg = JSON.parse(line); }
      catch { write({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); return; }
      const res = await handleJsonRpc(msg, handler);
      if (res) write(res);
    })().catch(e => { errOut.write(`[qwen27-mcp] ${e?.stack || e}\n`); }).finally(() => inFlight.delete(p));
    inFlight.add(p);
  });
  const done = new Promise(resolve => rl.on('close', () => {
    Promise.allSettled([...inFlight]).finally(() => handler.close().finally(resolve));
  }));
  return { handler, done };
}
