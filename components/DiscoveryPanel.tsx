"use client";

import type { Facets, Genre } from "@/lib/types";
import type { Filters } from "./GraphCanvas";
import { formatCompact } from "@/lib/format";

const RANGES = [
  { months: 0, label: "Any time" },
  { months: 3, label: "Last 3 months" },
  { months: 6, label: "Last 6 months" },
  { months: 12, label: "Last 12 months" },
];

const COUNTRY_NAMES: Record<string, string> = {
  US: "United States", CA: "Canada", GB: "United Kingdom", AU: "Australia",
  DE: "Germany", IN: "India", NL: "Netherlands", SE: "Sweden", IE: "Ireland",
  NZ: "New Zealand", SG: "Singapore", ZA: "South Africa", FR: "France",
};

const LANGUAGE_NAMES: Record<string, string> = {
  en: "English", es: "Spanish", hi: "Hindi", de: "German", fr: "French",
  pt: "Portuguese", ja: "Japanese", ko: "Korean", nl: "Dutch",
};

// Subscriber counts span five orders of magnitude, so the slider works in
// log10 space. A linear slider would spend 90% of its travel above 5M, where
// almost nobody sits.
const LOG_MIN = 3; // 1K
const LOG_MAX = 7.7; // ~50M
const STEPS = 100;

function toSlider(subs: number): number {
  const clamped = Math.max(10 ** LOG_MIN, subs);
  return Math.round(((Math.log10(clamped) - LOG_MIN) / (LOG_MAX - LOG_MIN)) * STEPS);
}
function fromSlider(pos: number): number {
  return Math.round(10 ** (LOG_MIN + (pos / STEPS) * (LOG_MAX - LOG_MIN)));
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="rule-top px-5 py-4">
      <h2 className="label mb-3">{title}</h2>
      {children}
    </section>
  );
}

function Chip({
  active,
  onClick,
  children,
  count,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
  count?: number;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={`border px-2.5 py-1 font-mono text-[11px] uppercase tracking-wider transition-colors ${
        active
          ? "border-ink bg-ink text-paper"
          : "border-rule text-ink-soft hover:border-ink hover:text-ink"
      }`}
    >
      {children}
      {count !== undefined && (
        <span className={active ? "ml-1.5 opacity-70" : "ml-1.5 opacity-60"}>{count}</span>
      )}
    </button>
  );
}

function toggle<T>(list: T[], value: T): T[] {
  return list.includes(value) ? list.filter((v) => v !== value) : [...list, value];
}

