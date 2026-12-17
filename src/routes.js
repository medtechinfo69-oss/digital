import { q, now, logEvent, raiseAlert, suppress, getSetting, setSetting, storageInfo } from './db.js';
import {
  startCampaign, pauseCampaign, resumeCampaign, recordConsentProof, getConsentTexts,
  consentHash, publicUrl, runningCampaigns,
} from './engine.js';
import { transport } from './transports.js';
import { seedFresh } from './seed.js';
import { changePassword, createUser, deleteUser, listUsers, resetUserPassword } from './auth.js';

/* ----------------------------- utilitaires ----------------------------- */

export const json = (res, status, data, headers = {}) => {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body),
    ...headers,
  });
  res.end(body);
};

export const html = (res, status, body, headers = {}) => {
  res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
  res.end(body);
};

export async function readBody(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  if (!chunks.length) return {};
  const raw = Buffer.concat(chunks).toString('utf8');
  const type = req.headers['content-type'] || '';
  if (type.includes('application/json')) {
    try { return JSON.parse(raw); } catch { return {}; }
  }
  return Object.fromEntries(new URLSearchParams(raw));
}

const BASE_URL_PUBLIC = process.env.BASE_URL || `http://localhost:${process.env.PORT || 3000}`;
const pct = (a, b) => (b > 0 ? +((a / b) * 100).toFixed(2) : 0);
const clientIp = (req) => {
  const fwd = req.headers['x-forwarded-for'];
  const ip = Array.isArray(fwd) ? fwd[0] : (fwd || '').split(',')[0].trim() || req.socket.remoteAddress || '';
  return ip.replace('::ffff:', '') || '0.0.0.0';
};

/* ------------------------------- KPI -------------------------------- */

async function channelKpis(channel) {
  const m = await q.get(
    `SELECT COUNT(*) AS total,
            SUM(CASE WHEN sent_at IS NOT NULL THEN 1 ELSE 0 END) AS sent,
            SUM(CASE WHEN delivered_at IS NOT NULL THEN 1 ELSE 0 END) AS delivered,
            SUM(CASE WHEN bounced_at IS NOT NULL THEN 1 ELSE 0 END) AS bounced,
            SUM(CASE WHEN opened_at IS NOT NULL THEN 1 ELSE 0 END) AS opened,
            SUM(CASE WHEN clicked_at IS NOT NULL THEN 1 ELSE 0 END) AS clicked,
            SUM(CASE WHEN consent_link_at IS NOT NULL THEN 1 ELSE 0 END) AS consent_link,
            SUM(CASE WHEN consent_at IS NOT NULL THEN 1 ELSE 0 END) AS leads,
            SUM(CASE WHEN complained_at IS NOT NULL THEN 1 ELSE 0 END) AS complaints
     FROM messages WHERE channel = ?`,
    channel,
  ) || {};
  const unsub = (await q.get(
    `SELECT COUNT(*) AS n FROM events WHERE type = 'unsub' AND channel = ?`, channel,
  ))?.n || 0;
  const blocked = (await q.get(
    `SELECT COUNT(*) AS n FROM events WHERE type = 'blocked' AND channel = ?`, channel,
  ))?.n || 0;
  const delivered = m.delivered || 0;
  return {
    channel,
    total: m.total || 0,
    sent: m.sent || 0,
    delivered,
    bounced: m.bounced || 0,
    opened: m.opened || 0,
    clicked: m.clicked || 0,
    consent_link: m.consent_link || 0,
    leads: m.leads || 0,
    complaints: m.complaints || 0,
    unsub: unsub || 0,
    blocked: blocked || 0,
    open_rate: pct(m.opened || 0, delivered),
    ctr: pct(m.clicked || 0, delivered),
    lead_rate: pct(m.leads || 0, delivered),
    bounce_rate: pct(m.bounced || 0, m.sent || 0),
    complaint_rate: pct(m.complaints || 0, m.sent || 0),
    unsub_rate: pct(unsub || 0, m.sent || 0),
    funnel: [
      { step: 'Envoyés', value: m.sent || 0 },
      { step: 'Délivrés', value: delivered },
      { step: 'Ouverts', value: m.opened || 0 },
      { step: 'Clics', value: m.clicked || 0 },
      { step: 'Page consentement', value: m.consent_link || 0 },
      { step: 'Leads qualifiés', value: m.leads || 0 },
    ],
  };
}

async function timeseries(minutes = 30) {
  const buckets = [];
  const t = Date.now();
  for (let i = minutes - 1; i >= 0; i--) {
    const start = new Date(t - i * 60000);
    const key = start.toISOString().slice(0, 16);
    buckets.push({ key, label: start.toISOString().slice(11, 16), sent: 0, open: 0, click: 0, lead: 0 });
  }
  const map = new Map(buckets.map((b) => [b.key, b]));
  const rows = await q.all(
    `SELECT substr(created_at,1,16) AS k, type, COUNT(*) AS n FROM events
     WHERE created_at >= ? AND type IN ('sent','open','click','consent') GROUP BY k, type`,
    new Date(t - minutes * 60000).toISOString(),
  );
  for (const r of rows) {
    const b = map.get(r.k);
    if (!b) continue;
    if (r.type === 'sent') b.sent = r.n;
    if (r.type === 'open') b.open = r.n;
    if (r.type === 'click') b.click = r.n;
    if (r.type === 'lead' || r.type === 'consent') b.lead = r.n;
  }
  return buckets;
}

import { createHash } from 'node:crypto';

/* Résumé d'exploitation exposé par /api/health (aucun secret, seulement des empreintes). */
export function opsSummary() {
  const fingerprint = (value) => (value
    ? createHash('sha256').update(String(value)).digest('hex').slice(0, 8)
    : null);
  return {
    empreinte_jeton: fingerprint(process.env.CRON_SECRET),
    planificateur: process.env.CRON_SECRET ? 'cron_secret' : 'session_admin',
    conservation_jours: Math.max(Number(process.env.RETENTION_DAYS) || 180, 7),
    base: process.env.DATABASE_URL ? 'postgresql' : 'sqlite',
    schema: process.env.DB_SCHEMA || 'public',
    plateforme: process.env.VERCEL ? 'vercel' : 'node',
  };
}

