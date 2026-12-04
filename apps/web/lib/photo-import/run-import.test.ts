import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { addToCollection } from "@/lib/server/add-to-collection";
import { PHOTO_MAX_BYTES, runImport } from "./run-import";

const HEIC_FIXTURE =
  "/cursor/stores/bc-1846af92-da40-407f-a1fb-e3c8a61be1cc/media/IMG_8536.HEIC";

type Row = Record<string, unknown>;

const { tables, controls, supabaseAdmin } = vi.hoisted(() => {
  const tables = {
    fragrances: [] as Row[],
    collection_items: [] as Row[],
    photo_import_quota: [] as Row[],
  };
  const controls = {
    failFragranceRead: false,
    upsertsBeforeError: null as number | null,
    ilike: [] as Array<{ column: string; pattern: string }>,
  };

  function like(value: string, pattern: string): boolean {
    const source = pattern
      .replace(/[.+?^${}()|[\]\\]/g, "\\$&")
      .replace(/%/g, ".*")
      .replace(/_/g, ".");
    return new RegExp(`^${source}$`, "i").test(value);
  }

  class Builder {
    private filters: Array<{
      type: "eq" | "ilike" | "gte";
      column: string;
      value: unknown;
    }> = [];
    private op: "select" | "insert" | "upsert" | "delete" = "select";
    private payload: Row | null = null;
    private single = false;
    private head = false;

    constructor(private table: keyof typeof tables) {}

    select(_columns?: string, options?: { count?: "exact"; head?: boolean }) {
      if (options?.head) this.head = true;
      return this;
    }

    eq(column: string, value: unknown) {
      this.filters.push({ type: "eq", column, value });
      return this;
    }

    ilike(column: string, pattern: string) {
      controls.ilike.push({ column, pattern });
      this.filters.push({ type: "ilike", column, value: pattern });
      return this;
    }

    gte(column: string, value: unknown) {
      this.filters.push({ type: "gte", column, value });
      return this;
    }

    order() {
      return this;
    }

    limit() {
      return this;
    }

    maybeSingle() {
      this.single = true;
      return this;
    }

    insert(row: Row) {
      this.op = "insert";
      this.payload = { ...row };
      return this;
    }

    upsert(row: Row) {
      this.op = "upsert";
      this.payload = { ...row };
      return this;
    }

    delete() {
      this.op = "delete";
      return this;
    }

    then(
      resolve: (value: unknown) => unknown,
      reject?: (reason: unknown) => unknown,
    ) {
      return Promise.resolve(this.execute()).then(resolve, reject);
    }

    private matches(row: Row): boolean {
      return this.filters.every((filter) => {
        const current = row[filter.column];
        if (filter.type === "eq") {
          return current === filter.value || String(current) === String(filter.value);
        }
        if (filter.type === "gte") return String(current) >= String(filter.value);
        return like(String(current ?? ""), String(filter.value));
      });
    }

    private execute() {
      const rows = tables[this.table];
      if (
        this.table === "fragrances" &&
        this.op === "select" &&
        controls.failFragranceRead
      ) {
        return {
          data: null,
          error: { message: "column fragrances.id does not exist" },
          count: null,
        };
      }

      if (this.op === "insert") {
        const row = {
          requested_at: new Date().toISOString(),
          ...this.payload,
        };
        rows.push(row);
        return { data: [row], error: null, count: null };
      }

      if (this.op === "upsert") {
        if (
          controls.upsertsBeforeError != null &&
          controls.upsertsBeforeError <= 0
        ) {
          return {
            data: null,
            error: { message: "column collection_items.affinity does not exist" },
            count: null,
          };
        }
        if (controls.upsertsBeforeError != null) {
          controls.upsertsBeforeError -= 1;
        }
        const existing = rows.find(
          (row) =>
            row.user_id === this.payload?.user_id &&
            row.fragrance_id === this.payload?.fragrance_id,
        );
        if (existing) Object.assign(existing, this.payload);
        else rows.push({ id: rows.length + 1, ...this.payload });
        return { data: null, error: null, count: null };
      }

      if (this.op === "delete") {
        for (let index = rows.length - 1; index >= 0; index -= 1) {
          if (this.matches(rows[index])) rows.splice(index, 1);
        }
        return { data: null, error: null, count: null };
      }

      const matched = rows.filter((row) => this.matches(row));
      if (this.single) {
        return { data: matched[0] ?? null, error: null, count: matched.length };
      }
      if (this.head) {
        return { data: null, error: null, count: matched.length };
      }
      return { data: matched, error: null, count: matched.length };
    }
  }

  return {
    tables,
    controls,
    supabaseAdmin: {
      from(table: keyof typeof tables) {
        return new Builder(table);
      },
      rpc(name: string) {
        throw new Error(`unexpected rpc ${name}`);
      },
    },
  };
});

