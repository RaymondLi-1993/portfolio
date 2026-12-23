import type { Db } from "../catalog/db";
import type { NightSummary } from "./job";

/**
 * The daily price job's SQL: one small function per job. job.ts decides WHAT to write and WHEN;
 * this file knows HOW (the SQL). No fetching here, no TCGdex.
 * Reused from catalog/db.ts instead of rewritten: insertPrintings (printing ids, creates new
 * printings TCGdex added) and upsertPrices (the `prices` table).
 */

/**
 * SQL pieces shared by listDueCards and countNight, so the job and its summary can never
 * disagree about which cards count or what "done" and "given up" mean. Fixed strings we wrote
 * (nothing from outside is pasted in). They expect $1 = today ("2026-12-08"), $2 = maxAttempts,
 * and price_fetches joined as `pf`.
 *
 * TRACKED_CARDS: the cards we care about tonight, each once = A ∪ B.
 *   - A: owned cards, a lot with copies left (bought − sold > 0; a lot with no sales rows has
 *     sold 0, hence coalesce). B: this month's benchmark members (old months are kept in
 *     benchmark_members, so only the month containing `today` counts).
 *   - lots and benchmark_members point at PRINTINGS; the job works per CARD, so both hop
 *     through card_printings to get card_id. `union` (not `union all`) removes duplicates.
 *
 * DONE_TODAY / GIVEN_UP_TODAY: true or false for one card (false when it has no price_fetches row).
 *   - `is not distinct from` is an = that treats null as a normal value (plain = with a null
 *     gives null, and `where null` drops the row).
 *   - Timestamps are turned into UTC dates, so "today" means the same thing everywhere.
 */
const TRACKED_CARDS = `
  select cp.card_id
    from lots l
    join card_printings cp on cp.id = l.printing_id
   where l.quantity > (
           select coalesce(sum(s.quantity), 0)
             from sales s
            where s.lot_id = l.id
         )

  union

  select cp.card_id
    from benchmark_members bm
    join card_printings cp on cp.id = bm.printing_id
   where bm.month = date_trunc('month', $1::date)::date
`;

const DONE_TODAY = `
  (
    (pf.last_fetched_at at time zone 'utc')::date is not distinct from $1::date
  )
`;

const GIVEN_UP_TODAY = `
  (
    (pf.last_attempted_at at time zone 'utc')::date is not distinct from $1::date
    and pf.attempts >= $2
  )
`;

/** A card on tonight's list. */
export interface DueCard {
  cardId: string;
  etag: string | null; // from the last successful fetch, for a conditional request
}

/**
 * Tonight's list: cards owned (copies left > 0 for some user) ∪ this month's benchmark members,
 * each once, minus cards already done today or given up today (attempts >= maxAttempts).
 * LEFT join price_fetches: a card that has never been fetched has no row, and is due.
 * The shared pieces (TRACKED_CARDS, DONE_TODAY, GIVEN_UP_TODAY) are explained above.
 *
 * @param today the run's UTC date ("2026-12-08")
 */
export async function listDueCards(
  db: Db,
  maxAttempts: number,
  today: string,
): Promise<DueCard[]> {
  const sql = `
    with tracked as (${TRACKED_CARDS})
    select t.card_id as "cardId",
           pf.etag
      from tracked t
      left join price_fetches pf on pf.card_id = t.card_id
     where not ${DONE_TODAY}
       and not ${GIVEN_UP_TODAY}
     order by t.card_id
  `;

  const { rows } = await db.query<DueCard>(sql, [today, maxAttempts]);
  return rows;
}

/**
 * Inside the card's transaction, LAST: the card is done for today. Sets last_fetched_at and
 * last_attempted_at to now, saves source_updated_at and etag, resets attempts to 0, clears last_error.
 * Creates the price_fetches row if the card doesn't have one yet.
 */
export async function markFetched(
  db: Db,
  cardId: string,
  fetched: { sourceUpdatedAt: string | null; etag: string | null },
): Promise<void> {
  const sql = `
    insert into price_fetches (
      card_id, last_fetched_at, last_attempted_at, source_updated_at, etag, attempts, last_error
    )
    values ($1, now(), now(), $2, $3, 0, null)
    on conflict (card_id) do update set
      last_fetched_at = excluded.last_fetched_at,
      last_attempted_at = excluded.last_attempted_at,
      source_updated_at = excluded.source_updated_at,
      etag = excluded.etag,
      attempts = 0,
      last_error = null
  `;

  await db.query(sql, [cardId, fetched.sourceUpdatedAt, fetched.etag]);
}

/**
 * OUTSIDE any transaction (after the rollback): one more failed try today.
 * attempts counts TODAY's failures: the first failure on a new day starts again at 1.
 * Sets last_attempted_at to now and last_error to the message. Creates the row if needed.
 * last_fetched_at is untouched: it stays the last SUCCESS.
 *   - Inside `do update set`, price_fetches.x is the value already in the table (the old row);
 *     the "+1 or restart" rule needs the old attempts and the old last_attempted_at.
 *   - A row with no last_attempted_at (never tried) gives null in the `when`, so it restarts at 1.
 *
 * @param today the run's UTC date ("2026-12-08")
 */
export async function recordFailure(
  db: Db,
  cardId: string,
  error: string,
  today: string,
): Promise<void> {
  const sql = `
    insert into price_fetches (card_id, attempts, last_attempted_at, last_error)
    values ($1, 1, now(), $2)
    on conflict (card_id) do update set
      attempts = case
                   when (price_fetches.last_attempted_at at time zone 'utc')::date = $3::date
                   then price_fetches.attempts + 1
                   else 1
                 end,
      last_attempted_at = excluded.last_attempted_at,
      last_error = excluded.last_error
  `;

  await db.query(sql, [cardId, error, today]);
}

/**
 * The night's counts for the summary: cards due, done today, given up today.
 * Same cards and same rules as listDueCards (the shared pieces above), but counted instead of
 * filtered: `count(*) filter (where …)` counts several things in one pass.
 * Postgres returns count(*) as a string ("523"), hence Number().
 * @param today the run's UTC date ("2026-12-08"), the same one listDueCards used
 */
export async function countNight(
  db: Db,
  maxAttempts: number,
  today: string,
): Promise<Omit<NightSummary, "givenUpPct" | "days">> {
  const sql = `
    with tracked as (${TRACKED_CARDS})
    select count(*) as due,
           count(*) filter (where ${DONE_TODAY}) as done,
           count(*) filter (where not ${DONE_TODAY} and ${GIVEN_UP_TODAY}) as "givenUp"
      from tracked t
      left join price_fetches pf on pf.card_id = t.card_id
  `;

  const { rows } = await db.query<{ due: string; done: string; givenUp: string }>(
    sql,
    [today, maxAttempts],
  );
  const counts = rows[0];
  if (!counts) throw new Error("countNight returned no row");

  return {
    due: Number(counts.due),
    done: Number(counts.done),
    givenUp: Number(counts.givenUp),
  };
}
