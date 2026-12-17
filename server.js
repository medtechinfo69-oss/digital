import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { migrate, q } from './src/db.js';
import { seedFresh } from './src/seed.js';
import { clearTimers } from './src/engine.js';
import {
  api, html, json, consentPage, consentDonePage, unsubPage, unsubConfirm,
  trackOpen, trackClick,
} from './src/routes.js';

migrate();
// les campagnes « running » ne survivent pas à un redémarrage : on les remet en pause proprement
const interrupted = q.run("UPDATE campaigns SET status='paused' WHERE status='running'");
if (interrupted.changes) console.log(`→ ${interrupted.changes} campagne(s) interrompue(s) remise(s) en pause`);
if (!q.get('SELECT COUNT(*) AS n FROM senders').n) {
  seedFresh();
  console.log('→ base vide : jeu de démonstration chargé');
}

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';
const PUBLIC = new URL('./public/', import.meta.url).pathname;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.png': 'image/png',
};

const API_ROUTES = [
  ['GET', '/api/health'],
  ['GET', '/api/overview'],
  ['GET', '/api/campaigns'],
  ['POST', '/api/campaigns'],
  ['GET', '/api/campaigns/:id/stats'],
  ['POST', '/api/campaigns/:id/start'],
  ['POST', '/api/campaigns/:id/pause'],
  ['POST', '/api/campaigns/:id/resume'],
  ['GET', '/api/senders'],
  ['POST', '/api/senders'],
  ['PATCH', '/api/senders/:id'],
  ['DELETE', '/api/senders/:id'],
  ['GET', '/api/templates'],
  ['POST', '/api/templates'],
  ['GET', '/api/contacts'],
  ['POST', '/api/contacts/import'],
  ['POST', '/api/contacts/:id/suppress'],
  ['GET', '/api/leads'],
  ['GET', '/api/leads.csv'],
  ['GET', '/api/sample-link'],
  ['GET', '/api/suppression'],
  ['GET', '/api/events'],
  ['GET', '/api/deliverability'],
  ['POST', '/api/simulate/complaint'],
  ['POST', '/api/simulate/unsub'],
  ['GET', '/api/consent-texts'],
  ['POST', '/api/consent-texts'],
  ['POST', '/api/reset'],
  ['POST', '/api/public/consent'],
];

function match(pattern, path) {
  const a = pattern.split('/');
  const b = path.split('/');
  if (a.length !== b.length) return null;
  const params = {};
  for (let i = 0; i < a.length; i++) {
    if (a[i].startsWith(':')) params[a[i].slice(1)] = decodeURIComponent(b[i]);
    else if (a[i] !== b[i]) return null;
  }
  return params;
}

async function serveStatic(res, pathname) {
  const rel = normalize(pathname === '/' ? '/index.html' : pathname).replace(/^(\.\.[/\\])+/, '');
  const file = join(PUBLIC, rel);
  if (!file.startsWith(PUBLIC)) return json(res, 403, { error: 'forbidden' });
  try {
    const data = await readFile(file);
    res.writeHead(200, { 'Content-Type': MIME[extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(data);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('404 — ressource introuvable');
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const pathname = url.pathname;

  try {
    for (const [method, pattern] of API_ROUTES) {
      const params = match(pattern, pathname);
      if (params && method === req.method) return await api(req, res, pattern, params);
    }

    if (pathname.startsWith('/c/') && req.method === 'GET') return html(res, 200, consentPage(pathname.slice(3)));
    if (pathname.startsWith('/u/')) {
      const token = pathname.slice(3);
      if (req.method === 'POST') {
        unsubConfirm(token, req);
        return html(res, 200, unsubPage(token, true));
      }
      return html(res, 200, unsubPage(token, false));
    }
    if (pathname.startsWith('/t/o/') && req.method === 'GET') {
      const gif = trackOpen(pathname.slice(5).replace(/\.gif$/, ''));
      res.writeHead(200, { 'Content-Type': 'image/gif', 'Cache-Control': 'no-store, no-cache, must-revalidate', 'Content-Length': gif.length });
      return res.end(gif);
    }
    if (pathname.startsWith('/t/c/') && req.method === 'GET') {
      const target = trackClick(pathname.slice(5));
      res.writeHead(302, { Location: target, 'Cache-Control': 'no-store' });
      return res.end();
    }

    if (req.method === 'GET') return await serveStatic(res, pathname);
    return json(res, 405, { error: 'methode_non_supportee' });
  } catch (err) {
    console.error('[erreur]', err);
    return json(res, 500, { error: 'erreur_serveur', detail: String(err.message || err) });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`\n  Delivra — prototype localhost`);
  console.log(`  → http://localhost:${PORT}`);
  console.log(`  transport e-mail : ${process.env.MAIL_TRANSPORT || 'mock'} | SMS : ${process.env.SMS_PROVIDER || 'mock'}\n`);
});

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => { clearTimers(); server.close(() => process.exit(0)); });
}
