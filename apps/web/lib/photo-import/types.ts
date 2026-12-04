/** Read-confidence floor for auto-add. */
export const AUTO_CONFIDENCE = 0.9;

/** Read-confidence floor for a review card. Below this the bottle is unmatched. */
export const REVIEW_CONFIDENCE = 0.5;

/** Top `scoreCatalogMatch` that can auto-add without a brand match. */
export const AUTO_SCORE = 1000;

/** Top score that can auto-add when the hit's brand matches the read. */
export const BRAND_MATCH_AUTO_SCORE = 800;

/**
 * When the second hit is at least this fraction of the first, the bottle
 * stays in review (flanker). A missing second hit passes.
 */
export const FLANKER_RATIO = 0.6;

export type PhotoImportOutcome =
  | "auto"
  | "review"
  | "unmatched"
  | "alreadyOwned";

/** One bottle read from a label. `confidence` is 0–1. */
export interface DetectedBottle {
  brand: string;
  name: string;
  confidence: number;
}

/**
 * Published catalog row. `visibility: "provisional"` is ignored.
 * Omitted visibility is treated as published — callers pass published rows.
 */
export interface PhotoCatalogRow {
  id: number;
  perfume: string;
  brand: string;
  rating_value?: number;
  ratingValue?: number;
  year?: number | null;
  gender?: "men" | "women" | "unisex" | null;
  visibility?: "published" | "provisional";
}

export interface ClassifiedBottle {
  outcome: PhotoImportOutcome;
  /** Perfume name passed to `scoreCatalogMatch`. Empty when the read is brand-only. */
  query: string;
  candidate: PhotoCatalogRow | null;
  score: number | null;
}