vi.mock("@/lib/server/supabase-admin", () => ({ supabaseAdmin }));

vi.mock("@/lib/server/device-profile", () => ({
  getOrCreateDeviceProfile: vi.fn(async () => ({ id: "user-1" })),
}));

function fragrance(partial: Row): Row {
  return {
    id: 7,
    url: null,
    perfume: "Sauvage",
    brand: "Dior",
    country: null,
    gender: "men",
    rating_value: 0,
    rating_count: 10,
    year: 2015,
    top_notes: null,
    middle_notes: null,
    base_notes: null,
    perfumer1: null,
    perfumer2: null,
    main_accord_1: "fresh spicy",
    main_accord_2: null,
    main_accord_3: null,
    main_accord_4: null,
    main_accord_5: null,
    visibility: "published",
    ...partial,
  };
}

function jpegFile(name: string, byteLength = 64): File {
  const bytes = new Uint8Array(byteLength);
  bytes[0] = 0xff;
  bytes[1] = 0xd8;
  bytes[2] = 0xff;
  return new File([bytes], name, { type: "image/jpeg" });
}

function photoRequest(files: File[], ip = "203.0.113.10"): Request {
  const form = new FormData();
  for (const file of files) form.append("photo", file);
  return new Request("http://localhost/api/collection/import", {
    method: "POST",
    headers: { "x-forwarded-for": ip },
    body: form,
  });
}

beforeEach(() => {
  tables.fragrances.length = 0;
  tables.collection_items.length = 0;
  tables.photo_import_quota.length = 0;
  controls.failFragranceRead = false;
  controls.upsertsBeforeError = null;
  controls.ilike.length = 0;
});

describe("runImport file checks", () => {
  it("rejects a photo over 4 MiB, a second file, and a non-image before Gemini", async () => {
    const generateContent = vi.fn();
    const over = jpegFile("big-shelf.jpg", PHOTO_MAX_BYTES + 1);
    const exact = jpegFile("exact-cap.jpg", PHOTO_MAX_BYTES);

    const overResponse = await runImport(photoRequest([over]), { generateContent });
    const exactResponse = await runImport(photoRequest([exact]), { generateContent });
    const second = await runImport(
      photoRequest([jpegFile("one.jpg"), jpegFile("two.jpg")]),
      { generateContent },
    );
    const notes = new File(["hello"], "notes.txt", { type: "text/plain" });
    const nonImage = await runImport(photoRequest([notes]), { generateContent });

    expect(overResponse.status).toBe(400);
    expect(exactResponse.status).toBe(400);
    expect(second.status).toBe(400);
    expect(nonImage.status).toBe(400);
    expect(await overResponse.json()).toMatchObject({
      message: expect.stringContaining("big-shelf.jpg"),
    });
    expect(await exactResponse.json()).toMatchObject({
      message: expect.stringContaining("exact-cap.jpg"),
    });
    expect(await second.json()).toMatchObject({
      message: expect.stringContaining("two.jpg"),
    });
    expect(await nonImage.json()).toMatchObject({
      message: expect.stringContaining("notes.txt"),
    });
    expect(generateContent).not.toHaveBeenCalled();
    expect(tables.photo_import_quota).toHaveLength(0);
  });

  it("passes JPEG bytes through unchanged", async () => {
    const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
    const generateContent = vi.fn(async (image: { mimeType: string; base64: string }) => {
      expect(image.mimeType).toBe("image/jpeg");
      expect(Buffer.from(image.base64, "base64")).toEqual(Buffer.from(bytes));
      return { bottles: [] };
    });

    const response = await runImport(
      photoRequest([new File([bytes], "tiny.jpg", { type: "image/jpeg" })]),
      { generateContent },
    );

    expect(response.status).toBe(200);
    expect(generateContent).toHaveBeenCalledOnce();
  });
});

