/* Entrée serverless (Vercel).
   Toutes les requêtes arrivent ici via la réécriture définie dans vercel.json :
   le chemin d'origine est transmis dans le paramètre `__p`.
   La base est PostgreSQL (Supabase) en production, avec repli SQLite si la
   connexion échoue — l'application reste utilisable dans les deux cas. */
import { initDb, storageInfo } from '../src/db.js';
import { seedFresh } from '../src/seed.js';
import { ensureAdminUser } from '../src/auth.js';
import { handleRequest } from '../src/http.js';
import { INDEX_HTML } from '../src/web.js';

let booting = null;

function boot() {
  if (!booting) {
    booting = initDb({ seed: seedFresh }).then(async () => {
      const created = await ensureAdminUser();
      if (created) console.log('[boot] compte administrateur créé');
    }).catch((err) => {
      console.error('[boot]', err);
      throw err;
    });
  }
  return booting;
}

export default async function handler(req, res) {
  try {
    await boot();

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
      req.url = '/';
    }

    return await handleRequest(req, res, { appHtml: INDEX_HTML });
  } catch (err) {
    console.error('[fatal]', err);
    res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: 'boot_failed', detail: String(err.message || err), storage: storageInfo() }));
  }
}
