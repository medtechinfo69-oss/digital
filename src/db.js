/* Couche d'accès aux données.
   - Pilote SQLite (node:sqlite) : local, zéro configuration, fichier persistant.
   - Pilote PostgreSQL (pg) : production / Supabase, état partagé et durable.
   - Pilote PGlite : tests locaux du dialecte PostgreSQL (WASM, sans serveur).
   L'API est asynchrone dans tous les cas : q.run / q.get / q.all / q.insert. */

import { randomUUID } from 'node:crypto';

const SQLITE = 'sqlite';
const PG = 'pg';
const PGLITE = 'pglite';

let driver = null;
let dialectName = SQLITE;
const initLog = [];
const sequenceInfo = {};

export const storageInfo = () => ({
  driver: dialectName,
  persistent: dialectName !== SQLITE,
  detail: initLog.slice(-6),
  ...(Object.keys(sequenceInfo).length ? { sequences: { ...sequenceInfo } } : {}),
});

/* ---------------------------- traduction SQL ---------------------------- */

/* `?` → `$1, $2, …` en ignorant les littéraux entre quotes. */
export function toPgPlaceholders(sql) {
  let i = 0;
  let inQuote = false;
  let out = '';
  for (const ch of sql) {
    if (ch === "'") inQuote = !inQuote;
    if (ch === '?' && !inQuote) out += `$${++i}`;
    else out += ch;
  }
  return out;
}

const SCHEMA_COMMON = `
CREATE TABLE IF NOT EXISTS senders (
  id            {{ID}},
  channel       TEXT NOT NULL,
  label         TEXT NOT NULL,
  provider      TEXT NOT NULL,
  identity      TEXT NOT NULL,
  egress_ip     TEXT,
  domain        TEXT,
  daily_quota   INTEGER NOT NULL DEFAULT 200,
  rotate_after  INTEGER NOT NULL DEFAULT 50,
  sent_today    INTEGER NOT NULL DEFAULT 0,
  warmup_day    INTEGER NOT NULL DEFAULT 1,
  reputation    INTEGER NOT NULL DEFAULT 95,
  spf_ok        INTEGER NOT NULL DEFAULT 1,
  dkim_ok       INTEGER NOT NULL DEFAULT 1,
  dmarc_ok      INTEGER NOT NULL DEFAULT 0,
  status        TEXT NOT NULL DEFAULT 'active',
  created_at    TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS contacts (
  id             {{ID}},
  email          TEXT UNIQUE,
  phone          TEXT,
  first_name     TEXT,
  last_name      TEXT,
  source         TEXT,
  legal_basis    TEXT,
  consent_state  TEXT NOT NULL DEFAULT 'none',
  email_optin    INTEGER NOT NULL DEFAULT 0,
  phone_optin    INTEGER NOT NULL DEFAULT 0,
  suppressed     INTEGER NOT NULL DEFAULT 0,
  suppress_reason TEXT,
  created_at     TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS templates (
  id         {{ID}},
  name       TEXT NOT NULL,
  channel    TEXT NOT NULL,
  subject    TEXT,
  body_html  TEXT,
  body_text  TEXT,
  version    TEXT NOT NULL DEFAULT 'v1',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS campaigns (
  id           {{ID}},
  name         TEXT NOT NULL,
  channel      TEXT NOT NULL,
  template_id  INTEGER REFERENCES templates(id),
  status       TEXT NOT NULL DEFAULT 'draft',
  rate_per_min INTEGER NOT NULL DEFAULT 60,
  rotate_after INTEGER NOT NULL DEFAULT 50,
  sender_pool  TEXT NOT NULL DEFAULT '[]',
  require_consent INTEGER NOT NULL DEFAULT 0,
  scheduled_at TEXT,
  started_at   TEXT,
  finished_at  TEXT,
  created_at   TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS messages (
  id             {{ID}},
  campaign_id    INTEGER NOT NULL REFERENCES campaigns(id),
  contact_id     INTEGER NOT NULL REFERENCES contacts(id),
  sender_id      INTEGER REFERENCES senders(id),
  channel        TEXT NOT NULL,
  token          TEXT NOT NULL UNIQUE,
  status         TEXT NOT NULL DEFAULT 'queued',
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
  bounce_type    TEXT,
  complained_at  TEXT,
  error          TEXT,
  created_at     TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_msg_campaign ON messages(campaign_id, status);
CREATE INDEX IF NOT EXISTS idx_msg_token ON messages(token);

CREATE TABLE IF NOT EXISTS consent_events (
  id           {{ID}},
  contact_id   INTEGER REFERENCES contacts(id),
  message_id   INTEGER,
  token        TEXT,
  purpose      TEXT NOT NULL,
  granted      INTEGER NOT NULL,
  text_version TEXT NOT NULL,
  text_hash    TEXT NOT NULL,
  text_excerpt TEXT,
  ip           TEXT,
  user_agent   TEXT,
  proof        TEXT,
  created_at   TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_consent_contact ON consent_events(contact_id);

CREATE TABLE IF NOT EXISTS events (
  id          {{ID}},
  type        TEXT NOT NULL,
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
  id         {{ID}},
  channel    TEXT NOT NULL,
  value      TEXT NOT NULL,
  reason     TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(channel, value)
);

CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS users (
  id            {{ID}},
  username      TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role          TEXT NOT NULL DEFAULT 'admin',
  created_at    TEXT NOT NULL,
  last_login    TEXT
);

CREATE TABLE IF NOT EXISTS sessions (
  id         TEXT PRIMARY KEY,
  username   TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS alerts (
  id          {{ID}},
  severity    TEXT NOT NULL,
  title       TEXT NOT NULL,
  detail      TEXT,
  resolved    INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL
);
`;

