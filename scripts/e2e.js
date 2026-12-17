/* Parcours complet de tous les écrans de l'interface (serveur démarré) :
   node scripts/e2e.js  — vérifie chaque menu, bouton et formulaire.
   Laisse la base dans son état de démonstration (réinitialisation finale). */
const BASE = process.env.BASE_URL || 'http://localhost:3000';
let ok = 0, ko = 0;
let cookie = '';

const check = (name, cond, extra = '') => {
  if (cond) { ok++; console.log(`  ✅ ${name}`); }
  else { ko++; console.log(`  ❌ ${name} ${extra}`); }
};

async function call(path, { method = 'GET', body, raw = false, headers = {} } = {}) {
  const res = await fetch(BASE + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}), ...headers },
    body: body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body)),
    redirect: 'manual',
  });
  const text = await res.text();
  let data = {};
  try { data = JSON.parse(text); } catch { /* non JSON */ }
  return { status: res.status, data, text, headers: res.headers };
}

const login = async () => {
  const res = await fetch(BASE + '/api/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      username: process.env.ADMIN_USER || 'admin',
      password: process.env.ADMIN_PASSWORD || 'delivra2026',
    }),
  });
  const setCookie = res.headers.getSetCookie?.() || [];
  cookie = setCookie.map((c) => c.split(';')[0]).join('; ');
  return res.status;
};

console.log(`\nParcours complet → ${BASE}\n`);
check('connexion', (await login()) === 200 && cookie.startsWith('delivra_sid='));

/* ---------- 0. socle : réinitialisation ---------- */
await call('/api/reset', { method: 'POST', body: {} });

/* ---------- 1. Vue d'ensemble ---------- */
const ov = (await call('/api/overview')).data;
check('vue d\'ensemble : KPI e-mail', ov.email?.sent === 150 && ov.email?.leads === 11, `sent=${ov.email?.sent}`);
check('vue d\'ensemble : séries temporelles', Array.isArray(ov.timeseries) && ov.timeseries.length === 30);
check('vue d\'ensemble : alertes de surveillance', ov.alerts?.length >= 2, `alerts=${ov.alerts?.length}`);
check('vue d\'ensemble : répartition expéditeurs', ov.senders?.length === 7);
check('vue d\'ensemble : transport exposé', !!ov.transport?.email);

/* ---------- 2. Alertes : traitement ---------- */
const alertId = ov.alerts[0].id;
const resolved = await call(`/api/alerts/${alertId}/resolve`, { method: 'POST', body: {} });
const ovAfter = (await call('/api/overview')).data;
check('alerte marquée comme traitée', resolved.status === 200 && ovAfter.alerts.length === ov.alerts.length - 1);

/* ---------- 3. Campagnes ---------- */
const created = await call('/api/campaigns', {
  method: 'POST',
  body: { name: 'E2E — campagne temporaire', channel: 'email', template_id: 1, rate_per_min: 240, rotate_after: 4, sender_pool: [1, 2] },
});
check('création de campagne', created.status === 201 && created.data.id > 0);
const cid = created.data.id;

const patched = await call(`/api/campaigns/${cid}`, { method: 'PATCH', body: { rate_per_min: 300, rotate_after: 6, name: 'E2E — renommée' } });
check('édition de campagne', patched.status === 200 && patched.data.rate_per_min === 300 && patched.data.rotate_after === 6);

const dup = await call(`/api/campaigns/${cid}/duplicate`, { method: 'POST', body: {} });
check('duplication en brouillon', dup.status === 201 && dup.data.status === 'draft' && dup.data.id !== cid);

const stats0 = await call(`/api/campaigns/${cid}/stats`);
check('détail campagne (stats par expéditeur)', stats0.status === 200 && Array.isArray(stats0.data.perSender));

const started = await call(`/api/campaigns/${cid}/start`, { method: 'POST', body: {} });
check('lancement', started.data.ok === true);
await new Promise((r) => setTimeout(r, 2500));
const running = (await call('/api/overview')).data.running.some((r) => r.id === cid);
check('moteur en cours d\'exécution', running);

