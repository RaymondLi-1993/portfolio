import { config } from "../config";

/** TCGdex's image host. cards.image_path is stored without it: 'en/sv/sv08/238'. */
const ASSETS_URL = "https://assets.tcgdex.net";

/**
 * The URL a client shows for a card's image, or null for "show a placeholder".
 * Every route that returns a card builds its image URL here, so the IMAGES_ENABLED switch
 * turns images off everywhere at once (CLAUDE.md "Images and IP": modest size, so `low`).
 *
 * @param imagePath cards.image_path, or null when TCGdex has no image for the card
 * @param enabled   defaults to the IMAGES_ENABLED setting (tests pass it explicitly)
 */
export function imageUrl(
  imagePath: string | null,
  enabled: boolean = config.IMAGES_ENABLED,
): string | null {
  if (!enabled || !imagePath) return null;
  return `${ASSETS_URL}/${imagePath}/low.webp`;
}
