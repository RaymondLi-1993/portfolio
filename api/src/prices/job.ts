import { pool } from "../db/pool";
import { insertPrintings, printingKey, upsertPrices } from "../catalog/db";
import { toPrices, toPrintings } from "../catalog/map";
import { tcgdex } from "../tcgdex/client";
import type { TcgdexCard } from "../tcgdex/types";
import { sleep } from "../utils/sleep";
import { countNight, listDueCards, markFetched, recordFailure } from "./db";
import { writeDays } from "./days";
import { writeSnapshot } from "./snapshots";

/**
 * Share of given-up cards a night can have and still get its days calculated.
 * Data, not scattered ifs: start strict, loosen after the first weeks of real runs.
 */
export const MAX_GIVEN_UP_PCT = 2;

/** Pause between passes, so a brief TCGdex hiccup has time to clear before failed cards are retried. */
const PASS_PAUSE_MS = 10_000;

export interface DailyPricesOptions {
  /** A card is given up for today once it has failed this many times today (first run 3, backup 6). */
  maxAttempts: number;
}

/** How the night went: logged at the end (and, from PR 3, decides the exit code). */
export interface NightSummary {
  due: number; // cards on tonight's list
  done: number; // saved today
  givenUp: number; // failed maxAttempts times today
  givenUpPct: number; // givenUp ÷ due × 100
  /** What writeDays wrote, or null when the night didn't qualify (the backup run tries again). */
  days: { portfolios: number; benchmark: boolean } | null;
}

/**
 * The daily price job: today's price for every card that matters, saved so it can't be half-written.
 *
 * Which cards: owned (copies left > 0) ∪ Modern benchmark members, each once.
 * Per card: fetch from TCGdex, then ONE transaction: prices + price snapshot + mark done (last).
 *   A failure rolls back; it's then recorded OUTSIDE the transaction (attempts + 1, time, error)
 *   and the run moves on to the next card. A failing card never stops the run.
 * Resumable: a re-run only does cards that are neither done nor given up today.
 * "Today" = the UTC date, decided ONCE at the start, so a run that crosses midnight still
 * writes every card for the same day.
 *
 * Passes: each pass asks listDueCards for what's still due and goes through it once. A card that
 *   fails stays due (until it reaches maxAttempts), so the next pass retries it. The run ends when
 *   nothing is due. At most maxAttempts passes: every failing card's attempts goes up by 1 per
 *   pass, so after that many passes it's given up (this also guarantees the loop ends).
 *
 * Then the gate: when every due card is done or given up AND givenUpPct <= MAX_GIVEN_UP_PCT,
 *   writeDays saves today's portfolio_days + benchmark_days (days.ts). Otherwise nothing is
 *   written and the log says why; the backup run tries again.
 *
 * @returns the night's summary (days = null when the gate didn't let the night through)
 * @throws only for unexpected errors (e.g. the database is unreachable, so even
 *         recordFailure fails, or writeDays fails and rolls back); a failing card never throws
 */
