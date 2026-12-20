import path from 'node:path';
import { FileRoomSaveStore } from './persistence.ts';
import { SeaWsServer } from './wsServer.ts';

const port = Number(process.env.PORT ?? 8787);
const host = process.env.HOST ?? '0.0.0.0';
const dataDir = process.env.DATA_DIR ?? path.resolve(process.cwd(), 'data/shelters');

const server = new SeaWsServer(new FileRoomSaveStore(dataDir));
server
  .start(port, host)
  .then((boundPort) => {
    console.log(`[sea-comeback] Authoritative WS Server listening on ws://${host}:${boundPort}`);
  })
  .catch((err) => {
    console.error('[sea-comeback] Server startup failed:', err);
    process.exit(1);
  });

let shuttingDown = false;

/**
 * Graceful shutdown: stop ticking, close sockets (which persists every room) and wait for the
 * asynchronous save queue before exiting, so a rolling deploy never loses the last snapshots.
 */
async function shutdown(reason: string, exitCode = 0): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[sea-comeback] ${reason}: closing connections and flushing room saves…`);
  try {
    await server.stop();
    await server.core.flushPersistence();
    console.log('[sea-comeback] Shutdown complete: all room saves flushed.');
  } catch (err) {
    console.error('[sea-comeback] Shutdown error:', err);
  }
  process.exit(exitCode);
}

process.on('SIGTERM', () => void shutdown('SIGTERM received'));
process.on('SIGINT', () => void shutdown('SIGINT received'));

// Last line of defence. Room/raid/packet errors are contained where they happen; anything that
// still escapes means the process state is unknown, so flush what we can and exit non-zero for the
// supervisor to restart us, instead of dying without the log line or the last saves.
process.on('uncaughtException', (err) => {
  console.error('[sea-comeback] Uncaught exception:', err);
  void shutdown('uncaught exception', 1);
});
// A rejected promise (e.g. a failed save write) is logged; it must not take every room down.
process.on('unhandledRejection', (reason) => {
  console.error('[sea-comeback] Unhandled promise rejection:', reason);
});
