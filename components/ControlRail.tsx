"use client";

import { useEffect, useRef, useState } from "react";
import type { Graph, GraphNode } from "@/lib/types";
import type { Filters } from "./GraphCanvas";

const NICHES = [
  { id: "tech", label: "Tech" },
  { id: "finance", label: "Finance" },
  { id: "fitness", label: "Fitness" },
];

const RANGES = [
  { months: 0, label: "Any time" },
  { months: 3, label: "Last 3 months" },
  { months: 6, label: "Last 6 months" },
  { months: 12, label: "Last 12 months" },
];

function Section({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  return (
    <section className="rule-top px-5 py-4">
      <h2 className="label mb-3">{title}</h2>
      {children}
    </section>
  );
}

export default function ControlRail({
  graph,
  filters,
  onFiltersChange,
  onFocusCreator,
  visibleCounts,
}: {
  graph: Graph;
  filters: Filters;
  onFiltersChange: (next: Filters) => void;
  onFocusCreator: (node: GraphNode) => void;
  visibleCounts: { creators: number; brands: number; edges: number };
}) {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const boxRef = useRef<HTMLDivElement>(null);

  const matches = query.trim()
    ? graph.nodes
        .filter(
          (n) =>
            n.type === "creator" &&
            n.label.toLowerCase().includes(query.trim().toLowerCase()),
        )
        .sort((a, b) => b.totalSponsorships - a.totalSponsorships)
        .slice(0, 7)
    : [];

  useEffect(() => {
    function onClickAway(event: MouseEvent) {
      if (!boxRef.current?.contains(event.target as Node)) setOpen(false);
    }
    document.addEventListener("mousedown", onClickAway);
    return () => document.removeEventListener("mousedown", onClickAway);
  }, []);

  function pick(node: GraphNode) {
    onFocusCreator(node);
    setQuery(node.label);
    setOpen(false);
  }

  const activeRange =
    RANGES.find((r) => {
      if (r.months === 0) return filters.since === null;
      const d = new Date();
      d.setMonth(d.getMonth() - r.months);
      return filters.since?.slice(0, 7) === d.toISOString().slice(0, 7);
    }) ?? RANGES[0];

  return (
    <div className="flex h-full flex-col overflow-y-auto">
      <Section title="Find a creator">
        <div ref={boxRef} className="relative">
          <input
            type="text"
            value={query}
            placeholder="Search by name"
            aria-label="Search for a creator by name"
            onChange={(e) => {
              setQuery(e.target.value);
              setOpen(true);
            }}
            onFocus={() => setOpen(true)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && matches[0]) pick(matches[0]);
              if (e.key === "Escape") setOpen(false);
            }}
            className="w-full border border-rule bg-paper-deep px-3 py-2 font-mono text-[13px] text-ink placeholder:text-ink-soft/70 focus:border-ink focus:outline-none"
          />
          {open && matches.length > 0 && (
            <ul className="absolute left-0 right-0 top-full z-20 mt-1 max-h-64 overflow-y-auto border border-ink bg-paper shadow-[3px_3px_0_0_rgba(23,20,15,0.16)]">
              {matches.map((node) => (
                <li key={node.id}>
                  <button
                    type="button"
                    onClick={() => pick(node)}
                    className="flex w-full items-baseline justify-between gap-2 px-3 py-2 text-left text-[13px] hover:bg-highlight/40"
                  >
                    <span className="truncate">{node.label}</span>
                    <span className="figure shrink-0 text-[11px] text-ink-soft">
                      {node.totalSponsorships}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {open && query.trim() && matches.length === 0 && (
            <p className="mt-2 text-[12px] leading-snug text-ink-soft">
              No creator by that name. Try a shorter search, or clear the niche
              filter below.
            </p>
          )}
        </div>
      </Section>

      <Section title="Niche">
        <div className="flex flex-wrap gap-1.5">
          <button
            type="button"
            onClick={() => onFiltersChange({ ...filters, niche: null })}
            aria-pressed={filters.niche === null}
            className={`border px-2.5 py-1 font-mono text-[11px] uppercase tracking-wider transition-colors ${
              filters.niche === null
                ? "border-ink bg-ink text-paper"
                : "border-rule text-ink-soft hover:border-ink hover:text-ink"
            }`}
          >
            All
          </button>
          {NICHES.map((niche) => (
            <button
              key={niche.id}
              type="button"
              onClick={() =>
                onFiltersChange({
                  ...filters,
                  niche: filters.niche === niche.id ? null : niche.id,
                })
              }
              aria-pressed={filters.niche === niche.id}
              className={`border px-2.5 py-1 font-mono text-[11px] uppercase tracking-wider transition-colors ${
                filters.niche === niche.id
                  ? "border-ink bg-ink text-paper"
                  : "border-rule text-ink-soft hover:border-ink hover:text-ink"
              }`}
            >
              {niche.label}
            </button>
          ))}
        </div>
      </Section>

      <Section title="Hide weak links">
        <label htmlFor="minWeight" className="sr-only">
          Minimum sponsorships per connection
        </label>
        <input
          id="minWeight"
          type="range"
          min={1}
          max={6}
          step={1}
          value={filters.minWeight}
          onChange={(e) =>
            onFiltersChange({ ...filters, minWeight: Number(e.target.value) })
          }
          className="w-full"
        />
        <p className="mt-2 text-[12px] leading-snug text-ink-soft">
          Showing links where a creator sponsored a brand{" "}
          <span className="figure text-ink">{filters.minWeight}+</span>{" "}
          {filters.minWeight === 1 ? "time" : "times"}. Drag right to cut the
          graph down to repeat partnerships.
        </p>
      </Section>

      <Section title="Sponsored within">
        <div className="grid grid-cols-2 gap-1.5">
          {RANGES.map((range) => (
            <button
              key={range.months}
              type="button"
              aria-pressed={activeRange.months === range.months}
              onClick={() => {
                if (range.months === 0) {
                  onFiltersChange({ ...filters, since: null });
                  return;
                }
                const d = new Date();
                d.setMonth(d.getMonth() - range.months);
                onFiltersChange({ ...filters, since: d.toISOString() });
              }}
              className={`border px-2 py-1.5 text-left font-mono text-[11px] transition-colors ${
                activeRange.months === range.months
                  ? "border-ink bg-ink text-paper"
                  : "border-rule text-ink-soft hover:border-ink hover:text-ink"
              }`}
            >
              {range.label}
            </button>
          ))}
        </div>
      </Section>

      <Section title="On the plate">
        <dl className="space-y-1.5 text-[12px]">
          <div className="flex items-baseline justify-between gap-3">
            <dt className="flex items-center gap-2 text-ink-soft">
              <span className="inline-block h-2.5 w-2.5 rounded-full bg-ink" />
              Creators
            </dt>
            <dd className="figure">{visibleCounts.creators}</dd>
          </div>
          <div className="flex items-baseline justify-between gap-3">
            <dt className="flex items-center gap-2 text-ink-soft">
              <span className="inline-block h-2.5 w-2.5 bg-stamp" />
              Brands
            </dt>
            <dd className="figure">{visibleCounts.brands}</dd>
          </div>
          <div className="flex items-baseline justify-between gap-3">
            <dt className="text-ink-soft">Connections</dt>
            <dd className="figure">{visibleCounts.edges}</dd>
          </div>
        </dl>
      </Section>

      <div className="rule-top mt-auto px-5 py-4">
        <p className="text-[11px] leading-relaxed text-ink-soft">
          Click any creator to see who sponsors them, then find the brands
          backing everyone like them &mdash; except them.
        </p>
      </div>
    </div>
  );
}