const delRunning = await call(`/api/campaigns/${cid}`, { method: 'DELETE' });
check('suppression refusée pendant l\'envoi', delRunning.status === 409, `status=${delRunning.status}`);

const paused = await call(`/api/campaigns/${cid}/pause`, { method: 'POST', body: {} });
check('pause', paused.status === 200);
const resumed = await call(`/api/campaigns/${cid}/resume`, { method: 'POST', body: {} });
check('reprise', resumed.data.ok === true);
await call(`/api/campaigns/${cid}/pause`, { method: 'POST', body: {} });
await new Promise((r) => setTimeout(r, 1200)); // laisse retomber les envois en vol

const delDraft = await call(`/api/campaigns/${dup.data.id}`, { method: 'DELETE' });
check('suppression d\'un brouillon', delDraft.status === 200);

/* ---------- 4. Expéditeurs ---------- */
const sender = await call('/api/senders', {
  method: 'POST',
  body: { channel: 'email', label: 'E2E — flux test', identity: 'e2e@example.org', provider: 'smtp', egress_ip: '203.0.113.9', daily_quota: 150, rotate_after: 25, spf_ok: '1', dkim_ok: '1', dmarc_ok: '1' },
});
check('ajout d\'un expéditeur', sender.status === 201 && sender.data.id > 0);
const sid = sender.data.id;
const senderPatched = await call(`/api/senders/${sid}`, { method: 'PATCH', body: { status: 'paused', rotate_after: 10 } });
check('mise en pause d\'un expéditeur', senderPatched.status === 200 && senderPatched.data.status === 'paused');
const senderDeleted = await call(`/api/senders/${sid}`, { method: 'DELETE' });
check('retrait d\'un expéditeur', senderDeleted.status === 200);
const sendersAfter = (await call('/api/senders')).data;
check('pool revenu à 7 comptes', sendersAfter.length === 7, `n=${sendersAfter.length}`);

/* ---------- 5. Contacts ---------- */
const page1 = (await call('/api/contacts?limit=10&offset=0')).data;
check('pagination des contacts', page1.rows.length === 10 && page1.total === 240 && page1.all === 240, `rows=${page1.rows.length} total=${page1.total}`);
const page2 = (await call('/api/contacts?limit=10&offset=10')).data;
check('page 2 distincte de la page 1', page2.rows[0].id === page1.rows[10 - 1].id + 1);
const search = (await call('/api/contacts?q=girard&limit=50')).data;
check('recherche plein texte', search.rows.length > 0 && search.rows.every((r) => `${r.email} ${r.first_name} ${r.last_name}`.toLowerCase().includes('girard')));
const optin = (await call('/api/contacts?filter=optin')).data;
check('filtre opt-in', optin.total === 11, `total=${optin.total}`);
const suppressed = (await call('/api/contacts?filter=suppressed')).data;
check('filtre liste de suppression', suppressed.total === 5, `total=${suppressed.total}`);
const csv = await call('/api/contacts.csv');
check('export CSV des contacts', csv.status === 200 && csv.text.split('\n').length >= 241 && csv.text.includes('email;telephone'));

const cidContact = page1.rows.find((r) => !r.suppressed).id;
await call(`/api/contacts/${cidContact}/suppress`, { method: 'POST', body: {} });
const suppAfter = (await call('/api/contacts?filter=suppressed')).data;
check('désinscription manuelle', suppAfter.total === 6, `total=${suppAfter.total}`);
const restored = await call(`/api/contacts/${cidContact}/restore`, { method: 'POST', body: {} });
const suppRestored = (await call('/api/contacts?filter=suppressed')).data;
check('réintégration d\'un contact', restored.status === 200 && suppRestored.total === 5, `total=${suppRestored.total}`);

