"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  CreatorGapResult,
  Facets,
  Graph,
  GraphNode,
  SponsorGapResult,
} from "@/lib/types";
import {
  EMPTY_FILTERS,
  creatorMatchesFilter,
  filtersFromQuery,
  filtersToQuery,
  toGraphFilter,
  type Filters,
} from "@/lib/filter";
import Compare from "./Compare";
import CreatorGapPanel from "./CreatorGapPanel";
import DetailPanel from "./DetailPanel";
import DiscoveryPanel from "./DiscoveryPanel";
import EvidencePanel from "./EvidencePanel";
import GapPanel from "./GapPanel";
import GlobalSearch from "./GlobalSearch";
import GraphCanvas from "./GraphCanvas";
import Masthead from "./Masthead";
import ShortlistPanel, { useShortlist } from "./Shortlist";
import { toEntry } from "@/lib/shortlist";

export type Mode = "creator" | "brand";

function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    const query = window.matchMedia("(prefers-reduced-motion: reduce)");
    setReduced(query.matches);
    const onChange = (e: MediaQueryListEvent) => setReduced(e.matches);
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  }, []);
  return reduced;
}

export default function Explorer({
  graph,
  facets,
}: {
  graph: Graph;
  facets: Facets;
}) {
  const [mode, setMode] = useState<Mode>("creator");
  const [filters, setFilters] = useState<Filters>(EMPTY_FILTERS);
  const [selected, setSelected] = useState<GraphNode | null>(null);
  const [sponsorGap, setSponsorGap] = useState<SponsorGapResult | null>(null);
  const [creatorGap, setCreatorGap] = useState<CreatorGapResult | null>(null);
  const [gapLoading, setGapLoading] = useState(false);
  const [evidence, setEvidence] = useState<{ creatorId: string; brandId: string } | null>(
    null,
  );
  const [focusToken, setFocusToken] = useState<{ id: string; nonce: number } | null>(null);
  const [settling, setSettling] = useState(true);
  const [railOpen, setRailOpen] = useState(false);
  const [shortlistOpen, setShortlistOpen] = useState(false);
  const [compareWith, setCompareWith] = useState<GraphNode | null>(null);
  const hydrated = useRef(false);
  const shortlist = useShortlist();

  const reducedMotion = usePrefersReducedMotion();
  const nodeById = useMemo(
    () => new Map(graph.nodes.map((n) => [n.id, n] as const)),
    [graph],
  );

  // ---- URL <-> state -----------------------------------------------------
  // Read once on mount so a shared link opens the same view, then write on
  // every change. replaceState rather than push, so filter tweaks do not fill
  // the back button with dozens of intermediate states.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    setFilters(filtersFromQuery(window.location.search));
    if (params.get("mode") === "brand") setMode("brand");
    const focus = params.get("focus");
    if (focus) setFocusToken({ id: focus, nonce: Date.now() });
    hydrated.current = true;
  }, []);

  useEffect(() => {
    if (!hydrated.current) return;
    const parts = [
      filtersToQuery(filters),
      mode === "brand" ? "mode=brand" : "",
      // Keep the selected node in the URL. Without this the focus param is
      // consumed on load and immediately erased, so a link to a specific
      // creator survives exactly one render and cannot be shared.
      selected ? `focus=${encodeURIComponent(selected.id)}` : "",
    ].filter(Boolean);
    const next = parts.length ? `?${parts.join("&")}` : window.location.pathname;
    window.history.replaceState(null, "", next);
  }, [filters, mode, selected]);

  // Apply a focus token that arrived from the URL once nodes are known.
  //
  // Each token is applied exactly once, tracked by nonce. Depending on
  // `selected` here instead would make closing the panel re-run this effect,
  // find the still-live token, and immediately re-select the same node - so
  // ESC and the close button would appear to do nothing at all.
  const appliedFocus = useRef<number | null>(null);
  useEffect(() => {
    if (!focusToken || appliedFocus.current === focusToken.nonce) return;
    appliedFocus.current = focusToken.nonce;
    const node = nodeById.get(focusToken.id);
    if (node) setSelected(node);
  }, [focusToken, nodeById]);

  const graphFilter = useMemo(() => toGraphFilter(filters), [filters]);

  const visibleCounts = useMemo(() => {
    const matching = new Set(
      graph.nodes.filter((n) => creatorMatchesFilter(n, graphFilter)).map((n) => n.id),
    );
    const brands = new Set<string>();
    let edges = 0;
    for (const e of graph.edges) {
      if (e.count < filters.minWeight) continue;
      if (filters.since && e.lastSeen < filters.since) continue;
      if (!matching.has(e.source)) continue;
      brands.add(e.target);
      edges++;
    }
    return { creators: matching.size, brands: brands.size, edges };
  }, [graph, graphFilter, filters.minWeight, filters.since]);

  const closeAll = useCallback(() => {
    setSponsorGap(null);
    setCreatorGap(null);
    setEvidence(null);
    setSelected(null);
  }, []);

  // ESC unwinds one layer at a time rather than dumping the user to the graph.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key !== "Escape") return;
      if (compareWith) setCompareWith(null);
      else if (shortlistOpen) setShortlistOpen(false);
      else if (evidence) setEvidence(null);
      else if (sponsorGap) setSponsorGap(null);
      else if (creatorGap) setCreatorGap(null);
      else setSelected(null);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [evidence, sponsorGap, creatorGap, shortlistOpen, compareWith]);

  const findSponsorGaps = useCallback(async () => {
    if (!selected || selected.type !== "creator") return;
    setGapLoading(true);
    try {
      const res = await fetch(`/api/creator/${encodeURIComponent(selected.id)}/gap`);
      if (res.ok) {
        setCreatorGap(null);
        setSponsorGap(await res.json());
      }
    } catch {
      // Leaving the detail panel open beats a blank screen.
    } finally {
      setGapLoading(false);
    }
  }, [selected]);

  const findCreatorsToPitch = useCallback(async () => {
    if (!selected || selected.type !== "brand") return;
    setGapLoading(true);
    try {
      // The audience profile is whatever the discovery panel is already set
      // to - the brand does not have to state its target twice.
      const query = filtersToQuery(filters);
      const res = await fetch(
        `/api/brand/${encodeURIComponent(selected.id)}/gap${query ? `?${query}` : ""}`,
      );
      if (res.ok) {
        setSponsorGap(null);
        setCreatorGap(await res.json());
      }
    } catch {
      /* keep the panel */
    } finally {
      setGapLoading(false);
    }
  }, [selected, filters]);

  const selectById = useCallback(
    (id: string) => {
      const node = nodeById.get(id);
      if (!node) return;
      setSponsorGap(null);
      setCreatorGap(null);
      setEvidence(null);
      setSelected(node);
      setFocusToken({ id, nonce: Date.now() });
    },
    [nodeById],
  );

  const gapMode = sponsorGap !== null || creatorGap !== null;
  // Comparison needs two nodes of the SAME type - comparing a creator to a
  // brand has no meaningful shared axis.
  const comparing =
    compareWith && selected && compareWith.type === selected.type
      ? { a: compareWith, b: selected }
      : null;

  const panelOpen =
    gapMode ||
    selected !== null ||
    evidence !== null ||
    shortlistOpen ||
    comparing !== null;

  // The canvas highlights one shape of result at a time; translate the
  // brand-side result into the same shape so it can stay unchanged.
  const canvasGap: SponsorGapResult | null = useMemo(() => {
    if (sponsorGap) return sponsorGap;
    if (!creatorGap) return null;
    return {
      creatorId: creatorGap.brandId,
      creatorLabel: creatorGap.brandLabel,
      peerIds: [],
      peerNames: creatorGap.competitorLabels,
      peerBasis: "shared-brands",
      gaps: creatorGap.gaps.map((g) => ({
        brandId: g.creatorId,
        brandLabel: g.creatorLabel,
        peerCount: g.competitorCount,
        peerNames: g.competitors,
        mostRecentDate: g.mostRecentDate,
        score: g.score,
      })),
    };
  }, [sponsorGap, creatorGap]);

  return (
    <div className="flex h-[100dvh] flex-col overflow-hidden">
      <Masthead meta={graph.meta}>
        <div className="flex items-center gap-2">
          <div
            role="group"
            aria-label="What are you looking for"
            className="flex border border-rule"
          >
            {(["creator", "brand"] as const).map((m) => (
              <button
                key={m}
                type="button"
                aria-pressed={mode === m}
                onClick={() => {
                  setMode(m);
                  closeAll();
                }}
                className={`px-2.5 py-1 font-mono text-[10px] uppercase tracking-wider transition-colors ${
                  mode === m ? "bg-ink text-paper" : "text-ink-soft hover:text-ink"
                }`}
              >
                {m === "creator" ? "I'm a creator" : "I'm a brand"}
              </button>
            ))}
          </div>
          <GlobalSearch onPick={(hit) => selectById(hit.id)} />
          <button
            type="button"
            onClick={() => setShortlistOpen(true)}
            aria-label={`Open pitch list, ${shortlist.entries.length} saved`}
            className="shrink-0 border border-rule px-2.5 py-1 font-mono text-[10px] uppercase tracking-wider text-ink-soft transition-colors hover:border-ink hover:text-ink"
          >
            List
            {shortlist.entries.length > 0 && (
              <span className="ml-1.5 bg-grease px-1 text-paper">
                {shortlist.entries.length}
              </span>
            )}
          </button>
        </div>
      </Masthead>

      <div className="relative flex min-h-0 flex-1">
        <aside
          className={`absolute inset-y-0 left-0 z-30 w-[var(--rail)] max-w-[85vw] border-r border-rule bg-paper transition-transform duration-200 md:static md:translate-x-0 ${
            railOpen ? "translate-x-0 shadow-xl" : "-translate-x-full md:shadow-none"
          }`}
        >
          <DiscoveryPanel
            facets={facets}
            filters={filters}
            onFiltersChange={setFilters}
            visibleCounts={visibleCounts}
            onReset={() => setFilters(EMPTY_FILTERS)}
          />
        </aside>

        {railOpen && (
          <button
            type="button"
            aria-label="Close filters"
            onClick={() => setRailOpen(false)}
            className="absolute inset-0 z-20 bg-ink/20 md:hidden"
          />
        )}

        <main className="paper-grain relative min-w-0 flex-1">
          <GraphCanvas
            graph={graph}
            filters={filters}
            selectedId={selected?.id ?? null}
            gapResult={canvasGap}
            gapMode={gapMode}
            focusToken={focusToken}
            onSelect={(node) => {
              setSponsorGap(null);
              setCreatorGap(null);
              setEvidence(null);
              setSelected(node);
            }}
            reducedMotion={reducedMotion}
            onSettled={() => setSettling(false)}
          />

          {settling && (
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
              <div className="border border-rule bg-paper/90 px-4 py-2.5">
                <p className="label mb-1">Setting the plate</p>
                <p className="font-mono text-[12px] text-ink-soft">
                  Placing {graph.meta.channelCount} creators and{" "}
                  {graph.meta.brandCount} brands&hellip;
                </p>
              </div>
            </div>
          )}

          <button
            type="button"
            onClick={() => setRailOpen(true)}
            className="absolute left-3 top-3 z-10 border border-ink bg-paper px-3 py-1.5 font-mono text-[11px] uppercase tracking-wider md:hidden"
          >
            Filters
          </button>

          {!settling && !panelOpen && (
            <p className="pointer-events-none absolute bottom-3 left-1/2 z-10 -translate-x-1/2 whitespace-nowrap border border-rule bg-paper/90 px-3 py-1.5 text-center font-mono text-[11px] text-ink-soft">
              {mode === "creator"
                ? "Click a creator to see their sponsors"
                : "Click a brand to see who it sponsors"}
            </p>
          )}
        </main>

        {panelOpen && (
          <aside className="absolute inset-0 z-30 border-l border-rule bg-paper md:static md:w-[var(--panel)] md:shrink-0">
            {comparing ? (
              <Compare
                graph={graph}
                a={comparing.a}
                b={comparing.b}
                onClose={() => setCompareWith(null)}
                onSelectId={(id) => {
                  setCompareWith(null);
                  selectById(id);
                }}
                onSwap={() => {
                  setCompareWith(comparing.b);
                  setSelected(comparing.a);
                }}
              />
            ) : shortlistOpen ? (
              <ShortlistPanel
                entries={shortlist.entries}
                onRemove={shortlist.remove}
                onClear={shortlist.clear}
                onSelect={(id) => {
                  setShortlistOpen(false);
                  selectById(id);
                }}
                onClose={() => setShortlistOpen(false)}
              />
            ) : evidence ? (
              <EvidencePanel
                creatorId={evidence.creatorId}
                brandId={evidence.brandId}
                onClose={() => setEvidence(null)}
              />
            ) : sponsorGap ? (
              <GapPanel
                result={sponsorGap}
                onClose={() => setSponsorGap(null)}
                onSelectId={selectById}
                reducedMotion={reducedMotion}
              />
            ) : creatorGap ? (
              <CreatorGapPanel
                result={creatorGap}
                onClose={() => setCreatorGap(null)}
                onSelectId={selectById}
                reducedMotion={reducedMotion}
              />
            ) : (
              selected && (
                <DetailPanel
                  node={selected}
                  graph={graph}
                  onClose={closeAll}
                  onFindGaps={
                    selected.type === "creator" ? findSponsorGaps : findCreatorsToPitch
                  }
                  onSelectId={selectById}
                  onShowEvidence={(creatorId, brandId) =>
                    setEvidence({ creatorId, brandId })
                  }
                  gapLoading={gapLoading}
                  starred={shortlist.has(selected.id)}
                  onToggleStar={() => shortlist.toggle(toEntry(selected))}
                  compareCandidates={graph.nodes.filter(
                    (n) => n.type === selected.type && n.id !== selected.id,
                  )}
                  onCompare={(id) => {
                    const node = nodeById.get(id);
                    if (node) setCompareWith(node);
                  }}
                />
              )
            )}
          </aside>
        )}
      </div>
    </div>
  );
}
