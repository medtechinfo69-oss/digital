/* Auto-test exécuté pendant le build Vercel : vérifie que la fonction
   serverless démarre et répond dans l'environnement réel (Node du build,
   node:sqlite, /tmp, réécritures). Échoue le build en cas de régression. */
import { rmSync } from 'node:fs';

const dbPath = `/tmp/delivra-selftest-${Date.now()}.sqlite`;
process.env.VERCEL = '1';
process.env.DB_PATH = dbPath;

const { default: handler } = await import('../api/index.js');

function call(path, method = 'GET') {
  return new Promise((resolve, reject) => {
    const req = {
      url: path, method, headers: { host: 'selftest.vercel.app' },
      socket: { remoteAddress: '127.0.0.1' },
      [Symbol.asyncIterator]: async function* () {},
    };
    const chunks = [];
    const res = {
      statusCode: 200,
      headers: {},
      writeHead(code, headers = {}) { this.statusCode = code; Object.assign(this.headers, headers); return this; },
      end(body) { if (body) chunks.push(Buffer.isBuffer(body) ? body.toString() : String(body)); resolve({ status: this.statusCode, body: chunks.join('') }); },
      on() {}, once() {},
    };
    Promise.resolve(handler(req, res)).catch(reject);
  });
}

const checks = [];
const expect = (name, cond, extra = '') => { checks.push({ name, cond, extra }); };

try {
  const html = await call('/api/index?__p=/');
  expect('page / servie', html.status === 200 && html.body.includes('Delivra'), `status=${html.status}`);

  const health = await call('/api/index?__p=/api/health');
  let healthJson = {};
  try { healthJson = JSON.parse(health.body); } catch { /* noop */ }
  expect('API health', health.status === 200 && healthJson.ok === true, health.body.slice(0, 120));

  const overview = await call('/api/index?__p=/api/overview');
  let ov = {};
  try { ov = JSON.parse(overview.body); } catch { /* noop */ }
  expect('seed + overview', overview.status === 200 && ov.email?.sent === 150, `sent=${ov.email?.sent}`);
  expect('base dans /tmp', ov.global?.contacts === 240, `contacts=${ov.global?.contacts}`);

  const start = await call('/api/index?__p=/api/campaigns/2/start', 'POST');
  expect('démarrage de campagne', start.status === 200 && start.body.includes('running'), start.body.slice(0, 120));
} catch (err) {
  expect('exécution sans exception', false, String(err?.stack || err));
}

for (const c of checks) console.log(`  ${c.cond ? '✅' : '❌'} ${c.name}${c.cond ? '' : ` — ${c.extra}`}`);
try { rmSync(dbPath, { force: true }); } catch { /* noop */ }

if (checks.some((c) => !c.cond)) {
  console.error('Auto-test serverless en échec — déploiement bloqué.');
  process.exit(1);
}
console.log('Auto-test serverless OK');
