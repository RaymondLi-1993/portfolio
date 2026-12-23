import { z } from "zod";
import { AppError } from "../errors/app-error";

/**
 * Check a request's input (query, params or body) against a zod schema and return the parsed,
 * typed value. Routes call this first, so bad input never reaches the database.
 *
 *   const { q } = parseInput(searchQuery, req.query);
 *
 * Invalid input throws AppError("BAD_REQUEST"): the error handler turns it into a 400 with our
 * usual `{ error, code }` body. The message is zod's summary ("q: Too small: expected string to
 * have >=2 characters"), which names the field and the rule, never other users' data.
 */
export function parseInput<T extends z.ZodType>(schema: T, input: unknown): z.infer<T> {
  const result = schema.safeParse(input);
  if (!result.success) {
    throw new AppError("BAD_REQUEST", z.prettifyError(result.error));
  }
  return result.data;
}
