import { beforeEach, describe, expect, it } from "vitest";
import { pool } from "../../src/db/pool";
import { writeBenchmarkDay, writeDays, writePortfolioDays } from "../../src/prices/days";
import { insertCard, insertUser, resetDatabase } from "../helpers/db";

/**
 * The day's rows: portfolio_days per user and benchmark_days for 'modern'.
 * Each test sets up lots, sales and price snapshots, writes one or more days, and checks the
 * rows. Expected numbers are worked out by hand in each test's comment.
 * Times are UTC ("…Z"): a lot or sale counts in a day's row when it was recorded before that
 * day's 00:00 UTC.
 */

const A = "00000000-0000-0000-0000-00000000000a";
const B = "00000000-0000-0000-0000-00000000000b";

/** One portfolio row as the tests write it: numbers as Postgres returns them ("20.00"). */
interface PortfolioDay {
  day: string;
  value: string;
  netFlow: string;
  growth: string;
}

/** One benchmark row as the tests write it. */
interface BenchmarkDay {
  day: string;
  totalValue: string;
  growth: string;
}

/** A price range for one printing (one day when `to` is left out). */
async function snapshot(printingId: number, price: number, from: string, to = from) {
  await pool.query(
    `
    insert into price_snapshots (printing_id, market_price, valid_from, valid_to)
    values ($1, $2, $3, $4)
  `,
    [printingId, price, from, to],
  );
}

/** One purchase, with no price paid (performance doesn't use it). Returns the lot's id. */
async function addLot(
  userId: string,
  printingId: number,
  quantity: number,
  addedAt: string,
): Promise<string> {
  const { rows } = await pool.query<{ id: string }>(
    `
    insert into lots (user_id, printing_id, quantity, cost_source, added_at)
    values ($1, $2, $3, 'pending', $4)
    returning id
  `,
    [userId, printingId, quantity, addedAt],
  );
  return rows[0]!.id;
}

/** A sale recorded at `recordedAt` (sold_on = the same date; the job ignores it). */
async function sell(lotId: string, quantity: number, recordedAt: string) {
  await pool.query(
    `
    insert into sales (lot_id, quantity, price_per_copy, sold_on, created_at)
    values ($1, $2, 1, $3::date, $3)
  `,
    [lotId, quantity, recordedAt],
  );
}

/** One benchmark member for a month (the 1st of the month). */
async function member(printingId: number, month: string, rank: number) {
  await pool.query(
    `
    insert into benchmark_members (benchmark_id, month, printing_id, rank)
    values ('modern', $1, $2, $3)
  `,
    [month, printingId, rank],
  );
}

/** A user's portfolio rows, oldest first. */
async function portfolioDays(userId: string): Promise<PortfolioDay[]> {
  const { rows } = await pool.query<PortfolioDay>(
    `
    select day::text as day,
           value::text as value,
           net_flow::text as "netFlow",
           growth::text as growth
      from portfolio_days
     where user_id = $1
     order by day
  `,
    [userId],
  );
  return rows;
}

/** The modern benchmark's rows, oldest first. */
async function benchmarkDays(): Promise<BenchmarkDay[]> {
  const { rows } = await pool.query<BenchmarkDay>(`
    select day::text as day,
           total_value::text as "totalValue",
           growth::text as growth
      from benchmark_days
     where benchmark_id = 'modern'
     order by day
  `);
  return rows;
}

let X: number;
let Y: number;

beforeEach(async () => {
  await resetDatabase();
  await insertUser(A);
  await insertUser(B);
  X = await insertCard("x");
  Y = await insertCard("y");
});

