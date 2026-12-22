import { beforeEach, describe, expect, it } from "vitest";
import { pool } from "../../src/db/pool";
import { writeSnapshot } from "../../src/prices/snapshots";
import { insertCard, resetDatabase } from "../helpers/db";

/**
 * writeSnapshot keeps price_snapshots as ranges of days. Each test sets up the printing's
 * existing ranges, records "today's" price, and checks the ranges afterwards.
 * One test per row of the case table in src/prices/snapshots.ts, plus the edge cases.
 */

const TODAY = "2026-12-09";

/** One range as the tests write it: prices as Postgres returns them ("10.00"), dates as text. */
interface Range {
  price: string;
  from: string;
  to: string;
}

let printingId: number;

beforeEach(async () => {
  await resetDatabase();
  printingId = await insertCard("test-001");
});

/** The printing's ranges before writeSnapshot runs. */
async function givenRanges(...ranges: Range[]): Promise<void> {
  for (const { price, from, to } of ranges) {
    await pool.query(
      `
      insert into price_snapshots (printing_id, market_price, valid_from, valid_to)
      values ($1, $2, $3, $4)
    `,
      [printingId, price, from, to],
    );
  }
}

/** The printing's ranges now, oldest first. */
async function ranges(): Promise<Range[]> {
  const { rows } = await pool.query<Range>(
    `
    select market_price::text as price,
           valid_from::text as "from",
           valid_to::text as "to"
      from price_snapshots
     where printing_id = $1
     order by valid_from
  `,
    [printingId],
  );
  return rows;
}

describe("writeSnapshot", () => {
  it("starts a one-day range when the printing has none", async () => {
    await writeSnapshot(pool, printingId, 10, TODAY);

    expect(await ranges()).toEqual([{ price: "10.00", from: TODAY, to: TODAY }]);
  });

  it("extends yesterday's range when the price is the same", async () => {
    await givenRanges({ price: "10.00", from: "2026-12-01", to: "2026-12-08" });

    await writeSnapshot(pool, printingId, 10, TODAY);

    expect(await ranges()).toEqual([{ price: "10.00", from: "2026-12-01", to: TODAY }]);
  });

  it("starts a new range when the price changed since yesterday", async () => {
    await givenRanges({ price: "10.00", from: "2026-12-01", to: "2026-12-08" });

    await writeSnapshot(pool, printingId, 12.5, TODAY);

    expect(await ranges()).toEqual([
      { price: "10.00", from: "2026-12-01", to: "2026-12-08" },
      { price: "12.50", from: TODAY, to: TODAY },
    ]);
  });

  it("never extends across a gap, even when the price is the same", async () => {
    await givenRanges({ price: "10.00", from: "2026-12-01", to: "2026-12-06" });

    await writeSnapshot(pool, printingId, 10, TODAY);

    expect(await ranges()).toEqual([
      { price: "10.00", from: "2026-12-01", to: "2026-12-06" },
      { price: "10.00", from: TODAY, to: TODAY },
    ]);
  });

  it("does nothing when today is already recorded at the same price", async () => {
    await givenRanges({ price: "10.00", from: "2026-12-01", to: TODAY });

    await writeSnapshot(pool, printingId, 10, TODAY);

    expect(await ranges()).toEqual([{ price: "10.00", from: "2026-12-01", to: TODAY }]);
  });

  it("corrects the price of a range that started today", async () => {
    await givenRanges({ price: "10.00", from: TODAY, to: TODAY });

    await writeSnapshot(pool, printingId, 11, TODAY);

    expect(await ranges()).toEqual([{ price: "11.00", from: TODAY, to: TODAY }]);
  });

  it("splits a range that covers today when today's price changed", async () => {
    await givenRanges({ price: "10.00", from: "2026-12-01", to: TODAY });

    await writeSnapshot(pool, printingId, 11, TODAY);

    expect(await ranges()).toEqual([
      { price: "10.00", from: "2026-12-01", to: "2026-12-08" },
      { price: "11.00", from: TODAY, to: TODAY },
    ]);
  });

  it("writes nothing when there's no price", async () => {
    await givenRanges({ price: "10.00", from: "2026-12-01", to: "2026-12-08" });

    await writeSnapshot(pool, printingId, null, TODAY);

    expect(await ranges()).toEqual([{ price: "10.00", from: "2026-12-01", to: "2026-12-08" }]);
  });

  it("compares prices after rounding to cents, like the column stores them", async () => {
    await givenRanges({ price: "10.00", from: "2026-12-01", to: "2026-12-08" });

    await writeSnapshot(pool, printingId, 10.004, TODAY);

    expect(await ranges()).toEqual([{ price: "10.00", from: "2026-12-01", to: TODAY }]);
  });

  it("refuses to touch a range that ends after today", async () => {
    await givenRanges({ price: "10.00", from: "2026-12-01", to: "2026-12-12" });

    await expect(writeSnapshot(pool, printingId, 10, TODAY)).rejects.toThrow(
      /ends after 2026-12-09/,
    );
    expect(await ranges()).toEqual([{ price: "10.00", from: "2026-12-01", to: "2026-12-12" }]);
  });
});
