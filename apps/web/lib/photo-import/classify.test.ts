import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { scoreCatalogMatch } from "../catalog-search";
import { classifyBottle, stripBrandFromName } from "./classify";
import {
  AUTO_CONFIDENCE,
  AUTO_SCORE,
  BRAND_MATCH_AUTO_SCORE,
  FLANKER_RATIO,
  REVIEW_CONFIDENCE,
  type PhotoCatalogRow,
} from "./types";

function row(
  partial: Pick<PhotoCatalogRow, "id" | "perfume" | "brand"> &
    Partial<PhotoCatalogRow>,
): PhotoCatalogRow {
  return { rating_value: 0, ...partial };
}

const bleu = row({ id: 1, perfume: "Bleu de Chanel", brand: "Chanel" });
const sauvage = row({ id: 2, perfume: "Sauvage", brand: "Dior" });
const sauvageElixir = row({ id: 3, perfume: "Sauvage Elixir", brand: "Dior" });

describe("photo import thresholds", () => {
  it("pins the contract cutoffs", () => {
    expect(AUTO_CONFIDENCE).toBe(0.9);
    expect(REVIEW_CONFIDENCE).toBe(0.5);
    expect(AUTO_SCORE).toBe(1000);
    expect(BRAND_MATCH_AUTO_SCORE).toBe(800);
    expect(FLANKER_RATIO).toBe(0.6);
  });
});

describe("stripBrandFromName", () => {
  it("removes a leading brand once and keeps a trailing house name", () => {
    expect(stripBrandFromName("Chanel", "Chanel Bleu de Chanel")).toBe(
      "Bleu de Chanel",
    );
    expect(stripBrandFromName("CHANEL", "chanel Bleu de Chanel")).toBe(
      "Bleu de Chanel",
    );
    expect(stripBrandFromName("Chanel", "Chanel-Bleu de Chanel")).toBe(
      "Bleu de Chanel",
    );
  });

  it("removes only a trailing brand", () => {
    expect(stripBrandFromName("Dior", "Sauvage Dior")).toBe("Sauvage");
    expect(stripBrandFromName("Dior", "Sauvage-Dior")).toBe("Sauvage");
  });

  it("does not expand or partially strip a brand token", () => {
    expect(stripBrandFromName("YSL", "YSL")).toBe("");
    expect(stripBrandFromName("Chan", "Chanel No 5")).toBe("Chanel No 5");
    expect(stripBrandFromName("Q", "Q Z")).toBe("Z");
  });
});

