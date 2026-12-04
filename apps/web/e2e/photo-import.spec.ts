import { expect, test, type Page, type Route } from "@playwright/test";

const bleu = fragrance(42, "Bleu de Chanel", "Chanel");
const sauvage = fragrance(7, "Sauvage", "Dior");
const elixir = fragrance(8, "Sauvage Elixir", "Dior");
const liam = fragrance(9, "Liam", "Lattafa");

test.beforeEach(async ({ page }) => {
  await page.route("**/api/auth/session", (route) =>
    route.fulfill({
      json: {
        isAuthenticated: false,
        isAdmin: false,
        email: null,
        profileId: "device-test",
        profile: {
          likedAccords: [],
          dislikedAccords: [],
          likedBrands: [],
          dislikedBrands: [],
        },
      },
    }),
  );
  await page.route(
    (url) => url.pathname.startsWith("/api/wears"),
    (route) => route.fulfill({ json: { wears: [], events: [] } }),
  );
});

test("health names the vision model apart from the recommendation model", async ({
  request,
}) => {
  const response = await request.get("/api/health");
  expect(response.ok()).toBeTruthy();
  const body = (await response.json()) as {
    checks: { geminiModel: string; geminiVisionModel: string; geminiApiKey: boolean };
    warnings: string[];
  };
  expect(body.checks.geminiVisionModel).toBe("gemini-3.5-flash");
  expect(body.checks.geminiModel).toBeTruthy();
  const warning = body.warnings.join(" ");
  expect(warning).toContain("GEMINI_VISION_MODEL");
  expect(warning).toContain("GEMINI_MODEL");
  expect(warning).toContain(body.checks.geminiVisionModel);
  expect(warning).toContain(body.checks.geminiModel);
  if (!body.checks.geminiApiKey) {
    expect(warning).toContain("Photo import is unavailable");
  }
});

test("import screen states the cap before the file control", async ({ page }) => {
  await page.goto("/collection/import");
  const cap = page.getByText("One photo. Up to 6 bottles.");
  const privacy = page.getByText(
    "This photo is sent to Gemini to read labels and is not saved.",
  );
  const input = page.getByLabel("Collection photo");
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(cap).toBeVisible();
  await expect(privacy).toBeVisible();
  await expect(input).toBeVisible();
  expect(
    await cap.evaluate((node) => {
      const file = document.getElementById(
        (node.ownerDocument.querySelector("input[type=file]") as HTMLInputElement)
          .id,
      );
      return Boolean(file && node.compareDocumentPosition(file) & Node.DOCUMENT_POSITION_FOLLOWING);
    }),
  ).toBe(true);
  await expect(input).toHaveAttribute("capture", "environment");
  const multiple = await input.getAttribute("multiple");
  expect(multiple).toBeNull();
  await page.screenshot({
    path: "/opt/cursor/artifacts/photo-import-idle-mobile.png",
    fullPage: true,
  });
});

test("oversized photo is named and never uploaded", async ({ page }) => {
  let imported = 0;
  await page.route("**/api/collection/import", () => {
    imported += 1;
  });
  await page.goto("/collection/import");
  await page.getByLabel("Collection photo").setInputFiles({
    name: "shelf.jpg",
    mimeType: "image/jpeg",
    buffer: Buffer.alloc(4 * 1024 * 1024, 1),
  });
  await expect(page.getByText("shelf.jpg must be under 4 MB.")).toBeVisible();
  expect(imported).toBe(0);
});

