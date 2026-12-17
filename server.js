import http from 'node:http';
import { migrate, q } from './src/db.js';
import { seedFresh } from './src/seed.js';
import { clearTimers, catchUp } from './src/engine.js';
import { handleRequest } from './src/http.js';

migrate();
if (!q.get('SELECT COUNT(*) AS n FROM senders').n) {
  seedFresh();
  console.log('→ base vide : jeu de démonstration chargé');
}

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';
const PUBLIC = new URL('./public/', import.meta.url).pathname;

const server = http.createServer((req, res) => handleRequest(req, res, { staticDir: PUBLIC }));

server.listen(PORT, HOST, () => {
  catchUp(); // relance les campagnes restées « running » après un redémarrage
  console.log('\n  Delivra — prototype localhost');
  console.log(`  → http://localhost:${PORT}`);
  console.log(`  transport e-mail : ${process.env.MAIL_TRANSPORT || 'mock'} | SMS : ${process.env.SMS_PROVIDER || 'mock'}`);
  console.log(`  base : ${process.env.DB_PATH || 'data/delivra.sqlite'}\n`);
});

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => { clearTimers(); server.close(() => process.exit(0)); });
}