describe("classifyBottle", () => {
  it("scores a leading brand as the remainder, not the concatenated label", () => {
    const stripped = scoreCatalogMatch("Bleu de Chanel", bleu);
    const concatenated = scoreCatalogMatch("Chanel Bleu de Chanel", bleu);
    expect(stripped).not.toBe(concatenated);
    expect(stripped).toBeGreaterThanOrEqual(1000);

    const result = classifyBottle(
      { brand: "Chanel", name: "Chanel Bleu de Chanel", confidence: 0.95 },
      [bleu],
      new Set(),
    );

    expect(result.query).toBe("Bleu de Chanel");
    expect(result.query.endsWith("Chanel")).toBe(true);
    expect(result.query).not.toBe("Chanel Bleu de Chanel");
    expect(result.score).toBe(stripped);
    expect(result.outcome).toBe("auto");
    expect(result.candidate?.id).toBe(bleu.id);
  });

  it("scores a trailing brand as the name alone", () => {
    const result = classifyBottle(
      { brand: "Dior", name: "Sauvage Dior", confidence: 0.95 },
      [sauvage],
      new Set(),
    );

    expect(result.query).toBe("Sauvage");
    expect(result.score).toBe(scoreCatalogMatch("Sauvage", sauvage));
    expect(result.outcome).toBe("auto");
  });

  it("auto-adds a lone hit at confidence 0.90 when the score is at least 1000", () => {
    const score = scoreCatalogMatch("Sauvage", sauvage);
    expect(score).toBeGreaterThanOrEqual(1000);

    const result = classifyBottle(
      { brand: "Dior", name: "Sauvage", confidence: 0.9 },
      [sauvage],
      new Set(),
    );

    expect(result.outcome).toBe("auto");
    expect(result.score).toBe(score);
    expect(result.candidate?.id).toBe(sauvage.id);
  });

  it("sends a flanker to review when the second hit is at least 60% of the first", () => {
    const first = scoreCatalogMatch("Sauvage", sauvage);
    const second = scoreCatalogMatch("Sauvage", sauvageElixir);
    expect(second).toBeGreaterThan(0);
    expect(second / first).toBeGreaterThanOrEqual(0.6);

    const result = classifyBottle(
      { brand: "Dior", name: "Sauvage", confidence: 0.95 },
      [sauvageElixir, sauvage],
      new Set(),
    );

    expect(result.outcome).toBe("review");
    expect(result.candidate?.id).toBe(sauvage.id);
    expect(result.score).toBe(first);
  });

  it("auto-adds score >= 800 with a brand match when the second hit is missing", () => {
    const score = scoreCatalogMatch("Sauvage", sauvageElixir);
    expect(score).toBeGreaterThanOrEqual(800);
    expect(score).toBeLessThan(1000);

    const result = classifyBottle(
      { brand: "Dior", name: "Sauvage", confidence: 0.9 },
      [sauvageElixir],
      new Set(),
    );

    expect(result.outcome).toBe("auto");
    expect(result.score).toBe(score);
  });

  it("auto-adds score >= 800 with a brand match when the second hit is under 60%", () => {
    const near = row({ id: 4, perfume: "Sauvag", brand: "Dior" });
    const first = scoreCatalogMatch("Sauvage", sauvageElixir);
    const second = scoreCatalogMatch("Sauvage", near);
    expect(first).toBeGreaterThanOrEqual(800);
    expect(first).toBeLessThan(1000);
    expect(second).toBeGreaterThan(0);
    expect(second / first).toBeLessThan(0.6);

    const result = classifyBottle(
      { brand: "Dior", name: "Sauvage", confidence: 0.9 },
      [near, sauvageElixir],
      new Set(),
    );

    expect(result.outcome).toBe("auto");
    expect(result.candidate?.id).toBe(sauvageElixir.id);
  });

  it("does not auto-add score >= 800 without a brand match", () => {
    const score = scoreCatalogMatch("Sauvage", sauvageElixir);
    expect(score).toBeGreaterThanOrEqual(800);

    const unreadBrand = classifyBottle(
      { brand: "", name: "Sauvage", confidence: 0.95 },
      [sauvageElixir],
      new Set(),
    );
    expect(unreadBrand.outcome).not.toBe("auto");
    expect(unreadBrand.outcome).toBe("review");
    expect(unreadBrand.score).toBe(score);

    const otherHouse = classifyBottle(
      { brand: "Armaf", name: "Sauvage", confidence: 0.95 },
      [sauvageElixir],
      new Set(),
    );
    expect(otherHouse.outcome).not.toBe("auto");
    expect(otherHouse.outcome).toBe("unmatched");
    expect(otherHouse.candidate).toBeNull();
  });

  it("keeps a brand-matching hit ahead of a higher score from another house", () => {
    const otherHouse = row({
      id: 8,
      perfume: "Sauvage Elixir",
      brand: "Armaf",
      rating_value: 5,
    });
    const result = classifyBottle(
      { brand: "Dior", name: "Sauvage Elixir", confidence: 0.95 },
      [otherHouse, sauvageElixir],
      new Set(),
    );

    expect(scoreCatalogMatch("Sauvage Elixir", otherHouse)).toBeGreaterThan(
      scoreCatalogMatch("Sauvage Elixir", sauvageElixir),
    );
    expect(result.candidate?.id).toBe(sauvageElixir.id);
    expect(result.candidate?.brand).toBe("Dior");
  });

  it("leaves YSL / YSL unmatched and does not score Yves Saint Laurent", () => {
    const expanded = row({
      id: 11,
      perfume: "Yves Saint Laurent",
      brand: "Yves Saint Laurent",
    });

    const result = classifyBottle(
      { brand: "YSL", name: "YSL", confidence: 0.99 },
      [expanded],
      new Set(),
    );

    expect(result.outcome).toBe("unmatched");
    expect(result.query).not.toBe("Yves Saint Laurent");
    expect(result.query.toLowerCase()).not.toContain("yves");
    expect(result.query.length).toBeLessThan(2);
    expect(result.candidate).toBeNull();
  });

  it("leaves a stripped name under 2 characters unmatched", () => {
    const short = row({ id: 12, perfume: "Z", brand: "Q" });
    const result = classifyBottle(
      { brand: "Q", name: "Q Z", confidence: 0.99 },
      [short],
      new Set(),
    );

    expect(result.query).toBe("Z");
    expect(result.query.length).toBeLessThan(2);
    expect(result.outcome).toBe("unmatched");
    expect(result.candidate).toBeNull();
  });

  it("rejects confidence 0.49 on an exact hit and reviews a weak hit at 0.50", () => {
    const exact = scoreCatalogMatch("Sauvage", sauvage);
    expect(exact).toBeGreaterThanOrEqual(1000);

    const low = classifyBottle(
      { brand: "Dior", name: "Sauvage", confidence: 0.49 },
      [sauvage],
      new Set(),
    );
    expect(low.query).toBe("Sauvage");
    expect(low.outcome).toBe("unmatched");
    expect(low.candidate).toBeNull();

    const weakRow = row({ id: 13, perfume: "Sauvage", brand: "Dior" });
    const weakScore = scoreCatalogMatch("Sauvagx", weakRow);
    expect(weakScore).toBeGreaterThan(0);
    expect(weakScore).toBeLessThan(800);

    const weak = classifyBottle(
      { brand: "Dior", name: "Sauvagx", confidence: 0.5 },
      [weakRow],
      new Set(),
    );
    expect(weak.query).toBe("Sauvagx");
    expect(weak.outcome).toBe("review");
    expect(weak.score).toBe(weakScore);
    expect(weak.candidate?.id).toBe(weakRow.id);
  });

  it("puts an owned id in alreadyOwned and does not auto-add it", () => {
    const open = classifyBottle(
      { brand: "Dior", name: "Sauvage", confidence: 0.95 },
      [sauvage],
      new Set(),
    );
    expect(open.outcome).toBe("auto");

    const owned = classifyBottle(
      { brand: "Dior", name: "Sauvage", confidence: 0.95 },
      [sauvage],
      new Set([sauvage.id]),
    );
    expect(owned.outcome).toBe("alreadyOwned");
    expect(owned.outcome).not.toBe("auto");
    expect(owned.candidate?.id).toBe(sauvage.id);
  });

  it("scores published rows only and does not call match_fragrances", () => {
    const provisional = row({
      id: 20,
      perfume: "Sauvage",
      brand: "Dior",
      visibility: "provisional",
    });
    const onlyProvisional = classifyBottle(
      { brand: "Dior", name: "Sauvage", confidence: 0.99 },
      [provisional],
      new Set(),
    );
    expect(onlyProvisional.outcome).toBe("unmatched");

    const mixed = classifyBottle(
      { brand: "Dior", name: "Sauvage", confidence: 0.95 },
      [provisional, sauvageElixir],
      new Set(),
    );
    expect(mixed.candidate?.id).toBe(sauvageElixir.id);
    expect(mixed.candidate?.id).not.toBe(provisional.id);

    const source = readFileSync(new URL("./classify.ts", import.meta.url), "utf8");
    expect(source).toContain("scoreCatalogMatch");
    expect(source).not.toContain("match_fragrances");
    const types = readFileSync(new URL("./types.ts", import.meta.url), "utf8");
    expect(types).not.toContain("match_fragrances");
  });
});
