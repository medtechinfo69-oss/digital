// Ops utility: probe Postgres endpoints (direct + Supabase shared pooler) from a
// network with public IPv4 (e.g. GitHub Actions runners or Vercel builds).
// Usage: DB_URLS='[["label","postgresql://..."], ...]' node scripts/db-probe.mjs
import pg from "pg";

const candidates = JSON.parse(process.env.DB_URLS || "[]");
if (!candidates.length) {
  console.error("DB_URLS env var missing or empty");
  process.exit(2);
}

for (const [label, url] of candidates) {
  const started = Date.now();
  const client = new pg.Client({ connectionString: url, ssl: { rejectUnauthorized: false }, connectionTimeoutMillis: 12_000, query_timeout: 12_000 });
  try {
    await client.connect();
    const res = await client.query("select current_user, current_database()");
    console.log(`RESULT ${label}: OK (${Date.now() - started}ms) user=${res.rows[0]?.current_user} db=${res.rows[0]?.current_database}`);
  } catch (error) {
    console.log(`RESULT ${label}: FAIL ${error?.message ?? error}`);
  } finally {
    await client.end().catch(() => {});
  }
}
