import { scoreCatalogMatch, tokenMatchesText } from "../catalog-search";
import {
  AUTO_CONFIDENCE,
  AUTO_SCORE,
  BRAND_MATCH_AUTO_SCORE,
  FLANKER_RATIO,
  REVIEW_CONFIDENCE,
  type ClassifiedBottle,
  type DetectedBottle,
  type PhotoCatalogRow,
} from "./types";

/**
 * Strip a detected house name off a label before catalog scoring.
 * Whole tokens only, case-insensitive. One side only: a leading brand
 * wins and the trailing house word on the remainder stays.
 */
export function stripBrandFromName(brand: string, name: string): string {
  const trimmedName = name.trim().replace(/\s+/g, " ");
  const trimmedBrand = brand.trim().replace(/\s+/g, " ");
  if (!trimmedName) return "";
  if (!trimmedBrand) return trimmedName;

  const nameLower = trimmedName.toLowerCase();
  const brandLower = trimmedBrand.toLowerCase();
  if (nameLower === brandLower) return "";

  if (
    nameLower.startsWith(`${brandLower} `) ||
    nameLower.startsWith(`${brandLower}-`)
  ) {
    return trimmedName.slice(brandLower.length).replace(/^[\s-]+/, "").trim();
  }

  if (
    nameLower.endsWith(` ${brandLower}`) ||
    nameLower.endsWith(`-${brandLower}`)
  ) {
    return trimmedName
      .slice(0, trimmedName.length - brandLower.length)
      .replace(/[\s-]+$/, "")
      .trim();
  }

  return trimmedName;
}

function unmatched(query: string): ClassifiedBottle {
  return { outcome: "unmatched", query, candidate: null, score: null };
}

function brandWasRead(brand: string): boolean {
  return brand.trim().length > 0;
}

/** True when the catalog house matches the brand that was read. */
function catalogBrandMatches(detectedBrand: string, rowBrand: string): boolean {
  const token = detectedBrand.trim().replace(/\s+/g, " ").toLowerCase();
  if (!token) return false;
  return tokenMatchesText(token, rowBrand.toLowerCase());
}

function isPublished(row: PhotoCatalogRow): boolean {
  return row.visibility !== "provisional";
}

function ratingOf(row: PhotoCatalogRow): number {
  return row.rating_value ?? row.ratingValue ?? 0;
}

/**
 * Classify one detected bottle against published catalog rows.
 * Scores the stripped perfume name only.
 */
export function classifyBottle(
  detected: DetectedBottle,
  rows: readonly PhotoCatalogRow[],
  ownedIds: ReadonlySet<number>,
): ClassifiedBottle {
  const query = stripBrandFromName(detected.brand, detected.name);
  if (query.length < 2) return unmatched(query);

  const brandRead = brandWasRead(detected.brand);
  const hits = rows
    .filter(isPublished)
    .filter(
      (row) => !brandRead || catalogBrandMatches(detected.brand, row.brand),
    )
    .map((row) => ({ row, score: scoreCatalogMatch(query, row) }))
    .filter((hit) => hit.score > 0)
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return ratingOf(b.row) - ratingOf(a.row);
    });

  const top = hits[0];
  if (!top) return unmatched(query);

  if (
    !Number.isFinite(detected.confidence) ||
    detected.confidence < REVIEW_CONFIDENCE
  ) {
    return unmatched(query);
  }

  if (ownedIds.has(top.row.id)) {
    return {
      outcome: "alreadyOwned",
      query,
      candidate: top.row,
      score: top.score,
    };
  }

  const second = hits[1]?.score;
  const brandMatched = catalogBrandMatches(detected.brand, top.row.brand);
  const scoreClears =
    top.score >= AUTO_SCORE ||
    (brandMatched && top.score >= BRAND_MATCH_AUTO_SCORE);
  const secondIsClose =
    second != null && second >= top.score * FLANKER_RATIO;

  if (
    detected.confidence >= AUTO_CONFIDENCE &&
    scoreClears &&
    !secondIsClose
  ) {
    return { outcome: "auto", query, candidate: top.row, score: top.score };
  }

  return { outcome: "review", query, candidate: top.row, score: top.score };
}