describe("writePortfolioDays", () => {
  it("starts a user at growth 100, with the cards they own as the day's flow", async () => {
    await addLot(A, X, 2, "2026-11-30T12:00Z");
    await snapshot(X, 10, "2026-12-01");

    expect(await writePortfolioDays(pool, "2026-12-01")).toBe(1);

    expect(await portfolioDays(A)).toEqual([
      { day: "2026-12-01", value: "20.00", netFlow: "20.00", growth: "100.00000000" },
    ]);
  });

  it("doesn't count adding cards as a gain", async () => {
    await addLot(A, X, 2, "2026-11-30T12:00Z");
    await snapshot(X, 10, "2026-12-01");
    await writePortfolioDays(pool, "2026-12-01");

    // X 10 → 12; Y added (worth 5). value 2×12 + 5 = 29, flow 5, growth 100 × (29 − 5) ÷ 20 = 120.
    await addLot(A, Y, 1, "2026-12-01T10:00Z");
    await snapshot(X, 12, "2026-12-02");
    await snapshot(Y, 5, "2026-12-02");
    await writePortfolioDays(pool, "2026-12-02");

    expect((await portfolioDays(A))[1]).toEqual({
      day: "2026-12-02", value: "29.00", netFlow: "5.00", growth: "120.00000000",
    });
  });

  it("leaves out a lot added after today's 00:00 UTC until the next day", async () => {
    await addLot(A, X, 1, "2026-12-02T00:30Z");
    await snapshot(X, 10, "2026-12-01", "2026-12-03");

    expect(await writePortfolioDays(pool, "2026-12-02")).toBe(0);
    await writePortfolioDays(pool, "2026-12-03");

    expect(await portfolioDays(A)).toEqual([
      { day: "2026-12-03", value: "10.00", netFlow: "10.00", growth: "100.00000000" },
    ]);
  });

  it("compares with the last recorded day, and doesn't count a sale as a loss", async () => {
    const lot = await addLot(A, X, 2, "2026-11-30T12:00Z");
    await snapshot(X, 10, "2026-12-01");
    await writePortfolioDays(pool, "2026-12-01");

    // 12-02 and 12-03 never written. 1 sold on 12-02; X is 15 on 12-04.
    // value 15, flow −15, growth 100 × (15 + 15) ÷ 20 = 150 (both copies went 10 → 15).
    await sell(lot, 1, "2026-12-02T09:00Z");
    await snapshot(X, 15, "2026-12-04");
    await writePortfolioDays(pool, "2026-12-04");

    expect((await portfolioDays(A))[1]).toEqual({
      day: "2026-12-04", value: "15.00", netFlow: "-15.00", growth: "150.00000000",
    });
  });

  it("values a card with no price today at its last known price", async () => {
    await addLot(A, X, 1, "2026-11-30T12:00Z");
    await snapshot(X, 10, "2026-12-01");
    await writePortfolioDays(pool, "2026-12-01");

    // No snapshot covers 12-02 (given up): still 10.
    await writePortfolioDays(pool, "2026-12-02");

    expect((await portfolioDays(A))[1]).toEqual({
      day: "2026-12-02", value: "10.00", netFlow: "0.00", growth: "100.00000000",
    });
  });

  it("adds a lot on its card's first priced day, as a flow", async () => {
    await addLot(A, X, 1, "2026-11-30T12:00Z");
    await addLot(A, Y, 1, "2026-11-30T12:00Z"); // Y has no price yet
    await snapshot(X, 10, "2026-12-01");
    await writePortfolioDays(pool, "2026-12-01");

    // X 10 → 11; Y gets its first price (5). value 16, flow 5, growth 100 × 11 ÷ 10 = 110.
    await snapshot(X, 11, "2026-12-02");
    await snapshot(Y, 5, "2026-12-02");
    await writePortfolioDays(pool, "2026-12-02");

    expect(await portfolioDays(A)).toEqual([
      { day: "2026-12-01", value: "10.00", netFlow: "10.00", growth: "100.00000000" },
      { day: "2026-12-02", value: "16.00", netFlow: "5.00", growth: "110.00000000" },
    ]);
  });

  it("gives a sold-out user one value-0 row, then none", async () => {
    const lot = await addLot(A, X, 1, "2026-11-30T12:00Z");
    await snapshot(X, 10, "2026-12-01", "2026-12-03");
    await writePortfolioDays(pool, "2026-12-01");

    await sell(lot, 1, "2026-12-01T09:00Z");
    await writePortfolioDays(pool, "2026-12-02");
    expect(await writePortfolioDays(pool, "2026-12-03")).toBe(0);

    expect(await portfolioDays(A)).toEqual([
      { day: "2026-12-01", value: "10.00", netFlow: "10.00", growth: "100.00000000" },
      { day: "2026-12-02", value: "0.00", netFlow: "-10.00", growth: "100.00000000" },
    ]);
  });

  it("keeps growth flat after a value-0 day", async () => {
    const lot = await addLot(A, X, 1, "2026-11-30T12:00Z");
    await snapshot(X, 10, "2026-12-01");
    await writePortfolioDays(pool, "2026-12-01");

    // Sold before X went 10 → 12: the sold copy still counts as +20% that day.
    await sell(lot, 1, "2026-12-01T09:00Z");
    await snapshot(X, 12, "2026-12-02");
    await writePortfolioDays(pool, "2026-12-02");

    // A new card after a value-0 day: return 0, growth stays 120.
    await addLot(A, Y, 1, "2026-12-02T10:00Z");
    await snapshot(Y, 5, "2026-12-03");
    await writePortfolioDays(pool, "2026-12-03");

    expect((await portfolioDays(A)).slice(1)).toEqual([
      { day: "2026-12-02", value: "0.00", netFlow: "-12.00", growth: "120.00000000" },
      { day: "2026-12-03", value: "5.00", netFlow: "5.00", growth: "120.00000000" },
    ]);
  });

  it("keeps each user's growth separate", async () => {
    await addLot(A, X, 1, "2026-11-30T12:00Z");
    await addLot(B, Y, 1, "2026-11-30T12:00Z");
    await snapshot(X, 10, "2026-12-01");
    await snapshot(X, 12, "2026-12-02");
    await snapshot(Y, 5, "2026-12-01", "2026-12-02");

    await writePortfolioDays(pool, "2026-12-01");
    await writePortfolioDays(pool, "2026-12-02");

    expect((await portfolioDays(A))[1]?.growth).toBe("120.00000000");
    expect((await portfolioDays(B))[1]?.growth).toBe("100.00000000");
  });

  it("recomputes the same row when the day is run again", async () => {
    await addLot(A, X, 2, "2026-11-30T12:00Z");
    await snapshot(X, 10, "2026-12-01");

    await writePortfolioDays(pool, "2026-12-01");
    expect(await writePortfolioDays(pool, "2026-12-01")).toBe(1);

    expect(await portfolioDays(A)).toEqual([
      { day: "2026-12-01", value: "20.00", netFlow: "20.00", growth: "100.00000000" },
    ]);
  });

  it("keeps growth when a user's cards are all $0.00 today, without blocking others", async () => {
    await addLot(A, X, 1, "2026-11-30T12:00Z");
    await addLot(B, Y, 1, "2026-11-30T12:00Z");
    await snapshot(X, 10, "2026-12-01");
    await snapshot(X, 0, "2026-12-02"); // bad data: A's only card at $0.00
    await snapshot(Y, 5, "2026-12-01");
    await snapshot(Y, 6, "2026-12-02");
    await writePortfolioDays(pool, "2026-12-01");

    expect(await writePortfolioDays(pool, "2026-12-02")).toBe(2);

    expect((await portfolioDays(A))[1]).toEqual({
      day: "2026-12-02", value: "0.00", netFlow: "0.00", growth: "100.00000000",
    });
    expect((await portfolioDays(B))[1]?.growth).toBe("120.00000000");
  });
});