/* ---------- 6. Modèles ---------- */
const tpl = await call('/api/templates', {
  method: 'POST',
  body: { name: 'E2E — modèle temporaire', channel: 'sms', body_text: 'Test {{lien_comparatif}}', version: 'v1' },
});
check('création de modèle', tpl.status === 201 && tpl.data.id > 0);
const tplPatched = await call(`/api/templates/${tpl.data.id}`, { method: 'PATCH', body: { name: 'E2E — modèle renommé' } });
check('édition de modèle', tplPatched.status === 200 && tplPatched.data.name.includes('renommé'));
const tplInUse = await call('/api/templates/1', { method: 'DELETE' });
check('suppression refusée si modèle utilisé', tplInUse.status === 409, `status=${tplInUse.status}`);
const tplDeleted = await call(`/api/templates/${tpl.data.id}`, { method: 'DELETE' });
check('suppression d\'un modèle', tplDeleted.status === 200);

/* ---------- 7. Consentements ---------- */
const texts = (await call('/api/consent-texts')).data;
check('textes de consentement chargés', texts.texts?.context?.version && texts.hashes?.partner?.length === 64);
const original = { context: texts.texts.context, partner: texts.texts.partner };
const modified = await call('/api/consent-texts', {
  method: 'POST',
  body: { context: { text: `${original.context.text} (précision E2E)` } },
});
check('versionnement automatique du texte', modified.status === 200
  && modified.data.texts.context.version !== original.context.version, modified.data?.texts?.context?.version);
const reverted = await call('/api/consent-texts', {
  method: 'POST',
  body: { context: original.context, partner: original.partner },
});
check('retour aux textes de référence', reverted.status === 200 && reverted.data.texts.context.version === original.context.version);

const leads = (await call('/api/leads')).data;
check('registre des preuves', Array.isArray(leads) && leads.length >= 20 && !!leads[0].text_hash);
const leadsCsv = await call('/api/leads.csv');
check('export des preuves (CSV)', leadsCsv.status === 200 && leadsCsv.text.includes('empreinte_sha256'));

/* ---------- 8. Journal ---------- */
const eventsAll = (await call('/api/events?limit=200')).data;
check('journal paginé', eventsAll.rows.length === 200 && eventsAll.total > 200, `total=${eventsAll.total}`);
const eventsComplaints = (await call('/api/events?type=complaint')).data;
check('filtre par type', eventsComplaints.rows.length >= 2 && eventsComplaints.rows.every((e) => e.type === 'complaint'));
const eventsSms = (await call('/api/events?channel=sms')).data;
check('filtre par canal', Array.isArray(eventsSms.rows));
const eventsPage2 = (await call('/api/events?limit=50&offset=50')).data;
check('pagination du journal', eventsPage2.rows.length === 50 && Number(eventsPage2.rows[0].id) < Number(eventsAll.rows[49].id),
  `len=${eventsPage2.rows.length} first=${eventsPage2.rows[0]?.id} ref=${eventsAll.rows[49]?.id} total=${eventsAll.total}`);

/* ---------- 9. SMS & délivrabilité ---------- */
const smsCamp = (await call('/api/campaigns')).data.find((c) => c.channel === 'sms' && c.status === 'draft');
check('campagne SMS disponible', !!smsCamp);
const smsStarted = await call(`/api/campaigns/${smsCamp.id}/start`, { method: 'POST', body: {} });
check('envoi SMS lancé', smsStarted.data.ok === true);
await new Promise((r) => setTimeout(r, 2500));
const ovSms = (await call('/api/overview')).data;
check('KPI SMS alimentés', ovSms.sms.sent > 0, `sent=${ovSms.sms.sent}`);
await call(`/api/campaigns/${smsCamp.id}/pause`, { method: 'POST', body: {} });

const deliv = (await call('/api/deliverability')).data;
check('délivrabilité par IP', deliv.byIp.length >= 2 && deliv.byIp[0].sent > 0);
check('délivrabilité par domaine', deliv.byDomain.length === 4);

/* ---------- 10. Moteur & exploitation ---------- */
const cron = await call('/api/cron/pump');
check('déclencheur d\'envoi (cron)', cron.status === 200 && cron.data.ok === true);
const anon = await fetch(`${BASE}/api/cron/pump`, { headers: { Authorization: 'Bearer faux' } });
check('cron protégé sans jeton valide', anon.status === 401 || process.env.CRON_SECRET === undefined);