export async function runDailyPrices({
  maxAttempts,
}: DailyPricesOptions): Promise<NightSummary> {
  const today = new Date().toISOString().slice(0, 10); // "2026-12-08", UTC
  const startedAt = Date.now();
  console.log(`Daily prices for ${today} (max ${maxAttempts} attempts per card)`);

  for (let pass = 1; pass <= maxAttempts; pass++) {
    const due = await listDueCards(pool, maxAttempts, today);
    if (due.length === 0) break;

    if (pass > 1) await sleep(PASS_PAUSE_MS);
    console.log(`Pass ${pass}: ${due.length} card(s) to fetch`);

    let saved = 0;
    for (const [i, { cardId }] of due.entries()) {
      try {
        const card = await tcgdex.getCard(cardId);
        if (!card) throw new Error("Not found on TCGdex (404)");
        await saveCard(card, today);
        saved++;
      } catch (e) {
        // Outside saveCard's (rolled-back) transaction, so this write is kept.
        const message = describeError(e);
        console.warn(`${cardId}: ${message}`);
        await recordFailure(pool, cardId, message, today);
      }

      if ((i + 1) % 50 === 0) console.log(`  ${i + 1}/${due.length}…`);
    }

    console.log(`Pass ${pass}: saved ${saved}, failed ${due.length - saved}`);
  }

  const counts = await countNight(pool, maxAttempts, today);
  const givenUpPct = counts.due === 0 ? 0 : (counts.givenUp / counts.due) * 100;

  const seconds = Math.round((Date.now() - startedAt) / 1000);
  const notFinished = counts.due - counts.done - counts.givenUp;
  console.log(
    `Done in ${Math.floor(seconds / 60)}m ${seconds % 60}s: ${counts.due} due, ` +
      `${counts.done} saved today, ${counts.givenUp} given up (${givenUpPct.toFixed(1)}%)` +
      (notFinished > 0 ? `, ${notFinished} still due` : ""),
  );
  // The gate: every due card is done or given up, and given up ≤ the threshold.
  const qualifies = notFinished === 0 && givenUpPct <= MAX_GIVEN_UP_PCT;
  let days: NightSummary["days"] = null;

  if (qualifies) {
    days = await writeDays(today); // throws → the script exits with code 1
    console.log(
      `Days written for ${today}: ${days.portfolios} portfolio(s), benchmark ` +
        (days.benchmark ? "written." : "NOT written (no member priced today)."),
    );
  } else {
    console.log(
      `Not writing the days for ${today}: ` +
        (notFinished > 0
          ? `${notFinished} card(s) still due.`
          : `${givenUpPct.toFixed(1)}% given up (over ${MAX_GIVEN_UP_PCT}%).`) +
        " The backup run will try again.",
    );
  }

  return { ...counts, givenUpPct, days };
}

/** An error's message, plus its cause's (saveCard wraps the real database error in `cause`). */
function describeError(e: unknown): string {
  if (!(e instanceof Error)) return String(e);
  return e.cause instanceof Error ? `${e.message} (cause: ${e.cause.message})` : e.message;
}

/**
 * Save one fetched card in ONE transaction, so it's all or nothing:
 *   printing ids (insertPrintings, creates new printings) → prices (upsertPrices)
 *   → a snapshot per printing (writeSnapshot) → markFetched LAST.
 * Any error rolls everything back and is re-thrown: the caller records the failure
 * (recordFailure, outside this transaction) and moves on to the next card.
 * Always releases the connection back to the pool, success or failure.
 *
 * @param card  the TCGdex response for this card
 * @param today the run's UTC date ("2026-12-08"), the same for every card in the run
 */
async function saveCard(card: TcgdexCard, today: string): Promise<void> {
  // Shape the rows first (no database work), so the transaction stays short.
  const printings = toPrintings(card).map((printing) => ({
    cardId: card.id,
    printing,
  }));
  const prices = toPrices(card).map((price) => ({ ...price, cardId: card.id }));

  const client = await pool.connect();

  try {
    await client.query("begin");

    // Ids for every printing; also creates a printing TCGdex added since the catalog sync.
    const printingIds = await insertPrintings(client, printings);

    // Current price (overwritten) + history (ranges), for each priced printing.
    await upsertPrices(client, prices, printingIds);
    for (const price of prices) {
      const printingId = printingIds.get(printingKey(card.id, price.printing));
      if (printingId === undefined) continue; // upsertPrices already warned about it
      await writeSnapshot(client, printingId, price.marketPrice, today);
    }

    // LAST: only now is it true that this card is done for today.
    await markFetched(client, card.id, {
      sourceUpdatedAt: card.pricing?.tcgplayer?.updated ?? null,
      etag: null, // ETags need If-None-Match support in tcgdexGet first (parked)
    });

    await client.query("commit");
  } catch (e) {
    await client.query("rollback");
    throw new Error(`Failed to save card ${card.id}`, { cause: e });
  } finally {
    client.release();
  }
}
