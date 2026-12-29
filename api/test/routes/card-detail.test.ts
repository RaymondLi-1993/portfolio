import request from "supertest";
import { beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../../src/app";
import { addCard, addSnapshot } from "../helpers/catalog";
import { resetDatabase } from "../helpers/db";

/**
 * GET /api/v1/cards/:id: one card with printings, current prices and price history.
 * Public (no sign-in), through real HTTP requests (supertest).
 */
const app = createApp();

const EVOLVING_SKIES = { id: "swsh7", name: "Evolving Skies", releaseDate: "2021-08-27" };

beforeEach(async () => {
  await resetDatabase();
});

describe("GET /api/v1/cards/:id", () => {
  it("answers without signing in, with the card, its set, prices and history", async () => {
    const ids = await addCard({
      id: "swsh7-215",
      name: "Umbreon VMAX",
      rarity: "Secret Rare",
      set: EVOLVING_SKIES,
      printings: [
        { printing: "holofoil", price: 2095.1, asOf: "2026-12-27T14:00:00Z" },
        { printing: "normal" }, // no price, no history
      ],
    });
    await addSnapshot(ids.holofoil!, 2100.43, "2026-12-23", "2026-12-24");
    await addSnapshot(ids.holofoil!, 2095.1, "2026-12-25", "2026-12-27");

    const res = await request(app).get("/api/v1/cards/swsh7-215");

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      id: "swsh7-215",
      name: "Umbreon VMAX",
      number: "swsh7-215",
      rarity: "Secret Rare",
      set: { id: "swsh7", name: "Evolving Skies", releaseDate: "2021-08-27" },
      imageUrl: "https://assets.tcgdex.net/en/test/swsh7/swsh7-215/low.webp",
      printings: [
        {
          printing: "holofoil",
          marketPrice: 2095.1,
          asOf: "2026-12-27",
          history: [
            { from: "2026-12-23", to: "2026-12-24", price: 2100.43 },
            { from: "2026-12-25", to: "2026-12-27", price: 2095.1 },
          ],
        },
        { printing: "normal", marketPrice: null, asOf: null, history: [] },
      ],
    });
  });

  it("returns history oldest first, whatever order it was saved in", async () => {
    const ids = await addCard({ id: "a", name: "Mew", printings: [{ printing: "holofoil", price: 12 }] });
    await addSnapshot(ids.holofoil!, 12, "2026-12-26");
    await addSnapshot(ids.holofoil!, 10, "2026-12-24");
    await addSnapshot(ids.holofoil!, 11, "2026-12-25");

    const res = await request(app).get("/api/v1/cards/a");

    expect(res.body.printings[0].history.map((r: { from: string }) => r.from)).toEqual([
      "2026-12-24",
      "2026-12-25",
      "2026-12-26",
    ]);
  });

  it("gives a card we don't track its price but an empty history", async () => {
    await addCard({
      id: "a",
      name: "Mew",
      printings: [{ printing: "holofoil", price: 0.27, asOf: "2026-11-25T08:00:00Z" }],
    });

    const res = await request(app).get("/api/v1/cards/a");

    expect(res.body.printings).toEqual([
      { printing: "holofoil", marketPrice: 0.27, asOf: "2026-11-25", history: [] },
    ]);
  });

  it("returns a card without printings, with an empty list", async () => {
    await addCard({ id: "a", name: "Mew" });

    const res = await request(app).get("/api/v1/cards/a");

    expect(res.status).toBe(200);
    expect(res.body.printings).toEqual([]);
  });

  it("answers an unknown card with a 404", async () => {
    const res = await request(app).get("/api/v1/cards/nope-1");

    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: "Card not found", code: "NOT_FOUND" });
  });

  it("refuses an id longer than 50 characters with a 400", async () => {
    const res = await request(app).get(`/api/v1/cards/${"x".repeat(51)}`);

    expect(res.status).toBe(400);
    expect(res.body.code).toBe("BAD_REQUEST");
  });
});
