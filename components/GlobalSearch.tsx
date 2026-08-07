"use client";

import { useEffect, useRef, useState } from "react";
import type { SearchHit } from "@/lib/types";

/** One box across creators and brands. Enter takes the top hit. */
export default function GlobalSearch({
  onPick,
}: {
  onPick: (hit: SearchHit) => void;
}) {
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const boxRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const q = query.trim();
    if (!q) {
      setHits([]);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      fetch(`/api/search?q=${encodeURIComponent(q)}`)
        .then((r) => (r.ok ? r.json() : { hits: [] }))
        .then((data) => {
          if (!cancelled) {
            setHits(data.hits ?? []);
            setActive(0);
          }
        })
        .catch(() => {
          if (!cancelled) setHits([]);
        });
    }, 120);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [query]);

  useEffect(() => {
    function away(e: MouseEvent) {
      if (!boxRef.current?.contains(e.target as Node)) setOpen(false);
    }
    document.addEventListener("mousedown", away);
    return () => document.removeEventListener("mousedown", away);
  }, []);

  function pick(hit: SearchHit) {
    onPick(hit);
    setQuery(hit.label);
    setOpen(false);
  }

  return (
    <div ref={boxRef} className="relative w-full max-w-xs">
      <input
        type="text"
        role="combobox"
        aria-expanded={open && hits.length > 0}
        aria-controls="search-results"
        aria-autocomplete="list"
        value={query}
        placeholder="Search creators and brands"
        aria-label="Search creators and brands"
        onChange={(e) => {
          setQuery(e.target.value);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") {
            e.preventDefault();
            setActive((i) => Math.min(i + 1, hits.length - 1));
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            setActive((i) => Math.max(i - 1, 0));
          } else if (e.key === "Enter" && hits[active]) {
            pick(hits[active]);
          } else if (e.key === "Escape") {
            setOpen(false);
          }
        }}
        className="w-full border border-rule bg-paper-deep px-3 py-1.5 font-mono text-[12px] text-ink placeholder:text-ink-soft/70 focus:border-ink focus:outline-none"
      />

      {open && hits.length > 0 && (
        <ul
          id="search-results"
          role="listbox"
          className="absolute left-0 right-0 top-full z-40 mt-1 max-h-72 overflow-y-auto border border-ink bg-paper shadow-[3px_3px_0_0_rgba(23,20,15,0.16)]"
        >
          {hits.map((hit, i) => (
            <li key={`${hit.type}-${hit.id}`} role="option" aria-selected={i === active}>
              <button
                type="button"
                onClick={() => pick(hit)}
                onMouseEnter={() => setActive(i)}
                className={`flex w-full items-center gap-2 px-3 py-2 text-left text-[12.5px] ${
                  i === active ? "bg-highlight/40" : ""
                }`}
              >
                <span
                  aria-hidden
                  className={
                    hit.type === "creator"
                      ? "h-2.5 w-2.5 shrink-0 rounded-full bg-ink"
                      : "h-2.5 w-2.5 shrink-0 bg-stamp"
                  }
                />
                <span className="min-w-0 flex-1">
                  <span className="block truncate">{hit.label}</span>
                  <span className="block truncate text-[10.5px] text-ink-soft">
                    {hit.sublabel}
                  </span>
                </span>
                <span className="figure shrink-0 text-[11px] text-ink-soft">
                  {hit.totalSponsorships}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}

      {open && query.trim() && hits.length === 0 && (
        <p className="absolute left-0 right-0 top-full z-40 mt-1 border border-rule bg-paper px-3 py-2 text-[11.5px] leading-snug text-ink-soft">
          Nothing by that name. Try fewer letters.
        </p>
      )}
    </div>
  );
}