describe("writeBenchmarkDay", () => {
  let M1: number;
  let M2: number;

  beforeEach(async () => {
    M1 = await insertCard("m1");
    M2 = await insertCard("m2");
    await member(M1, "2026-12-01", 1);
    await member(M2, "2026-12-01", 2);
  });

  it("starts at growth 100 with the members priced today", async () => {
    await snapshot(M1, 100, "2026-12-01");
    await snapshot(M2, 50, "2026-12-01");

    expect(await writeBenchmarkDay(pool, "modern", "2026-12-01")).toBe(true);

    expect(await benchmarkDays()).toEqual([
      { day: "2026-12-01", totalValue: "150.00", growth: "100.00000000" },
    ]);
  });

  it("moves by the same members' prices", async () => {
    await snapshot(M1, 100, "2026-12-01");
    await snapshot(M1, 110, "2026-12-02");
    await snapshot(M2, 50, "2026-12-01", "2026-12-02");

    await writeBenchmarkDay(pool, "modern", "2026-12-01");
    await writeBenchmarkDay(pool, "modern", "2026-12-02");

    // Equal-weighted: M1 +10%, M2 0% → average +5%
    expect((await benchmarkDays())[1]).toEqual({
      day: "2026-12-02", totalValue: "160.00", growth: "105.00000000",
    });
  });

  it("counts every member the same, whatever its price", async () => {
    await snapshot(M1, 1000, "2026-12-01");
    await snapshot(M1, 1100, "2026-12-02");
    await snapshot(M2, 10, "2026-12-01");
    await snapshot(M2, 9, "2026-12-02");

    await writeBenchmarkDay(pool, "modern", "2026-12-01");
    await writeBenchmarkDay(pool, "modern", "2026-12-02");

    // +10% and −10% → 0%. (Price-weighted, the $1,000 card would win: 1010 → 1109 = +9.8%.)
    expect((await benchmarkDays())[1]?.growth).toBe("100.00000000");
  });

  it("leaves out a member priced $0.00 on either day", async () => {
    await snapshot(M1, 100, "2026-12-01");
    await snapshot(M1, 110, "2026-12-02");
    await snapshot(M2, 50, "2026-12-01");
    await snapshot(M2, 0, "2026-12-02"); // bad data

    await writeBenchmarkDay(pool, "modern", "2026-12-01");
    await writeBenchmarkDay(pool, "modern", "2026-12-02");

    // Only M1: +10%
    expect((await benchmarkDays())[1]).toEqual({
      day: "2026-12-02", totalValue: "110.00", growth: "110.00000000",
    });
  });

  it("leaves a member with no price today out of both days", async () => {
    await snapshot(M1, 100, "2026-12-01");
    await snapshot(M1, 120, "2026-12-02");
    await snapshot(M2, 50, "2026-12-01"); // given up on 12-02

    await writeBenchmarkDay(pool, "modern", "2026-12-01");
    await writeBenchmarkDay(pool, "modern", "2026-12-02");

    // Only M1: 120 ÷ 100 = +20%
    expect((await benchmarkDays())[1]).toEqual({
      day: "2026-12-02", totalValue: "120.00", growth: "120.00000000",
    });
  });

  it("leaves a member with no price on the previous day out until the next day", async () => {
    await snapshot(M1, 100, "2026-12-01");
    await snapshot(M1, 110, "2026-12-02");
    await snapshot(M2, 50, "2026-12-02"); // new: no price on 12-01

    await writeBenchmarkDay(pool, "modern", "2026-12-01");
    await writeBenchmarkDay(pool, "modern", "2026-12-02");

    expect(await benchmarkDays()).toEqual([
      { day: "2026-12-01", totalValue: "100.00", growth: "100.00000000" },
      { day: "2026-12-02", totalValue: "110.00", growth: "110.00000000" },
    ]);
  });

  it("only counts this month's members", async () => {
    const old = await insertCard("old");
    await member(old, "2026-11-01", 1);
    await snapshot(old, 999, "2026-12-01");
    await snapshot(M1, 100, "2026-12-01");
    await snapshot(M2, 50, "2026-12-01");

    await writeBenchmarkDay(pool, "modern", "2026-12-01");

    expect((await benchmarkDays())[0]?.totalValue).toBe("150.00");
  });

  it("writes nothing when no member has a price today", async () => {
    expect(await writeBenchmarkDay(pool, "modern", "2026-12-01")).toBe(false);
    expect(await benchmarkDays()).toEqual([]);
  });
});

describe("writeDays", () => {
  it("writes the users' days and the benchmark's day together", async () => {
    const M1 = await insertCard("m1");
    await member(M1, "2026-12-01", 1);
    await addLot(A, X, 1, "2026-11-30T12:00Z");
    await snapshot(X, 10, "2026-12-01");
    await snapshot(M1, 100, "2026-12-01");

    expect(await writeDays("2026-12-01")).toEqual({ portfolios: 1, benchmark: true });
    expect(await portfolioDays(A)).toHaveLength(1);
    expect(await benchmarkDays()).toHaveLength(1);
  });
});
