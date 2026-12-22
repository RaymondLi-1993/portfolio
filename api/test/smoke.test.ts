import { describe, expect, it } from "vitest";
import { pool } from "../src/db/pool";

// Proves the wiring: Vitest → the guard → the local test database with our migrations applied.
describe("test database", () => {
  it("has our schema (the modern benchmark the migrations insert)", async () => {
    const { rows } = await pool.query("select id from benchmarks");
    expect(rows).toEqual([{ id: "modern" }]);
  });
});
