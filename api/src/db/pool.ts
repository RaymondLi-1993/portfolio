import pg from "pg";
import { config } from "../config";
import { SUPABASE_CA_CERT } from "./supabase-ca";

/**
 * The API's Postgres connection pool: one per process, shared by every request.
 *
 * Which Supabase connection string DATABASE_URL holds (same database, different port):
 * - local .env: session pooler, port 5432. dbmate needs session mode, and one long-running
 *   dev server is fine on it.
 * - Netlify:    transaction pooler, port 6543. Many short-lived function instances share a
 *   few real database connections, so we don't hit Supabase's connection limit.
 */

// pg turns `date` columns into JS Dates at LOCAL midnight, which can shift a day: on a machine
// in UTC−8, 2026-12-23 becomes 2026-12-23T08:00Z, and anything that converts it to UTC or to
// another time zone can show 2026-12-22. Keep dates as the "2026-12-23" text Postgres sends.
// 1082 = Postgres's type id for `date`. Set once, before any connection, for every query.
// (timestamptz columns stay JS Dates: they are real moments, not calendar days.)
pg.types.setTypeParser(1082, (value: string) => value);

// If the URL contains sslmode=..., pg lets it override the `ssl` option below.
// .env keeps sslmode=require for dbmate, so strip it here.
function withoutSslMode(url: string): string {
  const parsed = new URL(url);
  parsed.searchParams.delete("sslmode");
  return parsed.toString();
}

// The test database (Docker, compose.test.yaml) runs on this machine and has no SSL.
// Decided by host, not by a setting: anything that isn't local always gets verified SSL,
// so a remote database can never be reached unencrypted by mistake.
function isLocalDatabase(url: string): boolean {
  const { hostname } = new URL(url);
  return hostname === "localhost" || hostname === "127.0.0.1";
}

export const pool = new pg.Pool({
  connectionString: withoutSslMode(config.DATABASE_URL),

  // Supabase: encrypt AND verify that the server really is Supabase (see supabase-ca.ts).
  // Local test database: no SSL.
  ssl: isLocalDatabase(config.DATABASE_URL) ? false : { ca: SUPABASE_CA_CERT },

  // Netlify: an instance handles one request at a time, and the transaction pooler does the
  // real pooling, so 1 connection per instance is enough. Locally: a few for parallel requests.
  max: config.NODE_ENV === "production" ? 1 : 5,

  idleTimeoutMillis: 10_000, // close connections idle for 10s
  connectionTimeoutMillis: 5_000, // fail a request after 5s instead of hanging if the DB is unreachable
});

// An idle connection can fail (e.g. Supabase restarts or drops it). Without this listener,
// Node treats that as an unhandled error and the whole process crashes.
pool.on("error", (err) => {
  console.error("Postgres pool error (idle connection)", err);
});
