// Générateur de données de démonstration (déterministe).
import { q, initDb } from './db.js';
import { randomBytes, createHash } from 'node:crypto';

let seed = 42;
const rnd = () => ((seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296);
const pick = (a) => a[Math.floor(rnd() * a.length)];

const PRENOMS = ['Camille', 'Julien', 'Sophie', 'Karim', 'Élise', 'Nicolas', 'Amina', 'Thomas', 'Laura', 'Mehdi',
  'Claire', 'Antoine', 'Nadia', 'Hugo', 'Manon', 'Youssef', 'Emma', 'Lucas', 'Inès', 'Pierre',
  'Sarah', 'Romain', 'Leïla', 'Maxime', 'Chloé', 'Bilel', 'Julie', 'Alexandre', 'Fatma', 'Guillaume'];
const NOMS = ['Martin', 'Bernard', 'Dubois', 'Ben Ali', 'Moreau', 'Laurent', 'Trabelsi', 'Simon', 'Michel', 'Bouazizi',
  'Leroy', 'Roux', 'Gharbi', 'Fournier', 'Girard', 'Bonnet', 'Joly', 'Ayari', 'Lambert', 'Faure'];
const DOMAINES = ['example.com', 'example.net', 'mail-test.fr', 'demo-inbox.org'];

const slug = (s) => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s/g, '');
const emailFor = (i) => `${slug(PRENOMS[i % PRENOMS.length])}.${slug(NOMS[i % NOMS.length])}${i}@${DOMAINES[i % DOMAINES.length]}`;

