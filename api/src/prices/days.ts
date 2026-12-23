import type { Db } from "../catalog/db";
import { pool } from "../db/pool";

/**
 * Part 2 of the daily job: turn tonight's prices into the day's rows.
 * runDailyPrices calls writeDays only when every due card is done or given up AND
 * given up ≤ MAX_GIVEN_UP_PCT. Otherwise nothing is written and the backup run tries again.
 *
 * "P" everywhere below = the latest row recorded BEFORE today (not the calendar day before),
 * so skipped days never break the growth line and a re-run never compares today with itself.
 * Rows are upserted (primary key + day), so a re-run on the same day recomputes them.
 */

/** v1 has one benchmark (seeded by its migration). Vintage later = one more id here. */
const BENCHMARK_ID = "modern";

/**
 * Write today's portfolio_days for every user, then today's benchmark_days, in ONE transaction:
 * either all of the day is saved or none of it. The benchmark row goes in last, so "a
 * benchmark_days row exists for today" means the whole night finished.
 * Always releases the connection back to the pool, success or failure (like saveCard).
 *
 * @param today the run's UTC date ("2026-12-08"), the same one the prices were saved under
 * @returns how many portfolio rows were written, and whether the benchmark row was
 * @throws on any database error (after rolling back): the day stays unwritten
 */
export async function writeDays(
  today: string,
): Promise<{ portfolios: number; benchmark: boolean }> {
  const client = await pool.connect();

  try {
    await client.query("begin");
    const portfolios = await writePortfolioDays(client, today);
    const benchmark = await writeBenchmarkDay(client, BENCHMARK_ID, today);
    await client.query("commit");
    return { portfolios, benchmark };
  } catch (e) {
    await client.query("rollback");
    throw new Error(`Failed to write the days for ${today}`, { cause: e });
  } finally {
    client.release();
  }
}

/**
 * Today's row for every user who owns copies, or had a flow since their P.
 *
 * - A lot is in today's row when added_at < today 00:00 UTC and its printing has a price.
 *   A sale counts once it is recorded (created_at < today 00:00 UTC). sold_on is only for display.
 * - value    = Σ copies owned × last known price (latest snapshot starting on or before today)
 * - net_flow = market value, at TODAY's price, of copies added − copies sold since P's 00:00
 *              (a lot whose printing had no price before counts as added on its first priced day)
 * - growth   = P.growth × (1 + (value − net_flow) ÷ P.value − 1); return 0 when P.value is 0;
 *              100 on a user's first row
 * - yesterday's cards worth $0 today (value − net_flow = 0) → keep P.growth: bad price data
 *   shouldn't zero the line (growth > 0 would reject the row and roll back everyone's day)
 * All maths in SQL (numeric keeps precision; TypeScript never touches prices or dates).
 *
 * How the SQL gets there, one CTE at a time:
 *   - prev: each user's P (distinct on + order by day desc = the newest row before today), with
 *     P's 00:00 UTC as a timestamp. `date::timestamp at time zone 'utc'` = that day's 00:00 UTC.
 *   - lot_rows: one row per lot that is in today's row, with its copies today, its copies in P's
 *     row, and today's price. A lot was in P's row when it was added before P's 00:00 AND its
 *     printing already had a price on P (first_priced_on <= P.day): the same rule P was written
 *     with. Not in P's row (or the user has no P) = 0 copies then.
 *   - totals: per user, value = Σ copies today × price, and net_flow = Σ (copies today − copies
 *     in P) × price, which is exactly "added − sold since P" at today's price. `having` keeps
 *     users who own copies or had a change, so a sold-out user gets one last value-0 row.
 *   - growth: (value − net_flow) is P's holdings at today's price, so
 *     growth = P.growth × (value − net_flow) ÷ P.value is the formula above, in one step.
 *
 * @returns how many rows were written
 */
