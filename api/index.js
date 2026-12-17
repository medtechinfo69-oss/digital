/* Entrée serverless (Vercel).
   Toutes les requêtes arrivent ici via la réécriture définie dans vercel.json :
   le chemin d'origine est transmis dans le paramètre `__p`. */
import { migrate, q } from '../src/db.js';
import { seedFresh } from '../src/seed.js';
import { handleRequest } from '../src/http.js';
import { INDEX_HTML } from '../src/web.js';

let booted = false;

function boot() {
  if (booted) return;
  migrate();
  if (!q.get('SELECT COUNT(*) AS n FROM senders').n) seedFresh();
  booted = true;
}

export default async function handler(req, res) {
  try {
    boot();

    const incoming = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const original = incoming.searchParams.get('__p')
      || req.headers['x-vercel-original-path']
      || req.headers['x-original-path'];

    if (original) {
      const params = new URLSearchParams(incoming.searchParams);
      params.delete('__p');
      const qs = params.toString();
      req.url = original + (qs ? `?${qs}` : '');
    } else if (!req.url.startsWith('/api/') && req.url !== '/' && !req.url.startsWith('/c/')
      && !req.url.startsWith('/u/') && !req.url.startsWith('/t/')) {
      // cas dégradé : la réécriture n'a pas transmis le chemin
      req.url = '/';
    }

    return await handleRequest(req, res, { appHtml: INDEX_HTML });
  } catch (err) {
    console.error('[fatal]', err);
    res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: 'boot_failed', detail: String(err.message || err) }));
  }
}
