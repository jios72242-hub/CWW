import path from 'node:path';
import { FileRoomSaveStore } from './persistence.ts';
import { SeaWsServer } from './wsServer.ts';

const port = Number(process.env.PORT ?? 8787);
const host = process.env.HOST ?? '0.0.0.0';
const dataDir = process.env.DATA_DIR ?? path.resolve(process.cwd(), 'data/shelters');

const server = new SeaWsServer(new FileRoomSaveStore(dataDir));
let shuttingDown = false;
async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[sea-comeback] Received ${signal}, flushing saves and shutting down...`);
  try {
    await server.stop();
  } catch (err) {
    console.error('[sea-comeback] Graceful shutdown error:', err);
  }
  process.exit(0);
}
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));

server
  .start(port, host)
  .then((boundPort) => {
    console.log(`[sea-comeback] Authoritative WS Server listening on ws://${host}:${boundPort}`);
  })
  .catch((err) => {
    console.error('[sea-comeback] Server startup failed:', err);
    process.exit(1);
  });
