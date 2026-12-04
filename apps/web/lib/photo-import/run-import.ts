import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { encode as encodeJpeg } from "jpeg-js";
import heicDecode from "heic-decode";
import { toUserFacingMessage } from "@/lib/api/user-facing-error";
import { buildCatalogSearchPatterns } from "@/lib/catalog-search";
import { clientIpFromRequest } from "@/lib/rate-limit";
import {
  addToCollection,
  type AddToCollectionInput,
  type AddToCollectionResult,
} from "@/lib/server/add-to-collection";
import { getOrCreateDeviceProfile } from "@/lib/server/device-profile";
import {
  fragranceSelect,
  mapFragrance,
  type FragranceRow,
} from "@/lib/server/fragrance-mapper";
import { supabaseAdmin } from "@/lib/server/supabase-admin";
import type { Fragrance } from "@/lib/types/fragrance";
import { classifyBottle, stripBrandFromName } from "./classify";
import type { DetectedBottle, PhotoCatalogRow } from "./types";

/** At or over this size the photo is rejected before Gemini. */
export const PHOTO_MAX_BYTES = 4 * 1024 * 1024;

const QUOTA_LIMIT = 8;
const QUOTA_WINDOW_MS = 60 * 60 * 1000;
const READ_FAILED = "Couldn't read this photo.";
const NO_LABELS = "Couldn't read any labels. Move closer so the name is sharp.";
const QUOTA_MESSAGE = "Try again later.";

const LABEL_PROMPT = [
  "Read the fragrance bottles in this photo.",
  "Return at most 6 bottles you can actually see.",
  "brand is the house name as printed. name is the perfume name as printed.",
  "confidence is a number from 0 to 1.",
  "If the label shows only a brand, set name to that brand.",
  "Do not expand abbreviations and do not invent bottles.",
].join(" ");

const BOTTLE_SCHEMA = {
  type: "OBJECT",
  properties: {
    bottles: {
      type: "ARRAY",
      maxItems: 6,
      items: {
        type: "OBJECT",
        properties: {
          brand: { type: "STRING" },
          name: { type: "STRING" },
          confidence: { type: "NUMBER" },
        },
        required: ["brand", "name", "confidence"],
      },
    },
  },
  required: ["bottles"],
};

export type PreparedImage = {
  mimeType: "image/jpeg" | "image/png" | "image/webp";
  base64: string;
};

export type GenerateContent = (image: PreparedImage) => Promise<unknown>;

export type ImportDeps = {
  generateContent?: GenerateContent;
  addToCollection?: (
    input: AddToCollectionInput,
  ) => Promise<AddToCollectionResult>;
};

type ImageKind = "jpeg" | "png" | "webp" | "heic";

const MIME_KIND: Record<string, ImageKind> = {
  "image/jpeg": "jpeg",
  "image/jpg": "jpeg",
  "image/pjpeg": "jpeg",
  "image/png": "png",
  "image/webp": "webp",
  "image/heic": "heic",
  "image/heif": "heic",
  "image/heic-sequence": "heic",
  "image/heif-sequence": "heic",
};

export type ImportBody = {
  added: Fragrance[];
  alreadyOwned: Fragrance[];
  review: Array<{ detected: DetectedBottle; candidate: Fragrance }>;
  unmatched: Array<{ brand: string; name: string; confidence: number }>;
  message?: string;
};

/**
 * One photo in, catalog decisions out. File rejections happen before quota.
 * Gemini failures after the quota insert still count.
 */
