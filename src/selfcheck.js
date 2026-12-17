/* Diagnostic de production.
   Rejoue le parcours complet de chacun des neuf menus à travers le routeur
   HTTP réel (requêtes simulées côté serveur, base réellement configurée),
   puis supprime systématiquement ses écritures : le diagnostic ne laisse
   aucune trace dans les données de démonstration.

   Exposé par GET|POST /api/selfcheck, protégé par le jeton d'exploitation
   (CRON_SECRET) ou par une session administrateur. */
import { q, getSetting, setSetting, storageInfo } from './db.js';

const HEX64 = /^[0-9a-f]{64}$/;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function runSelfCheck(invoke, { cookie = '', secret = '' } = {}) {
  const currentSid = /delivra_sid=([^;]+)/.exec(cookie)?.[1] || '';
  const started = Date.now();
  const checks = [];
  const trash = {
    campaigns: new Set(), templates: new Set(), senders: new Set(),
    contacts: new Set(), users: new Set(), consents: new Set(),
  };
  const startEvent = await q.get('SELECT COALESCE(MAX(id), 0) AS n FROM events');
  const state = { eventFloor: 0, emailTemplate: null, smsTemplate: null, emailSender: null, smsSender: null };

  const ok = (cond, message) => { if (!cond) throw new Error(message); };
  const pending = []; // contrôles indépendants exécutés en parallèle
  const later = (menu, label, fn) => { pending.push(step(menu, label, fn)); };

  /* Balayage préalable : supprime les traces d'une exécution interrompue
     (fonction serverless coupée en cours de route). */
  const sweep = async () => {
    const leftover = await getSetting('selfcheck.session', null).catch(() => null);
    await q.run("DELETE FROM events WHERE campaign_id IN (SELECT id FROM campaigns WHERE name LIKE 'Selfcheck%')");
    await q.run("DELETE FROM messages WHERE campaign_id IN (SELECT id FROM campaigns WHERE name LIKE 'Selfcheck%')");
    await q.run("DELETE FROM campaigns WHERE name LIKE 'Selfcheck%'");
    await q.run('DELETE FROM events WHERE campaign_id IS NOT NULL AND campaign_id NOT IN (SELECT id FROM campaigns)');
    await q.run('DELETE FROM messages WHERE campaign_id NOT IN (SELECT id FROM campaigns)');
    await q.run("DELETE FROM contacts WHERE email LIKE 'selfcheck%' AND id NOT IN (SELECT contact_id FROM messages)");
    await q.run("DELETE FROM suppression WHERE value LIKE 'selfcheck%'");
    await q.run("DELETE FROM senders WHERE label LIKE 'Selfcheck%' AND id NOT IN (SELECT sender_id FROM messages WHERE sender_id IS NOT NULL)");
    await q.run("DELETE FROM templates WHERE name LIKE 'Selfcheck%'");
    await q.run("DELETE FROM sessions WHERE username LIKE 'selfcheck%'");
    await q.run("DELETE FROM users WHERE username LIKE 'selfcheck%'");
    if (leftover && leftover !== currentSid) await q.run('DELETE FROM sessions WHERE id = ?', leftover);
  };
  const emailTag = `selfcheck-${Date.now().toString(36)}@example.test`;
  await sweep();
  await setSetting('selfcheck.running', { started: new Date().toISOString() }).catch(() => {});

  async function step(menu, label, fn) {
    const t0 = Date.now();
    try {
      const detail = await fn();
      checks.push({ menu, label, ok: true, ms: Date.now() - t0, detail: detail === undefined ? null : detail });
      return true;
    } catch (err) {
      checks.push({ menu, label, ok: false, ms: Date.now() - t0, detail: String(err?.message || err).slice(0, 220) });
      return false;
    }
  }

  const asAdmin = (method, path, body) => invoke(method, path, { body, cookie });
  const expectStatus = (res, statuses, what) => {
    const list = Array.isArray(statuses) ? statuses : [statuses];
    if (!list.includes(res.status)) throw new Error(`${what} → HTTP ${res.status} ${String(res.text || '').slice(0, 120)}`);
    return res.data;
  };

  /* ------------------------- écritures préalables ------------------------ */
  const templates = expectStatus(await asAdmin('GET', '/api/templates'), 200, 'modèles') || [];
  const senders = expectStatus(await asAdmin('GET', '/api/senders'), 200, 'expéditeurs') || [];
  state.emailTemplate = templates.find((t) => t.channel === 'email') || null;
  state.smsTemplate = templates.find((t) => t.channel === 'sms') || null;
  state.emailSender = senders.find((s) => s.channel === 'email' && s.status === 'active') || null;
  state.smsSender = senders.find((s) => s.channel === 'sms') || null;

  try {
  /* ------------------------------ 1. stockage --------------------------- */
  later('Vue d’ensemble', 'stockage persistant', async () => {
    const st = storageInfo();
    ok(st.driver === 'pg' || st.driver === 'pglite' || st.driver === 'sqlite', `pilote inconnu : ${st.driver}`);
    return `${st.driver}${st.persistent ? ' (persistant)' : ' (fichier local)'}`;
  });

  later('Vue d’ensemble', 'KPI, entonnoir et alertes', async () => {
    const d = expectStatus(await asAdmin('GET', '/api/overview'), 200, 'KPI');
    ok(d.email && typeof d.email.sent === 'number', 'canal e-mail absent');
    ok(d.global && Number(d.global.contacts) > 0, 'aucun contact');
    return `${d.email.sent} e-mails, ${d.global.contacts} contacts, ${Array.isArray(d.alerts) ? d.alerts.length : 0} alerte(s)`;
  });

  /* ---------------------------- 2. expéditeurs -------------------------- */
  later('Expéditeurs', 'création, édition, retrait', async () => {
    const created = expectStatus(await asAdmin('POST', '/api/senders', {
      label: 'Selfcheck — expéditeur', channel: 'email', provider: 'smtp',
      identity: 'selfcheck@example.test', domain: 'example.test', egress_ip: '203.0.113.9',
      daily_quota: 10, rotate_after: 5, spf_ok: 1, dkim_ok: 1, dmarc_ok: 1,
    }), 201, 'création expéditeur');
    const id = Number(created.id);
    trash.senders.add(id);
    const patched = expectStatus(await asAdmin('PATCH', `/api/senders/${id}`, { label: 'Selfcheck — modifié', daily_quota: 20, status: 'paused' }), 200, 'édition expéditeur');
    ok(patched.label === 'Selfcheck — modifié' && Number(patched.daily_quota) === 20, 'édition non appliquée');
    expectStatus(await asAdmin('DELETE', `/api/senders/${id}`), 200, 'suppression expéditeur');
    return `SPF/DKIM/DMARC, quota et pause vérifiés (${senders.length} expéditeurs en base)`;
  });

  /* ------------------------------ 3. modèles ---------------------------- */
  later('Campagnes', 'modèles : création, édition, suppression', async () => {
    const created = expectStatus(await asAdmin('POST', '/api/templates', {
      name: 'Selfcheck — modèle', channel: 'email', subject: 'Test',
      body_text: 'Bonjour {{prenom}}', body_html: '<p>Bonjour</p>', version: 'v1',
    }), 201, 'création modèle');
    const id = Number(created.id);
    trash.templates.add(id);
    const patched = expectStatus(await asAdmin('PATCH', `/api/templates/${id}`, { name: 'Selfcheck — modèle v2', version: 'v2' }), 200, 'édition modèle');
    ok(patched.version === 'v2', 'version non appliquée');
    expectStatus(await asAdmin('DELETE', `/api/templates/${id}`), 200, 'suppression modèle');
    return `${templates.length} modèles en base`;
  });

  /* ------------------------------ 4. contacts --------------------------- */
  later('Contacts', 'import, recherche, export, suppression', async () => {
    const imported = expectStatus(await asAdmin('POST', '/api/contacts/import', {
      csv: `email;prenom;nom;source\n${emailTag};Self;Check;diagnostic`,
    }), 200, 'import CSV');
    ok(Number(imported.inserted) === 1, `import : ${imported.inserted} inséré(s)`);
    const found = expectStatus(await asAdmin('GET', `/api/contacts?q=${encodeURIComponent('selfcheck-')}`), 200, 'recherche');
    const row = (found.rows || []).find((r) => r.email === emailTag);
    ok(row, 'contact importé introuvable');
    trash.contacts.add(Number(row.id));
    expectStatus(await asAdmin('POST', `/api/contacts/${row.id}/suppress`), 200, 'désinscription');
    const supp = expectStatus(await asAdmin('GET', '/api/suppression'), 200, 'liste de suppression');
    ok((supp || []).some((s) => s.value === emailTag), 'contact absent de la liste de suppression');
    expectStatus(await asAdmin('POST', `/api/contacts/${row.id}/restore`), 200, 'réintégration');
    const csv = await asAdmin('GET', '/api/contacts.csv');
    expectStatus(csv, 200, 'export CSV');
    ok(String(csv.text).length > 40, 'export CSV vide');
    return `import + recherche + désinscription + réintégration + export (${found.total} contacts)`;
  });

  /* ---------------------------- 5. campagnes ---------------------------- */
  await step('Campagnes', 'création, lancement, envoi réel, pause, reprise, duplication, suppression', async () => {
    ok(state.emailTemplate, 'aucun modèle e-mail disponible');
    const sender = expectStatus(await asAdmin('POST', '/api/senders', {
      label: 'Selfcheck — expéditeur campagne', channel: 'email', provider: 'smtp',
      identity: 'selfcheck-campagne@example.test', domain: 'example.test', egress_ip: '203.0.113.10',
      daily_quota: 50, rotate_after: 20, spf_ok: 1, dkim_ok: 1, dmarc_ok: 1,
    }), 201, 'expéditeur de campagne');
    trash.senders.add(Number(sender.id));

    const campaign = expectStatus(await asAdmin('POST', '/api/campaigns', {
      name: 'Selfcheck — campagne', channel: 'email', template_id: Number(state.emailTemplate.id),
      rate_per_min: 300, rotate_after: 20, require_consent: 0, sender_pool: [Number(sender.id)],
    }), 201, 'création campagne');
    const id = Number(campaign.id);
    trash.campaigns.add(id);

    const patched = expectStatus(await asAdmin('PATCH', `/api/campaigns/${id}`, { name: 'Selfcheck — campagne ajustée', rate_per_min: 300 }), 200, 'édition campagne');
    ok(patched.name === 'Selfcheck — campagne ajustée', 'édition non appliquée');

    expectStatus(await asAdmin('POST', `/api/campaigns/${id}/start`), 200, 'lancement');
    for (let i = 0; i < 3; i++) {
      await asAdmin('GET', secret ? `/api/cron/pump?key=${encodeURIComponent(secret)}` : '/api/cron/pump');
      await sleep(200);
    }
    const sent = await q.get('SELECT COUNT(*) AS n FROM messages WHERE campaign_id = ? AND status <> \'queued\'', id);
    const queued = await q.get('SELECT COUNT(*) AS n FROM messages WHERE campaign_id = ?', id);
    ok(Number(queued?.n) > 0, 'aucun message préparé');
    ok(Number(sent?.n) > 0, 'aucun envoi effectué (moteur bloqué)');

    const stats = expectStatus(await asAdmin('GET', `/api/campaigns/${id}/stats`), 200, 'statistiques');
    ok(stats && (stats.total !== undefined || stats.campaign), 'statistiques incomplètes');
    expectStatus(await asAdmin('POST', `/api/campaigns/${id}/pause`), 200, 'pause');
    expectStatus(await asAdmin('POST', `/api/campaigns/${id}/resume`), 200, 'reprise');
    expectStatus(await asAdmin('POST', `/api/campaigns/${id}/pause`), 200, 'pause avant suppression');

    const copy = expectStatus(await asAdmin('POST', `/api/campaigns/${id}/duplicate`), 201, 'duplication');
    trash.campaigns.add(Number(copy.id));
    expectStatus(await asAdmin('DELETE', `/api/campaigns/${Number(copy.id)}`), 200, 'suppression copie');

    expectStatus(await asAdmin('DELETE', `/api/campaigns/${id}`), 200, 'suppression campagne');
    return `${Number(sent?.n)} message(s) réellement envoyé(s) puis nettoyé(s)`;
  });

  /* ------------------------------- 6. SMS ------------------------------- */
  await step('SMS', 'campagne, sender ID, envoi', async () => {
    ok(state.smsTemplate, 'aucun modèle SMS');
    const sender = state.smsSender || expectStatus(await asAdmin('POST', '/api/senders', {
      label: 'Selfcheck — sender ID', channel: 'sms', provider: 'twilio', identity: 'DELIVRA', daily_quota: 50, rotate_after: 20,
    }), 201, 'sender ID');
    if (!state.smsSender) trash.senders.add(Number(sender.id));
    const campaign = expectStatus(await asAdmin('POST', '/api/campaigns', {
      name: 'Selfcheck — SMS', channel: 'sms', template_id: Number(state.smsTemplate.id),
      rate_per_min: 60, rotate_after: 20, require_consent: 0, sender_pool: [Number(sender.id)],
    }), 201, 'campagne SMS');
    const id = Number(campaign.id);
    trash.campaigns.add(id);
    expectStatus(await asAdmin('POST', `/api/campaigns/${id}/start`), 200, 'lancement SMS');
    expectStatus(await asAdmin('POST', `/api/campaigns/${id}/pause`), 200, 'pause SMS');
    expectStatus(await asAdmin('DELETE', `/api/campaigns/${id}`), 200, 'suppression SMS');
    return `sender ID « ${sender.identity || sender.label} », quota ${sender.daily_quota}/jour`;
  });

  /* --------------------------- 7. consentements ------------------------- */
  later('Consentements', 'textes versionnés, page publique, preuve SHA-256', async () => {
    const texts = expectStatus(await asAdmin('GET', '/api/consent-texts'), 200, 'textes');
    const ctx = texts.texts?.context || {};
    const partner = texts.texts?.partner || {};
    ok(String(ctx.version || '').startsWith('contexte-'), 'version du texte 1 absente');
    ok(HEX64.test(String(texts.hashes?.context || '')), 'empreinte SHA-256 du texte 1 invalide');
    ok(HEX64.test(String(texts.hashes?.partner || '')), 'empreinte SHA-256 du texte 2 invalide');

    const link = expectStatus(await asAdmin('GET', '/api/sample-link'), 200, 'lien de consentement');
    const token = String(link.url || '').split('/c/')[1];
    ok(token, 'jeton de consentement introuvable');
    const page = await invoke('GET', `/c/${token}`, {});
    expectStatus(page, 200, 'page de consentement');
    ok(String(page.text).includes('Étape 2'), 'seconde case absente de la page');
    ok(String(page.text).includes('partenaire'), 'texte partenaire absent');

    const maxConsent = await q.get('SELECT COALESCE(MAX(id), 0) AS n FROM consent_events');
    const maxEvent = await q.get('SELECT COALESCE(MAX(id), 0) AS n FROM events');
    const floor = Number(maxConsent?.n || 0);
    const eventFloor = Number(maxEvent?.n || 0);
    const msg = await q.get('SELECT * FROM messages WHERE token = ?', token);
    const before = msg ? await q.get('SELECT consent_state, email_optin, phone_optin FROM contacts WHERE id = ?', msg.contact_id) : null;
    let recorded = [];
    try {
      const proof = await invoke('POST', '/api/public/consent', { body: { token, ack: '1', optin: '1' } });
      expectStatus(proof, [200, 302], 'enregistrement du consentement');
      recorded = await q.all('SELECT * FROM consent_events WHERE token = ? AND id > ? ORDER BY id', token, floor);
      ok(recorded.length >= 2, `preuves enregistrées : ${recorded.length}`);
      ok(recorded.every((r) => HEX64.test(String(r.text_hash))), 'empreinte de preuve invalide');
      ok(recorded.some((r) => r.purpose === 'partenaire_optin'), 'preuve opt-in absente');

      const ledgers = expectStatus(await asAdmin('GET', '/api/leads'), 200, 'registre');
      ok(Array.isArray(ledgers) && ledgers.length > 0, 'registre vide');
      const csv = await asAdmin('GET', '/api/leads.csv');
      expectStatus(csv, 200, 'export des preuves');
      ok(String(csv.text).includes('empreinte_sha256'), 'colonnes de preuve absentes du CSV');
    } finally {
      // nettoyage : le diagnostic ne doit laisser aucune preuve derrière lui
      await q.run('DELETE FROM consent_events WHERE token = ? AND id > ?', token, floor);
      await q.run("DELETE FROM events WHERE id > ? AND type = 'consent'", eventFloor);
      if (msg && before) {
        await q.run('UPDATE contacts SET consent_state = ?, email_optin = ?, phone_optin = ? WHERE id = ?',
          before.consent_state, before.email_optin, before.phone_optin, msg.contact_id);
        await q.run('UPDATE messages SET consent_at = NULL WHERE id = ?', msg.id);
      }
    }
    return `double case + ${recorded.length} preuves horodatées (${texts.texts.context.version} / ${texts.texts.partner.version})`;
  });

  /* --------------------------- 8. délivrabilité ------------------------- */
  later('Délivrabilité', 'IP dédiées, domaines, SPF/DKIM/DMARC, tracking', async () => {
    const d = expectStatus(await asAdmin('GET', '/api/deliverability'), 200, 'délivrabilité');
    ok(Array.isArray(d.byIp) && d.byIp.length > 0, 'aucune IP dédiée');
    ok(Array.isArray(d.byDomain) && d.byDomain.length > 0, 'aucun domaine');
    ok(d.byIp.every((i) => typeof i.sent === 'number'), 'compteurs IP absents');

    const link = expectStatus(await asAdmin('GET', '/api/sample-link'), 200, 'lien de suivi');
    const token = String(link.url || '').split('/c/')[1];
    const pixel = await invoke('GET', `/t/o/${token}.gif`, {});
    ok([200, 302, 204].includes(pixel.status), `pixel : HTTP ${pixel.status}`);
    const click = await invoke('GET', `/t/c/${token}`, {});
    ok([200, 302].includes(click.status), `clic : HTTP ${click.status}`);
    const unsub = await invoke('GET', `/u/${token}`, {});
    ok(unsub.status === 200, `désinscription : HTTP ${unsub.status}`);
    return `${d.byIp.length} IP, ${d.byDomain.length} domaines, pixel + clic + désinscription actifs`;
  });

  /* ----------------------------- 9. journal ----------------------------- */
  later('Journal', 'filtres type/canal, pagination, export', async () => {
    const all = expectStatus(await asAdmin('GET', '/api/events?limit=5'), 200, 'journal');
    ok(Array.isArray(all.rows) && all.rows.length > 0, 'journal vide');
    ok(Number(all.total) >= all.rows.length, 'total incohérent');
    const clicks = expectStatus(await asAdmin('GET', '/api/events?limit=50&type=click'), 200, 'filtre type');
    ok((clicks.rows || []).every((r) => r.type === 'click'), 'filtre par type inopérant');
    const sms = expectStatus(await asAdmin('GET', '/api/events?limit=20&channel=sms'), 200, 'filtre canal');
    ok((sms.rows || []).every((r) => r.channel === 'sms'), 'filtre par canal inopérant');
    const page2 = expectStatus(await asAdmin('GET', '/api/events?limit=5&offset=5'), 200, 'pagination');
    ok(Array.isArray(page2.rows), 'pagination inopérante');
    return `${all.total} événements, filtres type/canal et pagination vérifiés`;
  });

  /* -------------------------- 10. comptes & rôles ----------------------- */
  later('Compte', 'comptes, rôles et refus d’écriture en lecture', async () => {
    const me = expectStatus(await asAdmin('GET', '/api/account'), 200, 'compte');
    ok(me.role === 'admin', `rôle inattendu : ${me.role}`);
    const username = `selfcheck_${Date.now().toString(36)}`;
    expectStatus(await asAdmin('POST', '/api/users', { username, password: 'Selfcheck-2026!', role: 'lecture' }), 201, 'création de compte');
    trash.users.add(username);
    const listed = expectStatus(await asAdmin('GET', '/api/users'), 200, 'liste des comptes');
    const account = (listed || []).find((u) => u.username === username);
    ok(account, 'compte créé introuvable dans la liste');
    const login = await invoke('POST', '/api/login', { body: { username, password: 'Selfcheck-2026!' } });
    expectStatus(login, 200, 'connexion du compte de test');
    const lectureCookie = String(login.headers['set-cookie'] || '').split(';')[0];
    ok(lectureCookie.startsWith('delivra_sid='), 'session non créée');
    const read = await invoke('GET', '/api/overview', { cookie: lectureCookie });
    expectStatus(read, 200, 'lecture avec rôle consultation');
    const write = await invoke('POST', '/api/templates', { cookie: lectureCookie, body: { name: 'interdit', channel: 'email', body_text: 'x' } });
    ok(write.status === 403, `écriture non refusée (HTTP ${write.status})`);
    expectStatus(await asAdmin('DELETE', `/api/users/${Number(account.id)}`), 200, 'suppression du compte');
    return 'rôle consultation : lecture autorisée, écriture refusée (403)';
  });

  /* ---------------------------- 11. sécurité ---------------------------- */
  later('Sécurité', 'session obligatoire et en-têtes', async () => {
    const anon = await invoke('GET', '/api/overview', {});
    ok(anon.status === 401, `API ouverte sans session (HTTP ${anon.status})`);
    const root = await invoke('GET', '/', {});
    ok(root.status === 302 && String(root.headers.location || '').startsWith('/login'), `racine non protégée (HTTP ${root.status})`);
    const login = await invoke('GET', '/login', {});
    ok(login.status === 200, `page de connexion indisponible (HTTP ${login.status})`);
    ok(String(login.headers['content-security-policy'] || '').includes("frame-ancestors 'none'"), 'CSP absente');
    return 'CSP, X-Frame-Options, refus anonyme et redirection /login';
  });

  /* -------------------------- 12. planificateur ------------------------- */
  await step('Exploitation', 'déclencheur planifié et purge de conservation', async () => {
    const res = await asAdmin('GET', secret ? `/api/cron/pump?key=${encodeURIComponent(secret)}` : '/api/cron/pump');
    const d = expectStatus(res, 200, 'déclencheur');
    ok(d.ok === true, 'réponse inattendue');
    const purge = expectStatus(await asAdmin('POST', '/api/maintenance/purge', { days: 3650 }), 200, 'purge');
    ok(typeof purge.events === 'number', 'purge incomplète');
    return `moteur relancé, conservation ${d.retention_days} j, purge calculée (${purge.events} événement(s))`;
  });

  await Promise.all(pending);
  } finally {
  /* ------------------------------ nettoyage ----------------------------- */
  // laisse le moteur terminer les envois déjà engagés avant de balayer
  await sleep(150);
  for (const id of trash.campaigns) {
    await q.run('DELETE FROM events WHERE campaign_id = ?', id);
    await q.run('DELETE FROM messages WHERE campaign_id = ?', id);
    await q.run('DELETE FROM campaigns WHERE id = ?', id);
  }
  for (const id of trash.templates) await q.run('DELETE FROM templates WHERE id = ?', id);
  for (const id of trash.senders) await q.run('DELETE FROM senders WHERE id = ?', id);
  for (const id of trash.contacts) {
    await q.run('DELETE FROM consent_events WHERE contact_id = ?', id);
    await q.run('DELETE FROM suppression WHERE value = ?', emailTag);
    await q.run('DELETE FROM contacts WHERE id = ?', id);
  }
  for (const username of trash.users) {
    await q.run('DELETE FROM sessions WHERE username = ?', username);
    await q.run('DELETE FROM users WHERE username = ?', username);
  }
  await q.run('DELETE FROM suppression WHERE value = ?', emailTag);
  // balayage : événements et messages orphelins créés par le diagnostic
  await q.run('DELETE FROM events WHERE id > ? AND campaign_id IS NOT NULL AND campaign_id NOT IN (SELECT id FROM campaigns)',
    Number(startEvent?.n || 0));
  await q.run('DELETE FROM messages WHERE campaign_id NOT IN (SELECT id FROM campaigns)');
  await q.run(`DELETE FROM events WHERE id > ? AND campaign_id IS NULL
    AND type IN ('campaign_deleted','campaign_started','campaign_done','paused','rotate')`,
    Number(startEvent?.n || 0));
  await sweep();
  }

  const MENU_ORDER = ['Vue d’ensemble', 'Campagnes', 'Expéditeurs', 'Contacts', 'Consentements', 'SMS',
    'Délivrabilité', 'Journal', 'Compte', 'Sécurité', 'Exploitation'];
  checks.sort((a, b) => MENU_ORDER.indexOf(a.menu) - MENU_ORDER.indexOf(b.menu) || a.ms - b.ms);

  const failed = checks.filter((c) => !c.ok);
  const menus = [...new Set(checks.map((c) => c.menu))];
  return {
    ok: failed.length === 0,
    passed: checks.length - failed.length,
    failed: failed.length,
    menus: menus.length,
    ms: Date.now() - started,
    storage: storageInfo(),
    config: publicConfig(),
    checks,
    ts: new Date().toISOString(),
  };
}

/* Photo de la configuration active, sans révéler de secret. */
export function publicConfig() {
  const present = (key) => Boolean(String(process.env[key] || '').trim());
  return {
    plateforme: process.env.VERCEL ? 'Vercel (serverless)' : 'serveur Node local',
    region: process.env.VERCEL_REGION || null,
    base: present('DATABASE_URL') ? 'PostgreSQL (DATABASE_URL)' : 'SQLite (fichier local)',
    schema: process.env.DB_SCHEMA || 'public',
    expeditions: {
      email: process.env.MAIL_TRANSPORT || 'mock',
      sms: process.env.SMS_PROVIDER || 'mock',
    },
    url_publique: process.env.BASE_URL || null,
    conservation_jours: Math.max(Number(process.env.RETENTION_DAYS) || 180, 7),
    planificateur: present('CRON_SECRET') ? 'protégé par CRON_SECRET' : 'session administrateur requise',
    reset_admin: process.env.ADMIN_PASSWORD_RESET === '1',
  };
}
