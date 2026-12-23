import { parseArgs } from "node:util";
import { rankMembers } from "../src/benchmark/rerank";
import { pool } from "../src/db/pool";

/**
 * Command-line entry point for choosing a benchmark's members for one month. From the repo root:
 *   npm run job:rerank -- --month 2026-12                        → Modern, December 2026
 *   npm run job:rerank -- --month 2027-01 --benchmark modern     → the same, spelled out
 * Ranks by the prices already in `prices` (run the catalog sync first; this script doesn't fetch).
 * Checks --month is a real YYYY-MM before touching the database, then runs rankMembers in ONE
 * transaction: either the whole basket is written or none of it. Exit code 1 on any error.
 */
const { values } = parseArgs({
  options: {
    month: { type: "string" },
    benchmark: { type: "string", default: "modern" },
  },
});

const month = values.month ?? "";
if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
  throw new Error(`--month must be YYYY-MM (e.g. 2026-12), got "${month}"`);
}
const firstOfMonth = `${month}-01`;
const benchmarkId = values.benchmark;

const client = await pool.connect();
try {
  await client.query("begin");
  const written = await rankMembers(client, benchmarkId, firstOfMonth);
  await client.query("commit");
  console.log(`Wrote ${written} members for ${benchmarkId}, ${month}.`);
} catch (err) {
  await client.query("rollback");
  console.error("Rerank failed:", err instanceof Error ? err.message : err);
  process.exitCode = 1;
} finally {
  client.release();
  // Close the pool's connections, otherwise the open connections keep Node running.
  await pool.end();
}
