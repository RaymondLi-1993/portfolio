import { pool } from "../../src/db/pool";

/**
 * Test-only catalog helpers for the public card routes: create exactly the cards a test needs.
 * (helpers/db.ts has resetDatabase and the minimal insertCard the job tests use.)
 */

export interface TestCard {
  id: string;
  name: string;
  rarity?: string;
  set?: { id: string; name: string; releaseDate: string };
  printings?: { printing: string; price?: number | null; asOf?: string }[];
}

const DEFAULT_SET = { id: "set-a", name: "Set A", releaseDate: "2024-01-01" };

/**
 * One card in its set (and series), with printings and, optionally, a price per printing
 * (leave `price` out for "no prices row"; null for "a row without a price").
 * The card's number is its id, and its image_path is 'en/test/<set>/<id>'.
 *
 * @returns each printing's card_printings.id, by printing name (for snapshots)
 */
export async function addCard({
  id,
  name,
  rarity,
  set = DEFAULT_SET,
  printings = [],
}: TestCard): Promise<Record<string, number>> {
  await pool.query(
    `insert into series (id, name, era) values ('test', 'Test series', 'modern')
     on conflict (id) do nothing`,
  );
  await pool.query(
    `insert into sets (id, series_id, name, release_date) values ($1, 'test', $2, $3)
     on conflict (id) do nothing`,
    [set.id, set.name, set.releaseDate],
  );
  await pool.query(
    `insert into cards (id, set_id, number, name, rarity, image_path)
     values ($1, $2, $1, $3, $4, $5)`,
    [id, set.id, name, rarity ?? null, `en/test/${set.id}/${id}`],
  );

  const ids: Record<string, number> = {};
  for (const { printing, price, asOf } of printings) {
    const { rows } = await pool.query<{ id: string }>(
      `insert into card_printings (card_id, printing) values ($1, $2) returning id`,
      [id, printing],
    );
    ids[printing] = Number(rows[0]!.id);
    if (price !== undefined) {
      await pool.query(
        `insert into prices (printing_id, market_price, source_updated_at) values ($1, $2, $3)`,
        [ids[printing], price, asOf ?? null],
      );
    }
  }
  return ids;
}

/** One price range in a printing's history (to = from when left out). */
export async function addSnapshot(printingId: number, price: number, from: string, to = from) {
  await pool.query(
    `insert into price_snapshots (printing_id, market_price, valid_from, valid_to)
     values ($1, $2, $3, $4)`,
    [printingId, price, from, to],
  );
}