export async function overview() {
  const email = await channelKpis('email');
  const sms = await channelKpis('sms');

  const senders = await q.all(`
    SELECT s.*,
      (SELECT COUNT(*) FROM messages m WHERE m.sender_id = s.id AND m.sent_at IS NOT NULL) AS sent,
      (SELECT COUNT(*) FROM messages m WHERE m.sender_id = s.id AND m.complained_at IS NOT NULL) AS complaints,
      (SELECT COUNT(*) FROM messages m WHERE m.sender_id = s.id AND m.bounced_at IS NOT NULL) AS bounces
    FROM senders s ORDER BY s.channel, s.id`);

  const ips = await q.all(`
    SELECT egress_ip AS ip,
           COUNT(*) AS sent,
           SUM(CASE WHEN complained_at IS NOT NULL THEN 1 ELSE 0 END) AS complaints,
           SUM(CASE WHEN bounced_at IS NOT NULL THEN 1 ELSE 0 END) AS bounces,
           SUM(CASE WHEN opened_at IS NOT NULL THEN 1 ELSE 0 END) AS opens,
           SUM(CASE WHEN delivered_at IS NOT NULL THEN 1 ELSE 0 END) AS delivered
    FROM messages WHERE egress_ip IS NOT NULL GROUP BY egress_ip ORDER BY sent DESC`);

  const campaigns = await q.all(`
    SELECT c.*,
      (SELECT COUNT(*) FROM messages m WHERE m.campaign_id = c.id) AS total,
      (SELECT COUNT(*) FROM messages m WHERE m.campaign_id = c.id AND m.status = 'queued') AS remaining,
      (SELECT COUNT(*) FROM messages m WHERE m.campaign_id = c.id AND m.sent_at IS NOT NULL) AS sent,
      (SELECT COUNT(*) FROM messages m WHERE m.campaign_id = c.id AND m.consent_at IS NOT NULL) AS leads,
      (SELECT m.token FROM messages m WHERE m.campaign_id = c.id ORDER BY m.id DESC LIMIT 1) AS sample_token
    FROM campaigns c ORDER BY c.id DESC`);

  const contacts = await q.get(`
    SELECT COUNT(*) AS total,
      SUM(CASE WHEN consent_state='optin' THEN 1 ELSE 0 END) AS optin,
      SUM(CASE WHEN consent_state='ack' THEN 1 ELSE 0 END) AS ack,
      SUM(CASE WHEN suppressed=1 THEN 1 ELSE 0 END) AS suppressed,
      SUM(CASE WHEN legal_basis='aucune' AND consent_state='none' THEN 1 ELSE 0 END) AS sans_base
    FROM contacts`) || {};

  const alerts = await q.all('SELECT * FROM alerts WHERE resolved = 0 ORDER BY id DESC LIMIT 12');
  const suppression = await q.get('SELECT COUNT(*) AS n FROM suppression') || { n: 0 };

  return {
    email, sms,
    global: {
      leads: email.leads + sms.leads,
      complaints: email.complaints + sms.complaints,
      unsub: email.unsub + sms.unsub,
      sent: email.sent + sms.sent,
      suppressed: suppression.n,
      contacts: contacts.total || 0,
      optin: contacts.optin || 0,
      ack: contacts.ack || 0,
      sans_base: contacts.sans_base || 0,
    },
    senders, ips, campaigns, alerts,
    timeseries: await timeseries(30),
    running: await runningCampaigns(),
    transport: transport.mode,
    generated_at: now(),
  };
}

/* --------------------------- pages publiques -------------------------- */

const layout = (title, inner) => `<!doctype html><html lang="fr"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow">
<title>${title}</title>
<style>
:root{--bg:#0b1220;--card:#111c30;--line:#22324d;--txt:#e6edf7;--muted:#8ba0bd;--acc:#34d399;--acc2:#60a5fa;--warn:#fbbf24}
*{box-sizing:border-box}body{margin:0;background:radial-gradient(1200px 600px at 20% -10%,#16294a 0%,#0b1220 55%);color:var(--txt);font:15px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI",Inter,Roboto,sans-serif}
.wrap{max-width:720px;margin:0 auto;padding:32px 20px 64px}
.card{background:linear-gradient(180deg,#12203a,#0f1a2e);border:1px solid var(--line);border-radius:16px;padding:24px;margin-bottom:18px;box-shadow:0 18px 40px -24px #000}
h1{font-size:22px;margin:0 0 6px}h2{font-size:15px;text-transform:uppercase;letter-spacing:.08em;color:var(--muted);margin:0 0 12px}
p{color:#c7d4e6;margin:0 0 12px}.muted{color:var(--muted);font-size:13px}
label.opt{display:flex;gap:12px;padding:16px;border:1px solid var(--line);border-radius:12px;margin-bottom:12px;cursor:pointer;background:#0e1930}
label.opt:hover{border-color:#2f4a72}label.opt input{margin-top:3px;width:18px;height:18px;accent-color:var(--acc);flex:none}
label.opt strong{display:block;margin-bottom:4px}
button{background:linear-gradient(180deg,#34d399,#10b981);color:#04140e;border:0;border-radius:10px;padding:13px 20px;font-weight:700;font-size:15px;cursor:pointer;width:100%}
button:disabled{opacity:.45;cursor:not-allowed}
.badge{display:inline-block;padding:3px 9px;border-radius:999px;font-size:11px;font-weight:700;letter-spacing:.04em}
.b-ok{background:#0c2f24;color:#4ade80;border:1px solid #1c5f45}.b-warn{background:#33270c;color:#fbbf24;border:1px solid #6b5216}
a{color:var(--acc2)}code{background:#0a1526;padding:2px 6px;border-radius:6px;font-size:12px;word-break:break-all}
.kv{display:grid;grid-template-columns:150px 1fr;gap:6px 12px;font-size:13px;margin-top:8px}
.kv div:nth-child(odd){color:var(--muted)}
</style></head><body><div class="wrap">${inner}
<p class="muted" style="margin-top:24px">Prototype — page publique du parcours prospect. Aucune donnée n'est transmise à un tiers.</p>
</div></body></html>`;

