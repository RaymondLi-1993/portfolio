import request from "supertest";
import { beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../../src/app";
import { pool } from "../../src/db/pool";
import { resetDatabase } from "../helpers/db";

/**
 * GET /api/v1/cards?q=: public card search, through real HTTP requests (supertest).
 * Each test creates exactly the cards it needs; no sign-in anywhere (the route is public).
 */
const app = createApp();

interface TestCard {
  id: string;
  name: string;
  set?: { id: string; name: string; releaseDate: string };
  printings?: { printing: string; price?: number | null; asOf?: string }[];
}

const DEFAULT_SET = { id: "set-a", name: "Set A", releaseDate: "2024-01-01" };

/** One card in its set (and series), with printings and, optionally, a price per printing. */
async function addCard({ id, name, set = DEFAULT_SET, printings = [] }: TestCard) {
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
    `insert into cards (id, set_id, number, name, image_path) values ($1, $2, $1, $3, $4)`,
    [id, set.id, name, `en/test/${set.id}/${id}`],
  );

  for (const { printing, price, asOf } of printings) {
    const { rows } = await pool.query<{ id: string }>(
      `insert into card_printings (card_id, printing) values ($1, $2) returning id`,
      [id, printing],
    );
    if (price !== undefined) {
      await pool.query(
        `insert into prices (printing_id, market_price, source_updated_at) values ($1, $2, $3)`,
        [rows[0]!.id, price, asOf ?? null],
      );
    }
  }
}

/** Search, and return only the names (most tests only care which cards, in what order). */
async function namesFor(q: string): Promise<string[]> {
  const res = await request(app).get("/api/v1/cards").query({ q });
  expect(res.status).toBe(200);
  return res.body.map((card: { name: string }) => card.name);
}

beforeEach(async () => {
  await resetDatabase();
});

describe("GET /api/v1/cards", () => {
  it("answers without signing in, with the card, its set, image and printing prices", async () => {
    await addCard({
      id: "swsh7-215",
      name: "Umbreon VMAX",
      set: { id: "swsh7", name: "Evolving Skies", releaseDate: "2021-08-27" },
      printings: [
        { printing: "holofoil", price: 2100.43, asOf: "2026-12-23T14:34:09Z" },
        { printing: "normal" }, // no prices row at all
      ],
    });

    const res = await request(app).get("/api/v1/cards?q=umbreon");

    expect(res.status).toBe(200);
    expect(res.body).toEqual([
      {
        id: "swsh7-215",
        name: "Umbreon VMAX",
        number: "swsh7-215",
        set: { id: "swsh7", name: "Evolving Skies" },
        imageUrl: "https://assets.tcgdex.net/en/test/swsh7/swsh7-215/low.webp",
        printings: [
          { printing: "holofoil", marketPrice: 2100.43, asOf: "2026-12-23" },
          { printing: "normal", marketPrice: null, asOf: null },
        ],
      },
    ]);
  });

  it("finds names that contain the text, whatever the case", async () => {
    await addCard({ id: "a", name: "Umbreon VMAX" });
    await addCard({ id: "b", name: "Umbreon ex" });
    await addCard({ id: "c", name: "Pikachu" });

    expect((await namesFor("MBRE")).sort()).toEqual(["Umbreon VMAX", "Umbreon ex"]);
  });

  it("puts the closest name first", async () => {
    await addCard({ id: "a", name: "Umbreon VMAX" });
    await addCard({ id: "b", name: "Umbreon" });

    expect(await namesFor("umbreon")).toEqual(["Umbreon", "Umbreon VMAX"]);
  });

  it("puts the newest set first among equal names", async () => {
    await addCard({
      id: "old",
      name: "Eevee",
      set: { id: "old-set", name: "Old", releaseDate: "2020-01-01" },
    });
    await addCard({
      id: "new",
      name: "Eevee",
      set: { id: "new-set", name: "New", releaseDate: "2025-01-01" },
    });

    const res = await request(app).get("/api/v1/cards?q=eevee");
    expect(res.body.map((card: { id: string }) => card.id)).toEqual(["new", "old"]);
  });

  it("returns at most 20 cards", async () => {
    for (let i = 1; i <= 25; i++) await addCard({ id: `e${i}`, name: "Eevee" });

    expect(await namesFor("eevee")).toHaveLength(20);
  });

  it("treats % and _ as plain characters, not wildcards", async () => {
    await addCard({ id: "a", name: "Pikachu" });
    await addCard({ id: "b", name: "Pi%chu" });

    // As a wildcard, "i%c" would also match Pikachu (i…c).
    expect(await namesFor("i%c")).toEqual(["Pi%chu"]);
  });

  it("returns a card without printings, with an empty list", async () => {
    await addCard({ id: "a", name: "Mew" });

    const res = await request(app).get("/api/v1/cards?q=mew");
    expect(res.body[0].printings).toEqual([]);
  });

  it("returns an empty list when nothing matches", async () => {
    await addCard({ id: "a", name: "Mew" });

    expect(await namesFor("charizard")).toEqual([]);
  });

  it.each([
    ["missing", {}],
    ["too short", { q: "u" }],
    ["only spaces", { q: "   " }],
    ["too long", { q: "x".repeat(51) }],
  ])("refuses a search text that is %s with a 400", async (_case, query) => {
    const res = await request(app).get("/api/v1/cards").query(query);

    expect(res.status).toBe(400);
    expect(res.body.code).toBe("BAD_REQUEST");
  });
});
