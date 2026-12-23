import { pool } from "../../src/db/pool";

/**
 * Test-only database helpers. The test database starts empty (only our schema), so each test
 * creates exactly the rows it needs, starting from a clean slate.
 */

/**
 * Empty every table, so each test starts from the same state.
 * `truncate … cascade` also empties every table that points at these (series → sets → cards →
 * card_printings → prices, price_snapshots, price_fetches, lots → sales, …), so this short list
 * reaches everything. Kept: `benchmarks` (its `modern` row comes from a migration, like on
 * Supabase) and dbmate's own schema_migrations.
 * `restart identity` resets generated ids, so card_printings ids start at 1 again.
 */
export async function resetDatabase(): Promise<void> {
  await pool.query(`
    truncate series, auth.users, benchmark_members, benchmark_days
    restart identity cascade
  `);
}

/**
 * Create one card with one printing, plus the series and set it needs (a card can't exist
 * without them). Returns the printing's id, which prices and snapshots point at.
 * Calling it again with another card id reuses the same series and set.
 */
export async function insertCard(
  cardId: string,
  printing = "holofoil",
): Promise<number> {
  await pool.query(`
    insert into series (id, name, era)
    values ('test', 'Test series', 'modern')
    on conflict (id) do nothing
  `);
  await pool.query(`
    insert into sets (id, series_id, name)
    values ('test-set', 'test', 'Test set')
    on conflict (id) do nothing
  `);
  await pool.query(
    `
    insert into cards (id, set_id, number, name)
    values ($1, 'test-set', $1, 'Test card')
    on conflict (id) do nothing
  `,
    [cardId],
  );

  const { rows } = await pool.query<{ id: string }>(
    `
    insert into card_printings (card_id, printing)
    values ($1, $2)
    returning id
  `,
    [cardId, printing],
  );
  return Number(rows[0]!.id);
}

/**
 * Create one user: Supabase's auth.users row (the test copy from db/test/bootstrap.sql) + our
 * profile, which lots point at. The id is chosen by the test, so it can be a readable constant.
 * resetDatabase empties both (truncating auth.users cascades to profiles and everything below).
 */
export async function insertUser(userId: string): Promise<void> {
  await pool.query(`insert into auth.users (id) values ($1)`, [userId]);
  await pool.query(`insert into profiles (id) values ($1)`, [userId]);
}
