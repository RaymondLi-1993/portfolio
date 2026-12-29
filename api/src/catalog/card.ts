import type { Db } from "./db";
import { imageUrl } from "./images";
import type { PrintingPrice } from "./search";

/** One range of a printing's price history: the price was `price` from `from` to `to` (both included). */
export interface PriceRange {
  from: string; // "2026-12-23"
  to: string; // "2026-12-27"
  price: number;
}

/** A printing on the card page: its current price (as in search) + its history. */
export interface PrintingDetail extends PrintingPrice {
  history: PriceRange[]; // oldest first; [] for cards we don't track
}

/** The response of GET /api/v1/cards/:id. */
export interface CardDetail {
  id: string;
  name: string;
  number: string;
  rarity: string | null;
  set: { id: string; name: string; releaseDate: string | null };
  imageUrl: string | null;
  printings: PrintingDetail[];
}

/**
 * One card with its printings, current prices and price history, or null if the id doesn't exist.
 * Public: reads only the catalog and price history, never user tables, and never calls TCGdex.
 *
 * History comes straight from price_snapshots as date ranges (an unchanged price is one range,
 * not one row per day). It exists only for cards the daily job tracks (owned cards and the
 * market basket), from the day tracking started; other cards get history: [] but still have
 * their stored price and its "as of" day.
 *
 * How the SQL gets there: one row for the card (+ its set). `printings` is a subquery that
 * folds the card's printings into a JSON array; inside it, `history` is a second subquery that
 * folds that printing's ranges into an array, oldest first. coalesce(…, '[]') turns "none"
 * into an empty array instead of null. json_build_object turns numeric into a JSON number.
 *
 * @param id the card's TCGdex id ('swsh7-215')
 */
export async function getCard(db: Db, id: string): Promise<CardDetail | null> {
  const sql = `
    select c.id,
           c.name,
           c.number,
           c.rarity,
           c.image_path as "imagePath",
           s.id as "setId",
           s.name as "setName",
           s.release_date as "releaseDate",
           coalesce((
             select json_agg(
                      json_build_object(
                        'printing', cp.printing,
                        'marketPrice', p.market_price,
                        'asOf', (p.source_updated_at at time zone 'utc')::date::text,
                        'history', coalesce((
                          select json_agg(
                                   json_build_object(
                                     'from', ps.valid_from::text,
                                     'to', ps.valid_to::text,
                                     'price', ps.market_price
                                   )
                                   order by ps.valid_from
                                 )
                            from price_snapshots ps
                           where ps.printing_id = cp.id
                        ), '[]'::json)
                      )
                      order by cp.printing
                    )
               from card_printings cp
               left join prices p on p.printing_id = cp.id
              where cp.card_id = c.id
           ), '[]'::json) as printings
      from cards c
      join sets s on s.id = c.set_id
     where c.id = $1
  `;

  const { rows } = await db.query<{
    id: string;
    name: string;
    number: string;
    rarity: string | null;
    imagePath: string | null;
    setId: string;
    setName: string;
    releaseDate: string | null;
    printings: PrintingDetail[];
  }>(sql, [id]);

  const row = rows[0];
  if (!row) return null;

  return {
    id: row.id,
    name: row.name,
    number: row.number,
    rarity: row.rarity,
    set: { id: row.setId, name: row.setName, releaseDate: row.releaseDate },
    imageUrl: imageUrl(row.imagePath),
    printings: row.printings,
  };
}
