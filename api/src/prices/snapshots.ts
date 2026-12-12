import type { Db } from "../catalog/db";

/**
 * Record today's price for one printing in price_snapshots (ranges of days, see the migration).
 * Runs inside the card's transaction. Looks at the printing's LATEST range, then:
 *
 *   Latest range                     Today's price   Result
 *   ─────────────────────────────    ─────────────   ─────────────────────────────────────────
 *   none                              any             new range: today → today
 *   ends yesterday                    same            extend: valid_to = today
 *   ends yesterday                    different       new range: today → today
 *   ends before yesterday (a gap)     any             new range: today → today
 *                                                     (never extend across days we didn't fetch:
 *                                                      no made-up history)
 *   ends today (a re-run today)       same            nothing to do
 *   ends today, started today         different       update that range's price
 *   ends today, started earlier       different       end it yesterday + new range today → today
 *
 * A null price (TCGdex has none for this printing) writes nothing.
 * "Today" = the UTC date, passed in so every write in a run uses the same day.
 *
 * Look → decide → write: one query reads the latest range, TypeScript picks the case, then one
 * or two small writes. (`on conflict do update` can't be used: it doesn't work with the
 * no-overlap exclusion constraint.)
 * All comparisons happen in SQL, so TypeScript never compares prices or dates itself:
 *   - prices come back from pg as strings ("238.10"), and the column rounds to 2 decimals, so
 *     the new price is rounded the same way (round(…, 2)) before comparing;
 *   - pg turns `date` columns into JS Dates at local midnight, which can shift a day.
 * @throws if the latest range ends AFTER today (it would mean rewriting history)
 */
export async function writeSnapshot(
  db: Db,
  printingId: number,
  marketPrice: number | null,
  today: string, // "2026-12-08"
): Promise<void> {
  if (marketPrice === null) return;

  const latest = await findLatestRange(db, printingId, marketPrice, today);

  if (!latest) {
    await insertRange(db, printingId, marketPrice, today);
    return;
  }

  if (latest.endsAfterToday) {
    throw new Error(
      `Latest snapshot of printing ${printingId} ends after ${today}; not rewriting it`,
    );
  }

  if (latest.endsToday) {
    if (latest.samePrice) return;

    if (latest.startedToday) {
      await setPrice(db, printingId, latest.validFrom, marketPrice);
      return;
    }

    // The old range must stop covering today BEFORE the new one starts (no overlaps).
    await endYesterday(db, printingId, latest.validFrom, today);
    await insertRange(db, printingId, marketPrice, today);
    return;
  }

  if (latest.endsYesterday && latest.samePrice) {
    await extendToToday(db, printingId, latest.validFrom, today);
    return;
  }

  // Ends yesterday with a new price, or ends before yesterday (a gap we never fill).
  await insertRange(db, printingId, marketPrice, today);
}

/** The latest range, with every comparison against today's price and date done in SQL. */
interface LatestRange {
  validFrom: string; // "2026-12-01": with printing_id, the row's primary key
  samePrice: boolean;
  startedToday: boolean;
  endsToday: boolean;
  endsYesterday: boolean;
  endsAfterToday: boolean;
}

/** The printing's range with the newest valid_from, or null if it has none yet. */
async function findLatestRange(
  db: Db,
  printingId: number,
  marketPrice: number,
  today: string,
): Promise<LatestRange | null> {
  const sql = `
    select valid_from::text as "validFrom",
           market_price = round($3::numeric, 2) as "samePrice",
           valid_from = $2::date as "startedToday",
           valid_to = $2::date as "endsToday",
           valid_to = $2::date - 1 as "endsYesterday",
           valid_to > $2::date as "endsAfterToday"
      from price_snapshots
     where printing_id = $1
     order by valid_from desc
     limit 1
  `;

  const { rows } = await db.query<LatestRange>(sql, [
    printingId,
    today,
    marketPrice,
  ]);
  return rows[0] ?? null;
}

/** A new one-day range: today → today. */
async function insertRange(
  db: Db,
  printingId: number,
  marketPrice: number,
  today: string,
): Promise<void> {
  const sql = `
    insert into price_snapshots (printing_id, market_price, valid_from, valid_to)
    values ($1, $2, $3::date, $3::date)
  `;
  await db.query(sql, [printingId, marketPrice, today]);
}

/** Same price as yesterday: the range now also covers today. */
async function extendToToday(
  db: Db,
  printingId: number,
  validFrom: string,
  today: string,
): Promise<void> {
  const sql = `
    update price_snapshots
       set valid_to = $3::date
     where printing_id = $1
       and valid_from = $2::date
  `;
  await db.query(sql, [printingId, validFrom, today]);
}

/** A range that started today gets a corrected price (a re-run today saw a new one). */
async function setPrice(
  db: Db,
  printingId: number,
  validFrom: string,
  marketPrice: number,
): Promise<void> {
  const sql = `
    update price_snapshots
       set market_price = $3
     where printing_id = $1
       and valid_from = $2::date
  `;
  await db.query(sql, [printingId, validFrom, marketPrice]);
}

/** Shrink a range so it stops covering today (its last day becomes yesterday). */
async function endYesterday(
  db: Db,
  printingId: number,
  validFrom: string,
  today: string,
): Promise<void> {
  const sql = `
    update price_snapshots
       set valid_to = $3::date - 1
     where printing_id = $1
       and valid_from = $2::date
  `;
  await db.query(sql, [printingId, validFrom, today]);
}
