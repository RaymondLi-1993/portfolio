import type { Db } from "./db";
import { imageUrl } from "./images";

/** One printing of a search result, with its current price. */
export interface PrintingPrice {
  printing: string; // 'holofoil', 'normal', 'reverse_holofoil', …
  marketPrice: number | null; // TCGplayer market price, USD; null = TCGdex has no price
  asOf: string | null; // the day TCGdex last updated that price ("2026-12-03"); null = no price
}

/** One card in the search results (the response of GET /api/v1/cards?q=). */
export interface CardSearchResult {
  id: string; // 'swsh7-215'
  name: string; // 'Umbreon VMAX'
  number: string; // '215'
  set: { id: string; name: string };
  imageUrl: string | null; // null = show a placeholder (no image, or images switched off)
  printings: PrintingPrice[];
}

/** Search-as-you-type only needs the first screenful. */
const MAX_RESULTS = 20;

/**
 * Cards whose name CONTAINS the search text, case-insensitive ('umbre' finds 'Umbreon VMAX').
 * Public: reads only the catalog (cards, sets, card_printings, prices), never user tables.
 * Prices are whatever we have stored, with their date: the read path never calls TCGdex.
 *
 * - Order: closest name first (trigram similarity: 'Umbreon' before 'Umbreon VMAX'), then the
 *   newest set, then the card id (so the same data always gives the same order). At most 20.
 * - The search text is matched literally: % and _ (ILIKE's wildcards) and \ are escaped.
 *
 * How the SQL gets there:
 *   - matches: filter cards by name with ILIKE (served by the trigram index cards_name_search),
 *     sort, keep the first 20. Only these 20 go on to the joins.
 *   - the outer query: each match's printings and prices, folded into one JSON array per card.
 *     LEFT joins, so a card without printings or prices still comes back (printings: [] / null
 *     price). json_build_object turns numeric into a JSON number; source_updated_at (a
 *     timestamp) becomes the UTC day as text.
 *
 * @param q the search text, already trimmed and 2–50 characters (the route checks it)
 */
export async function searchCards(db: Db, q: string): Promise<CardSearchResult[]> {
  const sql = `
    with matches as (
      select c.id,
             c.name,
             c.number,
             c.image_path,
             s.id as set_id,
             s.name as set_name,
             s.release_date,
             similarity(c.name, $1) as score
        from cards c
        join sets s on s.id = c.set_id
       where c.name ilike '%' || $2 || '%' escape '\\'
       order by score desc, s.release_date desc nulls last, c.id
       limit $3
    )
    select m.id,
           m.name,
           m.number,
           m.image_path as "imagePath",
           m.set_id as "setId",
           m.set_name as "setName",
           coalesce(
             json_agg(
               json_build_object(
                 'printing', cp.printing,
                 'marketPrice', p.market_price,
                 'asOf', (p.source_updated_at at time zone 'utc')::date::text
               )
               order by cp.printing
             ) filter (where cp.id is not null),
             '[]'
           ) as printings
      from matches m
      left join card_printings cp on cp.card_id = m.id
      left join prices p on p.printing_id = cp.id
     group by m.id, m.name, m.number, m.image_path, m.set_id, m.set_name, m.release_date, m.score
     order by m.score desc, m.release_date desc nulls last, m.id
  `;

  const { rows } = await db.query<{
    id: string;
    name: string;
    number: string;
    imagePath: string | null;
    setId: string;
    setName: string;
    printings: PrintingPrice[];
  }>(sql, [q, escapeLike(q), MAX_RESULTS]);

  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    number: row.number,
    set: { id: row.setId, name: row.setName },
    imageUrl: imageUrl(row.imagePath),
    printings: row.printings,
  }));
}

/** Make \, % and _ literal for ILIKE (escape character: \). */
function escapeLike(text: string): string {
  return text.replace(/[\\%_]/g, "\\$&");
}
