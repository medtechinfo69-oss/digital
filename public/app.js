/* Delivra — interface de pilotage (vanilla JS, aucune dépendance) */

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];

const state = {
  tab: 'overview', ov: null, campaigns: [], senders: [], templates: [],
  contacts: { rows: [], total: 0, all: 0, offset: 0, limit: 50 },
  leads: [], events: [], eventsTotal: 0, deliv: null,
  consentTexts: null, sampleLink: null, account: null, users: [],
  eventFilter: 'all', eventChannel: 'all',
  contactFilter: 'all', contactQuery: '', contactOffset: 0, contactLimit: 50,
  detail: null, busy: false,
};

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const nf = new Intl.NumberFormat('fr-FR');
const fmt = (n) => nf.format(Number(n || 0));
const pct = (n) => `${Number(n || 0).toFixed(2).replace('.', ',')} %`;
const dt = (iso) => (iso ? new Date(iso).toLocaleString('fr-FR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '—');
const hhmm = (iso) => (iso ? new Date(iso).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '—');
const short = (v, n = 45) => (v && String(v).length > n ? `${String(v).slice(0, n)}…` : v || '—');

const EVENT_LABEL = {
  queued: ['Mise en file', 'grey'], sent: ['Envoi', 'blue'], delivered: ['Délivré', 'acc'],
  open: ['Ouverture', 'blue'], click: ['Clic comparatif', 'violet'], consent_link: ['Page consentement', 'violet'],
  consent: ['Lead qualifié', 'acc'], bounce: ['Bounce', 'warn'], complaint: ['Plainte spam', 'bad'],
  unsub: ['Désinscription', 'bad'], blocked: ['Bloqué (suppression)', 'grey'], rotate: ['Rotation expéditeur', 'violet'],
  paused: ['Pause', 'warn'], campaign_done: ['Campagne terminée', 'acc'],
};

function toast(msg, bad = false) {
  const el = document.createElement('div');
  el.className = `toast${bad ? ' bad' : ''}`;
  el.textContent = msg;
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 4200);
}

async function api(path, options = {}) {
  const res = await fetch(path, {
    headers: { 'Content-Type': 'application/json' },
    ...options,
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) {
    location.href = `/login?next=${encodeURIComponent(location.pathname + location.search)}`;
    throw new Error('session_expiree');
  }
  if (!res.ok) throw new Error(data.error || `http_${res.status}`);
  return data;
}

/* ------------------------------- chargement ------------------------------- */

async function load() {
  const [ov, campaigns, senders, templates, account] = await Promise.all([
    api('/api/overview'), api('/api/campaigns'), api('/api/senders'), api('/api/templates'), api('/api/account'),
  ]);
  Object.assign(state, { ov, campaigns, senders, templates, account });

  if (state.tab === 'account' && account.role === 'admin') {
    state.users = await api('/api/users');
  }

  if (state.tab === 'contacts') {
    const qs = new URLSearchParams({
      filter: state.contactFilter, q: state.contactQuery,
      offset: state.contactOffset, limit: state.contactLimit,
    });
    state.contacts = await api(`/api/contacts?${qs}`);
  }
  if (state.tab === 'consent') {
    const [leads, texts, sample] = await Promise.all([
      api('/api/leads'), api('/api/consent-texts'), api('/api/sample-link').catch(() => null),
    ]);
    state.leads = leads; state.consentTexts = texts; state.sampleLink = sample;
  }
  if (state.tab === 'journal' || state.tab === 'overview') {
    const qs = new URLSearchParams({
      limit: 200, offset: 0,
      type: state.tab === 'journal' && state.eventFilter !== 'all' ? state.eventFilter : '',
      channel: state.tab === 'journal' && state.eventChannel !== 'all' ? state.eventChannel : '',
    });
    const r = await api(`/api/events?${qs}`);
    state.events = r.rows || [];
    state.eventsTotal = r.total || state.events.length;
  }
  if (state.tab === 'deliverability') {
    state.deliv = await api('/api/deliverability');
  }
  if (state.tab === 'sms' || state.tab === 'consent') {
    state.sampleLink = state.sampleLink || await api('/api/sample-link').catch(() => null);
  }
}

/* -------------------------------- rendu ---------------------------------- */

function renderHeader() {
  const ov = state.ov;
  if (!ov) return;
  const live = ov.running.length;
  const t = ov.transport;
  $('#topPills').innerHTML = `
    <span class="pill"><span class="dot ${live ? '' : 'off'}"></span>${live ? `<b>${live}</b> campagne(s) en cours` : 'aucun envoi en cours'}</span>
    <span class="pill">Transport e-mail : <b>${t.email}</b></span>
    <span class="pill">SMS : <b>${t.sms}</b></span>
    <span class="pill">Base : <b>${fmt(ov.global.contacts)}</b> contacts · <b>${fmt(ov.global.optin)}</b> opt-in</span>
    <span class="pill">${esc(state.account?.user || '—')} · <b>${state.account?.role === 'admin' ? 'admin' : 'lecture'}</b></span>
    ${state.account?.role === 'admin' ? '<button class="sm" data-act="reset">Réinitialiser la démo</button>' : ''}`;
}

const kpi = (label, value, detail, cls = '') => `
  <div class="card kpi ${cls}">
    <div class="l">${label}</div>
    <div class="v">${value}</div>
    <div class="d">${detail || ''}</div>
  </div>`;

function sparkline(ts) {
  const w = 920, h = 120, pad = 10;
  const max = Math.max(1, ...ts.map((d) => d.sent), ...ts.map((d) => d.open));
  const step = w / Math.max(1, ts.length - 1);
  const y = (v) => h - pad - (v / max) * (h - pad * 2);
  const pts = (k) => ts.map((d, i) => `${(i * step).toFixed(1)},${y(d[k]).toFixed(1)}`).join(' ');
  const area = `0,${h - pad} ${pts('sent')} ${w},${h - pad}`;
  const grid = [0, 0.5, 1].map((f) => `<line x1="0" y1="${(y(max * f)).toFixed(1)}" x2="${w}" y2="${(y(max * f)).toFixed(1)}" stroke="#1b2b45" stroke-width="1"/>`).join('');
  return `<svg class="spark" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none">
    ${grid}
    <polygon points="${area}" fill="url(#g1)" opacity=".18"/>
    <defs><linearGradient id="g1" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#34d399"/><stop offset="1" stop-color="#34d399" stop-opacity="0"/></linearGradient></defs>
    <polyline points="${pts('sent')}" fill="none" stroke="#60a5fa" stroke-width="2"/>
    <polyline points="${pts('open')}" fill="none" stroke="#34d399" stroke-width="2"/>
    <polyline points="${pts('lead')}" fill="none" stroke="#a78bfa" stroke-width="2"/>
  </svg>
  <div class="legend">
    <span><i style="background:#60a5fa"></i>envois/min</span>
    <span><i style="background:#34d399"></i>ouvertures/min</span>
    <span><i style="background:#a78bfa"></i>leads/min</span>
    <span style="margin-left:auto">max ${fmt(max)}/min</span>
  </div>`;
}

function funnelBars(ch) {
  const max = Math.max(1, ch.funnel[0].value);
  return `<div class="bars">${ch.funnel.map((f) => `
    <div class="bar-row">
      <span class="muted">${f.step}</span>
      <div class="bar"><i style="width:${Math.max(2, (f.value / max) * 100)}%"></i></div>
      <span class="n">${fmt(f.value)}</span>
    </div>`).join('')}</div>`;
}

function alertBox(a) {
  const ic = a.severity === 'critical' ? '!' : a.severity === 'warning' ? '!' : 'i';
  return `<div class="alert ${a.severity}">
    <div class="ic">${ic}</div>
    <div style="flex:1"><b>${esc(a.title)}</b><div class="muted small">${esc(a.detail || '')}</div>
    <div class="tiny muted" style="margin-top:4px">${dt(a.created_at)}</div></div>
    <button class="sm ghost" data-act="resolve-alert" data-id="${a.id}">Traiter</button>
  </div>`;
}

function eventRow(ev) {
  const [label, cls] = EVENT_LABEL[ev.type] || [ev.type, 'grey'];
  const meta = ev.meta ? JSON.parse(ev.meta) : null;
  const detail = meta
    ? Object.entries(meta).map(([k, v]) => `${k}=${typeof v === 'object' ? JSON.stringify(v) : v}`).join(' · ')
    : '';
  return `<div class="ev type-${ev.type}">
    <span class="t">${hhmm(ev.created_at)}</span>
    <span><span class="b ${cls}">${esc(label)}</span></span>
    <span class="msg">${ev.channel ? `${ev.channel.toUpperCase()} · ` : ''}${detail || ''}</span>
  </div>`;
}

/* ------------------------------ vue d'ensemble ---------------------------- */

function renderOverview() {
  const { ov } = state;
  if (!ov) return '<div class="card">Chargement…</div>';
  const e = ov.email, s = ov.sms, g = ov.global;
  const alerts = ov.alerts.length ? ov.alerts.map(alertBox).join('') : '<div class="muted small">Aucune alerte. Les seuils de surveillance sont respectés.</div>';

  return `
  <div class="grid g4" style="margin-bottom:14px">
    ${kpi('E-mails envoyés', fmt(e.sent), `${fmt(e.delivered)} délivrés · ${fmt(e.bounced)} bounces`, 'info')}
    ${kpi('Taux d’ouverture', pct(e.open_rate), `${fmt(e.opened)} ouvertures uniques`)}
    ${kpi('Taux de clic (CTR)', pct(e.ctr), `${fmt(e.clicked)} clics comparatif`, 'info')}
    ${kpi('Leads qualifiés', fmt(g.leads), `double consentement validé`, 'ok')}
    ${kpi('Plaintes spam', pct(e.complaint_rate), `${fmt(e.complaints)} signalements · seuil 0,1 %`, e.complaint_rate > 0.1 ? 'bad' : 'ok')}
    ${kpi('Désinscriptions', pct(e.unsub_rate), `${fmt(g.unsub)} départs · base purgée auto.`, e.unsub_rate > 0.5 ? 'warn' : '')}
    ${kpi('SMS envoyés', fmt(s.sent), `${pct(s.ctr)} de clics · ${fmt(s.unsub)} STOP`, 'info')}
    ${kpi('Liste de suppression', fmt(g.suppressed), `contacts exclus de tout envoi`, 'warn')}
  </div>

  <div class="grid g2" style="margin-bottom:14px">
    <div class="card">
      <div class="sp"><h3>Activité temps réel — 30 dernières minutes</h3><span class="tiny muted">maj ${hhmm(ov.generated_at)}</span></div>
      ${sparkline(ov.timeseries)}
    </div>
    <div class="card">
      <h3>Entonnoir e-mail</h3>
      <p class="sub">De l'envoi au consentement signé — base de calcul des KPI</p>
      ${funnelBars(e)}
      <div class="hr"></div>
      <div class="small muted">Ouverture mesurée par pixel (déclaratif, cf. Apple Mail Privacy Protection) — le clic et le lead sont les signaux fiables.</div>
    </div>
  </div>

  <div class="grid g2" style="margin-bottom:14px">
    <div class="card">
      <h3>Alertes délivrabilité &amp; conformité</h3>
      <p class="sub">Surveillance automatique des seuils (plaintes, quotas, warm-up)</p>
      ${alerts}
    </div>
    <div class="card">
      <h3>Cohérence de la base</h3>
      <p class="sub">État des consentements et de la pression d'envoi</p>
      <div class="grid g2">
        ${kpi('Contacts', fmt(g.contacts), 'au total')}
        ${kpi('Opt-in documentés', fmt(g.optin), 'preuve horodatée', 'ok')}
        ${kpi('Prise de connaissance', fmt(g.ack), 'sans mise en relation', 'info')}
        ${kpi('Sans base légale', fmt(g.sans_base), 'à qualifier avant envoi', g.sans_base > 0 ? 'warn' : 'ok')}
      </div>
    </div>
  </div>

  <div class="grid g2">
    <div class="card flush">
      <div style="padding:16px 18px 6px"><h3>Flux d'événements</h3><p class="sub">Envois, ouvertures, rotations, plaintes — journal brut</p></div>
      <div class="feed" style="padding:0 14px 12px">
        ${(state.events.length ? state.events : []).slice(0, 40).map(eventRow).join('') || '<div class="muted small" style="padding:10px">Aucun événement pour le moment. Lancez une campagne.</div>'}
      </div>
    </div>
    <div class="card">
      <h3>Répartition par expéditeur</h3>
      <p class="sub">Rotation effective du pool sur les envois déjà réalisés</p>
      <table>
        <thead><tr><th>Expéditeur</th><th>IP de sortie</th><th class="num">Envois</th><th class="num">Quota</th></tr></thead>
        <tbody>${ov.senders.filter((x) => x.channel === 'email').map((x) => `
          <tr>
            <td>${esc(x.identity)}<div class="tiny muted">${esc(x.provider)}</div></td>
            <td class="mono">${esc(x.egress_ip || '—')}</td>
            <td class="num">${fmt(x.sent)}</td>
            <td class="num">${fmt(x.sent_today)}/${fmt(x.daily_quota)}</td>
          </tr>`).join('')}</tbody>
      </table>
      <div class="hr"></div>
      <div class="row-actions">
        <button class="sm" data-act="goto" data-tab="campaigns">Gérer les campagnes</button>
        <button class="sm" data-act="goto" data-tab="deliverability">Voir la délivrabilité</button>
      </div>
    </div>
  </div>`;
}

/* ------------------------------- campagnes ------------------------------- */

function renderCampaigns() {
  const campaigns = state.campaigns;
  const emailSenders = state.senders.filter((s) => s.channel === 'email');
  const smsSenders = state.senders.filter((s) => s.channel === 'sms');
  const statusBadge = (st) => {
    const m = { draft: ['brouillon', 'grey'], running: ['en cours', 'acc'], paused: ['en pause', 'warn'], done: ['terminée', 'blue'] };
    const [l, c] = m[st] || [st, 'grey'];
    return `<span class="b ${c}">${l}</span>`;
  };

  return `
  ${state.detail ? renderCampaignDetail() : ''}

  <div class="card" style="margin-bottom:14px">
    <h3>Nouvelle campagne</h3>
    <p class="sub">Importez une base, choisissez un modèle, un pool d'expéditeurs et la cadence de rotation.</p>
    <form data-form="campaign">
      <div class="form-grid">
        <div><label class="fld">Nom de la campagne</label><input name="name" value="Comparatif mutuelles — ${new Date().toLocaleDateString('fr-FR')}" required></div>
        <div><label class="fld">Canal</label><select name="channel"><option value="email">E-mail</option><option value="sms">SMS</option></select></div>
        <div><label class="fld">Modèle</label><select name="template_id">${state.templates.map((t) => `<option value="${t.id}">${esc(t.name)} (${t.channel}, ${t.version})</option>`).join('')}</select></div>
        <div><label class="fld">Débit (envois / minute)</label><input name="rate_per_min" type="number" value="90" min="6" max="600"></div>
        <div><label class="fld">Rotation après X envois</label><input name="rotate_after" type="number" value="50" min="1" max="500"></div>
        <div><label class="fld">Exiger un consentement documenté</label>
          <select name="require_consent"><option value="">Non (base importée)</option><option value="1">Oui (opt-in uniquement)</option></select></div>
      </div>
      <div style="margin-top:12px">
        <label class="fld">Pool d'expéditeurs (rotation dans cet ordre)</label>
        <div class="chips">
          ${[...emailSenders, ...smsSenders].map((s) => `
            <label class="chip" style="display:inline-flex;gap:7px;align-items:center">
              <input type="checkbox" name="sender" value="${s.id}" style="width:auto;margin:0" ${s.channel === 'email' && s.status === 'active' ? 'checked' : ''}>
              ${s.channel === 'sms' ? 'SMS' : 'MAIL'} · ${esc(s.identity)}
            </label>`).join('')}
        </div>
      </div>
      <div class="row-actions" style="margin-top:14px"><button class="primary" type="submit">Créer la campagne</button></div>
    </form>
  </div>

  <div class="card flush">
    <div style="padding:16px 18px 6px"><h3>Campagnes</h3><p class="sub">Progression, leads générés et pilotage du moteur d'envoi</p></div>
    <table>
      <thead><tr>
        <th>Campagne</th><th>Canal</th><th>Statut</th><th>Expéditeurs / rotation</th>
        <th class="num">File</th><th class="num">Envois</th><th class="num">Leads</th><th>Actions</th>
      </tr></thead>
      <tbody>
        ${campaigns.map((c) => {
          const total = c.total || 0, sent = c.sent || 0;
          const p = total ? Math.round((sent / total) * 100) : 0;
          const pool = JSON.parse(c.sender_pool || '[]').length;
          return `<tr>
            <td><b>${esc(c.name)}</b><div class="tiny muted">#${c.id} · ${c.created_at.slice(0, 10)} · ${c.rate_per_min}/min</div></td>
            <td><span class="b ${c.channel === 'email' ? 'blue' : 'violet'}">${c.channel}</span></td>
            <td>${statusBadge(c.status)}</td>
            <td>${pool} expéditeur(s)<div class="tiny muted">rotation après ${c.rotate_after} envois</div></td>
            <td class="num">${fmt(c.remaining || 0)}</td>
            <td class="num">${fmt(sent)}<div class="tiny muted">${total ? `${p} %` : '—'}</div></td>
            <td class="num">${fmt(c.leads || 0)}</td>
            <td><div class="row-actions">
              ${c.status === 'draft' ? `<button class="sm primary" data-act="start" data-id="${c.id}">Lancer</button>` : ''}
              ${c.status === 'running' ? `<button class="sm" data-act="pause" data-id="${c.id}">Pause</button>` : ''}
              ${c.status === 'paused' ? `<button class="sm primary" data-act="resume" data-id="${c.id}">Reprendre</button>` : ''}
              <button class="sm ghost" data-act="campaign-detail" data-id="${c.id}">Détail</button>
              <button class="sm ghost" data-act="campaign-edit" data-id="${c.id}">Éditer</button>
              <button class="sm ghost" data-act="campaign-duplicate" data-id="${c.id}">Dupliquer</button>
              ${c.sample_token ? `<button class="sm ghost" data-act="copy-consent" data-token="${esc(c.sample_token)}">Lien consentement</button>` : ''}
              <button class="sm danger" data-act="simulate-complaint" data-id="${c.id}">Simuler plainte</button>
              <button class="sm" data-act="simulate-unsub" data-id="${c.id}">Simuler désinscription</button>
              ${c.status !== 'running' ? `<button class="sm danger" data-act="campaign-delete" data-id="${c.id}">Supprimer</button>` : ''}
            </div></td>
          </tr>`;
        }).join('') || '<tr><td colspan="8" class="muted">Aucune campagne.</td></tr>'}
      </tbody>
    </table>
  </div>

  ${renderTemplates()}

  <div class="note" style="margin-top:14px">
    <b>Ce que fait le moteur :</b> chaque message est mis en file, envoyé au débit configuré, puis l'expéditeur tourne automatiquement après <b>X envois</b> (paramètre par campagne) en respectant le quota journalier de chaque compte. Les bounces durs, plaintes et désinscriptions alimentent immédiatement la liste de suppression : un contact qui se plaint n'est jamais réutilisé, même sur une autre campagne.
  </div>`;
}

function renderCampaignDetail() {
  const d = state.detail;
  const c = d.campaign;
  const rows = d.perSender || [];
  const badge = { draft: 'grey', running: 'acc', paused: 'warn', done: 'blue' }[c.status] || 'grey';
  return `<div class="card" style="margin-bottom:14px;border-color:#2f4a72">
    <div class="sp">
      <div><h3>Détail — ${esc(c.name)}</h3>
        <p class="sub">#${c.id} · ${c.channel.toUpperCase()} · <span class="b ${badge}">${c.status}</span> · ${c.rate_per_min}/min · rotation après ${c.rotate_after} envois</p></div>
      <div class="row-actions">
        <button class="sm ghost" data-act="campaign-detail-close">Fermer</button>
      </div>
    </div>
    <table>
      <thead><tr><th>Expéditeur</th><th>IP de sortie</th><th class="num">Envois</th><th class="num">Ouvertures</th><th class="num">Plaintes</th></tr></thead>
      <tbody>${rows.map((r) => `<tr>
        <td class="small mono">${esc(r.identity)}</td>
        <td class="mono small">${esc(r.egress_ip || '—')}</td>
        <td class="num">${fmt(r.sent)}</td>
        <td class="num">${fmt(r.opens)}</td>
        <td class="num">${fmt(r.complaints)}</td>
      </tr>`).join('') || '<tr><td colspan="5" class="muted small">Aucun envoi réalisé sur cette campagne.</td></tr>'}</tbody>
    </table>
    <div class="hr"></div>
    <div class="small muted">Pool : ${JSON.parse(c.sender_pool || '[]').join(', ') || '—'} · consentement documenté ${c.require_consent ? 'exigé' : 'non exigé'} · créée le ${dt(c.created_at)}</div>
  </div>`;
}

function renderTemplates() {
  const tpls = state.templates || [];
  return `<div class="card" style="margin-bottom:14px">
    <h3>Modèles de message</h3>
    <p class="sub">Variables disponibles : <code>{{prenom}}</code>, <code>{{lien_comparatif}}</code>, <code>{{lien_desinscription}}</code>.</p>
    <table>
      <thead><tr><th>Modèle</th><th>Canal</th><th>Version</th><th>Objet / texte</th><th></th></tr></thead>
      <tbody>${tpls.map((t) => `<tr>
        <td><b class="small">${esc(t.name)}</b><div class="tiny muted">#${t.id}</div></td>
        <td><span class="b ${t.channel === 'email' ? 'blue' : 'violet'}">${t.channel}</span></td>
        <td class="small">${esc(t.version)}</td>
        <td class="small muted">${esc(short(t.subject || t.body_text || '', 90))}</td>
        <td><button class="sm danger" data-act="template-delete" data-id="${t.id}">Supprimer</button></td>
      </tr>`).join('') || '<tr><td colspan="5" class="muted small">Aucun modèle.</td></tr>'}</tbody>
    </table>
    <details style="margin-top:12px">
      <summary class="small muted" style="cursor:pointer">Ajouter un modèle</summary>
      <form data-form="template" style="margin-top:12px">
        <div class="form-grid">
          <div><label class="fld">Nom</label><input name="name" required placeholder="Relance SMS — 2 liens"></div>
          <div><label class="fld">Canal</label><select name="channel"><option value="email">E-mail</option><option value="sms">SMS</option></select></div>
          <div><label class="fld">Objet (e-mail)</label><input name="subject" placeholder="Votre comparatif 2026"></div>
          <div><label class="fld">Version</label><input name="version" value="v1"></div>
        </div>
        <label class="fld">Texte</label>
        <textarea name="body_text" required placeholder="Bonjour {{prenom}}, … {{lien_comparatif}}"></textarea>
        <div class="row-actions" style="margin-top:12px"><button class="primary sm" type="submit">Créer le modèle</button></div>
      </form>
    </details>
  </div>`;
}

/* ------------------------------ expéditeurs ------------------------------ */

function renderSenders() {
  const email = state.senders.filter((s) => s.channel === 'email');
  const sms = state.senders.filter((s) => s.channel === 'sms');
  const quotaBar = (s) => {
    const p = Math.min(100, Math.round(((s.sent_today || 0) / Math.max(1, s.daily_quota)) * 100));
    const cls = p >= 100 ? 'max' : p > 75 ? 'hi' : '';
    return `<div class="tiny muted">${fmt(s.sent_today)}/${fmt(s.daily_quota)}</div><span class="quota"><i class="${cls}" style="width:${p}%"></i></span>`;
  };
  const auth = (s) => `
    <span class="b ${s.spf_ok ? 'acc' : 'bad'}">SPF</span>
    <span class="b ${s.dkim_ok ? 'acc' : 'bad'}">DKIM</span>
    <span class="b ${s.dmarc_ok ? 'acc' : 'warn'}">DMARC</span>`;

  return `
  <div class="grid g3" style="margin-bottom:14px">
    ${kpi('Comptes SMTP', fmt(email.length), `${email.filter((s) => s.status === 'active').length} actifs · ${email.filter((s) => s.status === 'warming').length} en warm-up`)}
    ${kpi('Rotation configurée', email.length ? `${email[0].rotate_after} envois` : '—', 'bascule automatique par compte', 'info')}
    ${kpi('Sender IDs SMS', fmt(sms.length), 'rotation par passerelle', 'info')}
  </div>

  <div class="card flush" style="margin-bottom:14px">
    <div style="padding:16px 18px 6px">
      <h3>Pool SMTP — rotation des adresses expéditrices</h3>
      <p class="sub">Chaque compte a son propre quota, son IP de sortie dédiée et sa réputation suivie.</p>
    </div>
    <table>
      <thead><tr><th>Expéditeur</th><th>Fournisseur</th><th>IP de sortie</th><th>Authentification</th>
        <th class="num">Quota du jour</th><th class="num">Rotation</th><th class="num">Réputation</th><th>Statut</th><th>Actions</th></tr></thead>
      <tbody>${email.map((s) => `<tr>
        <td><b>${esc(s.identity)}</b><div class="tiny muted">${esc(s.domain || '')} · ajouté le ${s.created_at.slice(0, 10)}</div></td>
        <td class="mono">${esc(s.provider)}</td>
        <td class="mono">${esc(s.egress_ip || '—')}</td>
        <td>${auth(s)}</td>
        <td class="num">${quotaBar(s)}</td>
        <td class="num">${s.rotate_after}</td>
        <td class="num">${s.reputation}/100</td>
        <td><span class="b ${s.status === 'active' ? 'acc' : s.status === 'warming' ? 'warn' : 'grey'}">${s.status}</span></td>
        <td><div class="row-actions">
          <button class="sm" data-act="edit-sender" data-id="${s.id}">Éditer</button>
          <button class="sm ghost" data-act="toggle-sender" data-id="${s.id}" data-status="${s.status}">${s.status === 'paused' ? 'Activer' : 'Mettre en pause'}</button>
          <button class="sm danger" data-act="delete-sender" data-id="${s.id}">Retirer</button>
        </div></td>
      </tr>`).join('')}</tbody>
    </table>
  </div>

  <div class="card" style="margin-bottom:14px">
    <h3>Ajouter un compte d'envoi</h3>
    <p class="sub">Le compte rejoint le pool de rotation dès sa création.</p>
    <form data-form="sender">
      <div class="form-grid">
        <div><label class="fld">Canal</label><select name="channel"><option value="email">E-mail (SMTP)</option><option value="sms">SMS (sender ID)</option></select></div>
        <div><label class="fld">Libellé</label><input name="label" placeholder="Flux 4 — relance" required></div>
        <div><label class="fld">Adresse / sender ID</label><input name="identity" placeholder="contact@domaine.fr" required></div>
        <div><label class="fld">Fournisseur</label><input name="provider" placeholder="brevo / ses / smtp / twilio"></div>
        <div><label class="fld">IP de sortie dédiée</label><input name="egress_ip" placeholder="51.83.44.19"></div>
        <div><label class="fld">Quota journalier</label><input name="daily_quota" type="number" value="200"></div>
        <div><label class="fld">Rotation après X envois</label><input name="rotate_after" type="number" value="50"></div>
        <div><label class="fld">SPF en place</label><select name="spf_ok"><option value="1">Oui</option><option value="">Non</option></select></div>
        <div><label class="fld">DKIM en place</label><select name="dkim_ok"><option value="1">Oui</option><option value="">Non</option></select></div>
        <div><label class="fld">DMARC en place</label><select name="dmarc_ok"><option value="">Non</option><option value="1">Oui</option></select></div>
      </div>
      <div class="row-actions" style="margin-top:12px"><button class="primary" type="submit">Ajouter au pool</button></div>
    </form>
  </div>

  <div class="note">
    <b>Politique d'adressage IP retenue.</b> Ce prototype n'embarque ni VPN ni proxy rotatif : nous attribuons à chaque compte une <b>IP de sortie dédiée et stable</b>, puis mesurons sa réputation. Faire tourner des IP résidentielles casse SPF/DKIM/DMARC, déclenche les filtres réputationnels et fait blacklister les domaines d'envoi — l'inverse du but recherché. Le détail (et les alternatives) est dans <code>docs/ETUDE-FAISABILITE.md</code>.
  </div>`;
}

/* -------------------------------- contacts ------------------------------- */

function renderContacts() {
  const { rows, total } = state.contacts;
  const stateBadge = (c) => {
    if (c.suppressed) return `<span class="b bad">supprimé</span>`;
    if (c.consent_state === 'optin') return `<span class="b acc">opt-in</span>`;
    if (c.consent_state === 'ack') return `<span class="b blue">information seule</span>`;
    return `<span class="b grey">aucun</span>`;
  };
  return `
  <div class="grid g2" style="margin-bottom:14px">
    <div class="card">
      <h3>Importer une base</h3>
      <p class="sub">CSV avec en-têtes <code>email;phone;first_name;last_name;source</code>. Les doublons et la liste de suppression sont filtrés automatiquement.</p>
      <form data-form="import">
        <textarea name="csv" placeholder="email;prenom;nom;source
marie.dupont@example.com;Marie;Dupont;import"></textarea>
        <div class="row-actions" style="margin-top:10px">
          <button class="primary sm" type="submit">Importer le CSV</button>
          <button class="sm ghost" type="button" data-act="fill-example">Charger un exemple</button>
        </div>
      </form>
    </div>
    <div class="card">
      <h3>Qualité de la base</h3>
      <p class="sub">${fmt(total)} contacts — ${fmt(state.ov?.global.optin)} opt-in documentés, ${fmt(state.ov?.global.suppressed)} en liste de suppression.</p>
      <div class="row-actions">
        <button class="sm" data-act="goto" data-tab="consent">Voir les preuves de consentement</button>
        ${state.sampleLink ? `<button class="sm" data-act="copy" data-copy="${state.sampleLink.url}">Ouvrir un lien de consentement</button>` : ''}
        <a class="btn sm" href="/api/contacts.csv">Exporter la base (CSV)</a>
      </div>
      <div class="hr"></div>
      <div class="small muted">Les contacts sans base légale sont identifiés et exclus si la campagne exige un opt-in documenté.</div>
    </div>
  </div>

  <div class="card flush">
    <div style="padding:16px 18px 10px">
      <div class="sp">
        <div><h3>Contacts</h3><p class="sub">${fmt(rows.length)} affichés sur ${fmt(total)}</p></div>
        <form data-form="search" style="display:flex;gap:8px;min-width:320px">
          <input name="q" placeholder="Rechercher e-mail, nom, téléphone…" value="${esc(state.contactQuery)}">
          <button class="sm" type="submit">Filtrer</button>
        </form>
      </div>
      <div class="chips">
        ${[['all', 'Tous'], ['optin', 'Opt-in'], ['none', 'Sans consentement'], ['suppressed', 'Liste de suppression']]
          .map(([k, l]) => `<span class="chip ${state.contactFilter === k ? 'on' : ''}" data-act="filter" data-filter="${k}">${l}</span>`).join('')}
      </div>
    </div>
    <div class="tbl-scroll">
      <table>
        <thead><tr><th>Contact</th><th>Coordonnées</th><th>Source</th><th>Base légale</th><th>Consentement</th><th>Actions</th></tr></thead>
        <tbody>${rows.map((c) => `<tr>
          <td><b>${esc(c.first_name || '—')} ${esc(c.last_name || '')}</b><div class="tiny muted">#${c.id}</div></td>
          <td class="mono small">${esc(c.email || '—')}<div class="tiny muted">${esc(c.phone || 'pas de numéro')}</div></td>
          <td class="small">${esc(c.source || '—')}</td>
          <td class="small">${esc(c.legal_basis || 'aucune')}</td>
          <td>${stateBadge(c)}</td>
          <td><div class="row-actions">
            ${c.suppressed
              ? `<button class="sm" data-act="restore-contact" data-id="${c.id}">Réintégrer</button>`
              : `<button class="sm danger" data-act="suppress-contact" data-id="${c.id}">Désinscrire</button>`}
          </div></td>
        </tr>`).join('') || '<tr><td colspan="6" class="muted">Aucun contact.</td></tr>'}</tbody>
      </table>
    </div>
    <div class="pager">
      <span class="tiny muted">${rows.length ? `${state.contacts.offset + 1}–${state.contacts.offset + rows.length}` : '0'} sur ${fmt(state.contacts.total)}${state.contacts.query ? ` · recherche « ${esc(state.contacts.query)} »` : ''}${state.contacts.all !== state.contacts.total ? ` (base : ${fmt(state.contacts.all)})` : ''}</span>
      <div class="row-actions">
        <button class="sm" data-act="contacts-page" data-dir="-1" ${state.contacts.offset <= 0 ? 'disabled' : ''}>← Précédent</button>
        <button class="sm" data-act="contacts-page" data-dir="1" ${state.contacts.offset + rows.length >= state.contacts.total ? 'disabled' : ''}>Suivant →</button>
      </div>
    </div>
  </div>`;
}

/* ------------------------------ consentements ---------------------------- */

function renderConsent() {
  const leads = state.leads;
  const texts = state.consentTexts;
  const t = texts?.texts;
  return `
  <div class="grid g3" style="margin-bottom:14px">
    ${kpi('Leads qualifiés', fmt(leads.filter((l) => l.purpose === 'partenaire_optin')[0] ? leads.filter((l) => l.purpose === 'partenaire_optin').length : 0),
      'double consentement + preuve', 'ok')}
    ${kpi('Preuves enregistrées', fmt(leads.length), 'un enregistrement par finalité', 'info')}
    ${kpi('Rétention légale', '3 ans', 'à compter du dernier contact', '')}
  </div>

  <div class="card" style="margin-bottom:14px">
    <div class="sp">
      <div><h3>Parcours de recueil — deux consentements distincts</h3>
      <p class="sub">Cases décochées par défaut, texte versionné et empreinte SHA-256 conservée avec chaque preuve.</p></div>
      <div class="row-actions">
        ${state.sampleLink ? `<button class="sm primary" data-act="copy" data-copy="${state.sampleLink.url}">Ouvrir la page publique</button>` : ''}
        <a class="btn sm" href="/api/leads.csv">Exporter les preuves (CSV)</a>
      </div>
    </div>
    <div class="grid g2">
      <div class="card" style="margin:0;background:#0b1524">
        <h3>Consentement n°1 — cadre de l'envoi</h3>
        <p class="small">Version <code>${esc(t?.context.version || '')}</code> · empreinte <code>${esc((texts?.hashes.context || '').slice(0, 24))}…</code></p>
        <p class="small muted">${esc(t?.context.text || '')}</p>
        <span class="b blue">traité comme information</span>
      </div>
      <div class="card" style="margin:0;background:#0b1524">
        <h3>Consentement n°2 — traitement &amp; mise en relation</h3>
        <p class="small">Version <code>${esc(t?.partner.version || '')}</code> · empreinte <code>${esc((texts?.hashes.partner || '').slice(0, 24))}…</code></p>
        <p class="small muted">${esc(t?.partner.text || '')}</p>
        <span class="b acc">base légale : consentement (art. 6.1.a)</span>
      </div>
    </div>
    <div class="hr"></div>
    <div class="small muted">Chaque preuve conserve : horodatage UTC, adresse IP, agent utilisateur, version et empreinte du texte affiché, identifiant du message et de la campagne, référence de formulaire. Un <b>retrait</b> de consentement est enregistré comme un nouvel événement (jamais une suppression de ligne).</div>
    <details style="margin-top:12px">
      <summary class="small muted" style="cursor:pointer">Modifier les textes affichés (crée une nouvelle version)</summary>
      <form data-form="consent-texts" style="margin-top:12px">
        <label class="fld">Texte n°1 — prise de connaissance</label>
        <textarea name="context_text">${esc(t?.context.text || '')}</textarea>
        <label class="fld">Texte n°2 — consentement partenaire</label>
        <textarea name="partner_text">${esc(t?.partner.text || '')}</textarea>
        <div class="row-actions" style="margin-top:12px">
          <button class="primary sm" type="submit">Enregistrer et versionner</button>
          <span class="tiny muted" style="align-self:center">Les versions actuelles : <code>${esc(t?.context.version || '')}</code>, <code>${esc(t?.partner.version || '')}</code></span>
        </div>
      </form>
    </details>
  </div>

  <div class="card flush">
    <div style="padding:16px 18px 6px"><h3>Registre des consentements</h3><p class="sub">${fmt(leads.length)} preuves — exportables pour l'audit ou la CNIL</p></div>
    <div class="tbl-scroll">
      <table>
        <thead><tr><th>Horodatage UTC</th><th>Contact</th><th>Finalité</th><th>Version texte</th><th>Empreinte SHA-256</th><th>IP</th><th>Campagne</th></tr></thead>
        <tbody>${leads.map((l) => `<tr>
          <td class="mono small">${esc(l.created_at)}</td>
          <td class="small">${esc(l.email || l.phone || '—')}<div class="tiny muted">${esc(`${l.first_name || ''} ${l.last_name || ''}`.trim())}</div></td>
          <td><span class="b ${l.purpose === 'partenaire_optin' ? 'acc' : 'blue'}">${l.purpose === 'partenaire_optin' ? 'mise en relation' : 'information'}</span></td>
          <td class="small">${esc(l.text_version)}</td>
          <td class="mono tiny">${esc((l.text_hash || '').slice(0, 20))}…</td>
          <td class="mono small">${esc(l.ip || '—')}</td>
          <td class="small">${esc(l.campaign_name || '—')}</td>
        </tr>`).join('') || '<tr><td colspan="7" class="muted">Aucune preuve.</td></tr>'}</tbody>
      </table>
    </div>
  </div>

  <div class="note" style="margin-top:14px">
    <b>Point juridique à valider avec un DPO.</b> La case n°1 n'est pas un consentement au sens du RGPD : c'est une prise de connaissance. Le seul fait générateur est la case n°2 (opt-in). Attention : en prospection B2C par e-mail, l'article L. 34-5 du CPCE exige un consentement préalable, et l'envoi à froid à des particuliers reste risqué même avec une mention « informatif ». La mention « hors démarchage abusif » ne crée pas de base légale.
  </div>`;
}

/* ---------------------------------- SMS ---------------------------------- */

function renderSms() {
  const ov = state.ov;
  const s = ov.sms;
  const smsSenders = state.senders.filter((x) => x.channel === 'sms');
  const smsCampaigns = state.campaigns.filter((c) => c.channel === 'sms');
  return `
  <div class="grid g4" style="margin-bottom:14px">
    ${kpi('SMS envoyés', fmt(s.sent), `${fmt(s.delivered)} délivrés`, 'info')}
    ${kpi('Taux de clic', pct(s.ctr), `${fmt(s.clicked)} clics sur le lien`, '')}
    ${kpi('Leads qualifiés', fmt(s.leads), 'après double consentement', 'ok')}
    ${kpi('STOP / désinscriptions', pct(s.unsub_rate), `${fmt(s.unsub)} numéros retirés`, s.unsub_rate > 1 ? 'warn' : '')}
  </div>

  <div class="grid g3" style="margin-bottom:14px">
    ${[
      ['twilio', 'Twilio', 'API REST + DLR webhook — numéros longs FR/BE, sender ID à enregistrer', 'mock actif'],
      ['ovh', 'OVH SMS', 'Passerelle FR, sender ID 11 caractères max, pas de réponse possible', 'à connecter'],
      ['infobip', 'Infobip', 'Routage multi-opérateurs (TN/FR), gestion fine des DLR et des STOP', 'à connecter'],
    ].map(([k, name, desc, status]) => `
      <div class="card">
        <div class="sp"><h3>${name}</h3><span class="b ${status === 'mock actif' ? 'acc' : 'grey'}">${status}</span></div>
        <p class="small muted">${desc}</p>
        <p class="tiny muted">MODE=${k.toUpperCase()} → variables d'environnement, aucun secret dans le code.</p>
      </div>`).join('')}
  </div>

  <div class="card flush" style="margin-bottom:14px">
    <div style="padding:16px 18px 6px"><h3>Sender IDs &amp; numéros — rotation SMS</h3>
      <p class="sub">Même logique de rotation que l'e-mail : bascule après X envois, quota jour et réputation par identité.</p></div>
    <table>
      <thead><tr><th>Sender ID</th><th>Passerelle</th><th class="num">Quota</th><th class="num">Rotation</th><th class="num">Réputation</th><th>Statut</th></tr></thead>
      <tbody>${smsSenders.map((x) => `<tr>
        <td><b class="mono">${esc(x.identity)}</b><div class="tiny muted">${esc(x.label)}</div></td>
        <td class="mono small">${esc(x.provider)}</td>
        <td class="num small">${fmt(x.sent_today)}/${fmt(x.daily_quota)}</td>
        <td class="num">${x.rotate_after}</td>
        <td class="num">${x.reputation}/100</td>
        <td><span class="b ${x.status === 'active' ? 'acc' : 'grey'}">${x.status}</span></td>
      </tr>`).join('')}</tbody>
    </table>
  </div>

  <div class="grid g2">
    <div class="card">
      <h3>Campagnes SMS</h3>
      <p class="sub">Le lien du message pointe vers la même page de double consentement.</p>
      <table>
        <thead><tr><th>Campagne</th><th>Statut</th><th class="num">Envois</th><th class="num">Leads</th><th></th></tr></thead>
        <tbody>${smsCampaigns.map((c) => `<tr>
          <td class="small">${esc(c.name)}</td>
          <td><span class="b ${c.status === 'running' ? 'acc' : c.status === 'done' ? 'blue' : 'grey'}">${c.status}</span></td>
          <td class="num">${fmt(c.sent)}</td><td class="num">${fmt(c.leads)}</td>
          <td><div class="row-actions">
            ${c.status === 'draft' ? `<button class="sm primary" data-act="start" data-id="${c.id}">Lancer</button>` : ''}
            ${c.status === 'running' ? `<button class="sm" data-act="pause" data-id="${c.id}">Pause</button>` : ''}
            ${c.status === 'paused' ? `<button class="sm primary" data-act="resume" data-id="${c.id}">Reprendre</button>` : ''}
            <button class="sm ghost" data-act="goto" data-tab="campaigns">Gérer</button>
          </div></td>
        </tr>`).join('') || '<tr><td colspan="5" class="muted small">Aucune campagne SMS. Créez-en une depuis l’onglet Campagnes.</td></tr>'}</tbody>
      </table>
    </div>
    <div class="card">
      <h3>Estimation de coût</h3>
      <p class="sub">Les SMS à liens sont facturés par segment de 160 caractères.</p>
      <form data-form="sms-cost" class="form-grid">
        <div><label class="fld">Nombre de SMS</label><input name="n" type="number" value="5000" min="1"></div>
        <div><label class="fld">Prix unitaire (€)</label><input name="p" type="number" value="0.045" step="0.001" min="0"></div>
        <div><label class="fld">Segments / message</label><input name="seg" type="number" value="1" min="1" max="6"></div>
        <div><label class="fld">Taux de conversion lead (%)</label><input name="lead" type="number" value="6" step="0.1" min="0"></div>
      </form>
      <div id="smsCost" class="card" style="margin-top:12px;background:#0b1524"></div>
    </div>
  </div>`;
}

/* ------------------------------ délivrabilité ---------------------------- */

function renderDeliverability() {
  const d = state.deliv;
  if (!d) return '<div class="card">Chargement…</div>';
  const ipRows = d.byIp.map((r) => {
    const rate = r.sent ? (r.complaints / r.sent) * 100 : 0;
    const br = r.sent ? (r.bounces / r.sent) * 100 : 0;
    const health = rate > 0.1 ? ['à risque', 'bad'] : br > 3 ? ['surveiller', 'warn'] : ['saine', 'acc'];
    return `<tr>
      <td class="mono">${esc(r.ip)}</td>
      <td class="num">${fmt(r.sent)}</td>
      <td class="num">${fmt(r.delivered)}</td>
      <td class="num">${pct(br)}</td>
      <td class="num">${pct(rate)}</td>
      <td><span class="b ${health[1]}">${health[0]}</span></td>
    </tr>`;
  }).join('');

  return `
  <div class="grid g2" style="margin-bottom:14px">
    <div class="card flush">
      <div style="padding:16px 18px 6px"><h3>Réputation par IP de sortie</h3>
        <p class="sub">Chaque IP est dédiée et surveillée séparément — pas de rotation d'adresse.</p></div>
      <table>
        <thead><tr><th>IP</th><th class="num">Envois</th><th class="num">Délivrés</th><th class="num">Bounces</th><th class="num">Plaintes</th><th>État</th></tr></thead>
        <tbody>${ipRows || '<tr><td colspan="6" class="muted">Aucune donnée.</td></tr>'}</tbody>
      </table>
    </div>
    <div class="card flush">
      <div style="padding:16px 18px 6px"><h3>Domaines d'envoi &amp; authentification</h3>
        <p class="sub">Un domaine qui échoue en DKIM/DMARC est disqualifié d'office.</p></div>
      <table>
        <thead><tr><th>Domaine</th><th>SPF</th><th>DKIM</th><th>DMARC</th><th class="num">Warm-up</th><th class="num">Réputation</th></tr></thead>
        <tbody>${d.byDomain.map((r) => `<tr>
          <td><b class="small">${esc(r.domain || '—')}</b><div class="tiny muted">${esc(r.identity)}</div></td>
          <td><span class="b ${r.spf_ok ? 'acc' : 'bad'}">${r.spf_ok ? 'ok' : '—'}</span></td>
          <td><span class="b ${r.dkim_ok ? 'acc' : 'bad'}">${r.dkim_ok ? 'ok' : '—'}</span></td>
          <td><span class="b ${r.dmarc_ok ? 'acc' : 'warn'}">${r.dmarc_ok ? 'p=reject' : 'absent'}</span></td>
          <td class="num small">${r.status === 'warming' ? 'en cours' : 'terminé'}</td>
          <td class="num">${r.reputation}</td>
        </tr>`).join('')}</tbody>
      </table>
    </div>
  </div>

  <div class="grid g3" style="margin-bottom:14px">
    <div class="card"><h3>Surveillance des blocklists</h3>
      <p class="sub">Spamhaus DQS, Barracuda, SpamCop — à brancher en production via API.</p>
      <div class="row-actions"><span class="b acc">aucune IP listée</span><span class="b blue">vérif. 1 h</span></div>
      <p class="small muted" style="margin-top:10px">Un listing déclenche : pause du flux concerné, alerte critique, ticket de delisting.</p>
    </div>
    <div class="card"><h3>Boucle de rétroaction (FBL)</h3>
      <p class="sub">ARF / JMRP / Postmaster Tools</p>
      <div class="small">Plaintes reçues : <b>${fmt(state.ov.email.complaints)}</b><br>
      Seuil d'alerte : <b>0,10 %</b><br>
      Action : suppression immédiate + pause automatique.</div>
    </div>
    <div class="card"><h3>Désinscriptions</h3>
      <p class="sub">List-Unsubscribe One-Click (RFC 8058)</p>
      <div class="small">En-têtes présents sur 100 % des envois.<br>
      Traitement : <b>&lt; 1 s</b>, propagé au partenaire.<br>
      Base purgée : <b>${fmt(state.ov.global.suppressed)}</b> contacts.</div>
    </div>
  </div>

  <div class="card" style="margin-bottom:14px">
    <h3>Plan de chauffe (warm-up) recommandé</h3>
    <p class="sub">Une IP neuve doit gagner sa réputation : le volume suit une montée contrôlée, pas une rotation.</p>
    <table>
      <thead><tr><th>Jour</th><th class="num">Volume / IP</th><th>Audience</th><th>Garde-fou</th></tr></thead>
      <tbody>
        <tr><td>J1–J3</td><td class="num">50 / jour</td><td>contacts les plus engagés</td><td>arrêt si plainte &gt; 0,05 %</td></tr>
        <tr><td>J4–J10</td><td class="num">200 / jour</td><td>segments opt-in récents</td><td>bounce dur &lt; 2 %</td></tr>
        <tr><td>J11–J21</td><td class="num">1 000 / jour</td><td>base complète opt-in</td><td>ouverture &gt; 25 %</td></tr>
        <tr><td>J22+</td><td class="num">palier +50 % / 3 j</td><td>production</td><td>surveillance continue</td></tr>
      </tbody>
    </table>
  </div>

  <div class="note">
    <b>Pourquoi pas de rotation d'IP via VPN/proxy ?</b> Les messageries évaluent la réputation d'un triplet <i>IP + domaine + expéditeur</i>. Changer d'IP à chaque envoi revient à repartir de zéro à chaque fois, sur des plages résidentielles déjà classées « suspectes », et casse l'alignement SPF/DKIM. Résultat mesuré chez les ESP : délivrabilité en boîte de réception divisée par 2 à 4, taux de plainte multiplié, et blacklistage accéléré. Les VPN/proxys grand public violent par ailleurs les CGU des fournisseurs et plusieurs textes sur la fraude aux systèmes de messagerie. L'approche retenue ici est celle qui fonctionne : IP dédiées, pool progressif, warm-up, authentification stricte, nettoyage de base — détaillée dans <code>docs/ETUDE-FEASIBILITE.md</code> si ce fichier existe côté dépôt.
  </div>`;
}

/* -------------------------------- journal -------------------------------- */

function renderJournal() {
  const filters = [['all', 'Tout'], ['sent', 'Envois'], ['delivered', 'Délivrés'], ['open', 'Ouvertures'], ['click', 'Clics'],
    ['consent_link', 'Pages consentement'], ['consent', 'Leads'], ['complaint', 'Plaintes'], ['unsub', 'Désinscriptions'],
    ['rotate', 'Rotations'], ['bounce', 'Bounces'], ['blocked', 'Bloqués']];
  const channels = [['all', 'Tous canaux'], ['email', 'E-mail'], ['sms', 'SMS']];
  const evs = state.events;
  return `
  <div class="card" style="margin-bottom:14px">
    <div class="sp">
      <div><h3>Journal des événements</h3><p class="sub">Traçabilité brute — sert de source de vérité pour les KPI et l'audit</p></div>
      <a class="btn sm" href="/api/leads.csv">Export preuves consentement</a>
    </div>
    <div class="chips">${filters.map(([k, l]) => `<span class="chip ${state.eventFilter === k ? 'on' : ''}" data-act="evfilter" data-filter="${k}">${l}</span>`).join('')}</div>
    <div class="chips">${channels.map(([k, l]) => `<span class="chip ${state.eventChannel === k ? 'on' : ''}" data-act="evchannel" data-filter="${k}">${l}</span>`).join('')}</div>
    <div class="feed" style="max-height:620px">
      ${evs.map((ev) => {
        const meta = ev.meta ? JSON.parse(ev.meta) : null;
        const detail = meta ? Object.entries(meta).map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : v}`).join(' · ') : '';
        const [label, cls] = EVENT_LABEL[ev.type] || [ev.type, 'grey'];
        return `<div class="ev type-${ev.type}">
          <span class="t">${dt(ev.created_at)}</span>
          <span><span class="b ${cls}">${esc(label)}</span></span>
          <span class="msg">${ev.channel ? `${ev.channel.toUpperCase()} · ` : ''}${esc(detail)}</span>
        </div>`;
      }).join('') || '<div class="muted small">Aucun événement.</div>'}
    </div>
    <div class="pager">
      <span class="tiny muted">${fmt(evs.length)} affichés sur ${fmt(state.eventsTotal)} événements</span>
      <div class="row-actions">
        <button class="sm" data-act="events-more" ${evs.length >= state.eventsTotal ? 'disabled' : ''}>Charger plus</button>
      </div>
    </div>
  </div>`;
}

/* --------------------------------- compte -------------------------------- */

function renderAccount() {
  const a = state.account || {};
  const isAdmin = a.role === 'admin';
  return `
  <div class="grid g2" style="margin-bottom:14px">
    <div class="card">
      <h3>Mon compte</h3>
      <p class="sub">${esc(a.user || '—')} · rôle <b>${isAdmin ? 'administrateur' : 'consultation'}</b> · ${fmt(a.sessions)} session(s) active(s)</p>
      <div class="small muted">Compte créé le ${dt(a.account?.created_at)} · dernière connexion ${dt(a.account?.last_login)}</div>
      <div class="hr"></div>
      <form data-form="password">
        <label class="fld">Mot de passe actuel</label>
        <input name="current" type="password" autocomplete="current-password" required>
        <label class="fld">Nouveau mot de passe (8 caractères minimum)</label>
        <input name="next" type="password" autocomplete="new-password" minlength="8" required>
        <div class="row-actions" style="margin-top:12px"><button class="primary sm" type="submit">Changer le mot de passe</button></div>
      </form>
      <div class="tiny muted" style="margin-top:10px">Les autres sessions du compte sont invalidées immédiatement ; celle-ci reste active.</div>
    </div>

    <div class="card">
      <h3>Exploitation</h3>
      <p class="sub">Purge de conservation et déclencheur d'envoi.</p>
      <form data-form="purge">
        <label class="fld">Conserver les événements pendant (jours)</label>
        <input name="days" type="number" value="180" min="7" max="3650">
        <div class="row-actions" style="margin-top:12px"><button class="sm" type="submit">Purger maintenant</button></div>
      </form>
      <div class="hr"></div>
      <div class="small muted">Déclencheur d'envoi pour planificateur externe :<br>
        <code>GET /api/cron/pump</code> avec l'en-tête <code>Authorization: Bearer &lt;CRON_SECRET&gt;</code><br>
        Sans <code>CRON_SECRET</code> défini, la route exige une session administrateur.</div>
      <div class="row-actions" style="margin-top:10px">
        <button class="sm ghost" data-act="copy" data-copy="${location.origin}/api/cron/pump">Ouvrir le point d'entrée</button>
      </div>
    </div>
  </div>

  <div class="card flush" style="margin-bottom:14px">
    <div style="padding:16px 18px 6px"><h3>Utilisateurs</h3>
      <p class="sub">${isAdmin ? 'Rôles : administrateur (tout) ou consultation (lecture seule).' : 'Seul un administrateur peut gérer les comptes.'}</p></div>
    <table>
      <thead><tr><th>Identifiant</th><th>Rôle</th><th>Créé le</th><th>Dernière connexion</th><th></th></tr></thead>
      <tbody>${(state.users || []).map((u) => `<tr>
        <td><b>${esc(u.username)}</b>${u.username === a.user ? ' <span class="tiny muted">(vous)</span>' : ''}</td>
        <td><span class="b ${u.role === 'admin' ? 'acc' : 'blue'}">${u.role}</span></td>
        <td class="small mono">${esc((u.created_at || '').slice(0, 10))}</td>
        <td class="small mono">${u.last_login ? dt(u.last_login) : '—'}</td>
        <td><div class="row-actions">
          ${isAdmin ? `<button class="sm ghost" data-act="reset-user" data-id="${u.id}" data-name="${esc(u.username)}">Réinitialiser</button>` : ''}
          ${isAdmin && u.username !== a.user ? `<button class="sm danger" data-act="delete-user" data-id="${u.id}">Supprimer</button>` : ''}
        </div></td>
      </tr>`).join('') || '<tr><td colspan="5" class="muted small">Aucun utilisateur listé.</td></tr>'}</tbody>
    </table>
    ${isAdmin ? `<div style="padding:14px 18px 18px">
      <form data-form="user" class="form-grid">
        <div><label class="fld">Identifiant</label><input name="username" placeholder="sophie.dpo" required></div>
        <div><label class="fld">Mot de passe (8 min.)</label><input name="password" type="password" minlength="8" required></div>
        <div><label class="fld">Rôle</label><select name="role"><option value="admin">Administrateur</option><option value="lecture">Consultation</option></select></div>
        <div style="display:flex;align-items:flex-end"><button class="primary" type="submit">Créer le compte</button></div>
      </form>
    </div>` : ''}
  </div>

  <div class="card" style="margin-bottom:14px">
    <div class="sp">
      <div>
        <h3>Diagnostic de production</h3>
        <p class="sub" style="margin:0">Rejoue le parcours complet des neuf menus sur la base réellement configurée
        (envoi réel, consentement, comptes, journal), puis supprime ses écritures.
        Compter 10 à 30 secondes selon la latence entre Vercel et la base.</p>
      </div>
      <button class="primary" data-act="run-selfcheck">${state.selfcheckBusy ? 'Diagnostic en cours…' : 'Lancer le diagnostic'}</button>
    </div>
    ${renderSelfCheck()}
  </div>

  <div class="note">
    <b>Sécurité.</b> Mots de passe hachés avec scrypt (sel unique de 16 octets), sessions serveur en base,
    cookie <code>HttpOnly</code>/<code>SameSite=Lax</code>, 8 tentatives par IP et par 5 minutes, en-têtes
    <code>CSP</code>, <code>X-Frame-Options</code>, <code>nosniff</code> et HSTS en HTTPS.
  </div>`;
}

/* --------------------------- diagnostic de production -------------------- */

function renderSelfCheck() {
  const r = state.selfcheck;
  if (!r) return '';
  const cfg = r.config || {};
  const rows = (r.checks || []).map((c) => `<tr>
    <td><span class="b ${c.ok ? 'acc' : 'bad'}">${c.ok ? 'OK' : 'ÉCHEC'}</span></td>
    <td><b>${esc(c.menu)}</b></td>
    <td class="small">${esc(c.label)}</td>
    <td class="small muted">${esc(String(c.detail ?? ''))}</td>
    <td class="num small mono">${fmt(c.ms)} ms</td>
  </tr>`).join('');
  return `
  <div class="hr"></div>
  <div class="grid g4" style="margin-bottom:12px">
    <div class="card kpi ${r.ok ? 'ok' : 'bad'}"><div class="l">Résultat</div><div class="v">${r.ok ? 'Conforme' : 'À corriger'}</div><div class="d">${r.passed}/${r.passed + r.failed} contrôles</div></div>
    <div class="card kpi info"><div class="l">Menus vérifiés</div><div class="v">${r.menus}</div><div class="d">parcours complet</div></div>
    <div class="card kpi"><div class="l">Durée</div><div class="v">${fmt(r.ms)} ms</div><div class="d">${dt(r.ts)}</div></div>
    <div class="card kpi"><div class="l">Base</div><div class="v" style="font-size:16px">${esc(cfg.base || r.storage?.driver || '—')}</div><div class="d">${esc(cfg.schema || '')}${r.storage?.persistent ? ' · persistante' : ''}</div></div>
  </div>
  <div class="tbl-scroll" style="max-height:340px">
    <table><thead><tr><th>État</th><th>Menu</th><th>Contrôle</th><th>Détail</th><th class="num">Durée</th></tr></thead>
    <tbody>${rows}</tbody></table>
  </div>
  <div class="tiny muted" style="margin-top:10px">
    Plateforme : ${esc(cfg.plateforme || '—')}${cfg.region ? ` (${esc(cfg.region)})` : ''} ·
    expéditions : ${esc(cfg.expeditions?.email || 'mock')} / ${esc(cfg.expeditions?.sms || 'mock')} ·
    conservation : ${fmt(cfg.conservation_jours)} j ·
    planificateur : ${esc(cfg.planificateur || '—')}${cfg.url_publique ? ` · ${esc(cfg.url_publique)}` : ''}
  </div>`;
}

/* --------------------------------- routeur ------------------------------- */

const RENDER = {
  overview: renderOverview, campaigns: renderCampaigns, senders: renderSenders,
  contacts: renderContacts, consent: renderConsent, sms: renderSms,
  deliverability: renderDeliverability, journal: renderJournal, account: renderAccount,
};

function render() {
  renderHeader();
  $('#main').innerHTML = RENDER[state.tab]();
  $$('#tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === state.tab));
  if (state.tab === 'sms') updateSmsCost();
}

function updateSmsCost() {
  const form = $('[data-form="sms-cost"]');
  if (!form) return;
  const n = Number(form.n.value || 0), p = Number(form.p.value || 0), seg = Number(form.seg.value || 1), lead = Number(form.lead.value || 0);
  const total = n * p * seg;
  const leads = Math.round((n * lead) / 100);
  const cpl = leads ? total / leads : 0;
  $('#smsCost').innerHTML = `
    <div class="l tiny muted">Coût total estimé</div>
    <div class="v" style="font-size:24px;font-weight:800">${total.toLocaleString('fr-FR', { style: 'currency', currency: 'EUR' })}</div>
    <div class="small muted">${fmt(n)} SMS × ${seg} segment(s) · ${leads} leads estimés · coût par lead <b>${cpl.toLocaleString('fr-FR', { style: 'currency', currency: 'EUR' })}</b></div>`;
}

async function refresh() {
  const focused = document.activeElement && ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement.tagName);
  await load();
  if (!focused) render();
  else renderHeader();
}

/* ------------------------------- actions -------------------------------- */

document.addEventListener('click', async (e) => {
  const el = e.target.closest('[data-act]');
  if (!el) return;
  const act = el.dataset.act;
  const id = el.dataset.id;

  try {
    if (act === 'goto') { state.tab = el.dataset.tab; await refresh(); return; }
    if (act === 'filter') { state.contactFilter = el.dataset.filter; state.contactOffset = 0; await refresh(); return; }
    if (act === 'evfilter') { state.eventFilter = el.dataset.filter; await refresh(); return; }
    if (act === 'evchannel') { state.eventChannel = el.dataset.filter; await refresh(); return; }
    if (act === 'events-more') {
      const qs = new URLSearchParams({
        limit: 200, offset: state.events.length,
        type: state.eventFilter !== 'all' ? state.eventFilter : '',
        channel: state.eventChannel !== 'all' ? state.eventChannel : '',
      });
      const r = await api(`/api/events?${qs}`);
      state.events = [...state.events, ...(r.rows || [])];
      state.eventsTotal = r.total || state.eventsTotal;
      render(); return;
    }
    if (act === 'resolve-alert') {
      await api(`/api/alerts/${id}/resolve`, { method: 'POST', body: {} });
      toast('Alerte marquée comme traitée'); await refresh(); return;
    }
    if (act === 'contacts-page') {
      const dir = Number(el.dataset.dir);
      state.contactOffset = Math.max(0, state.contactOffset + dir * state.contactLimit);
      await refresh(); return;
    }
    if (act === 'restore-contact') {
      await api(`/api/contacts/${id}/restore`, { method: 'POST', body: {} });
      toast('Contact réintégré dans la base active'); await refresh(); return;
    }
    if (act === 'campaign-detail') {
      state.detail = await api(`/api/campaigns/${id}/stats`);
      render(); return;
    }
    if (act === 'campaign-detail-close') { state.detail = null; render(); return; }
    if (act === 'campaign-edit') {
      const c = state.campaigns.find((x) => String(x.id) === String(id));
      if (!c) return;
      const rate = prompt('Débit (envois / minute)', c.rate_per_min);
      if (rate === null) return;
      const rotate = prompt('Rotation : envois avant bascule d’expéditeur', c.rotate_after);
      if (rotate === null) return;
      await api(`/api/campaigns/${id}`, { method: 'PATCH', body: { rate_per_min: Number(rate), rotate_after: Number(rotate) } });
      toast('Cadence mise à jour'); await refresh(); return;
    }
    if (act === 'campaign-duplicate') {
      await api(`/api/campaigns/${id}/duplicate`, { method: 'POST', body: {} });
      toast('Campagne dupliquée en brouillon'); await refresh(); return;
    }
    if (act === 'campaign-delete') {
      if (!confirm('Supprimer cette campagne et ses messages ?')) return;
      await api(`/api/campaigns/${id}`, { method: 'DELETE' });
      state.detail = null;
      toast('Campagne supprimée'); await refresh(); return;
    }
    if (act === 'template-delete') {
      if (!confirm('Supprimer ce modèle ?')) return;
      await api(`/api/templates/${id}`, { method: 'DELETE' });
      toast('Modèle supprimé'); await refresh(); return;
    }
    if (act === 'delete-user') {
      if (!confirm('Supprimer ce compte ? Ses sessions seront fermées.')) return;
      await api(`/api/users/${id}`, { method: 'DELETE' });
      toast('Compte supprimé'); await refresh(); return;
    }
    if (act === 'reset-user') {
      const pw = prompt(`Nouveau mot de passe pour « ${el.dataset.name} » (8 caractères minimum)`);
      if (pw === null) return;
      await api(`/api/users/${id}/password`, { method: 'POST', body: { password: pw } });
      toast('Mot de passe réinitialisé'); await refresh(); return;
    }
    if (act === 'delete-sender') {
      if (!confirm('Retirer cet expéditeur du pool ?')) return;
      await api(`/api/senders/${id}`, { method: 'DELETE' });
      toast('Expéditeur retiré'); await refresh(); return;
    }
    if (act === 'start') { await api(`/api/campaigns/${id}/start`, { method: 'POST', body: {} }); toast('Campagne lancée — envois en cours'); await refresh(); return; }
    if (act === 'resume') { const r = await api(`/api/campaigns/${id}/resume`, { method: 'POST', body: {} }); toast(r.ok ? 'Reprise' : `Impossible : ${r.error}`, !r.ok); await refresh(); return; }
    if (act === 'pause') { await api(`/api/campaigns/${id}/pause`, { method: 'POST', body: {} }); toast('Campagne en pause'); await refresh(); return; }
    if (act === 'simulate-complaint') {
      const r = await api('/api/simulate/complaint', { method: 'POST', body: { campaignId: Number(id) } });
      toast(`Plainte enregistrée — taux ${r.complaintRate} %. Contact retiré de la base.`, true);
      await refresh(); return;
    }
    if (act === 'simulate-unsub') {
      await api('/api/simulate/unsub', { method: 'POST', body: { campaignId: Number(id) } });
      toast('Désinscription enregistrée — contact placé en liste de suppression', true);
      await refresh(); return;
    }
    if (act === 'copy-consent') { window.open(`${location.origin}/c/${el.dataset.token}`, '_blank'); return; }
    if (act === 'copy') { window.open(el.dataset.copy, '_blank'); return; }
    if (act === 'toggle-sender') {
      const next = el.dataset.status === 'paused' ? 'active' : 'paused';
      await api(`/api/senders/${id}`, { method: 'PATCH', body: { status: next } });
      toast(`Expéditeur ${next === 'active' ? 'réactivé' : 'mis en pause'}`);
      await refresh(); return;
    }
    if (act === 'edit-sender') {
      const s = state.senders.find((x) => String(x.id) === String(id));
      const rotate = prompt('Rotation : nombre d’envois avant bascule sur l’expéditeur suivant', s.rotate_after);
      if (rotate === null) return;
      const quota = prompt('Quota journalier', s.daily_quota);
      if (quota === null) return;
      await api(`/api/senders/${id}`, { method: 'PATCH', body: { rotate_after: Number(rotate), daily_quota: Number(quota) } });
      toast('Paramètres de rotation mis à jour');
      await refresh(); return;
    }
    if (act === 'suppress-contact') {
      await api(`/api/contacts/${id}/suppress`, { method: 'POST', body: {} });
      toast('Contact ajouté à la liste de suppression'); await refresh(); return;
    }
    if (act === 'fill-example') {
      const ta = $('[data-form="import"] textarea');
      ta.value = 'email;prenom;nom;source\nsarah.benali@example.com;Sarah;Benali;import\nmarc.leroy@example.net;Marc;Leroy;formulaire\nyasmine.trabelsi@example.com;Yasmine;Trabelsi;partenaire';
      return;
    }
    if (act === 'run-selfcheck') {
      state.selfcheckBusy = true;
      render();
      try {
        const report = await api('/api/selfcheck');
        state.selfcheck = report;
        toast(report.ok
          ? `Diagnostic conforme — ${report.passed} contrôles, ${report.menus} menus (${report.ms} ms)`
          : `Diagnostic : ${report.failed} contrôle(s) en échec`, !report.ok);
      } finally {
        state.selfcheckBusy = false;
        render();
      }
      return;
    }
    if (act === 'reset') {
      if (!confirm('Réinitialiser la base de démonstration ?')) return;
      await api('/api/reset', { method: 'POST', body: {} });
      toast('Base réinitialisée');
      await refresh(); return;
    }
  } catch (err) {
    toast(`Erreur : ${err.message}`, true);
  }
});

document.addEventListener('submit', async (e) => {
  const form = e.target.closest('form[data-form]');
  if (!form) return;
  e.preventDefault();
  const kind = form.dataset.form;

  try {
    if (kind === 'campaign') {
      const fd = new FormData(form);
      const pool = [...form.querySelectorAll('input[name="sender"]:checked')].map((i) => Number(i.value));
      if (!pool.length) return toast('Sélectionnez au moins un expéditeur', true);
      await api('/api/campaigns', {
        method: 'POST',
        body: {
          name: fd.get('name'), channel: fd.get('channel'), template_id: Number(fd.get('template_id')),
          rate_per_min: Number(fd.get('rate_per_min')), rotate_after: Number(fd.get('rotate_after')),
          require_consent: fd.get('require_consent') ? 1 : 0, sender_pool: pool,
        },
      });
      toast('Campagne créée — prête à être lancée'); await refresh(); return;
    }
    if (kind === 'sender') {
      const fd = Object.fromEntries(new FormData(form));
      await api('/api/senders', { method: 'POST', body: fd });
      toast('Expéditeur ajouté au pool'); await refresh(); return;
    }
    if (kind === 'import') {
      const csv = form.querySelector('textarea').value;
      const r = await api('/api/contacts/import', { method: 'POST', body: { csv } });
      toast(`${r.inserted} contacts importés, ${r.skipped} ignorés`);
      state.tab = 'contacts'; await refresh(); return;
    }
    if (kind === 'search') {
      state.contactQuery = form.querySelector('input[name="q"]').value;
      state.contactOffset = 0;
      await refresh(); return;
    }
    if (kind === 'password') {
      const fd = Object.fromEntries(new FormData(form));
      const r = await api('/api/account/password', { method: 'POST', body: { current: fd.current, next: fd.next } });
      if (r.ok) { form.reset(); toast('Mot de passe modifié'); }
      await refresh(); return;
    }
    if (kind === 'user') {
      const fd = Object.fromEntries(new FormData(form));
      const r = await api('/api/users', { method: 'POST', body: { username: fd.username, password: fd.password, role: fd.role } });
      if (r.ok) { form.reset(); toast('Compte créé'); }
      await refresh(); return;
    }
    if (kind === 'purge') {
      const fd = Object.fromEntries(new FormData(form));
      const r = await api('/api/maintenance/purge', { method: 'POST', body: { days: Number(fd.days) } });
      toast(`${r.events} événement(s), ${r.alerts} alerte(s), ${r.sessions} session(s) purgés (avant le ${r.cutoff.slice(0, 10)})`);
      await refresh(); return;
    }
    if (kind === 'template') {
      const fd = Object.fromEntries(new FormData(form));
      await api('/api/templates', {
        method: 'POST',
        body: {
          name: fd.name, channel: fd.channel, subject: fd.subject || null,
          body_text: fd.body_text, body_html: fd.channel === 'email' ? `<p>${String(fd.body_text || '').replace(/\n/g, '<br>')}</p>` : null,
          version: fd.version || 'v1',
        },
      });
      toast('Modèle créé'); await refresh(); return;
    }
    if (kind === 'consent-texts') {
      const fd = Object.fromEntries(new FormData(form));
      const r = await api('/api/consent-texts', {
        method: 'POST',
        body: { context: { text: fd.context_text }, partner: { text: fd.partner_text } },
      });
      state.consentTexts = { texts: r.texts, hashes: r.hashes };
      toast(`Textes mis à jour — versions ${r.texts.context.version} / ${r.texts.partner.version}`);
      await refresh(); return;
    }
  } catch (err) {
    toast(`Erreur : ${err.message}`, true);
  }
});

document.addEventListener('input', (e) => {
  if (e.target.closest('[data-form="sms-cost"]')) updateSmsCost();
});

document.addEventListener('click', (e) => {
  const b = e.target.closest('#tabs button');
  if (!b) return;
  state.tab = b.dataset.tab;
  refresh();
});

/* --------------------------------- boot --------------------------------- */

(async () => {
  try {
    await refresh();
    setInterval(refresh, 2500);
  } catch (err) {
    $('#main').innerHTML = `<div class="card">Erreur de chargement : ${esc(err.message)}</div>`;
  }
})();
