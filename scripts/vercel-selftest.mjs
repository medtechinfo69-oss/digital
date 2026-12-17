/* Auto-test exécuté pendant le build Vercel : vérifie que la fonction
   serverless démarre et répond dans l'environnement réel du build
   (base de test isolée, /tmp, réécritures, authentification).
   Échoue le build en cas de régression. */
import { rmSync } from 'node:fs';

const dbPath = `/tmp/delivra-selftest-${Date.now()}.sqlite`;
process.env.VERCEL = '1';
process.env.DB_PATH = dbPath;
process.env.DB_DRIVER = 'sqlite'; // le build ne doit pas dépendre d'une base distante
process.env.ADMIN_PASSWORD = 'selftest-pass';

const { default: handler } = await import('../api/index.js');

function call(path, method = 'GET', { body = '', cookie = '', accept = 'application/json' } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body ? [Buffer.from(body)] : [];
    const req = {
      url: path,
      method,
      headers: {
        host: 'selftest.vercel.app',
        accept,
        ...(body ? { 'content-type': 'application/json' } : {}),
        ...(cookie ? { cookie } : {}),
      },
      socket: { remoteAddress: '127.0.0.1' },
      [Symbol.asyncIterator]: async function* () { for (const c of payload) yield c; },
    };
    const chunks = [];
    const res = {
      statusCode: 200,
      headers: {},
      setHeader(k, v) { this.headers[k] = v; return this; },
      getHeader(k) { return this.headers[k]; },
      writeHead(code, headers = {}) { this.statusCode = code; Object.assign(this.headers, headers); return this; },
      end(chunk) {
        if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk.toString() : String(chunk));
        resolve({ status: this.statusCode, headers: this.headers, body: chunks.join('') });
      },
      on() {}, once() {},
    };
    Promise.resolve(handler(req, res)).catch(reject);
  });
}

const checks = [];
const expect = (name, cond, extra = '') => { checks.push({ name, cond, extra }); };

let cookie = '';
const json = (res) => { try { return JSON.parse(res.body); } catch { return {}; } };

try {
  const health = await call('/api/index?__p=/api/health');
  const healthJson = json(health);
  expect('API health', health.status === 200 && healthJson.ok === true, health.body.slice(0, 140));

  const root = await call('/api/index?__p=/', 'GET', { accept: 'text/html' });
  expect('interface protégée (redirection /login)', root.status === 302 && String(root.headers.Location).startsWith('/login'),
    `status=${root.status} loc=${root.headers.Location}`);

  const loginPage = await call('/api/index?__p=/login', 'GET', { accept: 'text/html' });
  expect('page de connexion', loginPage.status === 200 && loginPage.body.includes('Mot de passe'), `status=${loginPage.status}`);

  const overviewAnon = await call('/api/index?__p=/api/overview');
  expect('API refusée sans session', overviewAnon.status === 401, `status=${overviewAnon.status}`);

  const login = await call('/api/index?__p=/api/login', 'POST', {
    body: JSON.stringify({ username: 'admin', password: 'selftest-pass' }),
  });
  cookie = (login.headers['Set-Cookie'] || '').split(';')[0];
  expect('connexion', login.status === 200 && cookie.startsWith('delivra_sid='), `status=${login.status}`);

  const overview = await call('/api/index?__p=/api/overview', 'GET', { cookie });
  const ov = json(overview);
  expect('seed + overview', overview.status === 200 && ov.email?.sent === 150, `sent=${ov.email?.sent}`);
  expect('jeu de démonstration complet', ov.global?.contacts === 240, `contacts=${ov.global?.contacts}`);

  const start = await call('/api/index?__p=/api/campaigns/2/start', 'POST', { cookie });
  expect('démarrage de campagne', start.status === 200 && start.body.includes('running'), start.body.slice(0, 140));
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
