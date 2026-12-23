import { describe, expect, it } from "vitest";
import { imageUrl } from "../../src/catalog/images";

describe("imageUrl", () => {
  it("builds TCGdex's low-resolution image URL from cards.image_path", () => {
    expect(imageUrl("en/sv/sv08/238", true)).toBe(
      "https://assets.tcgdex.net/en/sv/sv08/238/low.webp",
    );
  });

  it("returns null (a placeholder) when images are switched off", () => {
    expect(imageUrl("en/sv/sv08/238", false)).toBeNull();
  });

  it("returns null when the card has no image", () => {
    expect(imageUrl(null, true)).toBeNull();
  });
});
