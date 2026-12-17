/* Contrat interface ↔ serveur.
   Vérifie que chaque route appelée par l'interface (public/app.js) existe bien
   dans le routeur (src/http.js) et que chaque action data-act possède un
   gestionnaire. Évite les menus « morts » après un renommage. */
import { readFileSync } from 'node:fs';

const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const http = readFileSync(new URL('../src/http.js', import.meta.url), 'utf8');
const routes = readFileSync(new URL('../src/routes.js', import.meta.url), 'utf8');

const patterns = [...http.matchAll(/\['(GET|POST|PATCH|DELETE)',\s*'([^']+)'\]/g)]
  .map((m) => ({ method: m[1], path: m[2] }));

/* routes extraites des appels de l'interface */
const used = new Set();
for (const m of app.matchAll(/['"`](\/api\/[^'"`]*?)['"`]/g)) {
  let path = m[1];
  path = path.split('?')[0];
  // /api/campaigns/${id}/start → /api/campaigns/:id/start
  path = path.replace(/\$\{[^}]+\}/g, ':id');
  if (/\/api\/[a-z]/i.test(path)) used.add(path);
}
for (const m of app.matchAll(/href="(\/api\/[^"]+)"/g)) used.add(m[1].split('?')[0]);

/* routes déclarées côté serveur (préfixe des handlers) */
const handled = new Set([...routes.matchAll(/route === '([^']+)'/g)].map((m) => m[1]));

/* routes spéciales traitées directement dans le routeur (HTTP simulé, cron…) */
const special = new Set([...http.matchAll(/pathname\s*(?:===|!==)\s*'([^']+)'/g)].map((m) => m[1]));
for (const s of special) handled.add(s);

const match = (path) => patterns.find(({ path: p }) => {
  const a = p.split('/');
  const b = path.split('/');
  if (a.length !== b.length) return false;
  return a.every((seg, i) => (seg.startsWith(':') ? b[i].length > 0 : seg === b[i]));
});

const problems = [];
for (const path of used) {
  if (special.has(path)) continue; // route gérée par un gestionnaire dédié du routeur
  const route = match(path);
  if (!route) problems.push(`route absente du routeur : ${path}`);
  else if (!handled.has(route.path)) problems.push(`route déclarée mais non traitée : ${path}`);
}

/* actions de l'interface : chaque data-act doit avoir un gestionnaire */
const actions = new Set([...app.matchAll(/data-act="([a-z-]+)"/g)].map((m) => m[1]));
const handledActs = new Set([...app.matchAll(/act === '([a-z-]+)'/g)].map((m) => m[1]));
for (const a of actions) if (!handledActs.has(a)) problems.push(`action sans gestionnaire : ${a}`);

console.log(`  ${used.size} routes appelées · ${actions.size} actions d'interface`);
if (problems.length) {
  for (const p of problems) console.error(`  ❌ ${p}`);
  process.exit(1);
}
console.log('  ✅ contrat interface ↔ serveur respecté');
