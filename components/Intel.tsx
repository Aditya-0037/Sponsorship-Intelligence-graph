"use client";

import type {
  CompetitiveSet,
  LapsedDeal,
  Momentum,
  SaturationRow,
  SimilarNode,
} from "@/lib/types";
import { timeAgo } from "@/lib/format";

/**
 * Phase 4 display blocks.
 *
 * Every one of these renders an explicit "not enough data" state rather than
 * a confident number derived from two events. On a 77-channel corpus that
 * state is common, and pretending otherwise would be the worst thing this
 * screen could do.
 */

export function Insufficient({ what }: { what: string }) {
  return (
    <p className="text-[11.5px] leading-snug text-ink-soft">
      Not enough history yet to say anything honest about {what}.
    </p>
  );
}

export function MomentumBlock({ momentum }: { momentum: Momentum | null | undefined }) {
  if (!momentum) return null;
  if (!momentum.sufficient) return <Insufficient what="momentum" />;

  const tone =
    momentum.direction === "rising"
      ? "text-grease border-grease"
      : momentum.direction === "falling"
        ? "text-ink-soft border-rule"
        : "text-ink border-rule";

  return (
    <div>
      <div className="flex items-baseline gap-2">
        <span className={`border px-1.5 py-0.5 font-mono text-[11px] uppercase ${tone}`}>
          {momentum.direction}
        </span>
        <span className="figure text-[13px]">
          {momentum.recentCount} in the last 90 days
        </span>
      </div>
      <p className="mt-1.5 text-[11.5px] leading-snug text-ink-soft">
        Expected{" "}
        <span className="figure text-ink">{momentum.priorAverage}</span> if they
        had held their earlier share of all sponsorship activity.
        {momentum.direction === "rising" && " Gaining share — good time to pitch."}
        {momentum.direction === "falling" && " Losing share to other brands."}
      </p>
    </div>
  );
}

export function ShareOfVoice({ set }: { set: CompetitiveSet | null | undefined }) {
  if (!set || !set.category) return null;
  if (!set.sufficient) {
    return (
      <p className="text-[11.5px] leading-snug text-ink-soft">
        No other {set.category} brands indexed yet, so there is nothing to
        compare against.
      </p>
    );
  }

  return (
    <ul className="space-y-1.5">
      {set.brands.slice(0, 6).map((b) => (
        <li key={b.brandId}>
          <div className="flex items-baseline justify-between gap-2 text-[12px]">
            <span className={b.isSelf ? "font-medium text-grease" : "text-ink"}>
              {b.label}
              {b.isSelf && <span className="ml-1 text-[10px] uppercase">this brand</span>}
            </span>
            <span className="figure shrink-0 text-[11px] text-ink-soft">
              {b.sharePct}%
            </span>
          </div>
          <div className="mt-0.5 h-1.5 w-full bg-paper-deep">
            <div
              className={b.isSelf ? "h-full bg-grease" : "h-full bg-stamp/50"}
              style={{ width: `${Math.max(2, b.sharePct)}%` }}
            />
          </div>
        </li>
      ))}
    </ul>
  );
}

export function LapsedBlock({
  lapsed,
  onSelect,
}: {
  lapsed: LapsedDeal[];
  onSelect: (id: string) => void;
}) {
  if (lapsed.length === 0) {
    return (
      <p className="text-[11.5px] leading-snug text-ink-soft">
        No dormant relationships — every repeat sponsor is still active.
      </p>
    );
  }
  return (
    <ul className="space-y-px">
      {lapsed.slice(0, 6).map((d) => (
        <li key={d.brandId}>
          <button
            type="button"
            onClick={() => onSelect(d.brandId)}
            className="flex w-full items-baseline justify-between gap-3 px-2 py-1.5 text-left transition-colors hover:bg-paper-deep"
          >
            <span className="min-w-0 flex-1 truncate text-[12.5px]">{d.brandLabel}</span>
            <span className="shrink-0 text-[11px] text-ink-soft">
              &times;{d.count} · quiet {timeAgo(d.lastSeen)}
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}

export function SaturationBlock({ rows }: { rows: SaturationRow[] }) {
  const under = rows.filter((r) => r.status === "under").slice(0, 5);
  const over = rows.filter((r) => r.status === "over").slice(0, 3);

  if (rows.length === 0) return <Insufficient what="category coverage" />;

  return (
    <div className="space-y-3">
      {under.length > 0 && (
        <div>
          <p className="mb-1.5 text-[11.5px] leading-snug text-ink-soft">
            Categories their peers monetise more than they do &mdash; open
            inventory:
          </p>
          <div className="flex flex-wrap gap-1.5">
            {under.map((r) => (
              <span
                key={r.category}
                title={`They have ${r.own}, peers average ${r.peerAverage}`}
                className="border border-grease px-2 py-0.5 font-mono text-[10px] uppercase tracking-wider text-grease"
              >
                {r.category}
              </span>
            ))}
          </div>
        </div>
      )}
      {over.length > 0 && (
        <div>
          <p className="mb-1.5 text-[11.5px] leading-snug text-ink-soft">
            Already well covered:
          </p>
          <div className="flex flex-wrap gap-1.5">
            {over.map((r) => (
              <span
                key={r.category}
                title={`They have ${r.own}, peers average ${r.peerAverage}`}
                className="border border-rule px-2 py-0.5 font-mono text-[10px] uppercase tracking-wider text-ink-soft"
              >
                {r.category}
              </span>
            ))}
          </div>
        </div>
      )}
      {under.length === 0 && over.length === 0 && (
        <p className="text-[11.5px] leading-snug text-ink-soft">
          Coverage is in line with their peers across every category.
        </p>
      )}
    </div>
  );
}

export function SimilarBlock({
  similar,
  onSelect,
  noun,
}: {
  similar: SimilarNode[];
  onSelect: (id: string) => void;
  noun: string;
}) {
  if (similar.length === 0) {
    return (
      <p className="text-[11.5px] leading-snug text-ink-soft">
        No {noun} share enough overlap to compare.
      </p>
    );
  }
  return (
    <ul className="space-y-px">
      {similar.slice(0, 6).map((s) => (
        <li key={s.id}>
          <button
            type="button"
            onClick={() => onSelect(s.id)}
            className="flex w-full items-baseline justify-between gap-3 px-2 py-1.5 text-left transition-colors hover:bg-paper-deep"
          >
            <span className="min-w-0 flex-1 truncate text-[12.5px]">{s.label}</span>
            <span className="figure shrink-0 text-[11px] text-ink-soft">
              {s.shared} shared
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}
