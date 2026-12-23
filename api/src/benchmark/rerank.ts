import type { Db } from "../catalog/db";

/**
 * Choose a benchmark's members for one month: the most valuable printings of its era,
 * ranked by the current price we already have in `prices` (no fetching here).
 *
 * - Era and basket size come from the benchmark's row in `benchmarks` (data, not code):
 *   'modern' = era 'modern', 500 printings.
 * - Only printings with a price above $0 count (null = no price; $0 = bad data). Highest price
 *   = rank 1; equal prices are ordered by printing id, so the same data always gives the
 *   same ranks.
 * - Refuses (throws) when the month already has members: a month's basket is never
 *   silently replaced, because past growth was calculated with it.
 * - Refuses (throws) when fewer priced printings than the basket size exist: most likely
 *   the catalog sync isn't finished, and a smaller basket would be the wrong benchmark.
 * Run it inside a transaction (scripts/rerank.ts does), so the checks and the insert see the
 * same data.
 *
 * How the SQL gets there:
 *   - findBenchmark: the settings row, or a clear error for an unknown id.
 *   - countMembers / countCandidates: the two refusals, checked BEFORE anything is written.
 *     A candidate = a printing whose card's set belongs to a series of the benchmark's era
 *     (prices → card_printings → cards → sets → series: only the series knows its era).
 *   - insertMembers: row_number() numbers the candidates in price order (1 = most valuable);
 *     the same `order by` + `limit` keeps the first basket_size, so they get ranks 1…N.
 *
 * @param month the 1st of the month ("2026-12-01")
 * @returns how many members were written (= the basket size)
 */
export async function rankMembers(
  db: Db,
  benchmarkId: string,
  month: string,
): Promise<number> {
  const benchmark = await findBenchmark(db, benchmarkId);

  const existing = await countMembers(db, benchmarkId, month);
  if (existing > 0) {
    throw new Error(
      `${benchmarkId} already has ${existing} members for ${month}; a month's basket is never replaced`,
    );
  }

  const candidates = await countCandidates(db, benchmark.era);
  if (candidates < benchmark.basketSize) {
    throw new Error(
      `Only ${candidates} priced ${benchmark.era} printings, fewer than the basket size ` +
        `(${benchmark.basketSize}); the catalog sync may not be finished`,
    );
  }

  return insertMembers(db, benchmarkId, month);
}

/** A benchmark's settings row. */
interface Benchmark {
  era: string;
  basketSize: number;
}

/** The benchmark's row from `benchmarks`; throws for an id that doesn't exist. */
async function findBenchmark(db: Db, benchmarkId: string): Promise<Benchmark> {
  const sql = `
    select era,
           basket_size as "basketSize"
      from benchmarks
     where id = $1
  `;

  const { rows } = await db.query<Benchmark>(sql, [benchmarkId]);
  const benchmark = rows[0];
  if (!benchmark) throw new Error(`No benchmark "${benchmarkId}" in benchmarks`);
  return benchmark;
}

/** How many members the benchmark already has for the month. count(*) comes back as text. */
async function countMembers(db: Db, benchmarkId: string, month: string): Promise<number> {
  const sql = `
    select count(*) as count
      from benchmark_members
     where benchmark_id = $1
       and month = $2::date
  `;

  const { rows } = await db.query<{ count: string }>(sql, [benchmarkId, month]);
  return Number(rows[0]?.count ?? 0);
}

/** How many printings of the era have a price above $0 (the ranking's candidates). */
async function countCandidates(db: Db, era: string): Promise<number> {
  const sql = `
    select count(*) as count
      from prices p
      join card_printings cp on cp.id = p.printing_id
      join cards c on c.id = cp.card_id
      join sets s on s.id = c.set_id
      join series se on se.id = s.series_id
     where se.era = $1
       and p.market_price > 0
  `;

  const { rows } = await db.query<{ count: string }>(sql, [era]);
  return Number(rows[0]?.count ?? 0);
}

/**
 * Write the month's members: the basket_size most valuable candidates, ranks 1…N.
 * Era and basket size are read from the benchmark's row inside the query (rule: data, not code).
 */
async function insertMembers(db: Db, benchmarkId: string, month: string): Promise<number> {
  const sql = `
    insert into benchmark_members (benchmark_id, month, printing_id, rank)
    select b.id,
           $2::date,
           p.printing_id,
           row_number() over (order by p.market_price desc, p.printing_id)
      from benchmarks b
      join series se on se.era = b.era
      join sets s on s.series_id = se.id
      join cards c on c.set_id = s.id
      join card_printings cp on cp.card_id = c.id
      join prices p on p.printing_id = cp.id
     where b.id = $1
       and p.market_price > 0
     order by p.market_price desc, p.printing_id
     limit (select basket_size from benchmarks where id = $1)
  `;

  const result = await db.query(sql, [benchmarkId, month]);
  return result.rowCount ?? 0;
}
