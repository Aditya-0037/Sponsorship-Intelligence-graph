import { NextResponse } from "next/server";
import { getFilteredGraph } from "@/lib/graph";
import type { Genre, GraphFilter, Niche } from "@/lib/types";

const NICHES: Niche[] = ["tech", "finance", "fitness"];
const GENRES: Genre[] = [
  "technology", "finance", "fitness", "health", "gaming", "education",
  "lifestyle", "food", "business", "entertainment", "music", "sports",
  "society", "vehicles", "hobbies",
];

/** Comma-separated list -> validated array. Unknown values are dropped, not fatal. */
function list<T extends string>(raw: string | null, allowed: readonly T[]): T[] | undefined {
  if (!raw) return undefined;
  const values = raw
    .split(",")
    .map((v) => v.trim())
    .filter((v): v is T => (allowed as readonly string[]).includes(v));
  return values.length > 0 ? values : undefined;
}

/**
 * Absent param -> undefined, NOT 0.
 *
 * Number(null) is 0 and Number("") is 0, so the obvious version of this
 * silently sets maxSubs=0 whenever the caller omits it, which excludes every
 * creator on earth. The explicit null/empty check is the whole point.
 */
function positiveInt(raw: string | null): number | undefined {
  if (raw === null || raw.trim() === "") return undefined;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : undefined;
}

/**
 * GET /api/graph
 *   ?niche=tech&since=2025-01-01&minWeight=2
 *   &minSubs=100000&maxSubs=5000000
 *   &language=en&country=US,CA&genre=technology,finance
 *
 * Served from the in-memory graph. No database, no network - a filter over an
 * object indexed once at boot. Malformed values are ignored rather than
 * rejected, so a stale bookmark degrades to a broader view instead of a 400.
 */
export function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const filter: GraphFilter = {};

  const niche = params.get("niche");
  if (niche && NICHES.includes(niche as Niche)) filter.niche = niche as Niche;

  const since = params.get("since");
  if (since && !Number.isNaN(Date.parse(since))) {
    filter.since = new Date(since).toISOString();
  }

  const minWeight = Number(params.get("minWeight"));
  if (Number.isFinite(minWeight) && minWeight > 0) filter.minWeight = minWeight;

  const minSubs = positiveInt(params.get("minSubs"));
  const maxSubs = positiveInt(params.get("maxSubs"));
  // A reversed range would silently match nothing; treat it as the user
  // dragging the handles past each other and swap.
  if (minSubs !== undefined && maxSubs !== undefined && minSubs > maxSubs) {
    filter.minSubs = maxSubs;
    filter.maxSubs = minSubs;
  } else {
    if (minSubs !== undefined) filter.minSubs = minSubs;
    if (maxSubs !== undefined) filter.maxSubs = maxSubs;
  }

  const languages = params.get("language");
  if (languages) {
    const parsed = languages.split(",").map((v) => v.trim()).filter(Boolean);
    if (parsed.length) filter.language = parsed;
  }
  const countries = params.get("country");
  if (countries) {
    const parsed = countries.split(",").map((v) => v.trim().toUpperCase()).filter(Boolean);
    if (parsed.length) filter.country = parsed;
  }
  const genres = list<Genre>(params.get("genre"), GENRES);
  if (genres) filter.genre = genres;

  return NextResponse.json(getFilteredGraph(filter), {
    headers: { "Cache-Control": "public, max-age=0, s-maxage=3600" },
  });
}