export async function writePortfolioDays(db: Db, today: string): Promise<number> {
  const sql = `
    with prev as (
      select distinct on (user_id)
             user_id, day, value, growth,
             day::timestamp at time zone 'utc' as starts_at
        from portfolio_days
       where day < $1::date
       order by user_id, day desc
    ),
    lot_rows as (
      select l.user_id,
             l.quantity - coalesce((
               select sum(s.quantity)
                 from sales s
                where s.lot_id = l.id
                  and s.created_at < $1::date::timestamp at time zone 'utc'
             ), 0) as copies_today,
             case
               when p.user_id is not null
                and l.added_at < p.starts_at
                and first_priced.on_day <= p.day
               then l.quantity - coalesce((
                 select sum(s.quantity)
                   from sales s
                  where s.lot_id = l.id
                    and s.created_at < p.starts_at
               ), 0)
               else 0
             end as copies_prev,
             price.market_price
        from lots l
        left join prev p on p.user_id = l.user_id
        join lateral (
          select ps.market_price
            from price_snapshots ps
           where ps.printing_id = l.printing_id
             and ps.valid_from <= $1::date
           order by ps.valid_from desc
           limit 1
        ) price on true
        cross join lateral (
          select min(ps.valid_from) as on_day
            from price_snapshots ps
           where ps.printing_id = l.printing_id
        ) first_priced
       where l.added_at < $1::date::timestamp at time zone 'utc'
    ),
    totals as (
      select user_id,
             sum(copies_today * market_price) as value,
             sum((copies_today - copies_prev) * market_price) as net_flow
        from lot_rows
       group by user_id
      having bool_or(copies_today > 0 or copies_today <> copies_prev)
    )
    insert into portfolio_days (user_id, day, value, net_flow, growth)
    select t.user_id,
           $1::date,
           t.value,
           t.net_flow,
           case
             when p.user_id is null then 100
             when p.value = 0 then p.growth
             when t.value - t.net_flow = 0 then p.growth
             else p.growth * (t.value - t.net_flow) / p.value
           end
      from totals t
      left join prev p on p.user_id = t.user_id
    on conflict (user_id, day) do update set
      value = excluded.value,
      net_flow = excluded.net_flow,
      growth = excluded.growth
  `;

  const result = await db.query(sql, [today]);
  return result.rowCount ?? 0;
}

/**
 * Today's row for one benchmark (v1: 'modern').
 *
 * - Members = this month's benchmark_members with a snapshot covering today exactly AND one
 *   covering P. No last-known fallback: a member missing either day is left out of BOTH.
 *   (On re-rank day, new members without a price on P join from the next day.)
 *   A member priced $0.00 on either day is left out too: that's bad data (a $0 today would
 *   count as −100%, a $0 on P would divide by zero).
 * - Equal-weighted (decided 2026-12-23): growth = P.growth × the AVERAGE of each member's own
 *   change (today ÷ on P), so every member counts the same whatever its price (like the
 *   S&P 500 Equal Weight Index). = an imagined collector with the same money in every member,
 *   re-spread evenly each day. 100 on the benchmark's first row (members only need a price today).
 * - total_value = Σ those members' prices today (for display; growth doesn't use it)
 *
 * How the SQL gets there:
 *   - prev: the benchmark's P (newest row before today), or no row at all.
 *   - members: inner join = must have a snapshot covering today. The P snapshot is a LEFT join,
 *     then required by the `where` only when there is a P (first row: today's price is enough).
 *     Both prices must be > 0.
 *   - totals: avg(price_today / price_prev) = the day's change (1.05 = +5%).
 *   - insert: written only when at least one member qualifies.
 *
 * @returns true if written; false if no member qualifies (e.g. no members this month yet)
 */
export async function writeBenchmarkDay(
  db: Db,
  benchmarkId: string,
  today: string,
): Promise<boolean> {
  const sql = `
    with prev as (
      select day, growth
        from benchmark_days
       where benchmark_id = $1
         and day < $2::date
       order by day desc
       limit 1
    ),
    members as (
      select now_ps.market_price as price_today,
             prev_ps.market_price as price_prev
        from benchmark_members bm
        join price_snapshots now_ps
          on now_ps.printing_id = bm.printing_id
         and $2::date between now_ps.valid_from and now_ps.valid_to
        left join prev p on true
        left join price_snapshots prev_ps
          on prev_ps.printing_id = bm.printing_id
         and p.day between prev_ps.valid_from and prev_ps.valid_to
       where bm.benchmark_id = $1
         and bm.month = date_trunc('month', $2::date)::date
         and now_ps.market_price > 0
         and (p.day is null or prev_ps.market_price > 0)
    ),
    totals as (
      select count(*) as members,
             sum(price_today) as total_today,
             avg(price_today / price_prev) as avg_change
        from members
    )
    insert into benchmark_days (benchmark_id, day, total_value, growth)
    select $1,
           $2::date,
           t.total_today,
           case
             when p.day is null then 100
             else p.growth * t.avg_change
           end
      from totals t
      left join prev p on true
     where t.members > 0
    on conflict (benchmark_id, day) do update set
      total_value = excluded.total_value,
      growth = excluded.growth
  `;

  const result = await db.query(sql, [benchmarkId, today]);
  return (result.rowCount ?? 0) > 0;
}
