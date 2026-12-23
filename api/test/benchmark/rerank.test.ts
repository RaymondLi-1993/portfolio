import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { pool } from "../../src/db/pool";
import { rankMembers } from "../../src/benchmark/rerank";
import { insertCard, resetDatabase } from "../helpers/db";

/**
 * rankMembers picks a benchmark's members for a month from the prices we already have.
 * The 'modern' benchmark row comes from its migration (basket 500); these tests shrink the
 * basket to 3 so a handful of printings is enough, and put 500 back afterwards (resetDatabase
 * keeps the benchmarks table, so a change would leak into the next test file).
 */

const DECEMBER = "2026-12-01";

/** One member as the tests write it. */
interface Member {
  printingId: number;
  rank: number;
}

/** A current price for one printing (null = TCGdex has none). */
async function price(printingId: number, marketPrice: number | null) {
  await pool.query(`insert into prices (printing_id, market_price) values ($1, $2)`, [
    printingId,
    marketPrice,
  ]);
}

/** A printing in a Vintage series (insertCard's series is Modern). Returns its id. */
async function insertVintageCard(cardId: string): Promise<number> {
  await pool.query(`
    insert into series (id, name, era) values ('old', 'Old series', 'vintage')
    on conflict (id) do nothing
  `);
  await pool.query(`
    insert into sets (id, series_id, name) values ('old-set', 'old', 'Old set')
    on conflict (id) do nothing
  `);
  await pool.query(
    `insert into cards (id, set_id, number, name) values ($1, 'old-set', $1, 'Old card')`,
    [cardId],
  );
  const { rows } = await pool.query<{ id: string }>(
    `insert into card_printings (card_id, printing) values ($1, 'holofoil') returning id`,
    [cardId],
  );
  return Number(rows[0]!.id);
}

/** The month's members, by rank. */
async function members(month: string): Promise<Member[]> {
  const { rows } = await pool.query<{ printingId: string; rank: number }>(
    `
    select printing_id as "printingId", rank
      from benchmark_members
     where benchmark_id = 'modern'
       and month = $1::date
     order by rank
  `,
    [month],
  );
  return rows.map((row) => ({ printingId: Number(row.printingId), rank: row.rank }));
}

beforeEach(async () => {
  await resetDatabase();
  await pool.query(`update benchmarks set basket_size = 3 where id = 'modern'`);
});

afterEach(async () => {
  await pool.query(`update benchmarks set basket_size = 500 where id = 'modern'`);
});

describe("rankMembers", () => {
  it("writes the most valuable printings of the era, rank 1 = highest price", async () => {
    const a = await insertCard("a");
    const b = await insertCard("b");
    const c = await insertCard("c");
    const d = await insertCard("d");
    await price(a, 20);
    await price(b, 300);
    await price(c, 5);
    await price(d, 45);

    expect(await rankMembers(pool, "modern", DECEMBER)).toBe(3);

    expect(await members(DECEMBER)).toEqual([
      { printingId: b, rank: 1 },
      { printingId: d, rank: 2 },
      { printingId: a, rank: 3 },
    ]);
  });

  it("reads the basket size from the benchmarks row", async () => {
    await pool.query(`update benchmarks set basket_size = 2 where id = 'modern'`);
    for (const id of ["a", "b", "c"]) await price(await insertCard(id), 10);

    expect(await rankMembers(pool, "modern", DECEMBER)).toBe(2);
  });

  it("leaves out printings of another era", async () => {
    const vintage = await insertVintageCard("old-1");
    await price(vintage, 9999);
    for (const id of ["a", "b", "c"]) await price(await insertCard(id), 10);

    await rankMembers(pool, "modern", DECEMBER);

    expect((await members(DECEMBER)).map((m) => m.printingId)).not.toContain(vintage);
  });

  it("leaves out printings with no price or a $0.00 price", async () => {
    const none = await insertCard("none");
    const zero = await insertCard("zero");
    await price(none, null);
    await price(zero, 0);
    for (const id of ["a", "b", "c"]) await price(await insertCard(id), 10);

    await rankMembers(pool, "modern", DECEMBER);

    const chosen = (await members(DECEMBER)).map((m) => m.printingId);
    expect(chosen).not.toContain(none);
    expect(chosen).not.toContain(zero);
  });

  it("orders equal prices by printing id, so the same data gives the same ranks", async () => {
    const a = await insertCard("a");
    const b = await insertCard("b");
    const c = await insertCard("c");
    for (const id of [c, a, b]) await price(id, 10);

    await rankMembers(pool, "modern", DECEMBER);

    expect(await members(DECEMBER)).toEqual([
      { printingId: a, rank: 1 },
      { printingId: b, rank: 2 },
      { printingId: c, rank: 3 },
    ]);
  });

  it("refuses a month that already has members, and keeps them", async () => {
    for (const id of ["a", "b", "c"]) await price(await insertCard(id), 10);
    await rankMembers(pool, "modern", DECEMBER);
    const before = await members(DECEMBER);

    await expect(rankMembers(pool, "modern", DECEMBER)).rejects.toThrow(
      /already has 3 members for 2026-12-01/,
    );
    expect(await members(DECEMBER)).toEqual(before);
  });

  it("allows a new month when an earlier month has members", async () => {
    for (const id of ["a", "b", "c"]) await price(await insertCard(id), 10);
    await rankMembers(pool, "modern", "2026-11-01");

    expect(await rankMembers(pool, "modern", DECEMBER)).toBe(3);
  });

  it("refuses when fewer priced printings than the basket size exist, and writes nothing", async () => {
    for (const id of ["a", "b"]) await price(await insertCard(id), 10);

    await expect(rankMembers(pool, "modern", DECEMBER)).rejects.toThrow(
      /Only 2 priced modern printings, fewer than the basket size \(3\)/,
    );
    expect(await members(DECEMBER)).toEqual([]);
  });

  it("refuses a benchmark that doesn't exist", async () => {
    await expect(rankMembers(pool, "nope", DECEMBER)).rejects.toThrow(/No benchmark "nope"/);
  });
});