export async function seedFresh() {
  await initDb();
  await q.resetTables(['messages', 'consent_events', 'events', 'campaigns', 'contacts',
    'senders', 'templates', 'suppression', 'alerts']);

  const t0 = Date.now();
  const iso = (ms) => new Date(ms).toISOString();

  /* ---------- Expéditeurs e-mail : pools SMTP avec IP de sortie dédiées ---------- */
  const emailSenders = [
    ['Comparatif Mutuelle — principal', 'smtp-relay', 'contact@comparatif-mutuelle.fr', 'comparatif-mutuelle.fr', '51.83.44.17', 400, 80, 96],
    ['Mutuelle Info — flux 2', 'brevo', 'campagnes@mutuelle-info.fr', 'mutuelle-info.fr', '45.148.9.212', 300, 60, 88],
    ['Assur Comparo — flux 3', 'ses', 'hello@assur-comparo.fr', 'assur-comparo.fr', '3.120.77.54', 250, 50, 74],
    ['Nouveau domaine — warm-up', 'smtp-relay', 'news@mutuelle-conseil.fr', 'mutuelle-conseil.fr', '51.83.44.18', 60, 20, 58],
  ];
  const emailSenderIds = [];
  for (const [label, provider, identity, domain, ip, quota, rot, rep] of emailSenders) {
    const warming = label.includes('warm-up');
    emailSenderIds.push(await q.insert(
      `INSERT INTO senders (channel,label,provider,identity,domain,egress_ip,daily_quota,rotate_after,sent_today,warmup_day,reputation,spf_ok,dkim_ok,dmarc_ok,status,created_at)
       VALUES ('email',?,?,?,?,?,?,?,?,?,?,1,1,?,?,?)`,
      label, provider, identity, domain, ip, quota, rot, 0,
      warming ? 3 : 45, rep, warming ? 0 : 1, warming ? 'warming' : 'active',
      iso(t0 - 86400000 * 30),
    ));
  }

  /* ---------- Expéditeurs SMS : sender IDs / numéros ---------- */
  const smsSenderIds = [];
  for (const [label, provider, identity, quota, rot, rep] of [
    ['Sender ID alphabétique', 'twilio', 'MUTUELLE', 500, 100, 91],
    ['Numéro long FR', 'ovh', '+33756123456', 300, 80, 84],
    ['Sender ID campagne 2', 'infobip', 'COMPARO', 400, 90, 79],
  ]) {
    smsSenderIds.push(await q.insert(
      `INSERT INTO senders (channel,label,provider,identity,daily_quota,rotate_after,sent_today,warmup_day,reputation,status,created_at)
       VALUES ('sms',?,?,?,?,?,0,60,?, 'active', ?)`,
      label, provider, identity, quota, rot, rep, iso(t0 - 86400000 * 20),
    ));
  }

  /* ---------- Modèles ---------- */
  const tplEmail = await q.insert(
    `INSERT INTO templates (name,channel,subject,body_html,body_text,version,created_at) VALUES (?,?,?,?,?,?,?)`,
    'Comparatif mutuelles 2026 — e-mail principal', 'email',
    'Votre comparatif mutuelle 2026 : jusqu’à 420 € d’économie',
    `<h1>Bonjour {{prenom}},</h1>
<p>Vous cherchez une complémentaire santé adaptée à votre budget ? Nous avons comparé les offres de plusieurs assureurs pour vous.</p>
<p><a href="{{lien_comparatif}}">Accéder au comparatif personnalisé</a></p>
<p style="font-size:12px;color:#667">Ce message vous est adressé à titre informatif. Vous pouvez à tout moment vous désinscrire : <a href="{{lien_desinscription}}">désinscription</a>.</p>`,
    `Bonjour {{prenom}}, votre comparatif mutuelle 2026 est disponible : {{lien_comparatif}} — désinscription : {{lien_desinscription}}`,
    'v3', iso(t0 - 86400000 * 12),
  );

  const tplSms = await q.insert(
    `INSERT INTO templates (name,channel,subject,body_html,body_text,version,created_at) VALUES (?,?,?,?,?,?,?)`,
    'SMS comparatif mutuelle — 1 lien', 'sms', null, null,
    'Votre comparatif mutuelle 2026 est prêt : {{lien_comparatif}} (STOP au 36000 pour ne plus recevoir nos SMS)',
    'v2', iso(t0 - 86400000 * 9),
  );

  /* ---------- Contacts (insertion groupée, identifiants déterministes) ---------- */
  const contactRows = [];
  for (let i = 0; i < 240; i++) {
    const isLead = i < 11;
    const state = isLead ? 'optin' : (i < 17 ? 'ack' : 'none');
    contactRows.push([
      i + 1,
      emailFor(i),
      i % 2 === 0 ? `+33612${String(100000 + i).slice(0, 6)}` : null,
      PRENOMS[i % PRENOMS.length],
      NOMS[i % NOMS.length],
      pick(['import', 'formulaire', 'partenaire']),
      state === 'optin' ? 'optin' : (i % 3 === 0 ? 'interet_legitime' : 'aucune'),
      state,
      state === 'optin' ? 1 : 0,
      state === 'optin' ? 1 : 0,
      iso(t0 - 86400000 * 40),
    ]);
  }
  await q.insertMany('contacts',
    ['id', 'email', 'phone', 'first_name', 'last_name', 'source', 'legal_basis',
      'consent_state', 'email_optin', 'phone_optin', 'created_at'],
    contactRows);

  /* ---------- Campagne historique (terminée) ---------- */
  const past = await q.insert(
    `INSERT INTO campaigns (name,channel,template_id,status,rate_per_min,rotate_after,sender_pool,require_consent,scheduled_at,started_at,finished_at,created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    'Comparatif mutuelles — Vague 1 (historique)', 'email', tplEmail, 'done', 120, 80,
    JSON.stringify(emailSenderIds.slice(0, 3)), 0,
    iso(t0 - 86400000 * 3), iso(t0 - 86400000 * 3), iso(t0 - 86400000 * 3 + 3600000), iso(t0 - 86400000 * 4),
  );

  const N = 150;
  const messageRows = [];
  const eventRows = [];
  const consentRows = [];
  const suppressions = new Map();
  const suppressedIds = [];
  const leadIds = [];

  const stamp = () => new Date().toISOString();
  const addEvent = (type, { campaignId = null, messageId = null, contactId = null, senderId = null, meta = null, channel = 'email' } = {}) => {
    eventRows.push([type, channel, campaignId, messageId, contactId, senderId, stamp(), meta ? JSON.stringify(meta) : null]);
  };

  for (let i = 0; i < N; i++) {
    const contactId = i + 1;
    const senderId = emailSenderIds[Math.floor(i / 60) % 3];
    const sentAt = t0 - 86400000 * 3 + i * 20000;
    // jeton déterministe : les liens de démonstration restent valides après un redémarrage
    const msgToken = createHash('sha256').update(`delivra-seed-v1:${i}`).digest('base64url').slice(0, 12);

    const bounce = [12, 53, 96, 131].includes(i);
    const complaint = [23, 118].includes(i);
    const unsub = !complaint && [15, 60, 140].includes(i);
    const delivered = !bounce;
    const isLead = i < 11;
    const opened = delivered && (isLead || rnd() < 0.41);
    const clicked = opened && (isLead || rnd() < 0.19);
    const lead = isLead && clicked;
    const status = bounce ? 'bounced' : (complaint ? 'complained' : 'delivered');
    const mid = i + 1;

    messageRows.push([
      mid, past, contactId, senderId, 'email', msgToken, status,
      rnd() > 0.5 ? '51.83.44.17' : '45.148.9.212',
      iso(sentAt), delivered ? iso(sentAt + 9000) : null,
      opened ? iso(sentAt + 600000) : null, opened ? 1 + Math.floor(rnd() * 2) : 0,
      clicked ? iso(sentAt + 700000) : null, clicked ? 1 : 0,
      clicked ? iso(sentAt + 720000) : null, lead ? iso(sentAt + 900000) : null,
      bounce ? iso(sentAt + 4000) : null, bounce ? 'hard' : null,
      complaint ? iso(sentAt + 1200000) : null, iso(sentAt),
    ]);

    addEvent('sent', { campaignId: past, messageId: mid, contactId, senderId });
    if (delivered) addEvent('delivered', { campaignId: past, messageId: mid, contactId });
    if (opened) addEvent('open', { campaignId: past, messageId: mid, contactId });
    if (clicked) addEvent('click', { campaignId: past, messageId: mid, contactId });
    if (bounce) addEvent('bounce', { campaignId: past, messageId: mid, contactId, meta: { type: 'hard' } });
    if (complaint) {
      addEvent('complaint', { campaignId: past, messageId: mid, contactId });
      suppressions.set(emailFor(i), 'complaint');
      suppressedIds.push(contactId);
    }
    if (unsub) {
      addEvent('unsub', { campaignId: past, messageId: mid, contactId });
      suppressions.set(emailFor(i), 'unsubscribe');
      suppressedIds.push(contactId);
    }

    if (lead) {
      const text = "J'accepte que mes informations soient transmises et traitées par l'un de vos partenaires, et que je sois recontacté(e) par téléphone et par e-mail.";
      const ip = `91.${100 + (i % 40)}.${10 + (i % 50)}.${20 + (i % 100)}`;
      const ua = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15';
      const at = iso(sentAt + 900000);
      consentRows.push([
        contactId, mid, msgToken, 'partenaire_optin', 1, 'mutuelle-v3.2',
        createHash('sha256').update(text).digest('hex'), text, ip, ua,
        JSON.stringify({ source: 'page_consentement', form_version: 'mutuelle-v3.2' }), at,
      ]);
      consentRows.push([
        contactId, mid, msgToken, 'contexte', 1, 'contexte-v1.0',
        createHash('sha256').update('Ce message vous est adressé à titre informatif. Il ne constitue pas un démarchage commercial.').digest('hex'),
        'Ce message vous est adressé à titre informatif.', ip, ua,
        JSON.stringify({ source: 'page_consentement', form_version: 'contexte-v1.0' }), at,
      ]);
      leadIds.push(contactId);
      addEvent('consent', { campaignId: past, messageId: mid, contactId, meta: { purpose: 'partenaire_optin' } });
    }
  }

  await q.insertMany('messages',
    ['id', 'campaign_id', 'contact_id', 'sender_id', 'channel', 'token', 'status', 'egress_ip',
      'sent_at', 'delivered_at', 'opened_at', 'open_count', 'clicked_at', 'click_count',
      'consent_link_at', 'consent_at', 'bounced_at', 'bounce_type', 'complained_at', 'created_at'],
    messageRows);

  await q.insertMany('consent_events',
    ['contact_id', 'message_id', 'token', 'purpose', 'granted', 'text_version', 'text_hash',
      'text_excerpt', 'ip', 'user_agent', 'proof', 'created_at'],
    consentRows);

  await q.insertMany('events',
    ['type', 'channel', 'campaign_id', 'message_id', 'contact_id', 'sender_id', 'created_at', 'meta'],
    eventRows);

  if (suppressions.size) {
    await q.insertMany('suppression', ['channel', 'value', 'reason', 'created_at'],
      [...suppressions].map(([value, reason]) => ['email', value, reason, iso(t0)]));
  }

  // les identifiants sont explicites : on recale les séquences PostgreSQL
  await q.syncSequences(['contacts', 'messages']);

  if (suppressedIds.length) {
    await q.run(`UPDATE contacts SET suppressed = 1, email_optin = 0, phone_optin = 0
                 WHERE id IN (${suppressedIds.map(() => '?').join(',')})`, ...suppressedIds);
  }

  if (leadIds.length) {
    await q.run(`UPDATE contacts SET consent_state='optin', email_optin=1, phone_optin=1
                 WHERE id IN (${leadIds.map(() => '?').join(',')})`, ...leadIds);
  }

  await q.run('UPDATE senders SET sent_today = 0');

  /* ---------- Campagnes prêtes à lancer ---------- */
  await q.run(
    `INSERT INTO campaigns (name,channel,template_id,status,rate_per_min,rotate_after,sender_pool,require_consent,created_at)
     VALUES (?,?,?,?,?,?,?,?,?)`,
    'Comparatif mutuelles — Vague 2 (à lancer)', 'email', tplEmail, 'draft', 90, 50,
    JSON.stringify(emailSenderIds), 0, iso(t0 - 3600000),
  );
  await q.run(
    `INSERT INTO campaigns (name,channel,template_id,status,rate_per_min,rotate_after,sender_pool,require_consent,created_at)
     VALUES (?,?,?,?,?,?,?,?,?)`,
    'SMS rappel comparatif — test', 'sms', tplSms, 'draft', 60, 40,
    JSON.stringify(smsSenderIds), 0, iso(t0 - 1800000),
  );

  /* ---------- Alertes de démonstration ---------- */
  await q.run('INSERT INTO alerts (severity,title,detail,created_at) VALUES (?,?,?,?)', 'warning',
    'Taux de plainte > 0,1 % sur « Vague 1 »',
    '2 plaintes pour 150 envois. Seuil Google Postmaster dépassé : suspendre le flux et purger la base.', iso(t0 - 7200000));
  await q.run('INSERT INTO alerts (severity,title,detail,created_at) VALUES (?,?,?,?)', 'info',
    'Domaine mutuelle-conseil.fr en warm-up (jour 3)',
    'Volume plafonné à 60 e-mails/jour jusqu’au jour 21. Ne pas dépasser 50 % de la réputation cible.', iso(t0 - 3600000));
}

if (process.argv[1] && process.argv[1].endsWith('seed.js')) {
  await initDb({ seed: seedFresh });
  console.log('Base de démonstration initialisée.');
}