const schemaFor = (dialect) => SCHEMA_COMMON.replaceAll(
  '{{ID}}',
  dialect === PG
    ? 'BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY'
    : 'INTEGER PRIMARY KEY AUTOINCREMENT',
);

/* ------------------------------- pilotes -------------------------------- */

async function sqliteDriver(path) {
  const { DatabaseSync } = await import('node:sqlite');
  const { mkdirSync } = await import('node:fs');
  const { dirname, resolve } = await import('node:path');
  const file = resolve(path);
  mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  return {
    kind: SQLITE,
    rows: (sql, params = []) => db.prepare(sql).all(...params).map((r) => ({ ...r })),
    row: (sql, params = []) => {
      const r = db.prepare(sql).get(...params);
      return r ? { ...r } : undefined;
    },
    exec: (sql, params = []) => {
      const r = db.prepare(sql).run(...params);
      return { changes: Number(r.changes), lastId: Number(r.lastInsertRowid) };
    },
    insert: (sql, params = []) => Number(db.prepare(sql).run(...params).lastInsertRowid),
    raw: (sql) => db.exec(sql),
    close: () => db.close(),
  };
}

function normalizeRow(row) {
  if (!row) return row;
  const out = {};
  for (const [k, v] of Object.entries(row)) {
    out[k] = typeof v === 'bigint' ? Number(v) : v;
  }
  return out;
}

