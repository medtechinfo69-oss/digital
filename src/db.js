import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

// En serverless (Vercel) le disque projet est en lecture seule : on utilise /tmp.
// La base y est éphémère (une instance = un état), ce qui suffit à la démo.
const DB_PATH = resolve(process.env.DB_PATH || (process.env.VERCEL ? '/tmp/delivra.sqlite' : 'data/delivra.sqlite'));
mkdirSync(dirname(DB_PATH), { recursive: true });

export const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA foreign_keys = ON;');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS senders (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  channel       TEXT NOT NULL,              -- email | sms
  label         TEXT NOT NULL,
  provider      TEXT NOT NULL,              -- smtp | gmail | brevo | ses | twilio | ovh ...
  identity      TEXT NOT NULL,              -- adresse e-mail ou sender ID
  egress_ip     TEXT,                       -- IP de sortie dédiée (attribuée par le fournisseur)
  domain        TEXT,
  daily_quota   INTEGER NOT NULL DEFAULT 200,
  rotate_after  INTEGER NOT NULL DEFAULT 50, -- nb d'envois avant bascule sur l'expéditeur suivant
  sent_today    INTEGER NOT NULL DEFAULT 0,
  warmup_day    INTEGER NOT NULL DEFAULT 1,
  reputation    INTEGER NOT NULL DEFAULT 95,
  spf_ok        INTEGER NOT NULL DEFAULT 1,
  dkim_ok       INTEGER NOT NULL DEFAULT 1,
  dmarc_ok      INTEGER NOT NULL DEFAULT 0,
  status        TEXT NOT NULL DEFAULT 'active',  -- active | paused | warming
  created_at    TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS contacts (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  email          TEXT UNIQUE,
  phone          TEXT,
  first_name     TEXT,
  last_name      TEXT,
  source         TEXT,                      -- formulaire | import | partenaire
  legal_basis    TEXT,                      -- optin | interet_legitime | aucune
  consent_state  TEXT NOT NULL DEFAULT 'none',  -- none | ack | optin | withdrawn
  email_optin    INTEGER NOT NULL DEFAULT 0,
  phone_optin    INTEGER NOT NULL DEFAULT 0,
  suppressed     INTEGER NOT NULL DEFAULT 0,
  suppress_reason TEXT,
  created_at     TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS templates (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  name       TEXT NOT NULL,
  channel    TEXT NOT NULL,
  subject    TEXT,
  body_html  TEXT,
  body_text  TEXT,
  version    TEXT NOT NULL DEFAULT 'v1',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS campaigns (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  name         TEXT NOT NULL,
  channel      TEXT NOT NULL,
  template_id  INTEGER REFERENCES templates(id),
  status       TEXT NOT NULL DEFAULT 'draft',  -- draft | scheduled | running | paused | done
  rate_per_min INTEGER NOT NULL DEFAULT 60,
  rotate_after INTEGER NOT NULL DEFAULT 50,
  sender_pool  TEXT NOT NULL DEFAULT '[]',     -- json [senderId, ...]
  require_consent INTEGER NOT NULL DEFAULT 0,
  scheduled_at TEXT,
  started_at   TEXT,
  finished_at  TEXT,
  created_at   TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS messages (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  campaign_id    INTEGER NOT NULL REFERENCES campaigns(id),
  contact_id     INTEGER NOT NULL REFERENCES contacts(id),
  sender_id      INTEGER REFERENCES senders(id),
  channel        TEXT NOT NULL,
  token          TEXT NOT NULL UNIQUE,
  status         TEXT NOT NULL DEFAULT 'queued', -- queued | sent | delivered | bounced | failed | complained
  egress_ip      TEXT,
  sent_at        TEXT,
  delivered_at   TEXT,
  opened_at      TEXT,
  open_count     INTEGER NOT NULL DEFAULT 0,
  clicked_at     TEXT,
  click_count    INTEGER NOT NULL DEFAULT 0,
  consent_link_at TEXT,
  consent_at     TEXT,
  bounced_at     TEXT,
  bounce_type    TEXT,                          -- hard | soft
  complained_at  TEXT,
  error          TEXT,
  created_at     TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_msg_campaign ON messages(campaign_id, status);
CREATE INDEX IF NOT EXISTS idx_msg_token ON messages(token);

CREATE TABLE IF NOT EXISTS consent_events (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  contact_id   INTEGER REFERENCES contacts(id),
  message_id   INTEGER,
  token        TEXT,
  purpose      TEXT NOT NULL,               -- contexte | partenaire_optin
  granted      INTEGER NOT NULL,
  text_version TEXT NOT NULL,
  text_hash    TEXT NOT NULL,
  text_excerpt TEXT,
  ip           TEXT,
  user_agent   TEXT,
  proof        TEXT,                        -- JSON complet de preuve
  created_at   TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_consent_contact ON consent_events(contact_id);

CREATE TABLE IF NOT EXISTS events (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  type        TEXT NOT NULL,   -- queued|sent|delivered|open|click|bounce|complaint|unsub|consent|blocked|rotate|dlr
  channel     TEXT,
  campaign_id INTEGER,
  message_id  INTEGER,
  contact_id  INTEGER,
  sender_id   INTEGER,
  created_at  TEXT NOT NULL,
  meta        TEXT
);
CREATE INDEX IF NOT EXISTS idx_events_created ON events(created_at);
CREATE INDEX IF NOT EXISTS idx_events_type ON events(type, created_at);

CREATE TABLE IF NOT EXISTS suppression (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  channel    TEXT NOT NULL,
  value      TEXT NOT NULL,
  reason     TEXT NOT NULL,   -- unsubscribe | complaint | hard_bounce | manual
  created_at TEXT NOT NULL,
  UNIQUE(channel, value)
);

CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS alerts (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  severity    TEXT NOT NULL,   -- info | warning | critical
  title       TEXT NOT NULL,
  detail      TEXT,
  resolved    INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL
);
`;

export function migrate() {
  db.exec(SCHEMA);
}

export const now = () => new Date().toISOString();
export const q = {
  run(sql, ...p) {
    const r = db.prepare(sql).run(...p);
    return { changes: Number(r.changes), lastInsertRowid: Number(r.lastInsertRowid) };
  },
  all(sql, ...p) {
    return db.prepare(sql).all(...p).map((r) => ({ ...r }));
  },
  get(sql, ...p) {
    const r = db.prepare(sql).get(...p);
    return r ? { ...r } : undefined;
  },
};

export function logEvent(type, { channel = null, campaignId = null, messageId = null, contactId = null, senderId = null, meta = null } = {}) {
  q.run(
    `INSERT INTO events (type, channel, campaign_id, message_id, contact_id, sender_id, created_at, meta)
     VALUES (?,?,?,?,?,?,?,?)`,
    type, channel, campaignId, messageId, contactId, senderId, now(), meta ? JSON.stringify(meta) : null,
  );
}

export function raiseAlert(severity, title, detail) {
  q.run('INSERT INTO alerts (severity, title, detail, created_at) VALUES (?,?,?,?)', severity, title, detail || null, now());
}

export function getSetting(key, fallback = null) {
  const r = q.get('SELECT value FROM settings WHERE key = ?', key);
  return r ? JSON.parse(r.value) : fallback;
}

export function setSetting(key, value) {
  q.run(
    'INSERT INTO settings (key, value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    key, JSON.stringify(value),
  );
}

export function isSuppressed(channel, value) {
  return !!q.get('SELECT id FROM suppression WHERE channel = ? AND value = ?', channel, value);
}

export function suppress(channel, value, reason) {
  q.run(
    'INSERT INTO suppression (channel, value, reason, created_at) VALUES (?,?,?,?) ON CONFLICT(channel, value) DO NOTHING',
    channel, value, reason, now(),
  );
  const col = channel === 'email' ? 'email' : 'phone';
  q.run(
    `UPDATE contacts SET suppressed = 1, suppress_reason = ?, consent_state = 'withdrawn'
     WHERE ${col} = ?`,
    reason, value,
  );
}
