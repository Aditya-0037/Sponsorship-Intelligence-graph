"use client";

import { useEffect, useState } from "react";
import type { BrandDetail, CreatorDetail, Graph, GraphNode } from "@/lib/types";
import { formatCompact, timeAgo } from "@/lib/format";

type Side = {
  node: GraphNode;
  brands: Set<string>;
  detail: CreatorDetail | BrandDetail | null;
};

function neighbours(graph: Graph, node: GraphNode): Set<string> {
  return new Set(
    node.type === "creator"
      ? graph.edges.filter((e) => e.source === node.id).map((e) => e.target)
      : graph.edges.filter((e) => e.target === node.id).map((e) => e.source),
  );
}

function Row({
  label,
  a,
  b,
}: {
  label: string;
  a: React.ReactNode;
  b: React.ReactNode;
}) {
  return (
    <div className="grid grid-cols-[1fr_auto_1fr] items-baseline gap-2 border-b border-rule px-5 py-2">
      <span className="figure text-right text-[13px]">{a}</span>
      <span className="label whitespace-nowrap px-1">{label}</span>
      <span className="figure text-[13px]">{b}</span>
    </div>
  );
}

/**
 * Two creators or two brands, side by side.
 *
 * The interesting column is the middle one: what they SHARE versus what only
 * one of them has. For two creators that is "brands your rival has and you do
 * not", which is the Sponsor Gap narrowed to a single comparison.
 */
export default function Compare({
  graph,
  a,
  b,
  onClose,
  onSelectId,
  onSwap,
}: {
  graph: Graph;
  a: GraphNode;
  b: GraphNode;
  onClose: () => void;
  onSelectId: (id: string) => void;
  onSwap: () => void;
}) {
  const [sides, setSides] = useState<[Side, Side] | null>(null);

  useEffect(() => {
    let cancelled = false;
    const load = (node: GraphNode) =>
      fetch(
        node.type === "creator"
          ? `/api/creator/${encodeURIComponent(node.id)}`
          : `/api/brand/${encodeURIComponent(node.id)}`,
      )
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null);

    Promise.all([load(a), load(b)]).then(([da, db]) => {
      if (cancelled) return;
      setSides([
        { node: a, brands: neighbours(graph, a), detail: da },
        { node: b, brands: neighbours(graph, b), detail: db },
      ]);
    });
    return () => {
      cancelled = true;
    };
  }, [a, b, graph]);

  const labelById = new Map(graph.nodes.map((n) => [n.id, n.label] as const));
  const aSet = neighbours(graph, a);
  const bSet = neighbours(graph, b);
  const shared = [...aSet].filter((id) => bSet.has(id));
  const onlyA = [...aSet].filter((id) => !bSet.has(id));
  const onlyB = [...bSet].filter((id) => !aSet.has(id));
  const noun = a.type === "creator" ? "brands" : "creators";

  return (
    <div className="sheet-in flex h-full flex-col">
      <header className="border-b border-rule px-5 py-4">
        <div className="flex items-start justify-between gap-3">
          <p className="label">Side by side</p>
          <div className="flex gap-1">
            <button
              type="button"
              onClick={onSwap}
              aria-label="Swap sides"
              className="border border-rule px-2 py-1 font-mono text-[11px] text-ink-soft transition-colors hover:border-ink hover:text-ink"
            >
              SWAP
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close comparison"
              className="border border-rule px-2 py-1 font-mono text-[11px] text-ink-soft transition-colors hover:border-ink hover:text-ink"
            >
              ESC
            </button>
          </div>
        </div>
        <div className="mt-2 grid grid-cols-[1fr_auto_1fr] items-baseline gap-2">
          <h2 className="text-right font-display text-[16px] font-extrabold leading-tight tracking-tightest">
            {a.label}
          </h2>
          <span className="label px-1">vs</span>
          <h2 className="font-display text-[16px] font-extrabold leading-tight tracking-tightest">
            {b.label}
          </h2>
        </div>
      </header>

      <div className="flex-1 overflow-y-auto">
        {a.type === "creator" ? (
          <>
            <Row
              label="subs"
              a={formatCompact(a.subscriberCount)}
              b={formatCompact(b.subscriberCount)}
            />
            <Row label="where" a={a.country ?? "—"} b={b.country ?? "—"} />
            <Row label="language" a={a.language ?? "—"} b={b.language ?? "—"} />
          </>
        ) : (
          <Row label="category" a={a.category ?? "—"} b={b.category ?? "—"} />
        )}
        <Row
          label="sponsorships"
          a={a.totalSponsorships}
          b={b.totalSponsorships}
        />
        <Row label={noun} a={aSet.size} b={bSet.size} />
        <Row label="shared" a={shared.length} b={shared.length} />

        <section className="px-5 py-4">
          <h3 className="label mb-2">
            Both work with ({shared.length})
          </h3>
          {shared.length === 0 ? (
            <p className="text-[12px] leading-snug text-ink-soft">
              No overlap at all &mdash; these two operate in different circles.
            </p>
          ) : (
            <div className="flex flex-wrap gap-1.5">
              {shared.map((id) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => onSelectId(id)}
                  className="border border-rule px-2 py-0.5 text-[11.5px] transition-colors hover:border-ink"
                >
                  {labelById.get(id) ?? id}
                </button>
              ))}
            </div>
          )}
        </section>

        {[
          { title: `Only ${a.label} (${onlyA.length})`, ids: onlyA },
          { title: `Only ${b.label} (${onlyB.length})`, ids: onlyB },
        ].map((group) => (
          <section key={group.title} className="border-t border-rule px-5 py-4">
            <h3 className="label mb-2">{group.title}</h3>
            {group.ids.length === 0 ? (
              <p className="text-[12px] text-ink-soft">Nothing exclusive.</p>
            ) : (
              <div className="flex flex-wrap gap-1.5">
                {group.ids.slice(0, 24).map((id) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => onSelectId(id)}
                    className="border border-grease/40 px-2 py-0.5 text-[11.5px] text-ink transition-colors hover:border-grease"
                  >
                    {labelById.get(id) ?? id}
                  </button>
                ))}
                {group.ids.length > 24 && (
                  <span className="px-2 py-0.5 text-[11.5px] text-ink-soft">
                    +{group.ids.length - 24} more
                  </span>
                )}
              </div>
            )}
          </section>
        ))}

        {sides && a.type === "creator" && (
          <section className="border-t border-rule px-5 py-4">
            <h3 className="label mb-2">Most recent activity</h3>
            <div className="grid grid-cols-2 gap-4 text-[12px]">
              {sides.map((s) => {
                const d = s.detail as CreatorDetail | null;
                const latest = d?.brands?.[0];
                return (
                  <div key={s.node.id}>
                    <p className="mb-1 truncate font-medium">{s.node.label}</p>
                    {latest ? (
                      <p className="leading-snug text-ink-soft">
                        {latest.label} &middot; {timeAgo(latest.lastSeen)}
                      </p>
                    ) : (
                      <p className="text-ink-soft">No sponsors recorded.</p>
                    )}
                  </div>
                );
              })}
            </div>
          </section>
        )}
      </div>

      <div className="rule-top px-5 py-3">
        <p className="text-[11px] leading-relaxed text-ink-soft">
          Highlighted in red: {noun} one side works with and the other does not.
          That is the opening.
        </p>
      </div>
    </div>
  );
}