const home = await fetch(`${BASE}/`, { headers: { Cookie: cookie } });
const homeHtml = await home.text();
check('interface servie', home.status === 200 && homeHtml.includes('Delivra'));
const appJs = await (await fetch(`${BASE}/app.js`)).text();
check('bundle interface complet', appJs.includes('renderDeliverability') && appJs.includes('campaign-duplicate'));

/* ---------- 11. Comptes, rôles et sécurité ---------- */
const account = (await call('/api/account')).data;
check('compte courant exposé', account.user === 'admin' && account.role === 'admin', JSON.stringify(account.role));

const newUser = await call('/api/users', {
  method: 'POST', body: { username: 'e2e.lecture', password: 'LectureE2E2026', role: 'lecture' },
});
check('création d\'un compte en consultation', newUser.status === 201 && newUser.data.ok === true, JSON.stringify(newUser.data));
const usersList = (await call('/api/users')).data;
const lectureId = usersList.find((u) => u.username === 'e2e.lecture')?.id;
check('compte listé', !!lectureId && usersList.length >= 2);

const lectureLogin = await fetch(`${BASE}/api/login`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ username: 'e2e.lecture', password: 'LectureE2E2026' }),
});
const lectureCookie = (lectureLogin.headers.getSetCookie?.() || []).map((c) => c.split(';')[0]).join('; ');
const asLecture = async (path, method = 'GET') => {
  const r = await fetch(BASE + path, { method, headers: { Cookie: lectureCookie, 'Content-Type': 'application/json' }, body: method === 'GET' ? undefined : '{}' });
  return { status: r.status, data: await r.json().catch(() => ({})) };
};
check('connexion en consultation', lectureLogin.status === 200 && lectureCookie.startsWith('delivra_sid='));
check('lecture : consultation autorisée', (await asLecture('/api/overview')).status === 200);
const forbidden = await asLecture('/api/reset', 'POST');
check('lecture : écriture refusée', forbidden.status === 403, `status=${forbidden.status}`);
check('lecture : gestion des comptes refusée', (await asLecture('/api/users', 'POST')).status === 403);

const resetPw = await call(`/api/users/${lectureId}/password`, { method: 'POST', body: { password: 'LectureE2E2027' } });
check('réinitialisation d\'un mot de passe (admin)', resetPw.status === 200);
const newLogin = await fetch(`${BASE}/api/login`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ username: 'e2e.lecture', password: 'LectureE2E2027' }),
});
check('nouveau mot de passe accepté', newLogin.status === 200);

const delUser = await call(`/api/users/${lectureId}`, { method: 'DELETE' });
check('suppression d\'un compte', delUser.status === 200 && delUser.data.ok === true);
check('sessions du compte supprimé fermées', (await asLecture('/api/overview')).status === 401);

const ownPw = await call('/api/account/password', { method: 'POST', body: { current: 'Delivra!E2E2026', next: 'Delivra!E2E2027' } });
check('refus d\'un mot de passe actuel erroné', ownPw.status === 400 && ownPw.data.error === 'mot_de_passe_actuel_invalide');

const purge = await call('/api/maintenance/purge', { method: 'POST', body: { days: 180 } });
check('purge de conservation', purge.status === 200 && typeof purge.data.events === 'number');

const headers = (await call('/api/health')).headers;
check('en-têtes de sécurité', headers.get('x-content-type-options') === 'nosniff'
  && headers.get('x-frame-options') === 'DENY'
  && (headers.get('content-security-policy') || '').includes("default-src 'self'"));
const httpsHeaders = await fetch(`${BASE}/api/health`, { headers: { 'X-Forwarded-Proto': 'https' } });
check('HSTS en HTTPS', (httpsHeaders.headers.get('strict-transport-security') || '').includes('max-age'));

/* ---------- 12. Retour à l'état de démonstration ---------- */
await call('/api/reset', { method: 'POST', body: {} });
const finalOv = (await call('/api/overview')).data;
check('base réinitialisée', finalOv.email.sent === 150 && finalOv.global.contacts === 240);

console.log(`\n${ok} test(s) réussi(s), ${ko} échec(s)\n`);
process.exit(ko ? 1 : 0);
