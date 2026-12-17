/* Authentification minimale mais réelle : mot de passe + sessions en base.
   Aucune dépendance externe (node:crypto uniquement).
   Variables d'environnement :
     ADMIN_USER      (défaut « admin »)
     ADMIN_PASSWORD  (défaut « delivra2026 », à changer en production)
     AUTH_DISABLED=1 (désactive la protection — déconseillé) */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { q, now } from './db.js';

export const AUTH_ENABLED = process.env.AUTH_DISABLED !== '1';
const ADMIN_USER = (process.env.ADMIN_USER || 'admin').trim();
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'delivra2026';
export const USING_DEFAULT_PASSWORD = !process.env.ADMIN_PASSWORD;

const COOKIE = 'delivra_sid';
const TTL_MS = 7 * 24 * 3600 * 1000;

const sha = (v) => createHash('sha256').update(String(v)).digest();

/* ------------------------------ utilitaires ----------------------------- */

export function parseCookies(header = '') {
  const out = {};
  for (const part of String(header).split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

const isHttps = (req) => (req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https';

function cookieHeader(value, { maxAge, req }) {
  const bits = [`${COOKIE}=${value}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${maxAge}`];
  if (isHttps(req)) bits.push('Secure');
  return bits.join('; ');
}

/* ------------------------------- sessions ------------------------------- */

export async function currentSession(req) {
  const sid = parseCookies(req.headers.cookie || '')[COOKIE];
  if (!sid) return null;
  const row = await q.get('SELECT * FROM sessions WHERE id = ?', sid);
  if (!row) return null;
  if (new Date(row.expires_at).getTime() < Date.now()) {
    await q.run('DELETE FROM sessions WHERE id = ?', sid);
    return null;
  }
  return { id: row.id, user: row.username };
}

export async function requireSession(req) {
  return AUTH_ENABLED ? currentSession(req) : { id: 'dev', user: ADMIN_USER };
}

export async function openSession(req, user) {
  const sid = randomBytes(24).toString('base64url');
  const expires = new Date(Date.now() + TTL_MS).toISOString();
  await q.run('DELETE FROM sessions WHERE expires_at < ?', now());
  await q.run('INSERT INTO sessions (id, username, created_at, expires_at) VALUES (?,?,?,?)',
    sid, user, now(), expires);
  return { sid, header: cookieHeader(sid, { maxAge: Math.floor(TTL_MS / 1000), req }) };
}

export async function closeSession(req) {
  const sid = parseCookies(req.headers.cookie || '')[COOKIE];
  if (sid) await q.run('DELETE FROM sessions WHERE id = ?', sid);
  return cookieHeader('', { maxAge: 0, req });
}

/* --------------------------- mot de passe / IP -------------------------- */

export function checkCredentials(user, password) {
  const a = sha(String(user || '').trim());
  const b = sha(ADMIN_USER);
  const c = sha(String(password || ''));
  const d = sha(ADMIN_PASSWORD);
  return timingSafeEqual(a, b) && timingSafeEqual(c, d);
}

const attempts = new Map(); // ip -> { n, until }
const MAX_ATTEMPTS = 8;
const WINDOW_MS = 5 * 60 * 1000;

export function loginThrottled(ip) {
  const rec = attempts.get(ip);
  if (!rec) return false;
  if (Date.now() > rec.until) { attempts.delete(ip); return false; }
  return rec.n >= MAX_ATTEMPTS;
}

export function noteLoginFailure(ip) {
  const rec = attempts.get(ip) || { n: 0, until: Date.now() + WINDOW_MS };
  rec.n += 1;
  rec.until = Date.now() + WINDOW_MS;
  attempts.set(ip, rec);
}

export function clearLoginFailures(ip) { attempts.delete(ip); }

/* -------------------------------- page --------------------------------- */

export function loginPage({ error = '', next = '/', user = ADMIN_USER } = {}) {
  return `<!doctype html><html lang="fr"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow">
<title>Delivra — connexion</title>
<style>
:root{--bg:#0b1220;--card:#111c30;--line:#22324d;--txt:#e6edf7;--muted:#8ba0bd;--acc:#34d399}
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;background:radial-gradient(1200px 600px at 20% -10%,#16294a 0%,#0b1220 55%);color:var(--txt);font:15px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI",Inter,Roboto,sans-serif}
.card{width:min(420px,92vw);background:linear-gradient(180deg,#12203a,#0f1a2e);border:1px solid var(--line);border-radius:16px;padding:28px;box-shadow:0 18px 40px -24px #000}
h1{font-size:20px;margin:0 0 4px}.muted{color:var(--muted);font-size:13px;margin:0 0 20px}
label{display:block;font-size:12px;text-transform:uppercase;letter-spacing:.08em;color:var(--muted);margin:14px 0 6px}
input{width:100%;padding:11px 12px;border-radius:10px;border:1px solid var(--line);background:#0d1728;color:var(--txt);font-size:15px}
input:focus{outline:none;border-color:var(--acc)}
button{margin-top:20px;width:100%;padding:12px;border:0;border-radius:10px;background:var(--acc);color:#06251a;font-weight:700;font-size:15px;cursor:pointer}
.err{margin-top:14px;padding:10px 12px;border-radius:10px;background:#3a1620;border:1px solid #6b2436;color:#ffc9d4;font-size:13px}
.hint{margin-top:16px;font-size:12px;color:var(--muted);border-top:1px solid var(--line);padding-top:12px}
</style></head><body>
<form class="card" method="post" action="/api/login">
  <h1>Delivra</h1>
  <p class="muted">Plateforme e-mail &amp; SMS — accès réservé.</p>
  <label for="u">Identifiant</label>
  <input id="u" name="username" value="${user}" autocomplete="username" required>
  <label for="p">Mot de passe</label>
  <input id="p" name="password" type="password" autocomplete="current-password" required>
  <input type="hidden" name="next" value="${next}">
  <button type="submit">Se connecter</button>
  ${error ? `<div class="err">${error}</div>` : ''}
  <div class="hint">Identifiants de démonstration : <code>${ADMIN_USER}</code> / <code>${USING_DEFAULT_PASSWORD ? 'delivra2026' : '••••••••'}</code></div>
</form></body></html>`;
}
