/* Test de charge synthétique (serveur local démarré) :
   node scripts/loadtest.mjs [requêtes] [concurrence]
   Mesure le débit et les percentiles sur des lectures et des écritures. */
const BASE = process.env.BASE_URL || 'http://localhost:3000';
const TOTAL = Number(process.argv[2]) || 300;
const CONC = Number(process.argv[3]) || 10;

let cookie = '';
const login = async () => {
  const res = await fetch(`${BASE}/api/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      username: process.env.ADMIN_USER || 'admin',
      password: process.env.ADMIN_PASSWORD || 'delivra2026',
    }),
  });
  cookie = (res.headers.getSetCookie?.() || []).map((c) => c.split(';')[0]).join('; ');
};

const pct = (arr, p) => arr[Math.min(arr.length - 1, Math.floor((p / 100) * arr.length))];

async function run(label, path, { method = 'GET', body } = {}) {
  const latencies = [];
  let errors = 0;
  const started = Date.now();
  let i = 0;
  const worker = async () => {
    while (i < TOTAL) {
      const n = i++;
      const t0 = performance.now();
      try {
        const res = await fetch(BASE + path, {
          method,
          headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
          body: method === 'GET' ? undefined : JSON.stringify(body || {}),
        });
        if (!res.ok) errors++;
        await res.arrayBuffer();
      } catch { errors++; }
      latencies.push(performance.now() - t0);
      if (n % 50 === 0) await new Promise((r) => setTimeout(r, 1));
    }
  };
  await Promise.all(Array.from({ length: CONC }, worker));
  const elapsed = (Date.now() - started) / 1000;
  latencies.sort((a, b) => a - b);
  console.log(`  ${label.padEnd(26)} ${String(TOTAL).padStart(4)} req · ${(TOTAL / elapsed).toFixed(1)} req/s · `
    + `p50 ${pct(latencies, 50).toFixed(1)} ms · p95 ${pct(latencies, 95).toFixed(1)} ms · `
    + `p99 ${pct(latencies, 99).toFixed(1)} ms · ${errors} erreur(s)`);
  return { errors, p95: pct(latencies, 95) };
}

console.log(`\nTest de charge → ${BASE} (${TOTAL} requêtes, ${CONC} en parallèle)\n`);
await login();
if (!cookie) throw new Error('connexion impossible');

const results = [];
results.push(await run('KPI (overview)', '/api/overview'));
results.push(await run('Journal paginé', '/api/events?limit=100'));
results.push(await run('Contacts paginés', '/api/contacts?limit=50'));
results.push(await run('Écriture (déclencheur)', '/api/cron/pump', { method: 'POST' }));

const errors = results.reduce((a, r) => a + r.errors, 0);
console.log(`\n${errors ? `⚠️  ${errors} erreur(s) — à analyser` : '✅ aucune erreur'}\n`);
process.exit(errors ? 1 : 0);
