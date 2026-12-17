/* Routeur partagé : utilisé par le serveur local (server.js) et par la
   fonction serverless Vercel (api/index.js). Aucune dépendance. */
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';

import { catchUp, runningCampaigns } from './engine.js';
import { q, setSetting } from './db.js';
import { runSelfCheck } from './selfcheck.js';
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
  ['GET', '/api/account'],
  ['POST', '/api/account/password'],
  ['GET', '/api/users'],
  ['POST', '/api/users'],
  ['DELETE', '/api/users/:id'],
  ['POST', '/api/users/:id/password'],
  ['POST', '/api/maintenance/purge'],
  ['GET', '/api/overview'],
  ['GET', '/api/campaigns'],
  ['POST', '/api/campaigns'],
  ['GET', '/api/campaigns/:id/stats'],
  ['PATCH', '/api/campaigns/:id'],
  ['DELETE', '/api/campaigns/:id'],
  ['POST', '/api/campaigns/:id/duplicate'],
  ['POST', '/api/campaigns/:id/start'],
  ['POST', '/api/campaigns/:id/pause'],
  ['POST', '/api/campaigns/:id/resume'],
  ['GET', '/api/senders'],
  ['POST', '/api/senders'],
  ['PATCH', '/api/senders/:id'],
  ['DELETE', '/api/senders/:id'],
  ['GET', '/api/templates'],
  ['POST', '/api/templates'],
  ['PATCH', '/api/templates/:id'],
  ['DELETE', '/api/templates/:id'],
  ['GET', '/api/contacts'],
  ['GET', '/api/contacts.csv'],
  ['POST', '/api/contacts/import'],
  ['POST', '/api/contacts/:id/suppress'],
  ['POST', '/api/contacts/:id/restore'],
  ['GET', '/api/leads'],
  ['GET', '/api/leads.csv'],
  ['GET', '/api/sample-link'],
  ['GET', '/api/suppression'],
  ['GET', '/api/events'],
  ['POST', '/api/alerts/:id/resolve'],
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

const PUBLIC_API = new Set(['/api/health', '/api/login', '/api/logout', '/api/me',
  '/api/public/consent', '/api/cron/pump']);
const PUBLIC_PREFIX = ['/c/', '/u/', '/t/', '/login', '/favicon', '/logo', '/app.js', '/styles.css'];

/* Déclencheur d'envoi pour un planificateur externe (Vercel Cron, cron-job.org…).
   Authentification par jeton partagé ; sans CRON_SECRET défini, la route est
   réservée aux sessions authentifiées pour ne pas ouvrir de porte dérobée. */
async function handleCronRoute(req, res, pathname, url) {
  if (pathname !== '/api/cron/pump' || !['GET', 'POST'].includes(req.method)) return null;
  const secret = process.env.CRON_SECRET || '';
  const bearer = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  const provided = bearer || url.searchParams.get('key') || String(req.headers['x-cron-secret'] || '');
  const byToken = Boolean(secret) && provided === secret;
  if (!byToken) {
    // repli : une session administrateur peut toujours déclencher le moteur
    const session = await currentSession(req);
    if (!session) return json(res, 401, { error: secret ? 'jeton_invalide' : 'authentification_requise' });
    if (session.role !== 'admin') return json(res, 403, { error: 'role_insuffisant' });
  }
  await catchUp();
  // ménage quotidien : événements anciens, alertes traitées, sessions expirées
  const days = Math.max(Number(process.env.RETENTION_DAYS) || 180, 7);
  const cutoff = new Date(Date.now() - days * 86400000).toISOString();
  await q.deleteOldEvents(cutoff);
  return json(res, 200, {
    ok: true, running: runningCampaigns(), retention_days: days, ts: new Date().toISOString(),
  });
}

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
    return json(res, 200, {
      authenticated: Boolean(s), user: s?.user || null, role: s?.role || null, auth_enabled: AUTH_ENABLED,
    });
  }

  return null;
}

const isPublic = (pathname) => PUBLIC_API.has(pathname)
  || PUBLIC_PREFIX.some((p) => pathname === p || pathname.startsWith(p));

const CSP = "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; "
  + "script-src 'self' 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'";

function securityHeaders(req, res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'geolocation=(), microphone=(), camera=()');
  res.setHeader('Content-Security-Policy', CSP);
  if ((req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https') {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
}

/* Appel interne : rejoue une requête à travers le routeur réel, sans réseau.
   Utilisé par le diagnostic de production (/api/selfcheck). */
function internalCall(method, path, { body = null, cookie = '' } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body ? [Buffer.from(JSON.stringify(body))] : [];
    const request = {
      url: path,
      method,
      headers: {
        host: 'selfcheck.internal',
        accept: 'application/json',
        ...(body ? { 'content-type': 'application/json' } : {}),
        ...(cookie ? { cookie } : {}),
      },
      socket: { remoteAddress: '127.0.0.1' },
      [Symbol.asyncIterator]: async function* iterator() { for (const chunk of payload) yield chunk; },
    };
    const chunks = [];
    const response = {
      statusCode: 200,
      headers: {},
      setHeader(key, value) { this.headers[String(key).toLowerCase()] = value; return this; },
      getHeader(key) { return this.headers[String(key).toLowerCase()]; },
      writeHead(code, headers = {}) {
        this.statusCode = code;
        for (const [key, value] of Object.entries(headers)) this.headers[String(key).toLowerCase()] = value;
        return this;
      },
      end(chunk) {
        if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk));
        const text = chunks.join('');
        let data = null;
        try { data = JSON.parse(text); } catch { data = null; }
        resolve({ status: this.statusCode, headers: this.headers, text, data });
      },
      on() {}, once() {}, removeListener() {},
    };
    Promise.resolve(handleRequest(request, response, { skipPump: true })).catch(reject);
  });
}