async function pgDriver(connectionString) {
  const pg = (await import('pg')).default;
  // COUNT(*) renvoie un bigint (chaîne) par défaut : on le convertit en nombre.
  pg.types.setTypeParser(20, (v) => Number(v));
  pg.types.setTypeParser(1700, (v) => Number(v));

  // `sslmode` de l'URL prend le pas sur l'option `ssl` de pg : on le retire de
  // la chaîne pour garder la main. Les poolers Supabase présentent une chaîne de
  // certificats que Node ne peut pas valider sans l'autorité racine → chiffrement
  // conservé, vérification désactivable (DB_SSL_VERIFY=1 pour l'exiger).
  let conn = connectionString;
  try {
    const parsed = new URL(connectionString);
    parsed.searchParams.delete('sslmode');
    conn = parsed.toString();
  } catch { /* chaîne mot-clé/valeur : laissée telle quelle */ }
  const isLocal = /localhost|127\.0\.0\.1/.test(connectionString);
  const verify = process.env.DB_SSL_VERIFY === '1';

  const pool = new pg.Pool({
    connectionString: conn,
    application_name: 'delivra',
    max: 3,
    connectionTimeoutMillis: 8000,
    idleTimeoutMillis: 10000,
    ssl: isLocal ? false : { rejectUnauthorized: verify },
  });
  pool.on('error', (e) => console.error('[pg:pool]', e.message));

  await pool.query('select 1');

  // Garde-fou : si un schéma dédié est attendu (DB_SCHEMA=delivra), on refuse de
  // travailler tant que le search_path effectif n'est pas celui-là — sinon on
  // écrirait dans « public », potentiellement partagé avec une autre application.
  const schema = (process.env.DB_SCHEMA || '').trim();
  if (schema) {
    const { rows } = await pool.query(`select current_schema() as s, current_setting('search_path') as sp`);
    if (rows[0].s !== schema) {
      await pool.end();
      throw new Error(`schéma « ${schema} » attendu, search_path effectif : ${rows[0].sp}`);
    }
    initLog.push(`schéma PostgreSQL : ${schema}`);
  }
  return {
    kind: PG,
    rows: async (sql, params = []) => (await pool.query(toPgPlaceholders(sql), params)).rows.map(normalizeRow),
    row: async (sql, params = []) => {
      const r = await pool.query(toPgPlaceholders(sql), params);
      return r.rows[0] ? normalizeRow(r.rows[0]) : undefined;
    },
    exec: async (sql, params = []) => {
      const r = await pool.query(toPgPlaceholders(sql), params);
      return { changes: r.rowCount || 0, lastId: r.rows?.[0]?.id ? Number(r.rows[0].id) : null };
    },
    insert: async (sql, params = []) => {
      const r = await pool.query(`${toPgPlaceholders(sql).replace(/;\s*$/, '')} RETURNING id`, params);
      return Number(r.rows[0]?.id);
    },
    raw: async (sql) => { await pool.query(sql); },
    close: () => pool.end(),
  };
}

async function pgliteDriver() {
  const { PGlite } = await import('@electric-sql/pglite');
  const db = new PGlite();
  return {
    kind: PGLITE,
    rows: async (sql, params = []) => (await db.query(toPgPlaceholders(sql), params)).rows.map(normalizeRow),
    row: async (sql, params = []) => {
      const r = await db.query(toPgPlaceholders(sql), params);
      return r.rows[0] ? normalizeRow(r.rows[0]) : undefined;
    },
    exec: async (sql, params = []) => {
      const r = await db.query(toPgPlaceholders(sql), params);
      return { changes: r.affectedRows || 0, lastId: r.rows?.[0]?.id ? Number(r.rows[0].id) : null };
    },
    insert: async (sql, params = []) => {
      const r = await db.query(`${toPgPlaceholders(sql).replace(/;\s*$/, '')} RETURNING id`, params);
      return Number(r.rows[0]?.id);
    },
    raw: async (sql) => { await db.exec(sql); },
    close: () => db.close(),
  };
}

/* ------------------------------ initialisation -------------------------- */

