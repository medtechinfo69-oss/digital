/* Test de fumée du prototype — à lancer serveur démarré : node scripts/smoke.js */
const BASE = process.env.BASE_URL || 'http://localhost:3000';
let ok = 0, ko = 0;

const check = (name, cond, extra = '') => {
  if (cond) { ok++; console.log(`  ✅ ${name}`); }
  else { ko++; console.log(`  ❌ ${name} ${extra}`); }
};

let COOKIE = '';

const j = async (path, opts) => {
  const res = await fetch(BASE + path, {
    headers: { 'Content-Type': 'application/json', ...(COOKIE ? { Cookie: COOKIE } : {}) },
    ...opts,
    headers: { 'Content-Type': 'application/json', ...(COOKIE ? { Cookie: COOKIE } : {}), ...(opts?.headers || {}) },
    body: opts?.body ? JSON.stringify(opts.body) : undefined,
  });
  return { status: res.status, data: await res.json().catch(() => ({})) };
};

const login = async () => {
  const res = await fetch(BASE + '/api/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      username: process.env.ADMIN_USER || 'admin',
      password: process.env.ADMIN_PASSWORD || 'delivra2026',
    }),
  });
  const raw = res.headers.getSetCookie?.() || [];
  COOKIE = (raw.map((c) => c.split(';')[0]).join('; ')) || '';
  return { status: res.status, cookie: COOKIE };
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

console.log(`\nTest de fumée → ${BASE}\n`);

// 1. santé
const health = await j('/api/health');
check('service disponible', health.status === 200 && health.data.ok);

// 1 bis. authentification
const anon = await j('/api/overview');
check('API protégée sans session', anon.status === 401, `(status=${anon.status})`);
const signed = await login();
check('connexion (admin / delivra2026)', signed.status === 200 && !!signed.cookie);
const me = await j('/api/me');
check('session reconnue', me.data.authenticated === true, JSON.stringify(me.data));
const pageAnon = await fetch(`${BASE}/`, { redirect: 'manual' });
check('interface redirigée vers /login', pageAnon.status === 302 && pageAnon.headers.get('location')?.startsWith('/login'));

// 2. réinitialisation sur une base propre
await j('/api/reset', { method: 'POST', body: {} });
const ov0 = (await j('/api/overview')).data;
check('campagne historique seedée', ov0.email.sent === 150, `(sent=${ov0.email.sent})`);
check('11 leads qualifiés dans le registre', ov0.global.leads === 11, `(leads=${ov0.global.leads})`);
check('alertes de démonstration présentes', ov0.alerts.length >= 1);

// 3. création + lancement d'une campagne avec rotation courte
const camp = await j('/api/campaigns', {
  method: 'POST',
  body: { name: 'Smoke rotation', channel: 'email', template_id: 1, rate_per_min: 240, rotate_after: 3, sender_pool: [1, 2] },
});
check('création de campagne', camp.status === 201);
const cid = camp.data.id;
const started = await j(`/api/campaigns/${cid}/start`, { method: 'POST', body: {} });
check('lancement de campagne', started.data.ok === true);

await sleep(4000);
const ov1 = (await j('/api/overview')).data;
check('envois en cours', ov1.running.some((r) => r.id === cid), JSON.stringify(ov1.running));
check('débit respecté (~4 s à 240/min)', ov1.running[0]?.sent >= 4, `(sent=${ov1.running[0]?.sent})`);

const events = (await j('/api/events?limit=500')).data.rows || [];
const rotations = events.filter((e) => e.type === 'rotate' && e.campaign_id === cid);
check('rotation après X envois', rotations.length >= 2, `(${rotations.length} rotations)`);
check('rotation tracée avec IP/identité', !!rotations[0] && JSON.parse(rotations[0].meta).after === 3);

// 4. parcours de consentement public
const link = (await j('/api/sample-link')).data;
const token = link.url.split('/c/')[1];
const pageRes = await fetch(link.url);
const pageHtml = await pageRes.text();
check('page publique accessible', pageRes.status === 200);
check('deux cases non précochées',
  pageHtml.includes('name="ack"') && pageHtml.includes('name="optin"')
  && !/<input[^>]*\schecked/.test(pageHtml)
  && pageHtml.includes('disabled'));

const consentRes = await fetch(`${BASE}/api/public/consent`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-Forwarded-For': '203.0.113.42' },
  body: new URLSearchParams({ token, ack: '1', optin: '1' }),
});
check('enregistrement du consentement', consentRes.status === 200);
const leads = (await j('/api/leads')).data;
const proof = leads.find((l) => l.purpose === 'partenaire_optin' && l.ip === '203.0.113.42');
check('preuve avec IP / version / empreinte', !!proof && !!proof.text_version && proof.text_hash?.length === 64);
check('deux finalités distinctes', leads.filter((l) => l.ip === '203.0.113.42').length === 2);

// 5. tracking
const pixel = await fetch(`${BASE}/t/o/${token}.gif`);
check('pixel d’ouverture', pixel.status === 200 && pixel.headers.get('content-type') === 'image/gif');
const click = await fetch(`${BASE}/t/c/${token}`, { redirect: 'manual' });
check('clic tracké → redirection', click.status === 302 && click.headers.get('location') === `/c/${token}`);

// 6. désinscription one-click
const unsub = await fetch(`${BASE}/u/${token}`, { method: 'POST' });
check('désinscription one-click', unsub.status === 200);
const supp = (await j('/api/suppression')).data;
check('contact ajouté à la liste de suppression', supp.some((s) => s.reason === 'unsubscribe'));

// 7. plainte spam → alerte + retrait
const before = (await j('/api/overview')).data.alerts.length;
const complaint = await j('/api/simulate/complaint', { method: 'POST', body: { campaignId: cid } });
check('ingestion d’une plainte (ARF)', complaint.status === 200 && complaint.data.complaintRate > 0);
const after = (await j('/api/overview')).data;
check('alerte créée', after.alerts.length > before);

// 8. import CSV
const csv = 'email;prenom;nom;source\nsmoke.test@example.com;Smoke;Test;formulaire\ndoublon@example.net;Dou;Blon;import';
const imported = await j('/api/contacts/import', { method: 'POST', body: { csv } });
check('import CSV', imported.data.inserted === 2, JSON.stringify(imported.data));
const reimported = await j('/api/contacts/import', { method: 'POST', body: { csv } });
check('dédoublonnage à l’import', reimported.data.inserted === 0 && reimported.data.skipped === 2);

// 9. nettoyage
await j('/api/reset', { method: 'POST', body: {} });

console.log(`\n${ok} test(s) réussi(s), ${ko} échec(s)\n`);
process.exit(ko ? 1 : 0);