export async function consentPage(token) {
  const CONSENT_TEXTS = await getConsentTexts();
  const msg = await q.get('SELECT * FROM messages WHERE token = ?', token);
  if (!msg) return layout('Lien invalide', `<div class="card"><h1>Lien invalide ou expiré</h1><p>Ce lien de campagne n'existe pas ou a été révoqué.</p></div>`);
  const contact = await q.get('SELECT * FROM contacts WHERE id = ?', msg.contact_id);
  const campaign = await q.get('SELECT * FROM campaigns WHERE id = ?', msg.campaign_id);
  const already = await q.get("SELECT * FROM consent_events WHERE token = ? AND purpose = 'partenaire_optin' ORDER BY id LIMIT 1", token);

  const body = `
  <div class="card">
    <h1>Votre comparatif mutuelle 2026</h1>
    <p class="muted">Campagne « ${campaign?.name || '—'} » · destinataire ${contact?.email || '—'}</p>
    ${already ? `<p><span class="badge b-ok">CONSENTEMENT DÉJÀ ENREGISTRÉ</span> le ${new Date(already.created_at).toLocaleString('fr-FR')}</p>` : ''}
  </div>

  <form method="post" action="/api/public/consent" class="card" id="f">
    <h2>Étape 1 — prise de connaissance</h2>
    <label class="opt">
      <input type="checkbox" name="ack" value="1" required>
      <span>
        <strong>${CONSENT_TEXTS.context.text.split('. ')[0]}.</strong>
        <span class="muted">${CONSENT_TEXTS.context.text}</span><br>
        <span class="muted">Version ${CONSENT_TEXTS.context.version} — ${consentHash(CONSENT_TEXTS.context.text).slice(0, 16)}…</span>
      </span>
    </label>

    <h2>Étape 2 — mise en relation avec un partenaire (opt-in)</h2>
    <label class="opt">
      <input type="checkbox" name="optin" value="1">
      <span>
        <strong>${CONSENT_TEXTS.partner.text.split(' : ')[0]}</strong>
        <span class="muted">${CONSENT_TEXTS.partner.text}</span><br>
        <span class="muted">Version ${CONSENT_TEXTS.partner.version} — ${consentHash(CONSENT_TEXTS.partner.text).slice(0, 16)}…</span>
      </span>
    </label>

    <input type="hidden" name="token" value="${token}">
    <button type="submit" id="btn" disabled>Valider et accéder au comparatif</button>
    <p class="muted" style="margin-top:12px">Les deux cases sont décochées par défaut. La case 2 est facultative : sans elle, vous accédez à un comparatif générique, sans mise en relation ni rappel téléphonique.</p>
  </form>

  <div class="card">
    <h2>Vos droits</h2>
    <p class="muted">Responsable de traitement : Comparatif Mutuelle SAS. Finalité : comparatif d'assurances santé et mise en relation avec un partenaire assureur. Base légale : votre consentement (art. 6.1.a RGPD). Destinataires : partenaires assureurs sélectionnés, sous-traitants techniques. Conservation : 3 ans à compter du dernier contact. Vous disposez d'un droit d'accès, de rectification, d'effacement, d'opposition et de retrait du consentement à tout moment (dpo@comparatif-mutuelle.fr). Réclamation possible auprès de la CNIL.</p>
    <p class="muted">Preuve enregistrée à la validation : horodatage UTC, adresse IP, agent utilisateur, version et empreinte SHA-256 du texte affiché.</p>
  </div>

  <p class="muted"><a href="/u/${token}">Se désinscrire de tous nos envois</a></p>
  <script>
    const f=document.getElementById('f'), b=document.getElementById('btn');
    const upd=()=>{ b.disabled = !f.ack.checked; };
    f.addEventListener('change', upd); upd();
  </script>`;

  return layout('Comparatif mutuelle — validation', body);
}

export async function consentDonePage(result) {
  const proof = await q.get(
    "SELECT * FROM consent_events WHERE token = ? ORDER BY id DESC LIMIT 1",
    result.token || '',
  );
  const body = `
  <div class="card">
    <h1>${result.optin ? 'Merci, votre demande est enregistrée' : 'Comparatif accessible'}</h1>
    <p>${result.optin
      ? 'Votre consentement a été enregistré. Un de nos partenaires assureurs peut vous contacter par téléphone et par e-mail.'
      : 'Vous n’avez pas donné votre accord pour la mise en relation : vous pouvez consulter le comparatif générique, sans transmission à un partenaire ni rappel téléphonique.'}</p>
    <p class="muted">Référence de preuve <code>${proof?.id || '—'}</code></p>
  </div>
  <div class="card">
    <h2>Preuve de consentement conservée</h2>
    <div class="kv">
      <div>Horodatage UTC</div><div>${proof?.created_at || '—'}</div>
      <div>Adresse IP</div><div>${proof?.ip || '—'}</div>
      <div>Agent utilisateur</div><div style="word-break:break-word">${proof?.user_agent || '—'}</div>
      <div>Version du texte</div><div>${proof?.text_version || '—'}</div>
      <div>Empreinte SHA-256</div><div>${(proof?.text_hash || '').slice(0, 40)}…</div>
      <div>Finalité</div><div>${proof?.purpose || '—'}</div>
    </div>
  </div>
  <div class="card"><h2>Et maintenant ?</h2><p class="muted">Vous pouvez retirer votre consentement à tout moment depuis le lien de désinscription présent dans chaque message, ou en écrivant à dpo@comparatif-mutuelle.fr.</p></div>`;
  return layout('Consentement enregistré', body);
}