export async function runImport(
  request: Request,
  deps: ImportDeps = {},
): Promise<Response> {
  const readLabels = deps.generateContent ?? generateContent;
  const add = deps.addToCollection ?? addToCollection;

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return NextResponse.json(
      { message: "Request body must be valid form data." },
      { status: 400 },
    );
  }

  const photos = form
    .getAll("photo")
    .filter((value): value is File => value instanceof File);

  if (photos.length === 0) {
    return NextResponse.json(
      { message: "Choose one photo." },
      { status: 400 },
    );
  }

  if (photos.length > 1) {
    const extra = photos[1]?.name || "another file";
    return NextResponse.json(
      { message: `Send one photo. ${extra} was also attached.` },
      { status: 400 },
    );
  }

  const photo = photos[0];
  if (!photo) {
    return NextResponse.json(
      { message: "Choose one photo." },
      { status: 400 },
    );
  }
  if (photo.size >= PHOTO_MAX_BYTES) {
    return NextResponse.json(
      { message: `${photo.name} must be under 4 MB.` },
      { status: 400 },
    );
  }

  const kind = imageKind(photo);
  if (!kind) {
    return NextResponse.json(
      {
        message: `${photo.name} must be a JPEG, PNG, WebP, or HEIC photo.`,
      },
      { status: 400 },
    );
  }

  let image: PreparedImage;
  try {
    const bytes = new Uint8Array(await photo.arrayBuffer());
    image = await toInlineImage(bytes, kind);
  } catch {
    return NextResponse.json(
      { message: `Couldn't read ${photo.name}.` },
      { status: 400 },
    );
  }

  try {
    const ipHash = createHash("sha256")
      .update(clientIpFromRequest(request))
      .digest("hex");
    const quota = await consumeQuota(ipHash);
    if (quota === "limited") {
      return NextResponse.json({ message: QUOTA_MESSAGE }, { status: 429 });
    }
  } catch (error) {
    return NextResponse.json(
      { message: toUserFacingMessage(error, READ_FAILED) },
      { status: 500 },
    );
  }

  let parsed: unknown;
  try {
    parsed = await readLabels(image);
  } catch {
    return NextResponse.json({ message: READ_FAILED }, { status: 500 });
  }

  const bottles = validateBottles(parsed);
  if (bottles === "invalid-payload") {
    return NextResponse.json({ message: READ_FAILED }, { status: 500 });
  }
  if (bottles.length === 0) {
    return NextResponse.json(emptyBody(NO_LABELS), { status: 200 });
  }

  try {
    const profile = await getOrCreateDeviceProfile();
    const ownedIds = await loadOwnedIds(profile.id);
    const decisions = await classifyBottles(bottles, ownedIds);
    return await commitDecisions(profile.id, decisions, add);
  } catch (error) {
    return NextResponse.json(
      { ...emptyBody(), message: toUserFacingMessage(error, READ_FAILED) },
      { status: 500 },
    );
  }
}

export async function generateContent(image: PreparedImage): Promise<unknown> {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error("GEMINI_API_KEY is not configured");
  }

  const model = process.env.GEMINI_VISION_MODEL ?? "gemini-3.5-flash";
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;

  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    signal: AbortSignal.timeout(50_000),
    body: JSON.stringify({
      contents: [
        {
          role: "user",
          parts: [
            { text: LABEL_PROMPT },
            {
              inlineData: {
                mimeType: image.mimeType,
                data: image.base64,
              },
            },
          ],
        },
      ],
      generationConfig: {
        temperature: 0,
        responseMimeType: "application/json",
        responseSchema: BOTTLE_SCHEMA,
      },
    }),
  });

  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw new Error("Gemini request failed");
  }

  let payload: {
    candidates?: Array<{
      content?: { parts?: Array<{ text?: string }> };
    }>;
  };
  try {
    payload = (await response.json()) as typeof payload;
  } catch {
    throw new Error("Gemini response was not valid JSON");
  }

  const text = payload.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!text) {
    throw new Error("Gemini returned an empty response");
  }

  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new Error("Gemini response was not valid JSON");
  }
}

function imageKind(file: File): ImageKind | null {
  const mime = file.type.toLowerCase().split(";")[0]?.trim() ?? "";
  const fromMime = MIME_KIND[mime];
  if (fromMime) return fromMime;
  if (mime.startsWith("image/")) return null;
  if (mime && mime !== "application/octet-stream") return null;
  return kindFromName(file.name);
}

