import { NextResponse } from "next/server";
import { isQueryEmbeddingConfigured } from "@/lib/server/embed-query";

/**
 * Lightweight readiness probe for Vercel / uptime checks.
 * Does not expose secret values — only whether required env vars are present.
 */
export async function GET() {
  const geminiModel = process.env.GEMINI_MODEL?.trim() || "gemini-3.5-flash";
  const geminiVisionModel =
    process.env.GEMINI_VISION_MODEL?.trim() || "gemini-3.5-flash";

  const checks = {
    supabaseUrl: Boolean(process.env.NEXT_PUBLIC_SUPABASE_URL?.trim()),
    supabaseAnonKey: Boolean(process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim()),
    supabaseServiceRole: Boolean(
      process.env.SUPABASE_SERVICE_ROLE_KEY?.trim(),
    ),
    geminiApiKey: Boolean(process.env.GEMINI_API_KEY?.trim()),
    geminiModel,
    geminiVisionModel,
    hfToken: isQueryEmbeddingConfigured(),
  };

  const requiredOk =
    checks.supabaseUrl &&
    checks.supabaseAnonKey &&
    checks.supabaseServiceRole;

  return NextResponse.json(
    {
      ok: requiredOk,
      service: "rotation-web",
      checks,
      warnings: [
        ...(!checks.geminiApiKey
          ? [
              "GEMINI_API_KEY missing — narratives fall back to ranker pick. Photo import is unavailable.",
            ]
          : []),
        `Photo import uses GEMINI_VISION_MODEL (${geminiVisionModel}), separate from GEMINI_MODEL (${geminiModel}).`,
        ...(!checks.hfToken
          ? [
              "HF_TOKEN missing — catalog search is keyword-only (no semantic / vibe queries)",
            ]
          : []),
      ],
    },
    {
      status: requiredOk ? 200 : 503,
      headers: { "Cache-Control": "no-store" },
    },
  );
}
