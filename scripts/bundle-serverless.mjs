/* Construit l'artefact serverless autonome dans .serverless-out/ :
   une seule fonction api/index.js (bundle minifié) + vercel.json + package.json.
   Utile quand on ne déploie pas depuis Git (upload direct de fichiers). */
import { mkdir, readFile, writeFile, cp } from 'node:fs/promises';
import { build, transform } from 'esbuild';

const root = new URL('../', import.meta.url);
const out = new URL('../.serverless-out/', import.meta.url);
await mkdir(new URL('api/', out), { recursive: true });

/* 1. UI minifiée + inlinée dans src/web.js */
const [html, cssRaw, jsRaw] = await Promise.all([
  readFile(new URL('public/index.html', root), 'utf8'),
  readFile(new URL('public/styles.css', root), 'utf8'),
  readFile(new URL('public/app.js', root), 'utf8'),
]);

const css = (await transform(cssRaw, { loader: 'css', minify: true })).code;
const js = (await transform(jsRaw, { loader: 'js', minify: true })).code;

const cssFull = `${css}.banner{display:flex;gap:10px;align-items:flex-start;background:#10233a;border:1px solid #24466d;border-left:3px solid #60a5fa;border-radius:10px;padding:11px 14px;font-size:12.5px;color:#b9cde6;margin-bottom:18px}.banner b{color:#e8effa}`;

let doc = html
  .replace('<link rel="stylesheet" href="/styles.css">', `<style>${cssFull}</style>`)
  .replace('<script src="/app.js"></script>', `<script>${js}</script>`)
  .replace('<div class="wrap">', `<div class="wrap">
    <div class="banner"><span>⚡</span><span><b>Démo hébergée sur Vercel.</b> L'état vit dans la mémoire de l'instance et se réinitialise à froid (serverless). Version persistante : <code>node server.js</code> en local.</span></div>`);

await writeFile(new URL('src/web.js', root), `/* généré — ne pas éditer */\nexport const INDEX_HTML = ${JSON.stringify(doc)};\n`, 'utf8');

/* 2. Bundle de la fonction */
await build({
  entryPoints: [new URL('api/index.js', root).pathname],
  outfile: new URL('api/index.js', out).pathname,
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  minify: true,
  legalComments: 'none',
  external: ['node:*'],
  banner: { js: '/* Delivra — fonction serverless (bundle généré) */' },
});

/* 3. Configuration de déploiement */
await cp(new URL('vercel.json', root), new URL('vercel.json', out));
await writeFile(new URL('package.json', out), JSON.stringify({
  name: 'delivra-serverless',
  private: true,
  type: 'module',
  engines: { node: '22.x' },
}, null, 2) + '\n');

const { size } = await import('node:fs/promises').then((fs) => fs.stat(new URL('api/index.js', out)));
const docSize = Buffer.byteLength(doc);
console.log(`api/index.js : ${(size / 1024).toFixed(1)} Ko (dont ${(docSize / 1024).toFixed(1)} Ko d'interface inlinée)`);
