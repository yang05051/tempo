import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { Chats } from './chats.js';
import { createApp } from './http.js';

const dist = resolve(import.meta.dirname, '../dist');
if (!existsSync(resolve(dist, 'index.html'))) {
  console.error('Build the frontend with npm run build first.');
  process.exit(1);
}
const chats = new Chats(resolve(process.env.DATA_DIR || resolve(import.meta.dirname, '../.data')));
const server = createApp(chats, dist);
const host = process.env.HOST || '127.0.0.1';
const port = Number(process.env.PORT || 3000);
server.listen(port, host, () => console.log(`Tempo is running at http://${host}:${server.address().port}`));

function stop() {
  server.close(() => chats.close());
  server.closeAllConnections();
}
process.once('SIGINT', stop);
process.once('SIGTERM', stop);