test("review add, skip, arrows, and unmatched links", async ({ page }) => {
  const collectionPosts: unknown[] = [];
  await page.route("**/api/collection/import", (route) =>
    route.fulfill({
      json: {
        added: [bleu],
        alreadyOwned: [sauvage],
        review: [
          {
            detected: { brand: "Dior", name: "Sauvage Elixir", confidence: 0.72 },
            candidate: elixir,
          },
          {
            detected: { brand: "Lattafa", name: "Liam", confidence: 0.66 },
            candidate: liam,
          },
        ],
        unmatched: [
          { brand: "YSL", name: "", confidence: 0.8 },
          { brand: "Lattafa", name: "Liam Grey", confidence: 0.4 },
        ],
      },
    }),
  );
  await page.route("**/api/collection", async (route) => {
    if (route.request().method() !== "POST") {
      await route.fallback();
      return;
    }
    collectionPosts.push(route.request().postDataJSON());
    await route.fulfill({ status: 201, json: { ok: true } });
  });

  await page.goto("/collection/import");
  await page.getByLabel("Collection photo").setInputFiles({
    name: "shelf.jpg",
    mimeType: "image/jpeg",
    buffer: Buffer.from([0xff, 0xd8, 0xff, 0xd9]),
  });

  await expect(page.getByRole("region", { name: "Added" })).toContainText(
    "Bleu de Chanel",
  );
  await expect(
    page.getByRole("region", { name: "Already in your collection" }),
  ).toContainText("Sauvage");
  await expect(page.getByRole("region", { name: "Review match" })).toContainText(
    "Sauvage Elixir",
  );
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({
    path: "/opt/cursor/artifacts/photo-import-review-mobile.png",
    fullPage: true,
  });

  await page.getByRole("button", { name: "Skip" }).click();
  await expect(page.getByRole("region", { name: "Review match" })).toContainText(
    "Liam",
  );
  expect(collectionPosts).toEqual([]);

  await page.keyboard.press("ArrowLeft");
  await expect(page.getByRole("region", { name: "Review match" })).toHaveCount(0);
  expect(collectionPosts).toEqual([]);

  await uploadReview(page, [elixir]);
  await page.keyboard.press("ArrowRight");
  await expect.poll(() => collectionPosts).toEqual([{ fragranceId: elixir.id }]);
  await expect(page.getByRole("region", { name: "Added" })).toContainText(
    "Sauvage Elixir",
  );

  await expect(page.getByRole("link", { name: "Search the catalog" })).toHaveAttribute(
    "href",
    "/collection/search",
  );
  const custom = page.getByRole("link", { name: "Create a custom fragrance" });
  await expect(custom).toHaveAttribute(
    "href",
    `/submit?q=${encodeURIComponent("Liam Grey by Lattafa")}`,
  );
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({
    path: "/opt/cursor/artifacts/photo-import-done-mobile.png",
    fullPage: true,
  });
});

test("unreadable photo shows the closer-label sentence", async ({ page }) => {
  await page.route("**/api/collection/import", (route: Route) =>
    route.fulfill({
      json: {
        added: [],
        alreadyOwned: [],
        review: [],
        unmatched: [],
        message: "Couldn't read any labels. Move closer so the name is sharp.",
      },
    }),
  );
  await page.goto("/collection/import");
  await page.getByLabel("Collection photo").setInputFiles({
    name: "blur.jpg",
    mimeType: "image/jpeg",
    buffer: Buffer.from([0xff, 0xd8, 0xff, 0xd9]),
  });
  await expect(
    page.getByRole("status"),
  ).toHaveText("Couldn't read any labels. Move closer so the name is sharp.");
});

test("collection header and empty state link to import", async ({ page }) => {
  await page.route("**/api/collection", async (route) => {
    const url = route.request().url();
    if (route.request().method() === "GET" && !url.includes("/import")) {
      await route.fulfill({ json: { items: [] } });
      return;
    }
    await route.fallback();
  });
  await page.goto("/collection");
  await expect(page.getByRole("link", { name: "Import from photo" }).first()).toBeVisible();
  await expect(page.getByText("Your collection is empty")).toBeVisible({
    timeout: 15_000,
  });
  await expect(page.getByText("Couldn't load your collection.")).toHaveCount(0);
  await expect(
    page.getByRole("link", { name: "Import from photo" }),
  ).toHaveCount(2);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.screenshot({
    path: "/opt/cursor/artifacts/collection-empty-desktop.png",
    fullPage: true,
  });
});

async function uploadReview(page: Page, cards: ReturnType<typeof fragrance>[]) {
  await page.unroute("**/api/collection/import");
  await page.route("**/api/collection/import", (route) =>
    route.fulfill({
      json: {
        added: [bleu],
        alreadyOwned: [],
        review: cards.map((candidate) => ({
          detected: {
            brand: candidate.brand,
            name: candidate.perfume,
            confidence: 0.7,
          },
          candidate,
        })),
        unmatched: [
          { brand: "YSL", name: "", confidence: 0.8 },
          { brand: "Lattafa", name: "Liam Grey", confidence: 0.4 },
        ],
      },
    }),
  );
  await page.getByLabel("Collection photo").setInputFiles({
    name: "again.jpg",
    mimeType: "image/jpeg",
    buffer: Buffer.from([0xff, 0xd8, 0xff, 0xd9]),
  });
  await expect(page.getByRole("region", { name: "Review match" })).toContainText(
    cards[0].perfume,
  );
}

function fragrance(id: number, perfume: string, brand: string) {
  return {
    id,
    url: null,
    perfume,
    brand,
    country: null,
    gender: "unisex" as const,
    ratingValue: 4.1,
    ratingCount: 12,
    year: 2018,
    topNotes: null,
    middleNotes: null,
    baseNotes: null,
    perfumer1: null,
    perfumer2: null,
    mainAccord1: "woody",
    mainAccord2: null,
    mainAccord3: null,
    mainAccord4: null,
    mainAccord5: null,
    visibility: "published" as const,
  };
}
