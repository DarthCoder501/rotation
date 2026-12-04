import type { Fragrance } from "@/lib/types/fragrance";

export interface DetectedLabel {
  brand: string;
  name: string;
  confidence: number;
}

export interface PhotoImportReview {
  detected: DetectedLabel;
  candidate: Fragrance;
}

export interface PhotoImportResponse {
  added: Fragrance[];
  alreadyOwned: Fragrance[];
  review: PhotoImportReview[];
  unmatched: DetectedLabel[];
  message?: string;
}

/** Same cap as the server route, so a too-large file is named before upload. */
export const PHOTO_MAX_BYTES = 4 * 1024 * 1024;

export async function importCollectionPhoto(
  file: File,
): Promise<PhotoImportResponse> {
  const body = new FormData();
  body.set("photo", file);

  const res = await fetch("/api/collection/import", {
    method: "POST",
    body,
  });
  const payload = (await res.json().catch(() => ({}))) as PhotoImportResponse & {
    message?: string;
  };

  if (!res.ok) {
    throw new Error(payload.message ?? `Photo import failed (${res.status})`);
  }

  return {
    added: payload.added ?? [],
    alreadyOwned: payload.alreadyOwned ?? [],
    review: payload.review ?? [],
    unmatched: payload.unmatched ?? [],
    message: payload.message,
  };
}