export async function unsubPage(token, done = false) {
  const msg = await q.get('SELECT * FROM messages WHERE token = ?', token);
  return layout('Désinscription', `
  <div class="card">
    <h1>${done ? 'Vous êtes désinscrit' : 'Se désinscrire'}</h1>
    <p>${done
      ? 'Votre adresse a été ajoutée à notre liste de suppression. Aucun e-mail ne vous sera plus adressé, y compris pour d’autres campagnes. La suppression est immédiate et propagée au partenaire.'
      : 'Confirmez votre désinscription. La demande est traitée immédiatement et de façon définitive.'}</p>
    ${msg ? `<p class="muted">Destinataire : ${await q.get('SELECT email FROM contacts WHERE id=?', msg.contact_id)?.email || msg.contact_id}</p>` : ''}
  </div>
  ${done ? '' : `<form method="post" action="/u/${token}" class="card">
    <button type="submit">Confirmer la désinscription</button>
    <p class="muted" style="margin-top:12px">Conforme à l'implémentation List-Unsubscribe One-Click (RFC 8058) : un POST sur cette URL désinscrit sans étape supplémentaire.</p>
  </form>`}`);
}

export async function unsubConfirm(token, req) {
  const msg = await q.get('SELECT * FROM messages WHERE token = ?', token);
  if (!msg) return { ok: false };
  const contact = await q.get('SELECT * FROM contacts WHERE id = ?', msg.contact_id);
  const value = msg.channel === 'email' ? contact.email : contact.phone;
  await suppress(msg.channel, value, msg.channel === 'email' ? 'unsubscribe' : 'stop_sms');
  await logEvent('unsub', {
    channel: msg.channel, campaignId: msg.campaign_id, messageId: msg.id, contactId: msg.contact_id,
    meta: { source: req.headers['list-unsubscribe'] ? 'one_click' : 'page', ip: clientIp(req) },
  });
  return { ok: true };
}

/* ------------------------------ tracking ------------------------------ */

export async function trackOpen(token) {
  const msg = await q.get('SELECT * FROM messages WHERE token = ?', token);
  if (msg) {
    await q.run('UPDATE messages SET opened_at = COALESCE(opened_at, ?), open_count = open_count + 1 WHERE id = ?', now(), msg.id);
    await logEvent('open', { channel: msg.channel, campaignId: msg.campaign_id, messageId: msg.id, contactId: msg.contact_id, meta: { source: 'pixel' } });
  }
  return Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');
}

export async function trackClick(token) {
  const msg = await q.get('SELECT * FROM messages WHERE token = ?', token);
  if (msg) {
    await q.run('UPDATE messages SET clicked_at = COALESCE(clicked_at, ?), click_count = click_count + 1 WHERE id = ?', now(), msg.id);
    await logEvent('click', { channel: msg.channel, campaignId: msg.campaign_id, messageId: msg.id, contactId: msg.contact_id, meta: { source: 'redirect' } });
    await q.run('UPDATE messages SET consent_link_at = COALESCE(consent_link_at, ?) WHERE id = ?', now(), msg.id);
    await logEvent('consent_link', { channel: msg.channel, campaignId: msg.campaign_id, messageId: msg.id, contactId: msg.contact_id });
  }
  return `/c/${token}`;
}

/* ------------------------------- import ------------------------------- */

async function importCsv(text) {
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  if (!lines.length) return { inserted: 0, skipped: 0, errors: ['fichier vide'] };
  const sep = (lines[0].match(/;/g) || []).length > (lines[0].match(/,/g) || []).length ? ';' : ',';
  const head = lines[0].split(sep).map((h) => h.trim().toLowerCase().replace(/^\ufeff/, ''));
  const idx = (names) => head.findIndex((h) => names.includes(h));
  const iEmail = idx(['email', 'e-mail', 'mail']);
  const iPhone = idx(['phone', 'telephone', 'téléphone', 'tel', 'mobile']);
  const iFirst = idx(['first_name', 'prenom', 'prénom']);
  const iLast = idx(['last_name', 'nom']);
  const iSource = idx(['source', 'origine']);
  if (iEmail === -1 && iPhone === -1) return { inserted: 0, skipped: 0, errors: ['colonnes email/phone absentes'] };

  let inserted = 0, skipped = 0;
  for (const line of lines.slice(1)) {
    const cells = line.split(sep).map((c) => c.trim().replace(/^"|"$/g, ''));
    const email = iEmail >= 0 ? cells[iEmail]?.toLowerCase() : null;
    const phone = iPhone >= 0 ? cells[iPhone] : null;
    if (!email && !phone) { skipped++; continue; }
    if (email && await q.get('SELECT id FROM contacts WHERE email = ?', email)) { skipped++; continue; }
    await q.run(
      `INSERT INTO contacts (email,phone,first_name,last_name,source,legal_basis,consent_state,created_at)
       VALUES (?,?,?,?,?,?, 'none', ?)`,
      email || null, phone || null, iFirst >= 0 ? cells[iFirst] : null, iLast >= 0 ? cells[iLast] : null,
      (iSource >= 0 ? cells[iSource] : 'import') || 'import', 'aucune', now(),
    );
    inserted++;
  }
  return { inserted, skipped };
}

/* ------------------------------- API ---------------------------------- */

