"use client";

import { useEffect, useState } from "react";
import { formatCompact } from "@/lib/format";
import {
  downloadCsv,
  loadShortlist,
  saveShortlist,
  type ShortlistEntry,
} from "@/lib/shortlist";

/** Hook owning the pitch list. Reads localStorage once, writes on change. */
export function useShortlist() {
  const [entries, setEntries] = useState<ShortlistEntry[]>([]);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    setEntries(loadShortlist());
    setReady(true);
  }, []);

  useEffect(() => {
    if (ready) saveShortlist(entries);
  }, [entries, ready]);

  return {
    entries,
    has: (id: string) => entries.some((e) => e.id === id),
    toggle: (entry: ShortlistEntry) =>
      setEntries((list) =>
        list.some((e) => e.id === entry.id)
          ? list.filter((e) => e.id !== entry.id)
          : [...list, entry],
      ),
    remove: (id: string) => setEntries((list) => list.filter((e) => e.id !== id)),
    clear: () => setEntries([]),
  };
}

export default function ShortlistPanel({
  entries,
  onRemove,
  onClear,
  onSelect,
  onClose,
}: {
  entries: ShortlistEntry[];
  onRemove: (id: string) => void;
  onClear: () => void;
  onSelect: (id: string) => void;
  onClose: () => void;
}) {
  const creators = entries.filter((e) => e.type === "creator");
  const brands = entries.filter((e) => e.type === "brand");

  return (
    <div className="sheet-in flex h-full flex-col">
      <header className="flex items-start justify-between gap-3 border-b border-rule px-5 py-4">
        <div>
          <p className="label mb-1">Pitch list</p>
          <h2 className="font-display text-[20px] font-extrabold leading-tight tracking-tightest">
            {entries.length} saved
          </h2>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close pitch list"
          className="shrink-0 border border-rule px-2 py-1 font-mono text-[11px] text-ink-soft transition-colors hover:border-ink hover:text-ink"
        >
          ESC
        </button>
      </header>

      {entries.length === 0 ? (
        <div className="px-5 py-6">
          <p className="text-[13px] leading-relaxed text-ink-soft">
            Nothing saved yet. Star a creator or brand from its panel to build a
            list you can export and work through.
          </p>
        </div>
      ) : (
        <>
          <div className="border-b border-rule p-4">
            <button
              type="button"
              onClick={() => downloadCsv(entries)}
              className="w-full border border-ink bg-ink px-4 py-2.5 font-display text-[12px] font-bold uppercase tracking-[0.08em] text-paper transition-transform hover:-translate-y-px"
            >
              Export {entries.length} as CSV
            </button>
            <button
              type="button"
              onClick={onClear}
              className="mt-2 w-full py-1 font-mono text-[10px] uppercase tracking-wider text-ink-soft hover:text-grease"
            >
              Clear list
            </button>
          </div>

          <div className="flex-1 overflow-y-auto">
            {[
              { title: `Creators (${creators.length})`, rows: creators },
              { title: `Brands (${brands.length})`, rows: brands },
            ]
              .filter((g) => g.rows.length > 0)
              .map((group) => (
                <section key={group.title} className="px-5 py-4">
                  <h3 className="label mb-2">{group.title}</h3>
                  <ul className="space-y-px">
                    {group.rows.map((e) => (
                      <li key={e.id} className="flex items-stretch gap-px">
                        <button
                          type="button"
                          onClick={() => onSelect(e.id)}
                          className="flex min-w-0 flex-1 items-baseline justify-between gap-2 px-2 py-2 text-left transition-colors hover:bg-paper-deep"
                        >
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-[13px]">{e.label}</span>
                            <span className="block text-[11px] text-ink-soft">
                              {e.type === "creator"
                                ? [formatCompact(e.subscriberCount), e.country]
                                    .filter(Boolean)
                                    .join(" · ")
                                : (e.category ?? "brand")}
                            </span>
                          </span>
                        </button>
                        <button
                          type="button"
                          onClick={() => onRemove(e.id)}
                          aria-label={`Remove ${e.label} from the pitch list`}
                          className="shrink-0 border border-rule px-2 font-mono text-[11px] text-ink-soft transition-colors hover:border-grease hover:text-grease"
                        >
                          &times;
                        </button>
                      </li>
                    ))}
                  </ul>
                </section>
              ))}
          </div>
        </>
      )}
    </div>
  );
}
