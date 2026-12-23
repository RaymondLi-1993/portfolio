import { describe, expect, it } from "vitest";
import { z } from "zod";
import { AppError } from "../../src/errors/app-error";
import { parseInput } from "../../src/routes/validate";

const query = z.object({ q: z.string().trim().min(2) });

describe("parseInput", () => {
  it("returns the parsed value", () => {
    expect(parseInput(query, { q: "  umbreon  " })).toEqual({ q: "umbreon" });
  });

  it("throws a BAD_REQUEST AppError that names the field", () => {
    let caught: unknown;
    try {
      parseInput(query, { q: "u" });
    } catch (e) {
      caught = e;
    }

    expect(caught).toBeInstanceOf(AppError);
    expect((caught as AppError).code).toBe("BAD_REQUEST");
    expect((caught as AppError).message).toContain("q");
  });
});