/* Diagnostic de production : protégé par le jeton d'exploitation (CRON_SECRET)
   ou par une session administrateur. Exécute le parcours de chaque menu sur la
   base réellement configurée, puis nettoie ses écritures. */
let selfCheckRunning = false;

async function handleSelfCheckRoute(req, res, pathname, url) {
  if (!(pathname === '/api/selfcheck' || pathname.startsWith('/api/selfcheck/')) || !['GET', 'POST'].includes(req.method)) return null;
  // jeton accepté en chemin (/api/selfcheck/<jeton>), en en-tête ou en paramètre
  const pathToken = pathname.startsWith('/api/selfcheck/') ? decodeURIComponent(pathname.slice('/api/selfcheck/'.length)) : '';
  const secret = String(process.env.CRON_SECRET || '');
  const bearer = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  const provided = pathToken || bearer || url.searchParams.get('key') || String(req.headers['x-cron-secret'] || '');
  let cookie = '';
  let temporarySid = null;

  if (secret && provided === secret) {
    const { sid, header } = await openSession({ headers: {} }, 'admin');
    temporarySid = sid;
    cookie = header.split(';')[0];
    // mémorisé : une exécution interrompue sera nettoyée au diagnostic suivant
    await setSetting('selfcheck.session', sid).catch(() => {});
  } else {
    const session = await currentSession(req);
    if (!session) return json(res, 401, { error: 'authentification_requise' });
    if (session.role !== 'admin') return json(res, 403, { error: 'role_insuffisant', detail: 'Diagnostic réservé aux administrateurs.' });
    cookie = String(req.headers.cookie || '');
  }

  if (selfCheckRunning) return json(res, 429, { error: 'diagnostic_en_cours' });
  selfCheckRunning = true;
  try {
    const report = await runSelfCheck(internalCall, { cookie, secret });
    // trace d'exploitation : dernier diagnostic consultable dans l'onglet Compte
    await setSetting('selfcheck.last', {
      ok: report.ok, passed: report.passed, failed: report.failed, menus: report.menus,
      ms: report.ms, ts: report.ts, failures: (report.checks || []).filter((c) => !c.ok).map((c) => `${c.menu} · ${c.label}`),
    }).catch(() => {});
    if (url.searchParams.get('summary') === '1') {
      return json(res, 200, {
        ok: report.ok, passed: report.passed, failed: report.failed, menus: report.menus,
        ms: report.ms, storage: report.storage, config: report.config, ts: report.ts,
        failures: (report.checks || []).filter((c) => !c.ok).map((c) => `${c.menu} · ${c.label} : ${c.detail}`),
      });
    }
    return json(res, 200, report);
  } catch (err) {
    console.error('[selfcheck]', err);
    await setSetting('selfcheck.last', { ok: false, error: String(err?.message || err), ts: new Date().toISOString() }).catch(() => {});
    return json(res, 500, { ok: false, error: 'diagnostic_echoue', detail: String(err?.message || err) });
  } finally {
    selfCheckRunning = false;
    if (temporarySid) {
      await q.run('DELETE FROM sessions WHERE id = ?', temporarySid);
      await setSetting('selfcheck.session', null).catch(() => {});
    }
  }
}

export async function handleRequest(req, res, opts = {}) {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const pathname = url.pathname;
  securityHeaders(req, res);

  try {
    // rattrapage des envois planifiés (indispensable hors processus long-lived)
    if (req.method !== 'OPTIONS' && !opts.skipPump) await catchUp();

    const selfCheckResponse = await handleSelfCheckRoute(req, res, pathname, url);
    if (selfCheckResponse !== null) return selfCheckResponse;

    const cronResponse = await handleCronRoute(req, res, pathname, url);
    if (cronResponse !== null) return cronResponse;

    const authResponse = await handleAuthRoutes(req, res, pathname, url);
    if (authResponse !== null) return authResponse;

    // tout /api/* (sauf exceptions publiques) exige une session valide
    if (pathname.startsWith('/api/') && !isPublic(pathname)) {
      const current = await currentSession(req);
      if (!current) return json(res, 401, { error: 'authentification_requise', login: '/login' });
    }

    const session = await requireSession(req);

    // un compte en lecture seule ne peut pas modifier l'état
    if (pathname.startsWith('/api/') && session && session.role !== 'admin'
      && req.method !== 'GET' && !pathname.startsWith('/api/account')
      && !pathname.startsWith('/api/logout')) {
      return json(res, 403, { error: 'lecture_seule', detail: 'Ce compte est en consultation.' });
    }

    for (const [method, pattern] of API_ROUTES) {
      const params = match(pattern, pathname);
      if (params && method === req.method) return await api(req, res, pattern, params, session);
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
