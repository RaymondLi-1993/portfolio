import { Router } from "express";
import { z } from "zod";
import { getCard } from "../../catalog/card";
import { searchCards } from "../../catalog/search";
import { pool } from "../../db/pool";
import { AppError } from "../../errors/app-error";
import { parseInput } from "../validate";

/**
 * /api/v1/cards: the public catalog. No sign-in; reads catalog tables only.
 * Mounted in routes/v1/index.ts.
 */
export const cardsRouter = Router();

/** ?q= is required: trimmed, 2–50 characters. A repeated ?q=a&q=b is not a string → 400. */
const searchQuery = z.object({
  q: z.string().trim().min(2).max(50),
});

/** GET /api/v1/cards?q=umbre → up to 20 cards whose name contains the text, with prices. */
cardsRouter.get("/", async (req, res) => {
  const { q } = parseInput(searchQuery, req.query);
  res.json(await searchCards(pool, q));
});

/** :id is a TCGdex card id ('swsh7-215'): 1–50 characters. */
const cardParams = z.object({
  id: z.string().min(1).max(50),
});

/** GET /api/v1/cards/swsh7-215 → the card, its printings, prices and price history; 404 if unknown. */
cardsRouter.get("/:id", async (req, res) => {
  const { id } = parseInput(cardParams, req.params);
  const card = await getCard(pool, id);
  if (!card) throw new AppError("NOT_FOUND", "Card not found");
  res.json(card);
});