function kindFromName(name: string): ImageKind | null {
  const lower = name.toLowerCase();
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "jpeg";
  if (lower.endsWith(".png")) return "png";
  if (lower.endsWith(".webp")) return "webp";
  if (lower.endsWith(".heic") || lower.endsWith(".heif")) return "heic";
  return null;
}

async function toInlineImage(
  bytes: Uint8Array,
  kind: ImageKind,
): Promise<PreparedImage> {
  if (kind === "heic") {
    const decoded = await heicDecode({ buffer: bytes });
    const encoded = encodeJpeg(
      { data: decoded.data, width: decoded.width, height: decoded.height },
      80,
    );
    return {
      mimeType: "image/jpeg",
      base64: Buffer.from(encoded.data).toString("base64"),
    };
  }

  const mimeType =
    kind === "png" ? "image/png" : kind === "webp" ? "image/webp" : "image/jpeg";
  return { mimeType, base64: Buffer.from(bytes).toString("base64") };
}

async function consumeQuota(ipHash: string): Promise<"ok" | "limited"> {
  const inserted = await supabaseAdmin
    .from("photo_import_quota")
    .insert({ ip_hash: ipHash })
    .select("requested_at");

  if (inserted.error) {
    throw new Error(inserted.error.message);
  }

  const requestedAt = (
    inserted.data?.[0] as { requested_at?: string } | undefined
  )?.requested_at;
  const since = new Date(Date.now() - QUOTA_WINDOW_MS).toISOString();
  const counted = await supabaseAdmin
    .from("photo_import_quota")
    .select("ip_hash", { count: "exact", head: true })
    .eq("ip_hash", ipHash)
    .gte("requested_at", since);

  if (counted.error) {
    throw new Error(counted.error.message);
  }

  if ((counted.count ?? 0) > QUOTA_LIMIT) {
    if (requestedAt) {
      await supabaseAdmin
        .from("photo_import_quota")
        .delete()
        .eq("ip_hash", ipHash)
        .eq("requested_at", requestedAt);
    }
    return "limited";
  }

  return "ok";
}

function validateBottles(parsed: unknown): DetectedBottle[] | "invalid-payload" {
  if (!parsed || typeof parsed !== "object" || !("bottles" in parsed)) {
    return "invalid-payload";
  }
  const bottles = (parsed as { bottles: unknown }).bottles;
  if (!Array.isArray(bottles)) return "invalid-payload";

  const kept: DetectedBottle[] = [];
  for (const item of bottles.slice(0, 6)) {
    const bottle = asBottle(item);
    if (bottle) kept.push(bottle);
  }
  return kept;
}

function asBottle(item: unknown): DetectedBottle | null {
  if (!item || typeof item !== "object") return null;
  const record = item as Record<string, unknown>;
  if (typeof record.brand !== "string" || typeof record.name !== "string") {
    return null;
  }
  const name = record.name.trim();
  if (!name) return null;
  if (typeof record.confidence !== "number" || !Number.isFinite(record.confidence)) {
    return null;
  }
  if (record.confidence < 0 || record.confidence > 1) return null;
  return { brand: record.brand.trim(), name, confidence: record.confidence };
}

async function loadOwnedIds(userId: string): Promise<Set<number>> {
  const { data, error } = await supabaseAdmin
    .from("collection_items")
    .select("fragrance_id")
    .eq("user_id", userId);

  if (error) throw new Error(error.message);

  return new Set(
    ((data ?? []) as Array<{ fragrance_id: number }>).map((row) =>
      Number(row.fragrance_id),
    ),
  );
}

type Decision = {
  detected: DetectedBottle;
  outcome: ReturnType<typeof classifyBottle>["outcome"];
  row: FragranceRow | null;
};