export async function initDb({ seed } = {}) {
  if (driver) return driver;
  const mode = process.env.DB_DRIVER || (process.env.DATABASE_URL ? PG : SQLITE);

  if (mode === PGLITE) {
    driver = await pgliteDriver();
    dialectName = PGLITE;
    initLog.push('mode test PGlite (PostgreSQL en mémoire)');
  } else if (mode === PG) {
    const candidates = [process.env.DATABASE_URL, ...(process.env.DATABASE_URL_FALLBACKS || '').split(',').map((s) => s.trim())]
      .filter(Boolean);
    let lastErr;
    for (const url of candidates) {
      try {
        driver = await pgDriver(url);
        dialectName = PG;
        initLog.push(`PostgreSQL connecté (${url.replace(/:[^:@]+@/, ':***@')})`);
        break;
      } catch (err) {
        lastErr = err;
        initLog.push(`connexion PostgreSQL échouée (${url.replace(/:[^:@]+@/, ':***@')}): ${err.message}`);
        console.warn('[db]', initLog.at(-1));
      }
    }
    if (!driver) {
      initLog.push(`repli sur SQLite (${lastErr?.message || 'aucune URL'})`);
      console.warn('[db] PostgreSQL indisponible → repli SQLite éphémère');
    }
  }

  if (!driver) {
    const path = process.env.DB_PATH || (process.env.VERCEL ? '/tmp/delivra.sqlite' : 'data/delivra.sqlite');
    driver = await sqliteDriver(path);
    dialectName = SQLITE;
    initLog.push(`SQLite ${path}`);
  }

  await driver.raw(schemaFor(dialectName === SQLITE ? SQLITE : 'pg'));
  // auto-réparation : les séquences PostgreSQL doivent dépasser les identifiants
  // déjà présents (jeu de démonstration inséré avec des identifiants explicites).
  if (dialectName !== SQLITE) await syncSequences(['contacts', 'messages']);
  if (seed) {
    // Verrou coopératif : un seul démarrage à froid effectue l'amorçage,
    // même si plusieurs instances serverless démarrent en parallèle.
    const token = randomUUID();
    let claimed = false;
    try {
      await driver.exec(
        `INSERT INTO settings (key, value) VALUES ('seeded', ?) ON CONFLICT (key) DO NOTHING`, [token]);
      const row = await driver.row(`SELECT value FROM settings WHERE key = 'seeded'`);
      claimed = row?.value === token;
      if (!claimed) {
        const existing = await driver.row('SELECT COUNT(*) AS n FROM senders');
        initLog.push(`base déjà amorcée (${Number(existing?.n) || 0} expéditeurs)`);
      }
    } catch (err) {
      initLog.push(`verrou d'amorçage indisponible : ${err.message}`);
      const existing = await driver.row('SELECT COUNT(*) AS n FROM senders');
      claimed = !Number(existing?.n);
    }
    if (claimed) {
      try {
        await seed();
        initLog.push('jeu de démonstration amorcé');
      } catch (err) {
        try { await driver.exec(`DELETE FROM settings WHERE key = 'seeded'`); } catch { /* ignore */ }
        throw err;
      }
    }
  }
  return driver;
}

export const db = () => driver;
export const now = () => new Date().toISOString();

/* -------------------------------- requêtes ------------------------------ */

/* Insertion groupée : une seule requête pour N lignes (indispensable en
   PostgreSQL distant, où chaque aller-retour coûte des dizaines de ms). */
async function insertMany(table, columns, rows) {
  if (!driver) throw new Error('base_non_initialisee');
  if (!rows.length) return 0;
  const width = columns.length;
  const cols = columns.join(', ');
  let done = 0;
  const CHUNK = 500;
  for (let start = 0; start < rows.length; start += CHUNK) {
    const slice = rows.slice(start, start + CHUNK);
    const tuples = [];
    const params = [];
    for (const row of slice) {
      tuples.push(`(${Array.from({ length: width }, () => '?').join(',')})`);
      params.push(...row);
    }
    const sql = `INSERT INTO ${table} (${cols}) VALUES ${tuples.join(',')}`;
    await driver.exec(sql, params);
    done += slice.length;
  }
  return done;
}

/* Après une insertion avec identifiants explicites, les séquences PostgreSQL
   ne sont pas avancées : sans cette remise à niveau, la première insertion du
   moteur entrerait en collision avec les identifiants du jeu de démonstration. */
