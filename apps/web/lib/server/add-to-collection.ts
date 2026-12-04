import { toUserFacingMessage } from "@/lib/api/user-facing-error";
import {
  fragranceSelect,
  mapFragrance,
  type FragranceRow,
} from "@/lib/server/fragrance-mapper";
import { supabaseAdmin } from "@/lib/server/supabase-admin";
import type { Fragrance } from "@/lib/types/fragrance";

export type AddToCollectionInput = {
  userId: string;
  fragranceId: number;
  /** Omitted by photo import. Swipe-right may pass 0–100. */
  affinity?: number | null;
};

export type AddToCollectionResult =
  | { ok: true; fragrance: Fragrance; affinity: number | null }
  | { ok: false; status: number; message: string };

/**
 * Published-catalog add shared by swipe-right and photo import.
 * Affinity is written only when the caller passes a number.
 */
export async function addToCollection(
  input: AddToCollectionInput,
): Promise<AddToCollectionResult> {
  const affinity =
    input.affinity == null || !Number.isFinite(input.affinity)
      ? null
      : Math.round(input.affinity);

  const { data: fragrance, error: fragranceError } = await supabaseAdmin
    .from("fragrances")
    .select(fragranceSelect)
    .eq("id", input.fragranceId)
    .maybeSingle();

  if (fragranceError) {
    return {
      ok: false,
      status: 500,
      message: toUserFacingMessage(
        fragranceError.message,
        "Couldn't verify that fragrance.",
      ),
    };
  }

  if (!fragrance) {
    return { ok: false, status: 404, message: "Fragrance not found." };
  }

  const row = fragrance as FragranceRow;

  // Public add path is for published catalog only.
  // Provisional (Custom) items are added via submit; allow affinity updates if already owned.
  if (row.visibility === "provisional") {
    const { data: owned } = await supabaseAdmin
      .from("collection_items")
      .select("id")
      .eq("user_id", input.userId)
      .eq("fragrance_id", input.fragranceId)
      .maybeSingle();

    if (!owned) {
      return {
        ok: false,
        status: 400,
        message:
          "Custom fragrances are added when you submit them for review.",
      };
    }
  }

  const payload: Record<string, unknown> = {
    user_id: input.userId,
    fragrance_id: input.fragranceId,
  };
  if (affinity !== null) {
    payload.affinity = affinity;
  }

  let { error: upsertError } = await supabaseAdmin
    .from("collection_items")
    .upsert(payload, { onConflict: "user_id,fragrance_id" });

  // Affinity column may not exist until migration 003 — retry without it.
  if (
    upsertError &&
    affinity !== null &&
    /affinity|column/i.test(upsertError.message)
  ) {
    const retry = await supabaseAdmin.from("collection_items").upsert(
      {
        user_id: input.userId,
        fragrance_id: input.fragranceId,
      },
      { onConflict: "user_id,fragrance_id" },
    );
    upsertError = retry.error;
  }

  if (upsertError) {
    return {
      ok: false,
      status: 500,
      message: toUserFacingMessage(
        upsertError.message,
        "Couldn't add that fragrance.",
      ),
    };
  }

  return { ok: true, fragrance: mapFragrance(row), affinity };
}