export async function api(req, res, route, params, session = null) {
  const method = req.method;

  if (route === '/api/health') return json(res, 200, {
    ok: true, transport: transport.mode, storage: storageInfo(), ops: opsSummary(), ts: now(),
  });

  if (route === '/api/account') {
    const account = session ? await q.get('SELECT id, username, role, created_at, last_login FROM users WHERE username = ?', session.user) : null;
    return json(res, 200, {
      user: session?.user || null,
      role: session?.role || null,
      account: account || null,
      sessions: session ? (await q.get('SELECT COUNT(*) AS n FROM sessions WHERE username = ?', session.user))?.n : 0,
    });
  }
  if (route === '/api/account/password' && method === 'POST') {
    if (!session) return json(res, 401, { error: 'authentification_requise' });
    const b = await readBody(req);
    const r = await changePassword(session.user, b.current, b.next, session.id);
    return json(res, r.ok ? 200 : 400, r);
  }

  if (route === '/api/users') {
    if (method === 'GET') return json(res, 200, await listUsers());
    const b = await readBody(req);
    const r = await createUser({ username: b.username, password: b.password, role: b.role });
    return json(res, r.ok ? 201 : 400, r);
  }
  if (route === '/api/users/:id' && method === 'DELETE') {
    const r = await deleteUser(Number(params.id), session?.user);
    return json(res, r.ok ? 200 : 400, r);
  }
  if (route === '/api/users/:id/password' && method === 'POST') {
    const target = await q.get('SELECT username FROM users WHERE id = ?', Number(params.id));
    if (!target) return json(res, 404, { error: 'compte_inconnu' });
    const b = await readBody(req);
    const r = await resetUserPassword(target.username, b.password);
    return json(res, r.ok ? 200 : 400, r);
  }
  if (route === '/api/maintenance/purge' && method === 'POST') {
    const b = await readBody(req);
    const days = Math.min(Math.max(Number(b.days) || 180, 1), 3650);
    const cutoff = new Date(Date.now() - days * 86400000).toISOString();
    const ev = await q.run('DELETE FROM events WHERE created_at < ?', cutoff);
    const al = await q.run('DELETE FROM alerts WHERE resolved = 1 AND created_at < ?', cutoff);
    const se = await q.run('DELETE FROM sessions WHERE expires_at < ?', now());
    return json(res, 200, { ok: true, days, events: ev.changes, alerts: al.changes, sessions: se.changes, cutoff });
  }
  if (route === '/api/overview') return json(res, 200, await overview());

  if (route === '/api/campaigns' && method === 'GET') {
    return json(res, 200, await q.all(`SELECT c.*,
      (SELECT COUNT(*) FROM messages m WHERE m.campaign_id=c.id) total,
      (SELECT COUNT(*) FROM messages m WHERE m.campaign_id=c.id AND m.status='queued') remaining,
      (SELECT COUNT(*) FROM messages m WHERE m.campaign_id=c.id AND m.sent_at IS NOT NULL) sent,
      (SELECT COUNT(*) FROM messages m WHERE m.campaign_id=c.id AND m.consent_at IS NOT NULL) leads,
      (SELECT m.token FROM messages m WHERE m.campaign_id=c.id ORDER BY m.id DESC LIMIT 1) sample_token
      FROM campaigns c ORDER BY c.id DESC`));
  }
  if (route === '/api/campaigns' && method === 'POST') {
    const b = await readBody(req);
    const id = await q.insert(
      `INSERT INTO campaigns (name,channel,template_id,status,rate_per_min,rotate_after,sender_pool,require_consent,created_at)
       VALUES (?,?,?, 'draft', ?, ?, ?, ?, ?)`,
      b.name || 'Nouvelle campagne', b.channel || 'email', Number(b.template_id) || null,
      Number(b.rate_per_min) || 60, Number(b.rotate_after) || 50,
      JSON.stringify((b.sender_pool || []).map(Number)), b.require_consent ? 1 : 0, now(),
    );
    return json(res, 201, await q.get('SELECT * FROM campaigns WHERE id = ?', id));
  }
  if (route === '/api/campaigns/:id' && method === 'PATCH') {
    const id = Number(params.id);
    const c = await q.get('SELECT * FROM campaigns WHERE id = ?', id);
    if (!c) return json(res, 404, { error: 'campagne_inconnue' });
    const b = await readBody(req);
    await q.run('UPDATE campaigns SET name = ?, rate_per_min = ?, rotate_after = ?, require_consent = ?, sender_pool = ? WHERE id = ?',
      String(b.name ?? c.name), Number(b.rate_per_min ?? c.rate_per_min),
      Number(b.rotate_after ?? c.rotate_after), Number(b.require_consent ?? c.require_consent),
      Array.isArray(b.sender_pool) && b.sender_pool.length ? JSON.stringify(b.sender_pool.map(Number)) : c.sender_pool,
      id);
    return json(res, 200, await q.get('SELECT * FROM campaigns WHERE id = ?', id));
  }
  if (route === '/api/campaigns/:id' && method === 'DELETE') {
    const id = Number(params.id);
    const c = await q.get('SELECT * FROM campaigns WHERE id = ?', id);
    if (!c) return json(res, 404, { error: 'campagne_inconnue' });
    if (c.status === 'running') return json(res, 409, { error: 'campagne_en_cours', detail: 'Mettre en pause avant suppression.' });
    await q.run('DELETE FROM messages WHERE campaign_id = ?', id);
    await q.run('DELETE FROM campaigns WHERE id = ?', id);
    await logEvent('campaign_deleted', { channel: c.channel, meta: { campaign_id: id, name: c.name } });
    return json(res, 200, { ok: true });
  }
  if (route === '/api/campaigns/:id/duplicate' && method === 'POST') {
    const id = Number(params.id);
    const c = await q.get('SELECT * FROM campaigns WHERE id = ?', id);
    if (!c) return json(res, 404, { error: 'campagne_inconnue' });
    const newId = await q.insert(
      `INSERT INTO campaigns (name,channel,template_id,status,rate_per_min,rotate_after,sender_pool,require_consent,created_at)
       VALUES (?,?,?, 'draft', ?,?,?,?,?)`,
      `${c.name} (copie)`, c.channel, c.template_id, c.rate_per_min, c.rotate_after,
      c.sender_pool, c.require_consent, now());
    return json(res, 201, await q.get('SELECT * FROM campaigns WHERE id = ?', newId));
  }
  if (route === '/api/campaigns/:id/stats') {
    const id = Number(params.id);
    const c = await q.get('SELECT * FROM campaigns WHERE id = ?', id);
    if (!c) return json(res, 404, { error: 'campagne_inconnue' });
    const perSender = await q.all(`
      SELECT s.identity, s.egress_ip, COUNT(m.id) AS sent,
             SUM(CASE WHEN m.opened_at IS NOT NULL THEN 1 ELSE 0 END) AS opens,
             SUM(CASE WHEN m.complained_at IS NOT NULL THEN 1 ELSE 0 END) AS complaints
      FROM messages m JOIN senders s ON s.id = m.sender_id
      WHERE m.campaign_id = ? GROUP BY s.id`, id);
    return json(res, 200, { campaign: c, perSender });
  }
  if (route === '/api/campaigns/:id/start') return json(res, 200, await startCampaign(Number(params.id)));
  if (route === '/api/campaigns/:id/pause') return json(res, 200, await pauseCampaign(Number(params.id)));
  if (route === '/api/campaigns/:id/resume') return json(res, 200, await resumeCampaign(Number(params.id)));

  if (route === '/api/senders' && method === 'GET') return json(res, 200, await q.all('SELECT * FROM senders ORDER BY channel, id'));
  if (route === '/api/senders' && method === 'POST') {
    const b = await readBody(req);
    const id = await q.insert(
      `INSERT INTO senders (channel,label,provider,identity,domain,egress_ip,daily_quota,rotate_after,sent_today,warmup_day,reputation,spf_ok,dkim_ok,dmarc_ok,status,created_at)
       VALUES (?,?,?,?,?,?,?,?,0,1,80,?,?,?,?,?)`,
      b.channel || 'email', b.label || 'Nouvel expéditeur', b.provider || 'smtp', b.identity,
      b.domain || b.identity?.split('@')[1] || null, b.egress_ip || null,
      Number(b.daily_quota) || 200, Number(b.rotate_after) || 50,
      b.spf_ok ? 1 : 0, b.dkim_ok ? 1 : 0, b.dmarc_ok ? 1 : 0,
      b.status || 'active', now(),
    );
    return json(res, 201, await q.get('SELECT * FROM senders WHERE id = ?', id));
  }
  if (route === '/api/senders/:id') {
    const id = Number(params.id);
    if (method === 'PATCH') {
      const b = await readBody(req);
      const cur = await q.get('SELECT * FROM senders WHERE id = ?', id);
      if (!cur) return json(res, 404, { error: 'inconnu' });
      await q.run(
        `UPDATE senders SET label=?, status=?, daily_quota=?, rotate_after=?, reputation=?, dmarc_ok=?, spf_ok=?, dkim_ok=? WHERE id=?`,
        b.label ?? cur.label, b.status ?? cur.status, Number(b.daily_quota ?? cur.daily_quota),
        Number(b.rotate_after ?? cur.rotate_after), Number(b.reputation ?? cur.reputation),
        Number(b.dmarc_ok ?? cur.dmarc_ok), Number(b.spf_ok ?? cur.spf_ok), Number(b.dkim_ok ?? cur.dkim_ok), id,
      );
      return json(res, 200, await q.get('SELECT * FROM senders WHERE id = ?', id));
    }
    if (method === 'DELETE') { await q.run('DELETE FROM senders WHERE id = ?', id); return json(res, 200, { ok: true }); }
  }

  if (route === '/api/templates' && method === 'GET') return json(res, 200, await q.all('SELECT * FROM templates ORDER BY id DESC'));
  if (route === '/api/templates' && method === 'POST') {
    const b = await readBody(req);
    const id = await q.insert(
      `INSERT INTO templates (name,channel,subject,body_html,body_text,version,created_at) VALUES (?,?,?,?,?,?,?)`,
      b.name, b.channel || 'email', b.subject || null, b.body_html || null, b.body_text || null, b.version || 'v1', now(),
    );
    return json(res, 201, await q.get('SELECT * FROM templates WHERE id = ?', id));
  }

  if (route === '/api/templates/:id' && method === 'DELETE') {
    const id = Number(params.id);
    const used = await q.get('SELECT COUNT(*) AS n FROM campaigns WHERE template_id = ?', id);
    if (Number(used?.n)) return json(res, 409, { error: 'modele_utilise', detail: 'Ce modèle est référencé par une campagne.' });
    await q.run('DELETE FROM templates WHERE id = ?', id);
    return json(res, 200, { ok: true });
  }
  if (route === '/api/templates/:id' && method === 'PATCH') {
    const id = Number(params.id);
    const cur = await q.get('SELECT * FROM templates WHERE id = ?', id);
    if (!cur) return json(res, 404, { error: 'modele_inconnu' });
    const b = await readBody(req);
    await q.run('UPDATE templates SET name = ?, subject = ?, body_html = ?, body_text = ?, version = ? WHERE id = ?',
      String(b.name ?? cur.name), b.subject ?? cur.subject, b.body_html ?? cur.body_html,
      b.body_text ?? cur.body_text, String(b.version ?? cur.version), id);
    return json(res, 200, await q.get('SELECT * FROM templates WHERE id = ?', id));
  }

  if (route === '/api/contacts') {
    const url = new URL(req.url, 'http://x');
    const search = (url.searchParams.get('q') || '').trim().toLowerCase();
    const filter = url.searchParams.get('filter') || 'all';
    const limit = Math.min(Math.max(Number(url.searchParams.get('limit')) || 50, 1), 500);
    const offset = Math.max(Number(url.searchParams.get('offset')) || 0, 0);
    let where = '1=1';
    const args = [];
    if (search) {
      where += ' AND (lower(email) LIKE ? OR lower(first_name) LIKE ? OR lower(last_name) LIKE ? OR phone LIKE ?)';
      args.push(`%${search}%`, `%${search}%`, `%${search}%`, `%${search}%`);
    }
    if (filter === 'optin') where += " AND consent_state='optin'";
    if (filter === 'suppressed') where += ' AND suppressed=1';
    if (filter === 'none') where += " AND consent_state='none' AND suppressed=0";
    const total = (await q.get(`SELECT COUNT(*) AS n FROM contacts WHERE ${where}`, ...args))?.n || 0;
    const all = (await q.get('SELECT COUNT(*) AS n FROM contacts'))?.n || 0;
    const rows = await q.all(
      `SELECT * FROM contacts WHERE ${where} ORDER BY id LIMIT ? OFFSET ?`, ...args, limit, offset);
    return json(res, 200, { rows, total, all, shown: rows.length, limit, offset, query: search, filter });
  }
  if (route === '/api/contacts.csv') {
    const rows = await q.all('SELECT * FROM contacts ORDER BY id');
    const head = ['id', 'email', 'telephone', 'prenom', 'nom', 'source', 'base_legale', 'consentement', 'optin_email', 'optin_sms', 'supprime', 'cree_le'];
    const csv = [head.join(';'), ...rows.map((r) => [r.id, r.email, r.phone, r.first_name, r.last_name,
      r.source, r.legal_basis, r.consent_state, r.email_optin, r.phone_optin, r.suppressed, r.created_at].join(';'))].join('\n');
    res.writeHead(200, {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': 'attachment; filename="contacts.csv"',
      'Cache-Control': 'no-store',
    });
    return res.end('\ufeff' + csv);
  }
  if (route === '/api/contacts/import' && method === 'POST') {
    const b = await readBody(req);
    return json(res, 200, await importCsv(String(b.csv || '')));
  }
  if (route === '/api/contacts/:id/suppress' && method === 'POST') {
    const c = await q.get('SELECT * FROM contacts WHERE id = ?', Number(params.id));
    if (!c) return json(res, 404, { error: 'inconnu' });
    await suppress('email', c.email, 'manual');
    if (c.phone) await suppress('sms', c.phone, 'manual');
    await q.run('UPDATE contacts SET suppressed = 1, email_optin = 0, phone_optin = 0 WHERE id = ?', c.id);
    await logEvent('unsub', { channel: 'email', contactId: c.id, meta: { source: 'manuel' } });
    return json(res, 200, { ok: true });
  }

  if (route === '/api/contacts/:id/restore' && method === 'POST') {
    const c = await q.get('SELECT * FROM contacts WHERE id = ?', Number(params.id));
    if (!c) return json(res, 404, { error: 'inconnu' });
    await q.run('UPDATE contacts SET suppressed = 0, consent_state = ?, email_optin = ?, phone_optin = ? WHERE id = ?',
      c.consent_state === 'suppressed' ? 'none' : c.consent_state, c.email_optin, c.phone_optin, c.id);
    await q.run('DELETE FROM suppression WHERE (channel = ? AND value = ?) OR (channel = ? AND value = ?)',
      'email', c.email, 'sms', c.phone);
    await logEvent('restore', { channel: 'email', contactId: c.id, meta: { source: 'manuel' } });
    return json(res, 200, { ok: true });
  }

  if (route === '/api/leads') {
    const rows = await q.all(`
      SELECT ce.*, c.email, c.phone, c.first_name, c.last_name, ca.name AS campaign_name
      FROM consent_events ce
      LEFT JOIN contacts c ON c.id = ce.contact_id
      LEFT JOIN messages m ON m.id = ce.message_id
      LEFT JOIN campaigns ca ON ca.id = m.campaign_id
      ORDER BY ce.id DESC LIMIT 300`);
    return json(res, 200, rows);
  }
  if (route === '/api/leads.csv') {
    const rows = await q.all(`
      SELECT ce.id, ce.created_at, c.email, c.phone, c.first_name, c.last_name,
             ce.purpose, ce.granted, ce.text_version, ce.text_hash, ce.ip, ce.user_agent
      FROM consent_events ce LEFT JOIN contacts c ON c.id = ce.contact_id ORDER BY ce.id DESC`);
    const head = ['id', 'horodatage_utc', 'email', 'telephone', 'prenom', 'nom', 'finalite', 'consentement', 'version_texte', 'empreinte_sha256', 'ip', 'user_agent'];
    const csv = [head.join(';'), ...rows.map((r) => [r.id, r.created_at, r.email, r.phone, r.first_name, r.last_name,
      r.purpose, r.granted, r.text_version, r.text_hash, r.ip, (r.user_agent || '').replace(/;/g, ',')].join(';'))].join('\n');
    res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="preuves-consentement.csv"' });
    return res.end('\ufeff' + csv);
  }

  if (route === '/api/sample-link') {
    const msg = await q.get(`SELECT m.*, c.email, c.phone FROM messages m JOIN contacts c ON c.id=m.contact_id ORDER BY m.id DESC LIMIT 1`);
    if (!msg) return json(res, 404, { error: 'aucun_message' });
    return json(res, 200, {
      url: `${BASE_URL_PUBLIC}/c/${msg.token}`,
      unsub: `${BASE_URL_PUBLIC}/u/${msg.token}`,
      pixel: `${BASE_URL_PUBLIC}/t/o/${msg.token}.gif`,
      click: `${BASE_URL_PUBLIC}/t/c/${msg.token}`,
      contact: msg.channel === 'email' ? msg.email : msg.phone,
      campaign_id: msg.campaign_id,
    });
  }

  if (route === '/api/suppression') return json(res, 200, await q.all('SELECT * FROM suppression ORDER BY id DESC LIMIT 300'));

  if (route === '/api/events') {
    const url = new URL(req.url, 'http://x');
    const limit = Math.min(Math.max(Number(url.searchParams.get('limit')) || 80, 1), 1000);
    const offset = Math.max(Number(url.searchParams.get('offset')) || 0, 0);
    const type = url.searchParams.get('type') || '';
    const channel = url.searchParams.get('channel') || '';
    let where = '1=1';
    const args = [];
    if (type && type !== 'all') { where += ' AND type = ?'; args.push(type); }
    if (channel) { where += ' AND channel = ?'; args.push(channel); }
    const total = (await q.get(`SELECT COUNT(*) AS n FROM events WHERE ${where}`, ...args))?.n || 0;
    const rows = await q.all(
      `SELECT * FROM events WHERE ${where} ORDER BY id DESC LIMIT ? OFFSET ?`, ...args, limit, offset);
    return json(res, 200, { rows, total, offset, limit });
  }

  if (route === '/api/alerts/:id/resolve' && method === 'POST') {
    const id = Number(params.id);
    await q.run('UPDATE alerts SET resolved = 1 WHERE id = ?', id);
    return json(res, 200, { ok: true });
  }

  if (route === '/api/deliverability') {
    const byIp = await q.all(`
      SELECT egress_ip AS ip, COUNT(*) AS sent,
        SUM(CASE WHEN complained_at IS NOT NULL THEN 1 ELSE 0 END) AS complaints,
        SUM(CASE WHEN bounced_at IS NOT NULL THEN 1 ELSE 0 END) AS bounces,
        SUM(CASE WHEN delivered_at IS NOT NULL THEN 1 ELSE 0 END) AS delivered,
        SUM(CASE WHEN opened_at IS NOT NULL THEN 1 ELSE 0 END) AS opens
      FROM messages WHERE egress_ip IS NOT NULL GROUP BY egress_ip ORDER BY sent DESC`);
    const byDomain = await q.all(`
      SELECT s.domain, s.identity, s.spf_ok, s.dkim_ok, s.dmarc_ok, s.status, s.reputation, s.sent_today, s.daily_quota
      FROM senders s WHERE s.channel='email' ORDER BY s.id`);
    return json(res, 200, { byIp, byDomain, transport: transport.mode });
  }

  if (route === '/api/simulate/complaint' && method === 'POST') {
    const b = await readBody(req);
    const msg = await q.get(
      `SELECT * FROM messages WHERE campaign_id = ? AND sent_at IS NOT NULL AND complained_at IS NULL ORDER BY id DESC LIMIT 1`,
      Number(b.campaignId) || (await q.get('SELECT MAX(id) AS id FROM campaigns'))?.id,
    );
    if (!msg) return json(res, 400, { error: 'aucun_message_eligible' });
    const contact = await q.get('SELECT * FROM contacts WHERE id = ?', msg.contact_id);
    await q.run("UPDATE messages SET complained_at = ?, status='complained' WHERE id = ?", now(), msg.id);
    await logEvent('complaint', { channel: msg.channel, campaignId: msg.campaign_id, messageId: msg.id, contactId: msg.contact_id, meta: { source: 'fbl_arf', simulated: true } });
    await suppress(msg.channel, msg.channel === 'email' ? contact.email : contact.phone, 'complaint');
    const s = await q.get(`SELECT COUNT(*) sent, SUM(CASE WHEN complained_at IS NOT NULL THEN 1 ELSE 0 END) complaints FROM messages WHERE campaign_id=?`, msg.campaign_id);
    const rate = s.sent ? (s.complaints / s.sent) : 0;
    await raiseAlert(rate > 0.001 ? 'critical' : 'warning',
      `Signalement spam détecté (${(rate * 100).toFixed(2)} %)`,
      `Contact retiré automatiquement (${contact.email || contact.phone}) et ajouté à la liste de suppression. Source : boucle de rétroaction ARF.`);
    return json(res, 200, { ok: true, complaintRate: +(rate * 100).toFixed(3) });
  }

  if (route === '/api/simulate/unsub' && method === 'POST') {
    const b = await readBody(req);
    const msg = await q.get(`SELECT * FROM messages WHERE campaign_id = ? AND sent_at IS NOT NULL ORDER BY id DESC LIMIT 1`, Number(b.campaignId) || 1);
    if (!msg) return json(res, 400, { error: 'aucun_message' });
    const contact = await q.get('SELECT * FROM contacts WHERE id = ?', msg.contact_id);
    await suppress(msg.channel, msg.channel === 'email' ? contact.email : contact.phone, 'unsubscribe');
    await logEvent('unsub', { channel: msg.channel, campaignId: msg.campaign_id, messageId: msg.id, contactId: msg.contact_id, meta: { source: 'simulation' } });
    return json(res, 200, { ok: true });
  }

  if (route === '/api/consent-texts') {
    const texts = await getConsentTexts();
    if (method === 'GET') return json(res, 200, { texts, hashes: {
      context: consentHash(texts.context.text), partner: consentHash(texts.partner.text),
    } });
    const b = await readBody(req);
    const bump = (current, incoming) => {
      const text = incoming?.text ?? current.text;
      const version = incoming?.version ?? current.version;
      if (text === current.text || incoming?.version) return { version, text };
      // le texte change sans version explicite : on incrémente la mineure pour
      // que l'empreinte SHA-256 reste rattachable à une version identifiable
      const m = String(current.version).match(/^(.*-v)(\d+)(?:\.(\d+))?$/);
      const v = m ? `${m[1]}${m[2]}.${Number(m[3] || 0) + 1}` : `${current.version}-${Date.now().toString(36)}`;
      return { version: v, text };
    };
    const next = { context: bump(texts.context, b.context), partner: bump(texts.partner, b.partner) };
    await setSetting('consent_texts', next);
    return json(res, 200, { ok: true, texts: next, hashes: {
      context: consentHash(next.context.text), partner: consentHash(next.partner.text),
    } });
  }

  if (route === '/api/reset' && method === 'POST') {
    await seedFresh();
    return json(res, 200, { ok: true });
  }

  if (route === '/api/public/consent' && method === 'POST') {
    const b = await readBody(req);
    const result = await recordConsentProof({
      token: String(b.token || ''),
      ack: b.ack === '1' || b.ack === 'on' || b.ack === true,
      optin: b.optin === '1' || b.optin === 'on' || b.optin === true,
      ip: clientIp(req),
      userAgent: req.headers['user-agent'] || '',
    });
    if (!result.ok) return html(res, 400, await consentDonePage({ optin: false, token: '' }));
    return html(res, 200, await consentDonePage({ optin: b.optin === '1' || b.optin === 'on' || b.optin === true, token: String(b.token) }));
  }

  return json(res, 404, { error: 'route_inconnue', route });
}
