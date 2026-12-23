import { parseArgs } from "node:util";
import { runDailyPrices } from "../src/prices/job";
import { pool } from "../src/db/pool";

/**
 * Command-line entry point for the daily price job. Run from the repo root:
 *   npm run job:daily-prices                       → first run of the night (up to 3 tries per card)
 *   npm run job:daily-prices -- --max-attempts 6   → backup run: failed cards get 3 more tries
 * GitHub Actions runs the same command on a schedule (.github/workflows/daily-prices.yml).
 * Exit code 1 = today's days weren't written (or the job crashed). The workflow lets the main
 * run fail quietly (the backup run tries again) and turns a failed backup run red, so GitHub
 * emails us.
 */
const { values } = parseArgs({
  options: { "max-attempts": { type: "string", default: "3" } },
});

const maxAttempts = +values["max-attempts"];
if (maxAttempts <= 0 || !Number.isInteger(maxAttempts))
  throw new Error(` ${maxAttempts} is an incorrect value`);

try {
  const summary = await runDailyPrices({ maxAttempts });

  // Written = the benchmark row exists for today (it goes in last, in the same transaction).
  if (!summary.days?.benchmark) {
    console.error("Today's days were not written: exit code 1.");
    process.exitCode = 1;
  }
} catch (err) {
  console.error("Daily price job failed:", err);
  process.exitCode = 1;
} finally {
  // Close the pool's connections, otherwise the open connections keep Node running.
  await pool.end();
}
