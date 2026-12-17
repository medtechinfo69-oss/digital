import { randomBytes, createHash } from 'node:crypto';
import { q, now, logEvent, raiseAlert, isSuppressed, suppress, getSetting } from './db.js';
import { transport } from './transports.js';

/* ------------------------------------------------------------------ *
 *  Moteur d'envoi : file d'attente, débit, rotation des expéditeurs,
 *  événements de cycle de vie (delivered / open / click / bounce /
 *  complaint / unsub) et rétro-alimentation des KPI.
 * ------------------------------------------------------------------ */

const runs = new Map(); // campaignId -> état en mémoire
const timers = new Set();
const BASE_URL = process.env.BASE_URL || `http://localhost:${process.env.PORT || 3000}`;

const rnd = () => Math.random();
const later = (ms, fn) => {
  const t = setTimeout(() => { timers.delete(t); fn(); }, ms);
  timers.add(t);
  return t;
};

export function clearTimers() {
  for (const t of timers) clearTimeout(t);
  timers.clear();
  for (const r of runs.values()) clearInterval(r.tick);
  runs.clear();
}

export function publicUrl(path, token) {
  return `${BASE_URL}${path}/${token}`;
}

/* ---------------------------- rotation ---------------------------- */

function usableSenders(campaign) {
  const pool = JSON.parse(campaign.sender_pool || '[]');
  const rows = pool.map((id) => q.get('SELECT * FROM senders WHERE id = ?', id)).filter(Boolean);
  return rows.filter((s) => (s.status === 'active' || s.status === 'warming') && s.sent_today < s.daily_quota);
}

function advanceRotation(state, campaign) {
  const pool = JSON.parse(campaign.sender_pool || '[]');
  const usable = usableSenders(campaign);
  if (!usable.length) return null;

  const current = state.currentSenderId ? usable.find((s) => s.id === state.currentSenderId) : null;
  const canContinue = current && state.countInRotation < campaign.rotate_after;
  if (canContinue) return current;

  // on cherche le prochain expéditeur disponible dans l'ordre du pool (round-robin)
  let next = null;
  for (let i = 1; i <= pool.length; i++) {
    const id = pool[(state.cursor + i) % pool.length];
    const s = usable.find((x) => x.id === id);
    if (s && id !== state.currentSenderId) { next = s; break; }
    if (s && usable.length === 1) { next = s; break; }
  }
  next = next || usable[0];

  const previous = state.currentSenderId;
  state.cursor = pool.indexOf(next.id);
  state.currentSenderId = next.id;
  state.countInRotation = 0;

  if (previous && previous !== next.id) {
    logEvent('rotate', {
      channel: campaign.channel, campaignId: campaign.id, senderId: next.id,
      meta: {
        from: q.get('SELECT identity FROM senders WHERE id=?', previous)?.identity,
        to: next.identity,
        after: campaign.rotate_after,
      },
    });
  }
  return next;
}

/* ------------------------- cycle de vie -------------------------- */

const COMPLAINT_ALERT_THRESHOLD = 0.001; // 0,1 % — seuil Google Postmaster / Microsoft SNDS

function checkComplaintRate(campaignId) {
  const s = q.get(
    `SELECT COUNT(*) AS sent,
            SUM(CASE WHEN complained_at IS NOT NULL THEN 1 ELSE 0 END) AS complaints
     FROM messages WHERE campaign_id = ? AND sent_at IS NOT NULL`,
    campaignId,
  );
  if (!s || s.sent < 40) return;
  const rate = (s.complaints || 0) / s.sent;
  if (rate > COMPLAINT_ALERT_THRESHOLD) {
    const already = q.get(
      `SELECT id FROM alerts WHERE resolved = 0 AND title LIKE ? AND created_at > datetime('now','-1 hour')`,
      `%plainte%campagne ${campaignId}%`,
    );
    if (already) return;
    const c = q.get('SELECT name FROM campaigns WHERE id = ?', campaignId);
    raiseAlert('critical', `Taux de plainte ${(rate * 100).toFixed(2)} % — campagne ${campaignId}`,
      `« ${c?.name} » : ${s.complaints} signalement(s) spam pour ${s.sent} envois. Le seuil de 0,1 % est dépassé : pause recommandée, contacts plaignants déjà retirés de la base (suppression list + boucle ARF).`);
    pauseCampaign(campaignId);
  }
}

