import { serveMcp } from './src/mcp-server.mjs';

const { handler, done } = serveMcp();
const shutdown = async () => { await handler.close(); process.exit(0); };
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
await done;
