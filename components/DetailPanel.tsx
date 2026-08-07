"use client";

import { useEffect, useState } from "react";
import type { BrandDetail, CreatorDetail, Graph, GraphNode } from "@/lib/types";
import { MENTION_LABELS, formatCompact, formatMonth, timeAgo } from "@/lib/format";
import {
  LapsedBlock,
  MomentumBlock,
  SaturationBlock,
  ShareOfVoice,
  SimilarBlock,
} from "./Intel";

function PanelHeader({
  kicker,
  title,
  onClose,
  starred,
  onToggleStar,
}: {
  kicker: string;
  title: string;
  onClose: () => void;
  starred: boolean;
  onToggleStar: () => void;
}) {
  return (
    <header className="flex items-start justify-between gap-3 border-b border-rule px-5 py-4">
      <div className="min-w-0">
        <p className="label mb-1">{kicker}</p>
        <h2 className="font-display text-[22px] font-extrabold leading-tight tracking-tightest">
          {title}
        </h2>
      </div>
      <div className="flex shrink-0 gap-1">
        <button
          type="button"
          onClick={onToggleStar}
          aria-pressed={starred}
          aria-label={starred ? `Remove ${title} from pitch list` : `Add ${title} to pitch list`}
          title={starred ? "Remove from pitch list" : "Add to pitch list"}
          className={`border px-2 py-1 font-mono text-[11px] transition-colors ${
            starred
              ? "border-grease bg-grease text-paper"
              : "border-rule text-ink-soft hover:border-ink hover:text-ink"
          }`}
        >
          {starred ? "SAVED" : "SAVE"}
        </button>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close panel"
          className="border border-rule px-2 py-1 font-mono text-[11px] text-ink-soft transition-colors hover:border-ink hover:text-ink"
        >
          ESC
        </button>
      </div>
    </header>
  );
}

/** Pick a second node to put beside this one. */
function CompareControl({
  candidates,
  onCompare,
  noun,
}: {
  candidates: GraphNode[];
  onCompare: (id: string) => void;
  noun: string;
}) {
  const sorted = [...candidates].sort(
    (a, b) => b.totalSponsorships - a.totalSponsorships,
  );
  return (
    <div className="border-b border-rule px-5 py-3">
      <label htmlFor="compare-with" className="label mb-2 block">
        Compare with
      </label>
      <select
        id="compare-with"
        defaultValue=""
        onChange={(e) => {
          if (e.target.value) onCompare(e.target.value);
          e.currentTarget.selectedIndex = 0;
        }}
        className="w-full border border-rule bg-paper-deep px-2 py-1.5 font-mono text-[12px] text-ink focus:border-ink focus:outline-none"
      >
        <option value="">Pick another {noun}…</option>
        {sorted.slice(0, 60).map((c) => (
          <option key={c.id} value={c.id}>
            {c.label}
          </option>
        ))}
      </select>
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="border-b border-rule px-5 py-4">
      <h3 className="label mb-2.5">{title}</h3>
      {children}
    </section>
  );
}

function Timeline({ points }: { points: BrandDetail["timeline"] }) {
  if (points.length < 2) return null;
  const max = Math.max(...points.map((p) => p.count), 1);
  return (
    <div>
      <div
        className="flex h-14 items-end gap-[2px]"
        role="img"
        aria-label="Monthly sponsorship activity"
      >
        {points.map((p) => (
          <div
            key={p.month}
            className="flex-1 bg-stamp/25 transition-colors hover:bg-stamp"
            style={{ height: `${Math.max(3, (p.count / max) * 100)}%` }}
            title={`${formatMonth(p.month)}: ${p.count}`}
          />
        ))}
      </div>
      <div className="mt-1.5 flex justify-between font-mono text-[10px] text-ink-soft">
        <span>{formatMonth(points[0].month)}</span>
        <span>{formatMonth(points[points.length - 1].month)}</span>
      </div>
    </div>
  );
}