async function classifyBottles(
  bottles: DetectedBottle[],
  ownedIds: ReadonlySet<number>,
): Promise<Decision[]> {
  const decisions: Decision[] = [];
  for (const detected of bottles) {
    const query = stripBrandFromName(detected.brand, detected.name);
    const rows =
      query.length >= 2 ? await searchPublishedByName(query) : [];
    const classified = classifyBottle(
      detected,
      rows.map(toCatalogRow),
      ownedIds,
    );
    const row = classified.candidate
      ? (rows.find((candidate) => Number(candidate.id) === classified.candidate?.id) ??
        null)
      : null;
    decisions.push({ detected, outcome: classified.outcome, row });
  }
  return decisions;
}

async function searchPublishedByName(query: string): Promise<FragranceRow[]> {
  const patterns = buildCatalogSearchPatterns(query);
  if (patterns.length === 0) return [];

  const lookups = await Promise.all(
    patterns.map((pattern) =>
      supabaseAdmin
        .from("fragrances")
        .select(fragranceSelect)
        .eq("visibility", "published")
        .ilike("perfume", pattern)
        .limit(40),
    ),
  );

  const firstError = lookups.find((result) => result.error)?.error;
  if (firstError) throw new Error(firstError.message);

  const byId = new Map<number, FragranceRow>();
  for (const result of lookups) {
    for (const row of (result.data ?? []) as FragranceRow[]) {
      byId.set(Number(row.id), row);
    }
  }
  return [...byId.values()];
}

function toCatalogRow(row: FragranceRow): PhotoCatalogRow {
  return {
    id: Number(row.id),
    perfume: row.perfume,
    brand: row.brand,
    rating_value: row.rating_value,
    year: row.year,
    gender: row.gender,
    visibility: row.visibility === "provisional" ? "provisional" : "published",
  };
}

async function commitDecisions(
  userId: string,
  decisions: Decision[],
  add: NonNullable<ImportDeps["addToCollection"]>,
): Promise<Response> {
  const added: Fragrance[] = [];
  const alreadyOwned: Fragrance[] = [];
  const review: ImportBody["review"] = [];
  const unmatched: ImportBody["unmatched"] = [];
  const seenIds = new Set<number>();
  const seenUnmatched = new Set<string>();
  const pendingAdds: FragranceRow[] = [];

  for (const decision of decisions) {
    if (decision.outcome === "unmatched" || !decision.row) {
      const key = unmatchedKey(decision.detected.brand, decision.detected.name);
      if (seenUnmatched.has(key)) continue;
      seenUnmatched.add(key);
      unmatched.push({
        brand: decision.detected.brand,
        name: decision.detected.name,
        confidence: decision.detected.confidence,
      });
      continue;
    }

    const id = Number(decision.row.id);
    if (seenIds.has(id)) continue;
    seenIds.add(id);

    if (decision.outcome === "alreadyOwned") {
      alreadyOwned.push(mapFragrance(decision.row));
    } else if (decision.outcome === "review") {
      review.push({
        detected: decision.detected,
        candidate: mapFragrance(decision.row),
      });
    } else {
      pendingAdds.push(decision.row);
    }
  }

  for (const row of pendingAdds) {
    let result: AddToCollectionResult;
    try {
      result = await add({ userId, fragranceId: Number(row.id) });
    } catch (error) {
      return NextResponse.json(
        {
          added,
          alreadyOwned,
          review,
          unmatched,
          message: toUserFacingMessage(error, "Couldn't add that fragrance."),
        },
        { status: 500 },
      );
    }

    if (!result.ok) {
      return NextResponse.json(
        {
          added,
          alreadyOwned,
          review,
          unmatched,
          message: result.message,
        },
        { status: result.status },
      );
    }

    added.push(result.fragrance);
  }

  return NextResponse.json({ added, alreadyOwned, review, unmatched });
}

function unmatchedKey(brand: string, name: string): string {
  const norm = (value: string) => value.trim().toLowerCase().replace(/\s+/g, " ");
  return `${norm(brand)}\n${norm(name)}`;
}

function emptyBody(message?: string): ImportBody {
  return {
    added: [],
    alreadyOwned: [],
    review: [],
    unmatched: [],
    ...(message ? { message } : {}),
  };
}