async function syncSequences(tables) {
  if (!driver || driver.kind === SQLITE) return;
  for (const t of tables) {
    try {
      const row = await driver.row(`SELECT setval(pg_get_serial_sequence('${t}', 'id'),
        GREATEST((SELECT COALESCE(MAX(id), 0) FROM ${t}), 1), true) AS v`);
      sequenceInfo[t] = Number(row?.v);
    } catch (err) {
      console.error('[db] séquence non synchronisée', t, err.message);
    }
  }
}

/* Purge d'exploitation : événements au-delà de la durée de conservation. */
async function deleteOldEvents(cutoff) {
  if (!driver) return 0;
  const res = await driver.exec('DELETE FROM events WHERE created_at < ?', [cutoff]);
  await driver.exec(`DELETE FROM sessions WHERE expires_at < ?`, [nowIso()]);
  return res.changes || 0;
}

const nowIso = () => new Date().toISOString();

/* Repart à zéro sur les tables de démonstration, avec des identifiants
   repartant de 1 dans les deux dialectes. Les sessions ne sont pas touchées. */
async function resetTables(tables) {
  if (!driver) throw new Error('base_non_initialisee');
  if (driver.kind === SQLITE) {
    for (const t of tables) await driver.exec(`DELETE FROM ${t}`);
    try { driver.raw(`DELETE FROM sqlite_sequence`); } catch { /* table absente */ }
    return;
  }
  await driver.raw(`TRUNCATE TABLE ${tables.join(', ')} RESTART IDENTITY CASCADE`);
}

export const q = {
  async run(sql, ...p) {
    if (!driver) throw new Error('base_non_initialisee');
    return driver.exec(sql, p);
  },
  async insert(sql, ...p) {
    if (!driver) throw new Error('base_non_initialisee');
    return driver.insert(sql, p);
  },
  insertMany,
  resetTables,
  syncSequences,
  deleteOldEvents,
  async get(sql, ...p) {
    if (!driver) throw new Error('base_non_initialisee');
    return driver.row(sql, p);
  },
  async all(sql, ...p) {
    if (!driver) throw new Error('base_non_initialisee');
    return driver.rows(sql, p);
  },
};

/* ------------------------------ utilitaires ----------------------------- */

export async function logEvent(type, { channel = null, campaignId = null, messageId = null, contactId = null, senderId = null, meta = null } = {}) {
  await q.run(
    `INSERT INTO events (type, channel, campaign_id, message_id, contact_id, sender_id, created_at, meta)
     VALUES (?,?,?,?,?,?,?,?)`,
    type, channel, campaignId, messageId, contactId, senderId, now(), meta ? JSON.stringify(meta) : null,
  );
}

export async function raiseAlert(severity, title, detail) {
  await q.run('INSERT INTO alerts (severity, title, detail, created_at) VALUES (?,?,?,?)', severity, title, detail || null, now());
}

export async function getSetting(key, fallback = null) {
  const r = await q.get('SELECT value FROM settings WHERE key = ?', key);
  return r ? JSON.parse(r.value) : fallback;
}

export async function setSetting(key, value) {
  await q.run(
    `INSERT INTO settings (key, value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    key, JSON.stringify(value),
  );
}

export async function isSuppressed(channel, value) {
  return !!(await q.get('SELECT id FROM suppression WHERE channel = ? AND value = ?', channel, value));
}

export async function suppress(channel, value, reason) {
  await q.run(
    'INSERT INTO suppression (channel, value, reason, created_at) VALUES (?,?,?,?) ON CONFLICT(channel, value) DO NOTHING',
    channel, value, reason, now(),
  );
  const col = channel === 'email' ? 'email' : 'phone';
  await q.run(
    `UPDATE contacts SET suppressed = 1, suppress_reason = ?, consent_state = 'withdrawn' WHERE ${col} = ?`,
    reason, value,
  );
}