function resolveDelivery(campaign, msg, contact) {
  const isEmail = msg.channel === 'email';
  const pBounce = isEmail ? 0.022 : 0.012;
  const roll = rnd();

  if (roll < pBounce) {
    const hard = rnd() < 0.8;
    q.run('UPDATE messages SET status=?, bounced_at=?, bounce_type=? WHERE id=?', 'bounced', now(), hard ? 'hard' : 'soft', msg.id);
    logEvent('bounce', {
      channel: msg.channel, campaignId: campaign.id, messageId: msg.id,
      contactId: contact.id, senderId: msg.sender_id, meta: { type: hard ? 'hard' : 'soft' },
    });
    if (hard) {
      const value = isEmail ? contact.email : contact.phone;
      if (value) suppress(msg.channel, value, 'hard_bounce');
    }
    return;
  }

  q.run('UPDATE messages SET status=?, delivered_at=? WHERE id=?', 'delivered', now(), msg.id);
  logEvent('delivered', {
    channel: msg.channel, campaignId: campaign.id, messageId: msg.id, contactId: contact.id, senderId: msg.sender_id,
  });

  // ouverture (pixel) / clic sur le lien du comparatif
  const pOpen = isEmail ? 0.38 : 0.22;
  if (rnd() < pOpen) {
    later(2500 + rnd() * 12000, () => recordOpen(campaign, msg, contact));
  }

  // signalement spam (boucle de rétroaction) — rare mais critique
  if (rnd() < (isEmail ? 0.0015 : 0.0004)) {
    later(6000 + rnd() * 15000, () => recordComplaint(campaign, msg, contact));
  }

  // désinscription / STOP
  if (rnd() < (isEmail ? 0.004 : 0.009)) {
    later(4000 + rnd() * 20000, () => recordUnsub(campaign, msg, contact));
  }
}

function recordOpen(campaign, msg, contact) {
  q.run('UPDATE messages SET opened_at = COALESCE(opened_at, ?), open_count = open_count + 1 WHERE id = ?', now(), msg.id);
  logEvent('open', { channel: msg.channel, campaignId: campaign.id, messageId: msg.id, contactId: contact.id, senderId: msg.sender_id });
  if (rnd() < 0.19) later(1500 + rnd() * 8000, () => recordClick(campaign, msg, contact));
}

function recordClick(campaign, msg, contact) {
  q.run('UPDATE messages SET clicked_at = COALESCE(clicked_at, ?), click_count = click_count + 1 WHERE id = ?', now(), msg.id);
  logEvent('click', { channel: msg.channel, campaignId: campaign.id, messageId: msg.id, contactId: contact.id, senderId: msg.sender_id });
  if (rnd() < 0.55) later(1200 + rnd() * 5000, () => recordConsentLink(campaign, msg, contact));
}

function recordConsentLink(campaign, msg, contact) {
  q.run('UPDATE messages SET consent_link_at = ? WHERE id = ?', now(), msg.id);
  logEvent('consent_link', { channel: msg.channel, campaignId: campaign.id, messageId: msg.id, contactId: contact.id });
  if (rnd() < 0.6) later(3000 + rnd() * 15000, () => {
    // simulation : le prospect valide les deux cases sur la page publique
    recordConsentProof({ token: msg.token, ip: `92.${40 + Math.floor(rnd() * 100)}.${Math.floor(rnd() * 200)}.${Math.floor(rnd() * 200)}`, userAgent: 'Mozilla/5.0 (simulation moteur)' });
  });
}

function recordComplaint(campaign, msg, contact) {
  q.run('UPDATE messages SET complained_at = ?, status = ? WHERE id = ?', now(), 'complained', msg.id);
  logEvent('complaint', {
    channel: msg.channel, campaignId: campaign.id, messageId: msg.id, contactId: contact.id,
    senderId: msg.sender_id, meta: { source: 'fbl_arf' },
  });
  const value = msg.channel === 'email' ? contact.email : contact.phone;
  if (value) suppress(msg.channel, value, 'complaint');
  checkComplaintRate(campaign.id);
}

function recordUnsub(campaign, msg, contact) {
  logEvent('unsub', {
    channel: msg.channel, campaignId: campaign.id, messageId: msg.id, contactId: contact.id,
    senderId: msg.sender_id, meta: { source: 'lien_desinscription' },
  });
  const value = msg.channel === 'email' ? contact.email : contact.phone;
  if (value) suppress(msg.channel, value, msg.channel === 'email' ? 'unsubscribe' : 'stop_sms');
}

