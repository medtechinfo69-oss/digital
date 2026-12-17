import http from 'node:http';
import { initDb, storageInfo } from './src/db.js';
import { seedFresh } from './src/seed.js';
import { clearTimers, catchUp } from './src/engine.js';
import { handleRequest } from './src/http.js';
import { ensureAdminUser } from './src/auth.js';

await initDb({ seed: seedFresh });
await ensureAdminUser();

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';
const PUBLIC = new URL('./public/', import.meta.url).pathname;

const server = http.createServer((req, res) => handleRequest(req, res, { staticDir: PUBLIC }));

server.listen(PORT, HOST, async () => {
  await catchUp(); // relance les campagnes restées « running » après un redémarrage
  const st = storageInfo();
  console.log('\n  Delivra — prototype localhost');
  console.log(`  → http://localhost:${PORT}`);
  console.log(`  stockage : ${st.driver}${st.persistent ? ' (persistant)' : ' (fichier local)'}`);
  console.log(`  transport e-mail : ${process.env.MAIL_TRANSPORT || 'mock'} | SMS : ${process.env.SMS_PROVIDER || 'mock'}\n`);
});

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => { clearTimers(); server.close(() => process.exit(0)); });
}
