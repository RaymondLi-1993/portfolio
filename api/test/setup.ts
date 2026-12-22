import { afterAll } from "vitest";
import { config } from "../src/config";
import { pool } from "../src/db/pool";

/**
 * Runs before every test file (vitest.config.ts → setupFiles).
 *
 * THE GUARD: tests insert and wipe rows, so they must never touch a real database.
 * If DATABASE_URL isn't on this machine, stop before any test runs.
 * (Only the host is printed: the full URL contains the password.)
 */
const { hostname } = new URL(config.DATABASE_URL);
if (hostname !== "localhost" && hostname !== "127.0.0.1") {
  throw new Error(
    `Refusing to run tests against "${hostname}": tests only run on the local test database ` +
      "(npm run test:db:up).",
  );
}

// Each test file gets its own pool; close it when the file is done so the run can exit.
afterAll(async () => {
  await pool.end();
});
