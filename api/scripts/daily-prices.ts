import { parseArgs } from "node:util";
import { runDailyPrices } from "../src/prices/job";
import { pool } from "../src/db/pool";

/**
 * Command-line entry point for the daily price job. Run from the repo root:
 *   npm run job:daily-prices                       → first run of the night (up to 3 tries per card)
 *   npm run job:daily-prices -- --max-attempts 6   → backup run: failed cards get 3 more tries
 * GitHub Actions will run the same command on a schedule (PR 3).
 * Exit code 1 = the night needs attention, so GitHub emails us.
 */
const { values } = parseArgs({
  options: { "max-attempts": { type: "string", default: "3" } },
});

const maxAttempts = +values["max-attempts"];
if (maxAttempts <= 0 || !Number.isInteger(maxAttempts))
  throw new Error(` ${maxAttempts} is an incorrect value`);

try {
  await runDailyPrices({ maxAttempts });
} catch (err) {
  console.error("Daily price job failed:", err);
  process.exitCode = 1;
} finally {
  // Close the pool's connections, otherwise the open connections keep Node running.
  await pool.end();
}