/* --------------------- preuve de consentement --------------------- */

export const DEFAULT_CONSENT_TEXTS = {
  context: {
    version: 'contexte-v1.0',
    text: "Ce message vous est adressé à titre informatif. Il ne constitue pas un démarchage commercial au sens de l'article L. 121-1 du Code de la consommation : aucune souscription n'est possible depuis ce message, aucune relance téléphonique n'est déclenchée sans votre accord explicite ci-dessous.",
  },
  partner: {
    version: 'partenaire-v3.2',
    text: "J'accepte que mes informations (nom, prénom, adresse e-mail, numéro de téléphone, critères de recherche) soient transmises et traitées par l'un de vos partenaires assureurs afin de recevoir un comparatif personnalisé de mutuelles, et j'accepte d'être recontacté(e) par téléphone et par e-mail à cette fin. Je peux retirer mon consentement à tout moment.",
  },
};

export function getConsentTexts() {
  return getSetting('consent_texts', null) || DEFAULT_CONSENT_TEXTS;
}

export function consentHash(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

export function recordConsentProof({ token, ip, userAgent, ack = true, optin = true }) {
  const msg = q.get('SELECT * FROM messages WHERE token = ?', token);
  if (!msg) return { ok: false, error: 'token_inconnu' };
  const contact = q.get('SELECT * FROM contacts WHERE id = ?', msg.contact_id);
  const campaign = q.get('SELECT * FROM campaigns WHERE id = ?', msg.campaign_id);
  const created = now();

  const rows = [];
  const texts = getConsentTexts();
  if (ack) rows.push({ purpose: 'contexte', ctx: texts.context });
  if (optin) rows.push({ purpose: 'partenaire_optin', ctx: texts.partner });

  for (const r of rows) {
    const hash = consentHash(r.ctx.text);
    const proof = {
      token, purpose: r.purpose, granted: 1, text_version: r.ctx.version, text_hash: hash,
      timestamp_utc: created, ip, user_agent: userAgent,
      form: 'page_consentement_v1', campaign_id: msg.campaign_id, message_id: msg.id,
      host: BASE_URL, hash_algo: 'sha256',
    };
    q.run(
      `INSERT INTO consent_events (contact_id,message_id,token,purpose,granted,text_version,text_hash,text_excerpt,ip,user_agent,proof,created_at)
       VALUES (?,?,?,?,1,?,?,?,?,?,?,?)`,
      contact.id, msg.id, token, r.purpose, r.ctx.version, hash, r.ctx.text, ip || null, userAgent || null, JSON.stringify(proof), created,
    );
    logEvent('consent', {
      channel: msg.channel, campaignId: msg.campaign_id, messageId: msg.id, contactId: contact.id,
      meta: { purpose: r.purpose, version: r.ctx.version, ip },
    });
  }

  if (rows.length) {
    q.run(
      `UPDATE contacts SET consent_state = 'optin', email_optin = ?, phone_optin = ? WHERE id = ?`,
      optin ? 1 : 0, optin ? 1 : 0, contact.id,
    );
    q.run('UPDATE messages SET consent_at = ? WHERE id = ?', created, msg.id);
  }
  return { ok: true, contact, campaign, purposes: rows.map((r) => r.purpose) };
}

/* ------------------------------ envoi ---------------------------- */

async function sendOne(campaign, state) {
  const msg = q.get(
    `SELECT * FROM messages WHERE campaign_id = ? AND status = 'queued' ORDER BY id LIMIT 1`,
    campaign.id,
  );
  if (!msg) return false;

  const contact = q.get('SELECT * FROM contacts WHERE id = ?', msg.contact_id);
  const sender = advanceRotation(state, campaign);

  if (!sender) {
    pauseCampaign(campaign.id, 'aucun_expediteur_disponible');
    raiseAlert('warning', 'Quotas d’expéditeurs épuisés',
      `La campagne « ${campaign.name} » est mise en pause : tous les expéditeurs du pool ont atteint leur quota journalier.`);
    return false;
  }

  const value = campaign.channel === 'email' ? contact.email : contact.phone;
  if (!value) {
    q.run("UPDATE messages SET status='failed', error=? WHERE id=?", 'destinataire_absent', msg.id);
    return true;
  }
  if (contact.suppressed || isSuppressed(campaign.channel, value)) {
    q.run("UPDATE messages SET status='failed', error=? WHERE id=?", 'liste_de_suppression', msg.id);
    logEvent('blocked', {
      channel: campaign.channel, campaignId: campaign.id, messageId: msg.id, contactId: contact.id,
      meta: { reason: contact.suppress_reason || 'suppression_list' },
    });
    return true;
  }

  const template = q.get('SELECT * FROM templates WHERE id = ?', campaign.template_id);
  const consentUrl = publicUrl('/c', msg.token);
  const unsubUrl = publicUrl('/u', msg.token);
  const clickUrl = publicUrl('/t/c', msg.token);
  const openUrl = publicUrl('/t/o', msg.token);

  try {
    const result = campaign.channel === 'email'
      ? await transport.sendEmail({
        sender,
        to: value,
        subject: (template?.subject || '').replace('{{prenom}}', contact.first_name || ''),
        html: (template?.body_html || '')
          .replaceAll('{{prenom}}', contact.first_name || '')
          .replaceAll('{{lien_comparatif}}', clickUrl)
          .replaceAll('{{lien_desinscription}}', unsubUrl),
        text: (template?.body_text || '')
          .replaceAll('{{prenom}}', contact.first_name || '')
          .replaceAll('{{lien_comparatif}}', clickUrl)
          .replaceAll('{{lien_desinscription}}', unsubUrl),
        headers: {
          'List-Unsubscribe': `<${unsubUrl}>`,
          'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
        },
        trackingPixel: openUrl,
        messageId: msg.token,
      })
      : await transport.sendSms({ sender, to: value, body: (template?.body_text || '')
        .replaceAll('{{prenom}}', contact.first_name || '')
        .replaceAll('{{lien_comparatif}}', clickUrl) });

    q.run(
      `UPDATE messages SET status='sent', sent_at=?, sender_id=?, egress_ip=? WHERE id=?`,
      now(), sender.id, result.egressIp || sender.egress_ip, msg.id,
    );
    q.run('UPDATE senders SET sent_today = sent_today + 1 WHERE id = ?', sender.id);
    state.sentPerSender[sender.id] = (state.sentPerSender[sender.id] || 0) + 1;
    state.countInRotation += 1;
    state.sent += 1;

    logEvent('sent', {
      channel: campaign.channel, campaignId: campaign.id, messageId: msg.id,
      contactId: contact.id, senderId: sender.id, meta: { via: sender.identity, ip: result.egressIp || sender.egress_ip },
    });

    later(1500 + rnd() * 4500, () => {
      const fresh = q.get('SELECT * FROM messages WHERE id = ?', msg.id);
      if (fresh && fresh.status === 'sent') resolveDelivery(campaign, fresh, contact);
    });
  } catch (err) {
    q.run("UPDATE messages SET status='failed', error=? WHERE id=?", String(err.message || err), msg.id);
    logEvent('bounce', {
      channel: campaign.channel, campaignId: campaign.id, messageId: msg.id, contactId: contact.id,
      meta: { type: 'soft', error: String(err.message || err) },
    });
  }
  return true;
}

function ensureState(campaignId) {
  let state = runs.get(campaignId);
  if (state) return state;
  state = {
    tick: null, cursor: -1, currentSenderId: null, countInRotation: 0,
    sentPerSender: {}, sent: 0, debt: 0, lastTick: Date.now(), pumping: false,
  };
  runs.set(campaignId, state);
  // en local (processus long) on cadence par intervalle ; en serverless, c'est
  // catchUp() appelé à chaque requête qui fournit le crédit d'envoi.
  if (process.env.VERCEL !== '1') {
    state.tick = setInterval(() => {
      const st = runs.get(campaignId);
      if (!st) return;
      const c = q.get('SELECT * FROM campaigns WHERE id = ?', campaignId);
      if (!c || c.status !== 'running') return stopRun(campaignId);
      st.debt += c.rate_per_min / 240; // 250 ms
      pump(campaignId);
    }, 250);
  }
  return state;
}

async function pump(campaignId) {
  const state = runs.get(campaignId);
  if (!state || state.pumping) return;
  const campaign = q.get('SELECT * FROM campaigns WHERE id = ?', campaignId);
  if (!campaign || campaign.status !== 'running') { stopRun(campaignId); return; }

  state.pumping = true;
  try {
    const budget = Math.min(Math.floor(state.debt), 30);
    state.debt = Math.max(0, state.debt - budget);
    for (let i = 0; i < budget; i++) {
      const sent = await sendOne(campaign, state);
      if (!sent) break;
    }
    const left = q.get(`SELECT COUNT(*) AS n FROM messages WHERE campaign_id = ? AND status = 'queued'`, campaignId).n;
    if (left === 0) {
      q.run("UPDATE campaigns SET status='done', finished_at=? WHERE id=?", now(), campaignId);
      logEvent('campaign_done', { channel: campaign.channel, campaignId, meta: { sent: state.sent } });
      stopRun(campaignId);
    }
  } finally {
    const st = runs.get(campaignId);
    if (st) st.pumping = false;
  }
}

/* Rattrapage : appelé à chaque requête. Remet en route les campagnes
   « running » (après un redémarrage ou un cold start serverless) et crédite
   le débit correspondant au temps écoulé, plafonné pour éviter les rafales. */
export function catchUp() {
  let running;
  try { running = q.all("SELECT * FROM campaigns WHERE status = 'running'"); } catch { return; }
  const nowMs = Date.now();
  for (const c of running) {
    const state = ensureState(c.id);
    const elapsed = Math.min(Math.max(0, nowMs - state.lastTick), 15000);
    state.lastTick = nowMs;
    state.debt += (c.rate_per_min / 60) * (elapsed / 1000);
    pump(c.id);
  }
}

function stopRun(campaignId) {
  const s = runs.get(campaignId);
  if (s) { clearInterval(s.tick); runs.delete(campaignId); }
}

/* ------------------------------ API ------------------------------ */

export function startCampaign(campaignId) {
  const campaign = q.get('SELECT * FROM campaigns WHERE id = ?', campaignId);
  if (!campaign) return { ok: false, error: 'campagne_inconnue' };
  if (campaign.status === 'running') return { ok: true, already: true };

  // file d'attente : contacts éligibles, hors liste de suppression
  const existing = q.get(`SELECT COUNT(*) AS n FROM messages WHERE campaign_id = ?`, campaignId).n;
  if (existing && !q.get(`SELECT COUNT(*) AS n FROM messages WHERE campaign_id = ? AND status = 'queued'`, campaignId).n) {
    return { ok: false, error: 'rien_a_envoyer' };
  }
  if (!existing) {
    const contacts = q.all('SELECT * FROM contacts ORDER BY id');
    let queued = 0, filtered = 0;
    for (const c of contacts) {
      const value = campaign.channel === 'email' ? c.email : c.phone;
      if (!value) continue;
      if (campaign.require_consent && !(campaign.channel === 'email' ? c.email_optin : c.phone_optin)) { filtered++; continue; }
      if (c.suppressed || isSuppressed(campaign.channel, value)) { filtered++; continue; }
      const token = randomBytes(12).toString('base64url');
      q.run(
        `INSERT INTO messages (campaign_id,contact_id,channel,token,status,created_at) VALUES (?,?,?,?,'queued',?)`,
        campaignId, c.id, campaign.channel, token, now(),
      );
      logEvent('queued', { channel: campaign.channel, campaignId, contactId: c.id });
      queued++;
    }
    if (!queued) return { ok: false, error: 'aucun_destinataire_eligible', filtered };
  }

  q.run("UPDATE campaigns SET status='running', started_at = COALESCE(started_at, ?) WHERE id=?", now(), campaignId);
  const state = ensureState(campaignId);
  state.lastTick = Date.now();
  if (process.env.VERCEL === '1') state.debt += 3; // amorçage immédiat côté serverless
  pump(campaignId);
  return { ok: true, state: 'running' };
}

export function pauseCampaign(campaignId, reason = 'manuelle') {
  stopRun(campaignId);
  const c = q.get('SELECT * FROM campaigns WHERE id = ?', campaignId);
  if (c && c.status === 'running') {
    q.run("UPDATE campaigns SET status='paused' WHERE id=?", campaignId);
    logEvent('paused', { channel: c.channel, campaignId, meta: { reason } });
  }
  return { ok: true };
}

export function resumeCampaign(campaignId) {
  const c = q.get('SELECT * FROM campaigns WHERE id = ?', campaignId);
  if (!c) return { ok: false, error: 'campagne_inconnue' };
  if (!q.get(`SELECT COUNT(*) AS n FROM messages WHERE campaign_id=? AND status='queued'`, campaignId).n) {
    return { ok: false, error: 'rien_a_envoyer' };
  }
  return startCampaign(campaignId);
}

export function runningCampaigns() {
  return [...runs.entries()].map(([id, s]) => ({ id, sent: s.sent }));
}
