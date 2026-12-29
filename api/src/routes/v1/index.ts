import { Router } from "express";
import { cardsRouter } from "./cards";

/**
 * Every /api/v1 route (mounted in app.ts). Versioned so a future change of a response's shape
 * can go in /api/v2 while older clients (e.g. an app version on someone's phone) keep working.
 *
 * - Public routers (no sign-in: card search, card detail, the market) mount here directly.
 *   They must never read user tables (profiles, lots, sales, portfolio_days).
 * - Signed-in routers mount behind requireAuth (comes with sign-in).
 */
export const v1Router = Router();

// Public
v1Router.use("/cards", cardsRouter);
