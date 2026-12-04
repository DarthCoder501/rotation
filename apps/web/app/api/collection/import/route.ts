import { NextRequest } from "next/server";
import { runImport } from "@/lib/photo-import/run-import";

export const maxDuration = 60;

export async function POST(req: NextRequest) {
  return runImport(req);
}
