"use client";

import { useEffect, useState } from "react";
import { MENTION_LABELS, timeAgo } from "@/lib/format";
import type { EdgeEvidence } from "@/lib/types";

type Evidence = {
  creatorLabel: string;
  brandLabel: string;
  count: number;
  items: Array<EdgeEvidence & { url: string }>;
};

function timestamp(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

/**
 * The videos behind one creator-brand claim. The point is verifiability: a
 * transcript-derived mention links to the exact second the read starts, so
 * the claim can be checked rather than trusted.
 */
export default function EvidencePanel({
  creatorId,
  brandId,
  onClose,
}: {
  creatorId: string;
  brandId: string;
  onClose: () => void;
}) {
  const [data, setData] = useState<Evidence | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    fetch(
      `/api/evidence/${encodeURIComponent(creatorId)}/${encodeURIComponent(brandId)}`,
    )
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!cancelled) setData(d);
      })
      .catch(() => {
        if (!cancelled) setData(null);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [creatorId, brandId]);

  return (
    <div className="sheet-in flex h-full flex-col">
      <header className="flex items-start justify-between gap-3 border-b border-rule px-5 py-4">
        <div className="min-w-0">
          <p className="label mb-1">Evidence</p>
          <h2 className="font-display text-[18px] font-extrabold leading-tight tracking-tightest">
            {data ? `${data.creatorLabel} × ${data.brandLabel}` : "Loading…"}
          </h2>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close evidence"
          className="shrink-0 border border-rule px-2 py-1 font-mono text-[11px] text-ink-soft transition-colors hover:border-ink hover:text-ink"
        >
          Back
        </button>
      </header>

      <div className="flex-1 overflow-y-auto">
        {loading && <p className="px-5 py-4 text-[13px] text-ink-soft">Loading…</p>}

        {!loading && !data && (
          <p className="px-5 py-4 text-[13px] leading-relaxed text-ink-soft">
            No recorded link between these two.
          </p>
        )}

        {!loading && data && (
          <>
            <p className="border-b border-rule px-5 py-3 text-[12.5px] leading-snug text-ink-soft">
              {data.count} sponsorship{data.count === 1 ? "" : "s"} found.
              {data.items.length < data.count && (
                <> Showing the {data.items.length} most recent.</>
              )}
            </p>
            <ul>
              {data.items.map((item) => (
                <li key={item.videoId} className="border-b border-rule">
                  <a
                    href={item.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="block px-5 py-3 transition-colors hover:bg-paper-deep"
                  >
                    <span className="block text-[13px] leading-snug">{item.title}</span>
                    <span className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-ink-soft">
                      <span>{item.publishedAt.slice(0, 10)}</span>
                      <span>·</span>
                      <span>{timeAgo(item.publishedAt)}</span>
                      <span>·</span>
                      <span>{MENTION_LABELS[item.mentionType] ?? item.mentionType}</span>
                      {item.startTs !== null && item.startTs > 0 && (
                        <>
                          <span>·</span>
                          <span className="border border-grease px-1 font-mono text-grease">
                            jump to {timestamp(item.startTs)}
                          </span>
                        </>
                      )}
                    </span>
                  </a>
                </li>
              ))}
            </ul>
            <p className="px-5 py-4 text-[11px] leading-relaxed text-ink-soft">
              Links open on YouTube. Where the sponsorship was found in a
              transcript, the link jumps to the second the read begins; where it
              came from the description, it opens the video.
            </p>
          </>
        )}
      </div>
    </div>
  );
}