export default function DiscoveryPanel({
  facets,
  filters,
  onFiltersChange,
  visibleCounts,
  onReset,
}: {
  facets: Facets;
  filters: Filters;
  onFiltersChange: (next: Filters) => void;
  visibleCounts: { creators: number; brands: number; edges: number };
  onReset: () => void;
}) {
  const minPos = toSlider(filters.minSubs ?? 10 ** LOG_MIN);
  const maxPos = toSlider(filters.maxSubs ?? 10 ** LOG_MAX);

  const activeRange =
    RANGES.find((r) => {
      if (r.months === 0) return filters.since === null;
      const d = new Date();
      d.setMonth(d.getMonth() - r.months);
      return filters.since?.slice(0, 7) === d.toISOString().slice(0, 7);
    }) ?? RANGES[0];

  const anyActive =
    filters.niche !== null ||
    filters.minWeight > 1 ||
    filters.since !== null ||
    filters.minSubs !== null ||
    filters.maxSubs !== null ||
    filters.language.length > 0 ||
    filters.country.length > 0 ||
    filters.genre.length > 0;

  return (
    <div className="flex h-full flex-col overflow-y-auto">
      <div className="flex items-baseline justify-between px-5 pb-3 pt-4">
        <h2 className="label">Who are you looking for</h2>
        {anyActive && (
          <button
            type="button"
            onClick={onReset}
            className="font-mono text-[10px] uppercase tracking-wider text-grease hover:underline"
          >
            Reset
          </button>
        )}
      </div>

      <Section title="Audience size">
        <div className="mb-2 flex items-baseline justify-between font-mono text-[12px]">
          <span>{formatCompact(fromSlider(minPos))}</span>
          <span className="text-ink-soft">to</span>
          <span>{maxPos >= STEPS ? "any" : formatCompact(fromSlider(maxPos))}</span>
        </div>
        <label htmlFor="minSubs" className="sr-only">
          Minimum subscribers
        </label>
        <input
          id="minSubs"
          type="range"
          min={0}
          max={STEPS}
          value={minPos}
          // The slider position is a log index, so the raw value announces as
          // a meaningless number. Say what it actually means.
          aria-valuetext={`from ${formatCompact(fromSlider(minPos))} subscribers`}
          onChange={(e) => {
            const pos = Math.min(Number(e.target.value), maxPos);
            onFiltersChange({ ...filters, minSubs: pos === 0 ? null : fromSlider(pos) });
          }}
          className="w-full"
        />
        <label htmlFor="maxSubs" className="sr-only">
          Maximum subscribers
        </label>
        <input
          id="maxSubs"
          type="range"
          min={0}
          max={STEPS}
          value={maxPos}
          aria-valuetext={
            maxPos >= STEPS
              ? "no upper limit"
              : `up to ${formatCompact(fromSlider(maxPos))} subscribers`
          }
          onChange={(e) => {
            const pos = Math.max(Number(e.target.value), minPos);
            onFiltersChange({
              ...filters,
              maxSubs: pos >= STEPS ? null : fromSlider(pos),
            });
          }}
          className="w-full"
        />
        <p className="mt-1.5 text-[11px] leading-snug text-ink-soft">
          Drag the handles to the audience you want to reach.
        </p>
      </Section>

      {facets.genres.length > 0 && (
        <Section title="Genre">
          <div className="flex flex-wrap gap-1.5">
            {facets.genres.map((g) => (
              <Chip
                key={g.value}
                active={filters.genre.includes(g.value)}
                count={g.count}
                onClick={() =>
                  onFiltersChange({
                    ...filters,
                    genre: toggle<Genre>(filters.genre, g.value),
                  })
                }
              >
                {g.value}
              </Chip>
            ))}
          </div>
        </Section>
      )}

      {facets.countries.length > 0 && (
        <Section title="Where they are">
          <div className="flex flex-wrap gap-1.5">
            {facets.countries.map((c) => (
              <Chip
                key={c.value}
                active={filters.country.includes(c.value)}
                count={c.count}
                onClick={() =>
                  onFiltersChange({ ...filters, country: toggle(filters.country, c.value) })
                }
              >
                <span title={COUNTRY_NAMES[c.value] ?? c.value}>{c.value}</span>
              </Chip>
            ))}
          </div>
        </Section>
      )}

      <Section title="Language">
        {facets.languages.length <= 1 ? (
          <p className="text-[11.5px] leading-snug text-ink-soft">
            Every creator indexed so far speaks{" "}
            <span className="text-ink">
              {LANGUAGE_NAMES[facets.languages[0]?.value ?? "en"] ?? "English"}
            </span>
            , so this filter has nothing to separate yet. It becomes useful once
            the index covers more markets.
          </p>
        ) : (
          <div className="flex flex-wrap gap-1.5">
            {facets.languages.map((l) => (
              <Chip
                key={l.value}
                active={filters.language.includes(l.value)}
                count={l.count}
                onClick={() =>
                  onFiltersChange({
                    ...filters,
                    language: toggle(filters.language, l.value),
                  })
                }
              >
                {LANGUAGE_NAMES[l.value] ?? l.value}
              </Chip>
            ))}
          </div>
        )}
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
          aria-valuetext={`at least ${filters.minWeight} sponsorship${filters.minWeight === 1 ? "" : "s"} per link`}
          onChange={(e) =>
            onFiltersChange({ ...filters, minWeight: Number(e.target.value) })
          }
          className="w-full"
        />
        <p className="mt-1.5 text-[11px] leading-snug text-ink-soft">
          Showing links repeated{" "}
          <span className="figure text-ink">{filters.minWeight}+</span>{" "}
          {filters.minWeight === 1 ? "time" : "times"}.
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

      <Section title="Matching now">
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
        {visibleCounts.creators === 0 && (
          <p className="mt-3 text-[11.5px] leading-snug text-grease">
            Nothing matches. Widen the audience size, or clear a genre or country.
          </p>
        )}
      </Section>
    </div>
  );
}
