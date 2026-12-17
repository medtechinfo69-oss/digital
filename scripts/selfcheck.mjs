/* Diagnostic de production en ligne de commande.
   Usage : BASE_URL=https://delivra-mu.vercel.app CRON_SECRET=… node scripts/selfcheck.mjs
   Rejoue le parcours des neuf menus sur la base réellement configurée, puis
   nettoie ses écritures. Code de sortie 1 si un contrôle échoue. */
const base = (process.env.BASE_URL || 'http://localhost:3000').replace(/\/+$/, '');
const key = process.env.CRON_SECRET || '';

const res = await fetch(`${base}/api/selfcheck${key ? `?key=${encodeURIComponent(key)}` : ''}`);
const report = await res.json().catch(() => ({}));

if (!res.ok || !Array.isArray(report.checks)) {
  console.error(`Diagnostic indisponible — HTTP ${res.status}`, report);
  process.exit(1);
}

for (const c of report.checks) {
  console.log(`${c.ok ? '✅' : '❌'} [${c.menu}] ${c.label} — ${c.detail ?? ''}`);
}
console.log(`\n${report.passed}/${report.checks.length} contrôles · ${report.menus} menus · ${report.ms} ms` +
  ` · base ${report.storage?.driver}${report.storage?.persistent ? ' (persistante)' : ''}`);
if (report.config) {
  const c = report.config;
  console.log(`Plateforme ${c.plateforme}${c.region ? ` (${c.region})` : ''} · expéditions ${c.expeditions.email}/${c.expeditions.sms}` +
    ` · conservation ${c.conservation_jours} j · ${c.planificateur}`);
}
process.exit(report.ok ? 0 : 1);
