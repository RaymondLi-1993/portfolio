import { describe, expect, it } from "vitest";
import { pool } from "../../src/db/pool";

/**
 * pool.ts keeps `date` columns as text ("2026-12-23") instead of JS Dates at local midnight,
 * so a date can never shift a day on its way to a client. timestamptz stays a Date.
 */
describe("dates from the pool", () => {
  it("come back as YYYY-MM-DD text", async () => {
    const { rows } = await pool.query(`select '2026-12-23'::date as day`);
    expect(rows[0].day).toBe("2026-12-23");
  });

  it("leave timestamps as Dates", async () => {
    const { rows } = await pool.query(`select '2026-12-23T00:17:00Z'::timestamptz as at`);
    expect(rows[0].at).toBeInstanceOf(Date);
  });
});