describe("runImport HEIC fixture", () => {
  it("accepts the shelf HEIC and shows JPEG inlineData to generateContent", async () => {
    const original = readFileSync(HEIC_FIXTURE);
    expect(original.length).toBeLessThan(PHOTO_MAX_BYTES);
    expect(original.subarray(0, 2).toString("hex")).not.toBe("ffd8");

    const generateContent = vi.fn(
      async (image: { mimeType: string; base64: string }) => {
        expect(image.mimeType).toBe("image/jpeg");
        const jpeg = Buffer.from(image.base64, "base64");
        expect(jpeg.subarray(0, 2).toString("hex")).toBe("ffd8");
        expect(jpeg.length).toBeGreaterThan(1000);
        return { bottles: [] };
      },
    );
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
    const log = vi.spyOn(console, "log").mockImplementation(() => {});

    const response = await runImport(
      photoRequest([
        new File([original], "IMG_8536.HEIC", { type: "image/heic" }),
      ]),
      { generateContent },
    );

    expect(response.status).toBe(200);
    expect(generateContent).toHaveBeenCalledOnce();
    const logged = [...errorLog.mock.calls, ...log.mock.calls]
      .flat()
      .map(String)
      .join("\n");
    expect(logged).not.toContain("ffd8");
    expect(logged.length).toBeLessThan(200);
    errorLog.mockRestore();
    log.mockRestore();
  }, 20_000);
});

describe("runImport decisions", () => {
  it("adds one valid auto bottle, skips the invalid item, and omits affinity", async () => {
    tables.fragrances.push(fragrance({ id: 7, perfume: "Sauvage", brand: "Dior" }));
    const generateContent = vi.fn(async () => ({
      bottles: [
        { brand: "Dior", name: "Sauvage", confidence: 0.95 },
        { brand: "DROP_ME_INVALID", name: "", confidence: 0.2 },
        { name: "DROP_ME_INVALID" },
      ],
    }));
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    const response = await runImport(photoRequest([jpegFile("shelf.jpg")]), {
      generateContent,
    });
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.added).toHaveLength(1);
    expect(body.added[0]).toMatchObject({
      id: 7,
      perfume: "Sauvage",
      brand: "Dior",
      ratingValue: 0,
      mainAccord1: "fresh spicy",
    });
    expect(body.unmatched).toEqual([]);
    expect(tables.collection_items).toHaveLength(1);
    expect(tables.collection_items[0]).toMatchObject({
      user_id: "user-1",
      fragrance_id: 7,
    });
    expect(tables.collection_items[0]).not.toHaveProperty("affinity");
    expect(controls.ilike.length).toBeGreaterThan(0);
    expect(controls.ilike.every((call) => call.column === "perfume")).toBe(true);
    expect(
      controls.ilike.some((call) => call.pattern.toLowerCase().includes("dior sauvage")),
    ).toBe(false);
    const logged = [...errorLog.mock.calls, ...log.mock.calls, ...warn.mock.calls]
      .flat()
      .map(String)
      .join("\n");
    expect(logged).not.toContain("DROP_ME_INVALID");
    errorLog.mockRestore();
    log.mockRestore();
    warn.mockRestore();
  });

  it("does not add when generateContent fails with HTTP 500", async () => {
    const generateContent = vi.fn(async () => {
      throw new Error("Gemini request failed (500)");
    });
    const add = vi.fn();

    const response = await runImport(photoRequest([jpegFile("shelf.jpg")]), {
      generateContent,
      addToCollection: add,
    });

    expect(response.status).toBe(500);
    expect(await response.json()).toMatchObject({
      message: "Couldn't read this photo.",
    });
    expect(add).not.toHaveBeenCalled();
    expect(tables.photo_import_quota).toHaveLength(1);
    expect(tables.collection_items).toHaveLength(0);
  });

  it("returns 429 on the ninth quota row and leaves eight rows in the table", async () => {
    const ip = "203.0.113.50";
    const ipHash = createHash("sha256").update(ip).digest("hex");
    const earlier = new Date(Date.now() - 60_000).toISOString();
    for (let index = 0; index < 8; index += 1) {
      tables.photo_import_quota.push({
        ip_hash: ipHash,
        requested_at: earlier,
      });
    }
    const generateContent = vi.fn();

    const response = await runImport(photoRequest([jpegFile("ninth.jpg")], ip), {
      generateContent,
    });

    expect(response.status).toBe(429);
    expect(await response.json()).toMatchObject({ message: "Try again later." });
    expect(generateContent).not.toHaveBeenCalled();
    expect(tables.photo_import_quota).toHaveLength(8);
    expect(tables.photo_import_quota.every((row) => row.ip_hash === ipHash)).toBe(
      true,
    );
    expect(tables.photo_import_quota.some((row) => row.ip_hash === ip)).toBe(false);
  });

  it("adds nothing when the catalog lookup throws", async () => {
    controls.failFragranceRead = true;
    const add = vi.fn();
    const generateContent = vi.fn(async () => ({
      bottles: [{ brand: "Dior", name: "Sauvage", confidence: 0.95 }],
    }));

    const response = await runImport(photoRequest([jpegFile("shelf.jpg")]), {
      generateContent,
      addToCollection: add,
    });
    const body = await response.json();

    expect(response.status).toBe(500);
    expect(body.added).toEqual([]);
    expect(body.message).toBe("Couldn't read this photo.");
    expect(body.message).not.toContain("does not exist");
    expect(add).not.toHaveBeenCalled();
  });

  it("keeps a committed add when a later add fails and does not delete it", async () => {
    tables.fragrances.push(
      fragrance({ id: 7, perfume: "Sauvage", brand: "Dior" }),
      fragrance({
        id: 8,
        perfume: "Bleu de Chanel",
        brand: "Chanel",
        main_accord_1: "woody",
      }),
    );
    controls.upsertsBeforeError = 1;
    const generateContent = vi.fn(async () => ({
      bottles: [
        { brand: "Dior", name: "Sauvage", confidence: 0.96 },
        { brand: "Chanel", name: "Chanel Bleu de Chanel", confidence: 0.97 },
      ],
    }));

    const response = await runImport(photoRequest([jpegFile("pair.jpg")]), {
      generateContent,
    });
    const body = await response.json();

    expect(response.status).toBe(500);
    expect(body.added).toHaveLength(1);
    expect(body.added[0].id).toBe(7);
    expect(body.message).toBe("Couldn't add that fragrance.");
    expect(body.message).not.toContain("does not exist");
    expect(tables.collection_items).toHaveLength(1);
    expect(tables.collection_items[0]).toMatchObject({ fragrance_id: 7 });
  });
});

