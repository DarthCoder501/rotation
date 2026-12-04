"use client";

import { useEffect, useId, useRef, useState } from "react";
import Link from "next/link";
import { AccordBubbles } from "@/components/collection/AccordBubbles";
import { AppShell } from "@/components/shell/AppShell";
import { GlassCard } from "@/components/ui/GlassCard";
import {
  PHOTO_MAX_BYTES,
  importCollectionPhoto,
  type DetectedLabel,
  type PhotoImportResponse,
  type PhotoImportReview,
} from "@/lib/api/photo-import-client";
import { addToCollection } from "@/lib/api/collection-client";
import { toUserFacingMessage } from "@/lib/api/user-facing-error";
import {
  formatGender,
  getAccords,
  type Fragrance,
} from "@/lib/types/fragrance";

const ACCEPT =
  "image/jpeg,image/png,image/webp,image/heic,image/heif,.heic,.heif,.jpg,.jpeg,.png,.webp";

export function PhotoImportScreen() {
  const inputId = useId();
  const [busy, setBusy] = useState(false);
  const [fileError, setFileError] = useState<string | null>(null);
  const [addError, setAddError] = useState<string | null>(null);
  const [result, setResult] = useState<PhotoImportResponse | null>(null);
  const [review, setReview] = useState<PhotoImportReview[]>([]);
  const [accepted, setAccepted] = useState<Fragrance[]>([]);
  const [adding, setAdding] = useState(false);
  const [live, setLive] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);
  const backRef = useRef<HTMLAnchorElement>(null);
  const lockRef = useRef(false);
  const acceptRef = useRef<() => void>(() => {});
  const skipRef = useRef<() => void>(() => {});

  const current = review[0] ?? null;

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.repeat || busy || lockRef.current) return;
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.isContentEditable)
      ) {
        return;
      }
      if (event.key === "ArrowRight") {
        event.preventDefault();
        acceptRef.current();
      } else if (event.key === "ArrowLeft") {
        event.preventDefault();
        skipRef.current();
      }
    }

    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [busy]);

  useEffect(() => {
    if (busy) return;
    if (current) {
      setLive(`1 of ${review.length}: ${current.candidate.perfume}`);
      document.getElementById("photo-review-heading")?.focus();
      return;
    }
    if (!result) return;
    setLive(result.message ?? "Review finished.");
    backRef.current?.focus();
  }, [busy, current, result, review.length]);

  async function onFile(file: File | undefined) {
    setFileError(null);
    setAddError(null);
    if (!file) return;
    if (file.size >= PHOTO_MAX_BYTES) {
      setFileError(`${file.name} must be under 4 MB.`);
      if (fileRef.current) fileRef.current.value = "";
      return;
    }

    setBusy(true);
    setResult(null);
    setReview([]);
    setAccepted([]);
    setLive("Reading labels…");
    try {
      const next = await importCollectionPhoto(file);
      setResult(next);
      setReview(next.review);
      setAccepted([]);
      if (next.message) setLive(next.message);
    } catch (cause) {
      setResult(null);
      setReview([]);
      setFileError(toUserFacingMessage(cause, "Couldn't read this photo."));
    } finally {
      setBusy(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  }

  function skipCurrent() {
    if (busy || lockRef.current) return;
    setAddError(null);
    setReview((cards) => cards.slice(1));
  }

  function acceptCurrent() {
    if (!current || busy || lockRef.current) return;
    const card = current;
    lockRef.current = true;
    setAdding(true);
    setAddError(null);
    void addToCollection(card.candidate.id)
      .then(() => {
        setAccepted((prev) => [...prev, card.candidate]);
        setReview((cards) => cards.slice(1));
      })
      .catch((cause: unknown) => {
        setAddError(toUserFacingMessage(cause, "Couldn't add that fragrance."));
      })
      .finally(() => {
        lockRef.current = false;
        setAdding(false);
      });
  }

  acceptRef.current = acceptCurrent;
  skipRef.current = skipCurrent;

  const added = [...(result?.added ?? []), ...accepted];
  const showEmptyRead =
    result != null &&
    !result.message &&
    added.length === 0 &&
    (result.alreadyOwned?.length ?? 0) === 0 &&
    review.length === 0 &&
    result.unmatched.length === 0;

  return (
    <AppShell>
      <div className="mx-auto max-w-3xl px-4 pt-4 pb-10">
        <header className="mb-4 flex items-center gap-3">
          <Link
            ref={backRef}
            href="/collection"
            className="flex min-h-(--space-touch) min-w-(--space-touch) items-center justify-center text-(--text-secondary) hover:text-(--text-primary) focus-visible:outline focus-visible:outline-offset-2 focus-visible:outline-(--focus-ring)"
            aria-label="Back to collection"
          >
            ←
          </Link>
          <h1 className="font-(family-name:--font-display) text-xl text-(--text-primary)">
            Import from photo
          </h1>
        </header>

        <p className="sr-only" aria-live="polite">
          {live}
        </p>

        <p className="text-sm text-(--text-primary)">One photo. Up to 6 bottles.</p>
        <p className="mt-1 text-sm text-(--text-secondary)">
          This photo is sent to Gemini to read labels and is not saved.
        </p>

        <div className="mt-4">
          <label
            htmlFor={inputId}
            className="mb-1 block text-xs text-(--text-secondary)"
          >
            Collection photo
          </label>
          <input
            id={inputId}
            ref={fileRef}
            type="file"
            accept={ACCEPT}
            capture="environment"
            disabled={busy}
            onChange={(event) => {
              void onFile(event.target.files?.[0]);
            }}
            className="block w-full min-h-(--space-touch) text-sm text-(--text-secondary) file:mr-3 file:min-h-(--space-touch) file:rounded-full file:border-0 file:bg-(--accent-gold) file:px-4 file:text-sm file:font-medium file:text-(--text-on-accent) hover:file:bg-(--accent-gold-hover) disabled:opacity-50"
          />
        </div>

        {busy && (
          <p className="mt-4 text-sm text-(--text-secondary)" aria-live="polite">
            Reading labels…
          </p>
        )}

        {fileError && (
          <p className="mt-4 text-sm text-(--danger)" role="alert">
            {fileError}
          </p>
        )}

        {result?.message && (
          <p className="mt-4 text-sm text-(--text-secondary)" role="status">
            {result.message}
          </p>
        )}

        {showEmptyRead && (
          <p className="mt-6 font-(family-name:--font-display) text-xl text-(--text-primary)">
            Nothing new to add.
          </p>
        )}

        {added.length > 0 && (
          <section className="mt-6" aria-label="Added">
            <h2 className="font-(family-name:--font-display) text-lg text-(--text-primary)">
              Added
            </h2>
            <ul className="mt-2 space-y-2">
              {added.map((fragrance) => (
                <li key={`added-${fragrance.id}`}>
                  <ScentRow fragrance={fragrance} />
                </li>
              ))}
            </ul>
          </section>
        )}

        {(result?.alreadyOwned.length ?? 0) > 0 && (
          <section className="mt-6" aria-label="Already in your collection">
            <h2 className="font-(family-name:--font-display) text-lg text-(--text-primary)">
              Already in your collection
            </h2>
            <ul className="mt-2 space-y-2">
              {result?.alreadyOwned.map((fragrance) => (
                <li key={`owned-${fragrance.id}`}>
                  <ScentRow fragrance={fragrance} />
                </li>
              ))}
            </ul>
          </section>
        )}

        {current && (
          <ReviewDeck
            card={current}
            index={0}
            total={review.length}
            busy={adding}
            onAdd={acceptCurrent}
            onSkip={skipCurrent}
            addError={addError}
          />
        )}

        {(result?.unmatched.length ?? 0) > 0 && (
          <section className="mt-6" aria-label="Not in the catalog">
            <h2 className="font-(family-name:--font-display) text-lg text-(--text-primary)">
              Not in the catalog
            </h2>
            <ul className="mt-2 space-y-3">
              {result?.unmatched.map((label, index) => (
                <li key={`${label.brand}-${label.name}-${index}`}>
                  <UnmatchedRow label={label} />
                </li>
              ))}
            </ul>
          </section>
        )}

      </div>
    </AppShell>
  );
}

function ScentRow({ fragrance }: { fragrance: Fragrance }) {
  const meta = [fragrance.brand, formatGender(fragrance.gender), fragrance.year]
    .filter(Boolean)
    .join(" · ");

  return (
    <GlassCard className="p-3">
      <Link
        href={`/fragrance/${fragrance.id}`}
        className="font-(family-name:--font-display) text-base text-(--text-primary) hover:underline underline-offset-2 focus-visible:outline focus-visible:outline-offset-2 focus-visible:outline-(--focus-ring)"
      >
        {fragrance.perfume}
      </Link>
      {meta && <p className="text-xs text-(--text-secondary)">{meta}</p>}
    </GlassCard>
  );
}

function UnmatchedRow({ label }: { label: DetectedLabel }) {
  const brandOnly = label.name.trim().length < 2;
  const title = brandOnly
    ? label.brand.trim() || "Unreadable label"
    : label.name.trim();

  return (
    <GlassCard className="p-4">
      <p className="font-(family-name:--font-display) text-base text-(--text-primary)">
        {title}
      </p>
      {brandOnly ? (
        <>
          <p className="mt-1 text-sm text-(--text-secondary)">
            Search the catalog for the bottle name.
            {label.brand.trim().length > 0 && label.brand.trim().length <= 4
              ? " Short brands are not expanded."
              : ""}
          </p>
          <Link
            href="/collection/search"
            className="mt-3 inline-flex min-h-(--space-touch) items-center text-sm text-(--accent-gold) underline-offset-4 hover:underline"
          >
            Search the catalog
          </Link>
        </>
      ) : (
        <>
          {label.brand.trim() && (
            <p className="mt-1 text-sm text-(--text-secondary)">{label.brand}</p>
          )}
          <Link
            href={submitHref(label.brand, label.name)}
            className="mt-3 inline-flex min-h-(--space-touch) items-center text-sm text-(--accent-gold) underline-offset-4 hover:underline"
          >
            Create a custom fragrance
          </Link>
        </>
      )}
    </GlassCard>
  );
}

function submitHref(brand: string, name: string): string {
  const perfume = name.trim();
  const house = brand.trim();
  const query = house ? `${perfume} by ${house}` : perfume;
  return `/submit?q=${encodeURIComponent(query)}`;
}

function ReviewDeck({
  card,
  index,
  total,
  busy,
  onAdd,
  onSkip,
  addError,
}: {
  card: PhotoImportReview;
  index: number;
  total: number;
  busy: boolean;
  onAdd: () => void;
  onSkip: () => void;
  addError: string | null;
}) {
  const fragrance = card.candidate;
  const accords = getAccords(fragrance);
  const meta = [fragrance.brand, formatGender(fragrance.gender), fragrance.year]
    .filter(Boolean)
    .join(" · ");
  const [dx, setDx] = useState(0);
  const origin = useRef<number | null>(null);

  useEffect(() => {
    setDx(0);
    origin.current = null;
  }, [fragrance.id]);

  function reducedMotion() {
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  }

  return (
    <section className="mt-6" aria-label="Review match">
      <h2
        id="photo-review-heading"
        tabIndex={-1}
        className="font-(family-name:--font-display) text-lg text-(--text-primary) focus-visible:outline focus-visible:outline-offset-2 focus-visible:outline-(--focus-ring)"
      >
        Review
      </h2>
      <p className="mt-1 text-xs text-(--text-secondary)">
        {index + 1} of {total}. Add keeps it. Skip leaves it out.
      </p>
      <GlassCard
        className="mt-3 p-4 motion-reduce:transform-none"
        style={{
          touchAction: "pan-y",
          transform: dx === 0 ? undefined : `translateX(${dx}px)`,
        }}
        onPointerDown={(event) => {
          if (reducedMotion() || busy) return;
          if ((event.target as HTMLElement).closest("button, a")) return;
          origin.current = event.clientX;
          event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onPointerMove={(event) => {
          if (origin.current == null) return;
          setDx(event.clientX - origin.current);
        }}
        onPointerUp={() => {
          if (origin.current == null) return;
          const delta = dx;
          origin.current = null;
          setDx(0);
          if (delta > 96) onAdd();
          else if (delta < -96) onSkip();
        }}
        onPointerCancel={() => {
          origin.current = null;
          setDx(0);
        }}
      >
        <p className="text-xs text-(--text-secondary)">
          Read as {card.detected.brand ? `${card.detected.brand} ` : ""}
          {card.detected.name || "an unclear name"}
        </p>
        <h3 className="mt-1 font-(family-name:--font-display) text-lg text-(--text-primary)">
          <Link
            href={`/fragrance/${fragrance.id}`}
            className="hover:underline underline-offset-2 focus-visible:outline focus-visible:outline-offset-2 focus-visible:outline-(--focus-ring)"
          >
            {fragrance.perfume}
          </Link>
        </h3>
        {meta && <p className="text-sm text-(--text-secondary)">{meta}</p>}
        <p className="mt-1 text-sm text-(--accent-gold) tabular-nums">
          ★ {fragrance.ratingValue.toFixed(2)}
        </p>
        <div className="mt-2">
          <AccordBubbles accords={accords} size="sm" maxVisible={5} />
        </div>
        <div className="mt-4 flex gap-2">
          <button
            type="button"
            onClick={onSkip}
            disabled={busy}
            className="inline-flex min-h-(--space-touch) flex-1 items-center justify-center rounded-full border border-(--glass-border) px-4 text-sm text-(--text-secondary) hover:border-(--danger)/50 hover:text-(--danger) disabled:opacity-50 focus-visible:outline focus-visible:outline-offset-2 focus-visible:outline-(--focus-ring)"
          >
            Skip
          </button>
          <button
            type="button"
            onClick={onAdd}
            disabled={busy}
            className="inline-flex min-h-(--space-touch) flex-1 items-center justify-center rounded-full bg-(--accent-gold) px-4 text-sm font-medium text-(--text-on-accent) hover:bg-(--accent-gold-hover) disabled:opacity-50 focus-visible:outline focus-visible:outline-offset-2 focus-visible:outline-(--focus-ring)"
          >
            {busy ? "Adding…" : "Add"}
          </button>
        </div>
        {addError && (
          <p className="mt-3 text-sm text-(--danger)" role="alert">
            {addError}
          </p>
        )}
      </GlassCard>
    </section>
  );
}
