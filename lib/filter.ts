/**
 * Pure discovery-filter predicates.
 *
 * Deliberately separate from lib/graph.ts: that module imports graph.json, so
 * anything the client pulls from it drags the entire graph into the bundle a
 * second time. The canvas and the panels need the matching rules, not the
 * data, so the rules live here.
 */

import type { Genre, GraphFilter, GraphNode } from "./types";

/** The filter state the UI carries. Nulls and empty arrays mean "any". */
export type Filters = {
  niche: string | null;
  minWeight: number;
  since: string | null;
  minSubs: number | null;
  maxSubs: number | null;
  language: string[];
  country: string[];
  genre: Genre[];
};

export const EMPTY_FILTERS: Filters = {
  niche: null,
  minWeight: 1,
  since: null,
  minSubs: null,
  maxSubs: null,
  language: [],
  country: [],
  genre: [],
};

/** UI shape -> the shape the query layer and API speak. */
export function toGraphFilter(f: Filters): GraphFilter {
  return {
    niche: (f.niche as GraphFilter["niche"]) ?? undefined,
    since: f.since ?? undefined,
    minWeight: f.minWeight > 1 ? f.minWeight : undefined,
    minSubs: f.minSubs ?? undefined,
    maxSubs: f.maxSubs ?? undefined,
    language: f.language.length ? f.language : undefined,
    country: f.country.length ? f.country : undefined,
    genre: f.genre.length ? f.genre : undefined,
  };
}

/**
 * Does one creator satisfy the discovery criteria?
 *
 * Every clause is "unset means any", so an empty filter matches the whole
 * corpus rather than nothing - the difference between a discovery tool that
 * opens full and one that opens blank.
 */
export function creatorMatchesFilter(node: GraphNode, filter: GraphFilter): boolean {
  if (node.type !== "creator") return false;
  if (filter.niche && node.niche !== filter.niche) return false;

  const subs = node.subscriberCount ?? 0;
  if (filter.minSubs !== undefined && subs < filter.minSubs) return false;
  if (filter.maxSubs !== undefined && subs > filter.maxSubs) return false;

  if (filter.language?.length) {
    if (!node.language || !filter.language.includes(node.language)) return false;
  }
  if (filter.country?.length) {
    if (!node.country || !filter.country.includes(node.country)) return false;
  }
  if (filter.genre?.length) {
    const genres = node.genre ?? [];
    if (!filter.genre.some((g) => genres.includes(g))) return false;
  }
  return true;
}

/** Serialize filters into a shareable query string. Defaults are omitted. */
export function filtersToQuery(f: Filters): string {
  const p = new URLSearchParams();
  if (f.niche) p.set("niche", f.niche);
  if (f.minWeight > 1) p.set("minWeight", String(f.minWeight));
  if (f.since) p.set("since", f.since.slice(0, 10));
  if (f.minSubs !== null) p.set("minSubs", String(f.minSubs));
  if (f.maxSubs !== null) p.set("maxSubs", String(f.maxSubs));
  if (f.language.length) p.set("language", f.language.join(","));
  if (f.country.length) p.set("country", f.country.join(","));
  if (f.genre.length) p.set("genre", f.genre.join(","));
  return p.toString();
}

const GENRES: Genre[] = [
  "technology", "finance", "fitness", "health", "gaming", "education",
  "lifestyle", "food", "business", "entertainment", "music", "sports",
  "society", "vehicles", "hobbies",
];

/** Read filters back out of a query string. Junk falls back to the default. */
export function filtersFromQuery(search: string): Filters {
  const p = new URLSearchParams(search);
  const num = (key: string) => {
    const n = Number(p.get(key));
    return Number.isFinite(n) && n > 0 ? n : null;
  };
  const csv = (key: string) =>
    (p.get(key) ?? "")
      .split(",")
      .map((v) => v.trim())
      .filter(Boolean);

  const niche = p.get("niche");
  const minWeight = Number(p.get("minWeight"));
  const since = p.get("since");

  return {
    niche: niche === "tech" || niche === "finance" || niche === "fitness" ? niche : null,
    minWeight: Number.isFinite(minWeight) && minWeight >= 1 && minWeight <= 6 ? minWeight : 1,
    since: since && !Number.isNaN(Date.parse(since)) ? new Date(since).toISOString() : null,
    minSubs: num("minSubs"),
    maxSubs: num("maxSubs"),
    language: csv("language"),
    country: csv("country").map((c) => c.toUpperCase()),
    genre: csv("genre").filter((g): g is Genre => (GENRES as string[]).includes(g)),
  };
}
