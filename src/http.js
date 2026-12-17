/* Routeur partagé : utilisé par le serveur local (server.js) et par la
   fonction serverless Vercel (api/index.js). Aucune dépendance. */
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';

import { catchUp } from './engine.js';
import {
  AUTH_ENABLED, closeSession, checkCredentials, clearLoginFailures, currentSession,
  loginPage, loginThrottled, noteLoginFailure, openSession, requireSession,
} from './auth.js';
import {
  api, html, json, readBody, consentPage, consentDonePage, unsubPage, unsubConfirm,
  trackOpen, trackClick,
} from './routes.js';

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

/* fichiers statiques : disque en local, HTML pré-inliné en serverless */
async function serveStatic(res, pathname, opts) {
  if (opts.appHtml && (pathname === '/' || pathname === '/index.html' || pathname === '/dashboard')) {
    res.writeHead(200, { 'Content-Type': MIME['.html'], 'Cache-Control': 'no-cache' });
    return res.end(opts.appHtml);
  }
  if (!opts.staticDir) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('404 — ressource introuvable');
  }
  const rel = normalize(pathname === '/' ? '/index.html' : pathname).replace(/^(\.\.[/\\])+/, '');
  const file = join(opts.staticDir, rel);
  if (!file.startsWith(opts.staticDir)) return json(res, 403, { error: 'forbidden' });
  try {
    const data = await readFile(file);
    res.writeHead(200, { 'Content-Type': MIME[extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(data);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('404 — ressource introuvable');
  }
}

const PUBLIC_API = new Set(['/api/health', '/api/login', '/api/logout', '/api/me', '/api/public/consent']);
const PUBLIC_PREFIX = ['/c/', '/u/', '/t/', '/login', '/favicon', '/logo'];

async function handleAuthRoutes(req, res, pathname, url) {
  if (pathname === '/login' && req.method === 'GET') {
    const next = url.searchParams.get('next') || '/';
    return html(res, 200, loginPage({ next: next.startsWith('/') ? next : '/' }));
  }

  if (pathname === '/api/login' && req.method === 'POST') {
    const ip = (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket?.remoteAddress || '?';
    if (loginThrottled(ip)) {
      return json(res, 429, { error: 'trop_de_tentatives', detail: 'Réessayez dans 5 minutes.' });
    }
    const body = await readBody(req);
    if (!checkCredentials(body.username, body.password)) {
      noteLoginFailure(ip);
      const wantsHtml = String(req.headers.accept || '').includes('text/html')
        && !String(req.headers['content-type'] || '').includes('application/json');
      if (wantsHtml) {
        return html(res, 401, loginPage({ error: 'Identifiant ou mot de passe incorrect.', next: body.next || '/' }));
      }
      return json(res, 401, { error: 'identifiants_invalides' });
    }
    clearLoginFailures(ip);
    const { sid, header } = await openSession(req, String(body.username).trim());
    const next = String(body.next || '').startsWith('/') ? String(body.next) : '/';
    const wantsHtml = String(req.headers.accept || '').includes('text/html')
      && !String(req.headers['content-type'] || '').includes('application/json');
    if (wantsHtml) {
      res.writeHead(303, { 'Set-Cookie': header, Location: next, 'Cache-Control': 'no-store' });
      return res.end();
    }
    return json(res, 200, { ok: true, user: String(body.username).trim(), token: sid }, { 'Set-Cookie': header });
  }

  if (pathname === '/api/logout' && (req.method === 'POST' || req.method === 'GET')) {
    const header = await closeSession(req);
    if (req.method === 'GET') {
      res.writeHead(303, { 'Set-Cookie': header, Location: '/login', 'Cache-Control': 'no-store' });
      return res.end();
    }
    return json(res, 200, { ok: true }, { 'Set-Cookie': header });
  }

  if (pathname === '/api/me' && req.method === 'GET') {
    const s = await currentSession(req);
    return json(res, 200, { authenticated: Boolean(s), user: s?.user || null, auth_enabled: AUTH_ENABLED });
  }

  return null;
}

const isPublic = (pathname) => PUBLIC_API.has(pathname)
  || PUBLIC_PREFIX.some((p) => pathname === p || pathname.startsWith(p));

export async function handleRequest(req, res, opts = {}) {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const pathname = url.pathname;

  try {
    // rattrapage des envois planifiés (indispensable hors processus long-lived)
    if (req.method !== 'OPTIONS') await catchUp();

    const authResponse = await handleAuthRoutes(req, res, pathname, url);
    if (authResponse !== null) return authResponse;

    // tout /api/* (sauf exceptions publiques) exige une session valide
    if (pathname.startsWith('/api/') && !isPublic(pathname)) {
      const session = await requireSession(req);
      if (!session) return json(res, 401, { error: 'authentification_requise', login: '/login' });
    }

    for (const [method, pattern] of API_ROUTES) {
      const params = match(pattern, pathname);
      if (params && method === req.method) return await api(req, res, pattern, params);
    }

    if (pathname.startsWith('/c/') && req.method === 'GET') return html(res, 200, await consentPage(pathname.slice(3)));
    if (pathname.startsWith('/u/')) {
      const token = pathname.slice(3);
      if (req.method === 'POST') {
        await unsubConfirm(token, req);
        return html(res, 200, await unsubPage(token, true));
      }
      return html(res, 200, await unsubPage(token, false));
    }
    if (pathname.startsWith('/t/o/') && req.method === 'GET') {
      const gif = await trackOpen(pathname.slice(5).replace(/\.gif$/, ''));
      res.writeHead(200, { 'Content-Type': 'image/gif', 'Cache-Control': 'no-store, no-cache, must-revalidate', 'Content-Length': gif.length });
      return res.end(gif);
    }
    if (pathname.startsWith('/t/c/') && req.method === 'GET') {
      const target = await trackClick(pathname.slice(5));
      res.writeHead(302, { Location: target, 'Cache-Control': 'no-store' });
      return res.end();
    }

    if (req.method === 'GET' && AUTH_ENABLED && !isPublic(pathname)) {
      const session = await currentSession(req);
      if (!session) {
        const next = encodeURIComponent(pathname + (url.search || ''));
        res.writeHead(302, { Location: `/login?next=${next}`, 'Cache-Control': 'no-store' });
        return res.end();
      }
    }

    if (req.method === 'GET') return await serveStatic(res, pathname, opts);
    return json(res, 405, { error: 'methode_non_supportee' });
  } catch (err) {
    console.error('[erreur]', err);
    return json(res, 500, { error: 'erreur_serveur', detail: String(err.message || err) });
  }
}
