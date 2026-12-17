/* Génère src/web.js : l'interface (HTML + CSS + JS) pré-inlinée pour la
   fonction serverless — un seul document, aucune dépendance de build. */
import { readFile, writeFile } from 'node:fs/promises';

const read = (p) => readFile(new URL(`../${p}`, import.meta.url), 'utf8');

const [html, cssFile, jsFile] = await Promise.all([
  read('public/index.html'),
  read('public/styles.css'),
  read('public/app.js'),
]);

const css = `${cssFile}
.banner{display:flex;gap:10px;align-items:flex-start;background:#10233a;border:1px solid #24466d;
border-left:3px solid #60a5fa;border-radius:10px;padding:11px 14px;font-size:12.5px;color:#b9cde6;margin-bottom:18px}
.banner b{color:#e8effa}
`;

let out = html
  .replace('<link rel="stylesheet" href="/styles.css">', `<style>\n${css}\n</style>`)
  .replace('<script src="/app.js"></script>', `<script>\n${jsFile}\n</script>`)
  .replace('<div class="wrap">', `<div class="wrap">
    <div class="banner"><span>⚡</span><span><b>Démo hébergée sur Vercel.</b> L'état est stocké en mémoire de l'instance et se réinitialise à froid (fonctionnement serverless). Pour une version persistante et un envoi réel : <code>node server.js</code> en local.</span></div>`);

const banner = `/* Fichier généré par scripts/build-web.mjs — ne pas éditer. */\nexport const INDEX_HTML = ${JSON.stringify(out)};\n`;
await writeFile(new URL('../src/web.js', import.meta.url), banner, 'utf8');
console.log(`src/web.js généré (${(banner.length / 1024).toFixed(0)} Ko)`);
