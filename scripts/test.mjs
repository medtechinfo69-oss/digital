/* Suite de tests complète, sans serveur à lancer à la main.
   Démarre une instance isolée (base SQLite temporaire), exécute le contrat
   d'interface, les tests de fumée et le parcours complet des neuf menus,
   puis s'arrête. Aucun port permanent, aucune donnée de démonstration touchée. */
import { spawn } from 'node:child_process';
import { rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const dbPath = `/tmp/delivra-suite-${Date.now()}.sqlite`;

async function freePort() {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

const port = await freePort();
const base = `http://127.0.0.1:${port}`;
const env = {
  ...process.env,
  PORT: String(port),
  HOST: '127.0.0.1',
  DB_PATH: dbPath,
  DB_DRIVER: 'sqlite',
  ADMIN_USER: 'admin',
  ADMIN_PASSWORD: 'delivra2026',
  CRON_SECRET: '',
  NODE_NO_WARNINGS: '1',
};

const run = (script, extraEnv = {}) => new Promise((resolve) => {
  const child = spawn(process.execPath, [script], {
    cwd: root,
    env: { ...env, ...extraEnv },
    stdio: 'inherit',
  });
  child.on('exit', (code) => resolve(code ?? 1));
});

console.log('\nSuite Delivra — instance de test isolée (SQLite temporaire)\n');

let server;
try {
  server = spawn(process.execPath, ['server.js'], { cwd: root, env, stdio: 'ignore' });
  const deadline = Date.now() + 20000;
  let ready = false;
  while (Date.now() < deadline && !ready) {
    try {
      const res = await fetch(`${base}/api/health`);
      ready = res.ok;
    } catch { /* démarrage en cours */ }
    if (!ready) await new Promise((r) => setTimeout(r, 250));
  }
  if (!ready) throw new Error('le serveur de test ne démarre pas');

  let failed = 0;
  failed += await run('scripts/ui-contract.mjs');
  failed += await run('scripts/smoke.js', { BASE_URL: base });
  failed += await run('scripts/e2e.js', { BASE_URL: base });

  console.log(failed === 0
    ? '\n✅ Suite complète : contrat, fumée et parcours des neuf menus réussis.\n'
    : `\n❌ ${failed} suite(s) en échec.\n`);
  process.exitCode = failed === 0 ? 0 : 1;
} catch (err) {
  console.error('Suite impossible :', err.message);
  process.exitCode = 1;
} finally {
  server?.kill('SIGTERM');
  await new Promise((r) => setTimeout(r, 400));
  try { rmSync(dbPath, { force: true }); } catch { /* ignoré */ }
  try { rmSync(`${dbPath}-wal`, { force: true }); } catch { /* ignoré */ }
  try { rmSync(`${dbPath}-shm`, { force: true }); } catch { /* ignoré */ }
}
