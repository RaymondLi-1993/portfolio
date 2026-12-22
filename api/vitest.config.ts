import { defineConfig } from "vitest/config";

/**
 * Vitest for the API. Tests live in api/test/ (separate from src/), and always run against the
 * local test database from compose.test.yaml (start it with `npm run test:db:up`).
 */
export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],

    // Set before any test file loads, so src/config.ts (and the pool) see the test database.
    env: {
      DATABASE_URL:
        "postgres://postgres:postgres@localhost:54329/portfolio_test?sslmode=disable",
      NODE_ENV: "test",
    },

    // Runs before every test file: the "never production" guard + closing the pool.
    setupFiles: ["test/setup.ts"],

    // Test files share ONE database, so they run one after another (not in parallel),
    // otherwise one file's cleanup could wipe another file's rows mid-test.
    fileParallelism: false,
  },
});