export default function DetailPanel({
  node,
  graph,
  onClose,
  onFindGaps,
  onSelectId,
  onShowEvidence,
  gapLoading,
  starred,
  onToggleStar,
  compareCandidates,
  onCompare,
}: {
  node: GraphNode;
  graph: Graph;
  onClose: () => void;
  onFindGaps: () => void;
  onSelectId: (id: string) => void;
  onShowEvidence: (creatorId: string, brandId: string) => void;
  gapLoading: boolean;
  starred: boolean;
  onToggleStar: () => void;
  compareCandidates: GraphNode[];
  onCompare: (id: string) => void;
}) {
  const [brand, setBrand] = useState<BrandDetail | null>(null);
  const [creator, setCreator] = useState<CreatorDetail | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setBrand(null);
    setCreator(null);

    const url =
      node.type === "brand"
        ? `/api/brand/${encodeURIComponent(node.id)}`
        : `/api/creator/${encodeURIComponent(node.id)}`;

    fetch(url)
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (cancelled) return;
        if (node.type === "brand") setBrand(data);
        else setCreator(data);
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [node]);

  // ---- creator -----------------------------------------------------------
  if (node.type === "creator") {
    const edges = graph.edges
      .filter((e) => e.source === node.id)
      .sort((a, b) => b.lastSeen.localeCompare(a.lastSeen));
    const labelById = new Map(graph.nodes.map((n) => [n.id, n.label] as const));

    return (
      <div className="sheet-in flex h-full flex-col">
        <PanelHeader
          kicker="Creator"
          title={node.label}
          onClose={onClose}
          starred={starred}
          onToggleStar={onToggleStar}
        />

        <div className="grid grid-cols-3 border-b border-rule">
          {[
            { label: "Subscribers", value: formatCompact(node.subscriberCount) },
            { label: "Where", value: node.country ?? "—" },
            { label: "Sponsorships", value: String(node.totalSponsorships) },
          ].map((stat) => (
            <div key={stat.label} className="border-r border-rule px-4 py-3 last:border-r-0">
              <p className="label mb-1">{stat.label}</p>
              <p className="figure text-[15px]">{stat.value}</p>
            </div>
          ))}
        </div>

        {(node.genre?.length ?? 0) > 0 && (
          <div className="border-b border-rule px-5 py-3">
            <div className="flex flex-wrap gap-1.5">
              {node.genre?.map((g) => (
                <span
                  key={g}
                  className="border border-rule px-2 py-0.5 font-mono text-[10px] uppercase tracking-wider text-ink-soft"
                >
                  {g}
                </span>
              ))}
            </div>
          </div>
        )}

        <div className="border-b border-rule p-4">
          <button
            type="button"
            onClick={onFindGaps}
            disabled={gapLoading}
            className="w-full bg-grease px-4 py-3 font-display text-[13px] font-bold uppercase tracking-[0.08em] text-paper transition-transform hover:-translate-y-px active:translate-y-0 disabled:opacity-60"
          >
            {gapLoading ? "Working…" : "Find sponsor gaps"}
          </button>
          <p className="mt-2 text-[12px] leading-snug text-ink-soft">
            Brands that sponsor creators like {node.label} &mdash; but have never
            sponsored them.
          </p>
        </div>

        <CompareControl
          candidates={compareCandidates}
          onCompare={onCompare}
          noun="creator"
        />

        <div className="flex-1 overflow-y-auto">
          <Section title={`Sponsors (${edges.length})`}>
            {edges.length === 0 ? (
              <p className="text-[13px] leading-relaxed text-ink-soft">
                No sponsors found in the last 18 months. That makes their gap
                list unusually interesting &mdash; try it.
              </p>
            ) : (
              <ul className="space-y-px">
                {edges.map((e) => (
                  <li key={e.target} className="flex items-stretch gap-px">
                    <button
                      type="button"
                      onClick={() => onSelectId(e.target)}
                      className="flex min-w-0 flex-1 items-baseline justify-between gap-3 px-2 py-2 text-left transition-colors hover:bg-paper-deep"
                    >
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[13px]">
                          {labelById.get(e.target) ?? e.target}
                        </span>
                        <span className="block text-[11px] text-ink-soft">
                          {e.mentionTypes.map((t) => MENTION_LABELS[t] ?? t).join(", ")}{" "}
                          &middot; {timeAgo(e.lastSeen)}
                        </span>
                      </span>
                      <span className="figure shrink-0 text-[12px] text-ink-soft">
                        &times;{e.count}
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => onShowEvidence(node.id, e.target)}
                      title={`See the videos behind ${labelById.get(e.target) ?? e.target}`}
                      aria-label={`See the videos behind ${labelById.get(e.target) ?? e.target}`}
                      className="shrink-0 border border-rule px-2 font-mono text-[10px] uppercase tracking-wider text-ink-soft transition-colors hover:border-ink hover:text-ink"
                    >
                      Proof
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </Section>

          {creator && (
            <>
              <Section title="Worth re-pitching">
                <LapsedBlock lapsed={creator.lapsed} onSelect={onSelectId} />
              </Section>
              <Section title="Category coverage vs peers">
                <SaturationBlock rows={creator.saturation} />
              </Section>
              <Section title="Creators like this one">
                <SimilarBlock
                  similar={creator.similar}
                  onSelect={onSelectId}
                  noun="creators"
                />
              </Section>
            </>
          )}
          {loading && !creator && (
            <p className="px-5 py-4 text-[13px] text-ink-soft">Loading…</p>
          )}
        </div>
      </div>
    );
  }

  // ---- brand -------------------------------------------------------------
  return (
    <div className="sheet-in flex h-full flex-col">
      <PanelHeader
        kicker="Brand"
        title={node.label}
        onClose={onClose}
        starred={starred}
        onToggleStar={onToggleStar}
      />

      <div className="grid grid-cols-3 border-b border-rule">
        <div className="border-r border-rule px-4 py-3">
          <p className="label mb-1">Creators</p>
          <p className="figure text-[15px]">{brand?.creators.length ?? "—"}</p>
        </div>
        <div className="border-r border-rule px-4 py-3">
          <p className="label mb-1">Category</p>
          <p className="text-[13px] leading-tight">{node.category ?? "—"}</p>
        </div>
        <div className="px-4 py-3">
          <p className="label mb-1">Deals</p>
          <p className="figure text-[15px]">{node.totalSponsorships}</p>
        </div>
      </div>

      <div className="border-b border-rule p-4">
        <button
          type="button"
          onClick={onFindGaps}
          disabled={gapLoading}
          className="w-full bg-grease px-4 py-3 font-display text-[13px] font-bold uppercase tracking-[0.08em] text-paper transition-transform hover:-translate-y-px active:translate-y-0 disabled:opacity-60"
        >
          {gapLoading ? "Working…" : "Find creators to pitch"}
        </button>
        <p className="mt-2 text-[12px] leading-snug text-ink-soft">
          Creators who work with {node.label}&rsquo;s competitors but not with
          them &mdash; matching the audience set on the left.
        </p>
      </div>

      <CompareControl
        candidates={compareCandidates}
        onCompare={onCompare}
        noun="brand"
      />

      <div className="flex-1 overflow-y-auto">
        {brand?.momentum && (
          <Section title="Momentum">
            <MomentumBlock momentum={brand.momentum} />
          </Section>
        )}

        {brand?.competitiveSet?.category && (
          <Section title={`Share of voice — ${brand.competitiveSet.category}`}>
            <ShareOfVoice set={brand.competitiveSet} />
          </Section>
        )}

        {brand && brand.timeline.length > 1 && (
          <Section title="Activity by month">
            <Timeline points={brand.timeline} />
          </Section>
        )}

        <Section title="Who they sponsor">
          {loading && <p className="text-[13px] text-ink-soft">Loading…</p>}
          {!loading && brand && (
            <ul className="space-y-px">
              {brand.creators.map((c) => (
                <li key={c.creatorId} className="flex items-stretch gap-px">
                  <button
                    type="button"
                    onClick={() => onSelectId(c.creatorId)}
                    className="flex min-w-0 flex-1 items-baseline justify-between gap-3 px-2 py-2 text-left transition-colors hover:bg-paper-deep"
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[13px]">{c.label}</span>
                      <span className="block text-[11px] capitalize text-ink-soft">
                        {c.niche} &middot; {formatCompact(c.subscriberCount)} subs
                        &middot; {timeAgo(c.lastSeen)}
                      </span>
                    </span>
                    <span className="figure shrink-0 text-[12px] text-ink-soft">
                      &times;{c.count}
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => onShowEvidence(c.creatorId, node.id)}
                    title={`See the videos behind ${c.label}`}
                    aria-label={`See the videos behind ${c.label}`}
                    className="shrink-0 border border-rule px-2 font-mono text-[10px] uppercase tracking-wider text-ink-soft transition-colors hover:border-ink hover:text-ink"
                  >
                    Proof
                  </button>
                </li>
              ))}
            </ul>
          )}
          {!loading && !brand && (
            <p className="text-[13px] leading-relaxed text-ink-soft">
              Could not load this brand&rsquo;s creators. Close the panel and
              click the node again.
            </p>
          )}
        </Section>

        {brand && (
          <Section title="Brands like this one">
            <SimilarBlock similar={brand.similar ?? []} onSelect={onSelectId} noun="brands" />
          </Section>
        )}
      </div>
    </div>
  );
}