describe("addToCollection", () => {
  it("rejects a provisional id that is not already owned", async () => {
    tables.fragrances.push(
      fragrance({
        id: 3,
        perfume: "Custom Oud",
        brand: "House",
        visibility: "provisional",
      }),
    );

    const result = await addToCollection({ userId: "user-1", fragranceId: 3 });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.status).toBe(400);
      expect(result.message).toBe(
        "Custom fragrances are added when you submit them for review.",
      );
    }
    expect(tables.collection_items).toHaveLength(0);
  });
});

describe("import route source", () => {
  it("caps duration at 60s and does not use the in-memory limiter or embeddings", () => {
    const route = readFileSync(
      new URL("../../app/api/collection/import/route.ts", import.meta.url),
      "utf8",
    );
    const source = readFileSync(new URL("./run-import.ts", import.meta.url), "utf8");

    expect(route).toContain("export const maxDuration = 60");
    expect(route).not.toMatch(/export const runtime/);
    expect(route).toContain("runImport");
    expect(source).toContain("GEMINI_VISION_MODEL");
    expect(source).toContain("gemini-3.5-flash");
    expect(source).not.toContain("GEMINI_MODEL");
    expect(source).not.toContain("rateLimit");
    expect(source).not.toContain("match_fragrances");
    expect(source).not.toMatch(/from ["']sharp["']/);
    expect(source).not.toContain("keepMetadata");
    expect(source).not.toMatch(/console\./);
    expect(source).toContain("photo_import_quota");
    expect(source).toContain("clientIpFromRequest");
    expect(source).toContain("heic-decode");
    expect(source).toContain("jpeg-js");
  });
});
