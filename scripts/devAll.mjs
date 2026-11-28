import { spawn } from 'node:child_process';

const server = spawn('node', ['src/server/index.ts'], { stdio: 'inherit' });
const client = spawn('./node_modules/.bin/vite', ['--host', '--port', '5173'], { stdio: 'inherit' });

function shutdown() {
  server.kill('SIGTERM');
  client.kill('SIGTERM');
  process.exit(0);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
