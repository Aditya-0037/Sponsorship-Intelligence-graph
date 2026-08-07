"use client";

import type { SponsorGapResult } from "@/lib/types";
import { timeAgo } from "@/lib/format";

/**
 * The 30 seconds the demo is built around. Everything else in the app is
 * quiet so this can be loud.
 */
export default function GapPanel({
  result,
  onClose,
  onSelectId,
  reducedMotion,
}: {
  result: SponsorGapResult;
  onClose: () => void;
  onSelectId: (id: string) => void;
  reducedMotion: boolean;
}) {
  const peerCount = result.peerIds.length;

  return (
    <div className="sheet-in flex h-full flex-col bg-paper">
      <header className="border-b-2 border-grease bg-grease px-5 py-4 text-paper">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="font-mono text-[10px] font-medium uppercase tracking-[0.14em] text-paper/80">
              Sponsor gap
            </p>
            <h2 className="mt-1 font-display text-[24px] font-extrabold leading-tight tracking-tightest">
              {result.creatorLabel}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close sponsor gap view"
            className="shrink-0 border border-paper/50 px-2 py-1 font-mono text-[11px] transition-colors hover:bg-paper hover:text-grease"
          >
            ESC
          </button>
        </div>
        <p className="mt-3 text-[13px] leading-snug text-paper/90">
          {result.gaps.length === 0 ? (
            <>No gaps found &mdash; they already work with everything their peers do.</>
          ) : (
            <>
              <span className="font-mono font-medium">{result.gaps.length}</span>{" "}
              {result.gaps.length === 1 ? "brand backs" : "brands back"} their
              peers but not them.
            </>
          )}
        </p>
      </header>

      <div className="border-b border-rule px-5 py-3">
        <p className="label mb-2">
          Compared against {peerCount} {peerCount === 1 ? "creator" : "creators"}
        </p>
        <p className="text-[12px] leading-snug text-ink-soft">
          {result.peerBasis === "shared-brands" ? (
            <>Creators who share at least two sponsors with them.</>
          ) : (
            <>
              Too few shared sponsors to match on overlap, so this compares
              against similar-sized creators in the same niche.
            </>
          )}
        </p>
        <p className="mt-2 text-[12px] leading-snug">
          {result.peerNames.slice(0, 6).join(", ")}
          {result.peerNames.length > 6 && (
            <span className="text-ink-soft">
              {" "}
              and {result.peerNames.length - 6} more
            </span>
          )}
        </p>
      </div>

      <div className="flex-1 overflow-y-auto">
        {result.gaps.length === 0 ? (
          <div className="px-5 py-8">
            <p className="text-[13px] leading-relaxed text-ink-soft">
              Every brand their peers work with has already sponsored them.
              Widen the comparison by clearing the niche filter, or pick a
              creator with fewer existing deals.
            </p>
          </div>
        ) : (
          <ol>
            {result.gaps.map((gap, i) => (
              <li
                key={gap.brandId}
                className={reducedMotion ? "" : "rise"}
                style={reducedMotion ? undefined : { animationDelay: `${i * 45}ms` }}
              >
                <button
                  type="button"
                  onClick={() => onSelectId(gap.brandId)}
                  className="group flex w-full items-start gap-3 border-b border-rule px-5 py-3.5 text-left transition-colors hover:bg-paper-deep"
                >
                  <span className="figure mt-[3px] w-5 shrink-0 text-[11px] text-ink-soft">
                    {String(i + 1).padStart(2, "0")}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block font-display text-[15px] font-bold leading-tight">
                      {gap.brandLabel}
                    </span>
                    <span className="mt-1 block text-[12.5px] leading-snug text-ink-soft">
                      Sponsors{" "}
                      <span className="font-mono text-ink">{gap.peerCount}</span> of
                      their {peerCount} closest peers. Most recently{" "}
                      {timeAgo(gap.mostRecentDate)}.
                    </span>
                    <span className="mt-1 block truncate text-[11px] text-ink-soft/80">
                      {gap.peerNames.slice(0, 3).join(", ")}
                      {gap.peerNames.length > 3 &&
                        ` +${gap.peerNames.length - 3}`}
                    </span>
                  </span>
                  <span
                    className="mt-[2px] shrink-0 border border-grease px-1.5 py-0.5 font-mono text-[11px] text-grease"
                    title="Score: peers reached, weighted by how recent the deals are"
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
          Ranked by how many peers a brand backs, weighted toward deals signed
          recently. Circled in red on the graph.
        </p>
      </div>
    </div>
  );
}
