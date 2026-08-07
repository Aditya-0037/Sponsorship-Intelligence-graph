"use client";

import type { CreatorGapResult } from "@/lib/types";
import { formatCompact, timeAgo } from "@/lib/format";

/**
 * The brand side of the product. Deliberately mirrors GapPanel so the two
 * halves feel like one tool viewed from either end.
 */
export default function CreatorGapPanel({
  result,
  onClose,
  onSelectId,
  reducedMotion,
}: {
  result: CreatorGapResult;
  onClose: () => void;
  onSelectId: (id: string) => void;
  reducedMotion: boolean;
}) {
  return (
    <div className="sheet-in flex h-full flex-col bg-paper">
      <header className="border-b-2 border-grease bg-grease px-5 py-4 text-paper">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="font-mono text-[10px] font-medium uppercase tracking-[0.14em] text-paper/80">
              Creators to pitch
            </p>
            <h2 className="mt-1 font-display text-[24px] font-extrabold leading-tight tracking-tightest">
              {result.brandLabel}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close creator gap view"
            className="shrink-0 border border-paper/50 px-2 py-1 font-mono text-[11px] transition-colors hover:bg-paper hover:text-grease"
          >
            ESC
          </button>
        </div>
        <p className="mt-3 text-[13px] leading-snug text-paper/90">
          {result.gaps.length === 0 ? (
            <>No openings found — they already work with everyone their rivals do.</>
          ) : (
            <>
              <span className="font-mono font-medium">{result.gaps.length}</span>{" "}
              {result.gaps.length === 1 ? "creator works" : "creators work"} with
              their competitors but not with them.
            </>
          )}
        </p>
      </header>

      <div className="border-b border-rule px-5 py-3">
        <p className="label mb-2">
          {result.basis === "category-competitors" ? (
            <>Competitors in {result.category ?? "this category"}</>
          ) : (
            <>Brands they share creators with</>
          )}
        </p>
        <p className="text-[12px] leading-snug text-ink-soft">
          {result.basis === "category-competitors" ? (
            <>Brands selling into the same category.</>
          ) : (
            <>
              This brand has no category assigned, so rivals are inferred from
              brands appearing alongside it.
            </>
          )}
        </p>
        <p className="mt-2 text-[12px] leading-snug">
          {result.competitorLabels.slice(0, 6).join(", ") || "none found"}
          {result.competitorLabels.length > 6 && (
            <span className="text-ink-soft">
              {" "}
              and {result.competitorLabels.length - 6} more
            </span>
          )}
        </p>
      </div>

      <div className="flex-1 overflow-y-auto">
        {result.gaps.length === 0 ? (
          <div className="px-5 py-8">
            <p className="text-[13px] leading-relaxed text-ink-soft">
              Nothing to show at this audience profile. Widen the subscriber
              range, or clear a genre or country in the panel on the left.
            </p>
          </div>
        ) : (
          <ol>
            {result.gaps.map((gap, i) => (
              <li
                key={gap.creatorId}
                className={reducedMotion ? "" : "rise"}
                style={reducedMotion ? undefined : { animationDelay: `${i * 40}ms` }}
              >
                <button
                  type="button"
                  onClick={() => onSelectId(gap.creatorId)}
                  className="flex w-full items-start gap-3 border-b border-rule px-5 py-3.5 text-left transition-colors hover:bg-paper-deep"
                >
                  <span className="figure mt-[3px] w-5 shrink-0 text-[11px] text-ink-soft">
                    {String(i + 1).padStart(2, "0")}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block font-display text-[15px] font-bold leading-tight">
                      {gap.creatorLabel}
                    </span>
                    <span className="mt-1 block text-[12.5px] leading-snug text-ink-soft">
                      <span className="font-mono text-ink">
                        {formatCompact(gap.subscriberCount)}
                      </span>{" "}
                      subscribers
                      {gap.country && <> · {gap.country}</>}
                      {gap.genre.length > 0 && <> · {gap.genre[0]}</>}
                    </span>
                    <span className="mt-1 block text-[12.5px] leading-snug text-ink-soft">
                      Works with{" "}
                      <span className="font-mono text-ink">{gap.competitorCount}</span>{" "}
                      of their competitors. Most recently {timeAgo(gap.mostRecentDate)}.
                    </span>
                    <span className="mt-1 block truncate text-[11px] text-ink-soft/80">
                      {gap.competitors.slice(0, 3).join(", ")}
                      {gap.competitors.length > 3 && ` +${gap.competitors.length - 3}`}
                    </span>
                  </span>
                  <span
                    className="mt-[2px] shrink-0 border border-grease px-1.5 py-0.5 font-mono text-[11px] text-grease"
                    title="Score: competitors reached, weighted by how recent those deals are"
                  >
                    {gap.score.toFixed(1)}
                  </span>
                </button>
              </li>
            ))}
          </ol>
        )}
      </div>

      <div className="rule-top px-5 py-3">
        <p className="text-[11px] leading-relaxed text-ink-soft">
          Ranked by how many rivals a creator already works with, weighted
          toward recent deals. Circled in red on the graph.
        </p>
      </div>
    </div>
  );
}
