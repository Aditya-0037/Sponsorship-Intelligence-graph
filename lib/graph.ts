/**
 * The query layer. Loads graph.json once, indexes it once, answers everything
 * from memory.
 *
 * There is no database and there is no request-time network call. The graph is
 * ~200 creators, ~400 brands and a few thousand edges - an object this size is
 * faster to scan in JS than to round-trip to anything else.
 *
 * graph.json is imported rather than read from disk so that the bundler traces
 * it into the deployment. A clean clone with zero environment variables serves
 * the whole app from this import.
 */

import graphJson from "../data/graph.json";
import { creatorMatchesFilter } from "./filter";
import type {
  BrandDetail,
  CompetitiveSet,
  CreatorDetail,
  CreatorGapResult,
  EdgeEvidence,
  LapsedDeal,
  MatchBreakdown,
  Momentum,
  SaturationRow,
  SimilarNode,
  Facets,
  GapBrand,
  GapCreator,
  Genre,
  Graph,
  GraphEdge,
  GraphFilter,
  GraphNode,
  Niche,
  SearchHit,
  SponsorGapResult,
  TimelinePoint,
} from "./types";

// ---------------------------------------------------------------------------
// Sponsor Gap tuning. Exported so the tests pin the same numbers the app uses.
// ---------------------------------------------------------------------------

export const GAP_CONFIG = {
  /** Brands two creators must share before they count as peers. */
  MIN_SHARED_BRANDS: 2,
  /** Below this many shared-brand peers, fall back to same-niche neighbours. */
  MIN_PEERS_BEFORE_FALLBACK: 5,
  /** Hard cap on the peer set. */
  MAX_PEERS: 12,
  /** Gap brands returned. */
  MAX_GAPS: 15,
  /** Creators returned by the brand-side gap. */
  MAX_GAP_CREATORS: 20,
  /** Recency weighting: full weight inside 3 months, floor past 12. */
  FULL_WEIGHT_MONTHS: 3,
  FLOOR_WEIGHT_MONTHS: 12,
  FLOOR_WEIGHT: 0.3,
} as const;

// ---------------------------------------------------------------------------
// Load + index
// ---------------------------------------------------------------------------

type Index = {
  graph: Graph;
  nodeById: Map<string, GraphNode>;
  creators: GraphNode[];
  brands: GraphNode[];
  /** creatorId -> brandIds */
  brandsByCreator: Map<string, Set<string>>;
  /** brandId -> creatorIds */
  creatorsByBrand: Map<string, Set<string>>;
  /** "creatorId|brandId" -> edge */
  edgeByPair: Map<string, GraphEdge>;
  edgesByCreator: Map<string, GraphEdge[]>;
  edgesByBrand: Map<string, GraphEdge[]>;
};

let cached: Index | null = null;

function buildIndex(graph: Graph): Index {
  const nodeById = new Map<string, GraphNode>();
  const creators: GraphNode[] = [];
  const brands: GraphNode[] = [];

  for (const node of graph.nodes) {
    nodeById.set(node.id, node);
    if (node.type === "creator") creators.push(node);
    else brands.push(node);
  }

  const brandsByCreator = new Map<string, Set<string>>();
  const creatorsByBrand = new Map<string, Set<string>>();
  const edgeByPair = new Map<string, GraphEdge>();
  const edgesByCreator = new Map<string, GraphEdge[]>();
  const edgesByBrand = new Map<string, GraphEdge[]>();

  for (const edge of graph.edges) {
    if (!brandsByCreator.has(edge.source)) brandsByCreator.set(edge.source, new Set());
    brandsByCreator.get(edge.source)!.add(edge.target);

    if (!creatorsByBrand.has(edge.target)) creatorsByBrand.set(edge.target, new Set());
    creatorsByBrand.get(edge.target)!.add(edge.source);

    edgeByPair.set(`${edge.source}|${edge.target}`, edge);

    if (!edgesByCreator.has(edge.source)) edgesByCreator.set(edge.source, []);
    edgesByCreator.get(edge.source)!.push(edge);

    if (!edgesByBrand.has(edge.target)) edgesByBrand.set(edge.target, []);
    edgesByBrand.get(edge.target)!.push(edge);
  }

  return {
    graph,
    nodeById,
    creators,
    brands,
    brandsByCreator,
    creatorsByBrand,
    edgeByPair,
    edgesByCreator,
    edgesByBrand,
  };
}

/** Index an arbitrary graph - used by the tests against fixture data. */
export function indexGraph(graph: Graph): Index {
  return buildIndex(graph);
}

function getIndex(): Index {
  if (!cached) cached = buildIndex(graphJson as unknown as Graph);
  return cached;
}

export function getGraph(): Graph {
  return getIndex().graph;
}

export function isGraphEmpty(): boolean {
  return getIndex().graph.nodes.length === 0;
}

// ---------------------------------------------------------------------------
// Basic lookups
// ---------------------------------------------------------------------------

export function getNode(id: string): GraphNode | undefined {
  return getIndex().nodeById.get(id);
}

export function getCreators(): GraphNode[] {
  return getIndex().creators;
}

export function getBrands(): GraphNode[] {
  return getIndex().brands;
}

export function searchCreators(query: string, limit = 8): GraphNode[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  return getIndex()
    .creators.filter((c) => c.label.toLowerCase().includes(q))
    .sort((a, b) => {
      const aStarts = a.label.toLowerCase().startsWith(q) ? 0 : 1;
      const bStarts = b.label.toLowerCase().startsWith(q) ? 0 : 1;
      return aStarts - bStarts || b.totalSponsorships - a.totalSponsorships;
    })
    .slice(0, limit);
}

// ---------------------------------------------------------------------------
// Filtering
// ---------------------------------------------------------------------------

/**
 * Filter edges first, then keep only the nodes still attached to one. The
 * min-weight slider in the UI runs through here, so it has to drop orphaned
 * brand nodes too - otherwise raising the threshold leaves a field of
 * disconnected dots.
 */
/** Re-exported so the query layer and the client apply identical rules. */
export const creatorMatches = creatorMatchesFilter;

export function getFilteredGraph(filter: GraphFilter = {}): Graph {
  const { graph } = getIndex();
  const { since, minWeight } = filter;

  // Which creators survive the discovery criteria. Computed once - doing it
  // per edge would re-evaluate the same creator hundreds of times.
  const matchingCreators = new Set(
    graph.nodes.filter((n) => creatorMatches(n, filter)).map((n) => n.id),
  );

  const edges = graph.edges.filter((e) => {
    if (minWeight !== undefined && e.count < minWeight) return false;
    if (since && e.lastSeen < since) return false;
    if (!matchingCreators.has(e.source)) return false;
    return true;
  });

  const keptCreators = new Set(edges.map((e) => e.source));
  const keptBrands = new Set(edges.map((e) => e.target));

  // Creators matching the discovery criteria stay visible even with no
  // surviving edges - "nobody sponsors this creator yet" is the single most
  // useful thing a brand can learn here.
  const nodes = graph.nodes.filter((n) => {
    if (n.type === "creator") return matchingCreators.has(n.id);
    return keptBrands.has(n.id);
  });

  const creatorWeight = new Map<string, number>();
  const brandWeight = new Map<string, number>();
  for (const e of edges) {
    creatorWeight.set(e.source, (creatorWeight.get(e.source) ?? 0) + e.count);
    brandWeight.set(e.target, (brandWeight.get(e.target) ?? 0) + e.count);
  }

  return {
    nodes: nodes.map((n) => ({
      ...n,
      totalSponsorships:
        (n.type === "creator" ? creatorWeight.get(n.id) : brandWeight.get(n.id)) ?? 0,
    })),
    edges,
    meta: { ...graph.meta, channelCount: keptCreators.size, brandCount: keptBrands.size },
  };
}

// ---------------------------------------------------------------------------
// Discovery support (Phase 2)
// ---------------------------------------------------------------------------

/** The options the discovery panel offers, derived from the data itself. */
export function getFacets(): Facets {
  const { creators } = getIndex();

  const tally = <T extends string>(pick: (n: GraphNode) => T | T[] | null | undefined) => {
    const counts = new Map<T, number>();
    for (const node of creators) {
      const value = pick(node);
      if (value === null || value === undefined) continue;
      for (const v of Array.isArray(value) ? value : [value]) {
        counts.set(v, (counts.get(v) ?? 0) + 1);
      }
    }
    return [...counts.entries()]
      .map(([value, count]) => ({ value, count }))
      .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value));
  };

  const subs = creators.map((c) => c.subscriberCount ?? 0).filter((n) => n > 0);

  return {
    countries: tally<string>((n) => n.country ?? null),
    languages: tally<string>((n) => n.language ?? null),
    genres: tally<Genre>((n) => n.genre ?? null),
    subscriberRange: {
      min: subs.length ? Math.min(...subs) : 0,
      max: subs.length ? Math.max(...subs) : 0,
    },
  };
}

/** One box, both node types. Creators rank above brands at equal relevance. */
export function searchAll(query: string, limit = 10): SearchHit[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const { creators, brands } = getIndex();

  const score = (label: string) => {
    const l = label.toLowerCase();
    if (l === q) return 0;
    if (l.startsWith(q)) return 1;
    if (l.includes(q)) return 2;
    return -1;
  };

  const hits: Array<SearchHit & { rank: number }> = [];

  for (const node of creators) {
    const rank = score(node.label);
    if (rank < 0) continue;
    hits.push({
      id: node.id,
      label: node.label,
      type: "creator",
      sublabel: [node.country, node.niche].filter(Boolean).join(" · ") || "creator",
      totalSponsorships: node.totalSponsorships,
      rank,
    });
  }
  for (const node of brands) {
    const rank = score(node.label);
    if (rank < 0) continue;
    hits.push({
      id: node.id,
      label: node.label,
      type: "brand",
      sublabel: node.category ?? "brand",
      totalSponsorships: node.totalSponsorships,
      rank,
    });
  }

  return hits
    .sort(
      (a, b) =>
        a.rank - b.rank ||
        (a.type === b.type ? 0 : a.type === "creator" ? -1 : 1) ||
        b.totalSponsorships - a.totalSponsorships,
    )
    .slice(0, limit)
    .map(({ rank: _rank, ...hit }) => hit);
}

// ---------------------------------------------------------------------------
// Evidence (Phase 3)
// ---------------------------------------------------------------------------

/**
 * The videos behind one creator-brand claim, newest first, with a deep link
 * to the exact second where a transcript-derived mention starts.
 */
export function getEvidence(
  creatorId: string,
  brandId: string,
): {
  creatorLabel: string;
  brandLabel: string;
  count: number;
  items: Array<EdgeEvidence & { url: string }>;
} | null {
  const index = getIndex();
  const edge = index.edgeByPair.get(`${creatorId}|${brandId}`);
  if (!edge) return null;

  return {
    creatorLabel: index.nodeById.get(creatorId)?.label ?? creatorId,
    brandLabel: index.nodeById.get(brandId)?.label ?? brandId,
    count: edge.count,
    items: (edge.evidence ?? []).map((item) => ({
      ...item,
      url:
        item.startTs !== null && item.startTs > 0
          ? `https://www.youtube.com/watch?v=${item.videoId}&t=${item.startTs}s`
          : `https://www.youtube.com/watch?v=${item.videoId}`,
    })),
  };
}

// ---------------------------------------------------------------------------
// Intelligence layer (Phase 4)
//
// Every function here is GATED. On 77 channels over 18 months most brands have
// too little history for a trend to mean anything, and a confident-looking
// number computed from three data points is worse than no number at all. Each
// gate is stated in its own comment and surfaced through a `sufficient` flag
// rather than silently returning noise.
// ---------------------------------------------------------------------------

export const INTEL_CONFIG = {
  /** Sponsorships a brand needs before momentum is reported. */
  MOMENTUM_MIN_SAMPLE: 5,
  MOMENTUM_WINDOW_DAYS: 90,
  /** Periods of history compared against the recent window. */
  MOMENTUM_PRIOR_PERIODS: 4,
  MOMENTUM_RISING: 1.25,
  MOMENTUM_FALLING: 0.75,
  /** A deal is lapsed after this long with no new video. */
  LAPSED_MONTHS: 6,
  /** Repeat sponsorships needed before a silence counts as lapsed. */
  LAPSED_MIN_COUNT: 2,
  /** Brands a category needs before share-of-voice is meaningful. */
  COMPETITIVE_MIN_BRANDS: 2,
  /** Shared neighbours needed to call two nodes similar. */
  SIMILAR_MIN_SHARED: 2,
  /** Peers needed before saturation is reported. */
  SATURATION_MIN_PEERS: 3,
} as const;

const DAY_MS = 86_400_000;

/**
 * Every dated sponsorship event for a brand.
 *
 * Reads `dates` (uncapped), not `evidence` (capped at 10 for display).
 * Using evidence here made a 118-sponsorship brand look like a 40-sponsorship
 * one whose entire history sat inside the recent window.
 */
function brandEventDates(index: Index, brandId: string): string[] {
  const edges = index.edgesByBrand.get(brandId) ?? [];
  return edges.flatMap(
    (e) => e.dates ?? (e.evidence ?? []).map((v) => v.publishedAt),
  );
}

/** Count events falling in the recent window vs the preceding periods. */
function splitWindows(dates: string[], now: Date): { recent: number; prior: number } {
  const windowMs = INTEL_CONFIG.MOMENTUM_WINDOW_DAYS * DAY_MS;
  const cutoff = now.getTime() - windowMs;
  const priorStart = cutoff - windowMs * INTEL_CONFIG.MOMENTUM_PRIOR_PERIODS;

  let recent = 0;
  let prior = 0;
  for (const d of dates) {
    const t = new Date(d).getTime();
    if (!Number.isFinite(t)) continue;
    if (t >= cutoff) recent++;
    else if (t >= priorStart) prior++;
  }
  return { recent, prior };
}

/**
 * Is this brand ramping up or winding down, RELATIVE TO THE CORPUS?
 *
 * The raw version of this - recent window against the brand's own trailing
 * average - reported 32 of 36 brands "rising", which was nonsense. The cause
 * is a sampling artifact: 02-videos.ts caps at 40 videos per channel, so a
 * channel uploading three times a week contributes only its last three months
 * while a monthly uploader contributes eighteen. 58.6% of the corpus sits in
 * the most recent 90 days against the 16.7% an even spread would give, so
 * almost everything looks like it is accelerating.
 *
 * Normalising by the corpus removes it: a brand is only "rising" if its SHARE
 * of all sponsorship activity grew. The denominator carries the same bias as
 * the numerator, so the bias cancels.
 */
export function computeBrandMomentum(
  index: Index,
  brandId: string,
  now: Date = new Date(),
): Momentum | null {
  const node = index.nodeById.get(brandId);
  if (!node || node.type !== "brand") return null;

  const dates = brandEventDates(index, brandId);
  const brandWindows = splitWindows(dates, now);

  const corpusDates = index.graph.edges.flatMap(
    (e) => e.dates ?? (e.evidence ?? []).map((v) => v.publishedAt),
  );
  const corpus = splitWindows(corpusDates, now);

  // What this brand would have logged in the recent window had it simply held
  // its earlier share of a corpus that is itself front-loaded.
  const corpusGrowth = corpus.prior > 0 ? corpus.recent / corpus.prior : 1;
  const expected = brandWindows.prior * corpusGrowth;

  const ratio =
    expected > 0
      ? brandWindows.recent / expected
      : brandWindows.recent > 0
        ? Infinity
        : 1;

  return {
    brandId,
    label: node.label,
    recentCount: brandWindows.recent,
    priorAverage: Number(expected.toFixed(2)),
    direction:
      ratio >= INTEL_CONFIG.MOMENTUM_RISING
        ? "rising"
        : ratio <= INTEL_CONFIG.MOMENTUM_FALLING
          ? "falling"
          : "steady",
    changePct: Number.isFinite(ratio) ? Math.round((ratio - 1) * 100) : 100,
    sufficient: dates.length >= INTEL_CONFIG.MOMENTUM_MIN_SAMPLE,
    sampleSize: dates.length,
  };
}

/**
 * Dormant relationships. A brand that sponsored someone repeatedly and then
 * went quiet is the warmest pitch available - the relationship already exists.
 */
export function computeLapsedDeals(
  index: Index,
  creatorId: string,
  now: Date = new Date(),
): LapsedDeal[] {
  const edges = index.edgesByCreator.get(creatorId) ?? [];

  return edges
    .map((e) => {
      const months =
        (now.getTime() - new Date(e.lastSeen).getTime()) / (DAY_MS * 30.44);
      return {
        brandId: e.target,
        brandLabel: index.nodeById.get(e.target)?.label ?? e.target,
        count: e.count,
        lastSeen: e.lastSeen,
        monthsSince: Math.floor(months),
      };
    })
    .filter(
      (d) =>
        d.count >= INTEL_CONFIG.LAPSED_MIN_COUNT &&
        d.monthsSince >= INTEL_CONFIG.LAPSED_MONTHS,
    )
    .sort((a, b) => b.count - a.count || a.monthsSince - b.monthsSince);
}

/** Who else sells into this category, and who owns the volume. */
export function computeCompetitiveSet(
  index: Index,
  brandId: string,
): CompetitiveSet | null {
  const node = index.nodeById.get(brandId);
  if (!node || node.type !== "brand") return null;

  const category = node.category ?? null;
  const members = category
    ? index.brands.filter((b) => b.category === category)
    : [node];

  const total = members.reduce((sum, b) => sum + b.totalSponsorships, 0);

  return {
    category,
    totalSponsorships: total,
    sufficient: members.length >= INTEL_CONFIG.COMPETITIVE_MIN_BRANDS,
    brands: members
      .map((b) => ({
        brandId: b.id,
        label: b.label,
        sponsorships: b.totalSponsorships,
        creators: (index.creatorsByBrand.get(b.id) ?? new Set()).size,
        sharePct: total > 0 ? Math.round((b.totalSponsorships / total) * 100) : 0,
        isSelf: b.id === brandId,
      }))
      .sort((a, b) => b.sponsorships - a.sponsorships),
  };
}

/** Jaccard similarity over shared neighbours. */
function similarTo(
  index: Index,
  ownSet: Set<string>,
  candidates: GraphNode[],
  neighbours: Map<string, Set<string>>,
  selfId: string,
  limit: number,
): SimilarNode[] {
  const out: SimilarNode[] = [];
  for (const candidate of candidates) {
    if (candidate.id === selfId) continue;
    const other = neighbours.get(candidate.id);
    if (!other || other.size === 0) continue;

    let shared = 0;
    for (const item of ownSet) if (other.has(item)) shared++;
    if (shared < INTEL_CONFIG.SIMILAR_MIN_SHARED) continue;

    const union = ownSet.size + other.size - shared;
    out.push({
      id: candidate.id,
      label: candidate.label,
      shared,
      similarity: union > 0 ? Number((shared / union).toFixed(3)) : 0,
    });
  }
  return out
    .sort((a, b) => b.similarity - a.similarity || b.shared - a.shared)
    .slice(0, limit);
}

export function computeSimilarBrands(
  index: Index,
  brandId: string,
  limit = 8,
): SimilarNode[] {
  const own = index.creatorsByBrand.get(brandId);
  if (!own) return [];
  return similarTo(index, own, index.brands, index.creatorsByBrand, brandId, limit);
}

export function computeSimilarCreators(
  index: Index,
  creatorId: string,
  limit = 8,
): SimilarNode[] {
  const own = index.brandsByCreator.get(creatorId);
  if (!own) return [];
  return similarTo(index, own, index.creators, index.brandsByCreator, creatorId, limit);
}

// ---- thin wrappers over the loaded graph ---------------------------------
// The compute* forms above take an explicit index so the tests can run them
// against fixtures; these are what the app calls.

export const getBrandMomentum = (brandId: string, now?: Date) =>
  computeBrandMomentum(getIndex(), brandId, now);

export const getLapsedDeals = (creatorId: string, now?: Date) =>
  computeLapsedDeals(getIndex(), creatorId, now);

export const getCompetitiveSet = (brandId: string) =>
  computeCompetitiveSet(getIndex(), brandId);

export const getCategorySaturation = (creatorId: string) =>
  computeCategorySaturation(getIndex(), creatorId);

export const getSimilarBrands = (brandId: string, limit?: number) =>
  computeSimilarBrands(getIndex(), brandId, limit);

export const getSimilarCreators = (creatorId: string, limit?: number) =>
  computeSimilarCreators(getIndex(), creatorId, limit);

/**
 * Which categories this creator is over- or under-indexed in versus peers.
 * Under-indexed means open inventory - a category their peers monetise and
 * they do not.
 */
export function computeCategorySaturation(
  index: Index,
  creatorId: string,
): SaturationRow[] {
  const node = index.nodeById.get(creatorId);
  if (!node || node.type !== "creator") return [];

  const peers = index.creators.filter(
    (c) => c.id !== creatorId && c.niche === node.niche && c.totalSponsorships > 0,
  );
  if (peers.length < INTEL_CONFIG.SATURATION_MIN_PEERS) return [];

  const countByCategory = (id: string) => {
    const counts = new Map<string, number>();
    for (const edge of index.edgesByCreator.get(id) ?? []) {
      const category = index.nodeById.get(edge.target)?.category;
      if (!category) continue;
      counts.set(category, (counts.get(category) ?? 0) + edge.count);
    }
    return counts;
  };

  const own = countByCategory(creatorId);
  const peerCounts = peers.map((p) => countByCategory(p.id));
  const categories = new Set<string>([
    ...own.keys(),
    ...peerCounts.flatMap((m) => [...m.keys()]),
  ]);

  return [...categories]
    .map((category) => {
      const ownCount = own.get(category) ?? 0;
      const peerAverage =
        peerCounts.reduce((sum, m) => sum + (m.get(category) ?? 0), 0) / peers.length;
      const index_ = peerAverage > 0 ? ownCount / peerAverage : ownCount > 0 ? 2 : 0;
      return {
        category,
        own: ownCount,
        peerAverage: Number(peerAverage.toFixed(2)),
        index: Number(index_.toFixed(2)),
        status: (index_ >= 1.25 ? "over" : index_ <= 0.75 ? "under" : "even") as
          | "over"
          | "under"
          | "even",
      };
    })
    .filter((row) => row.own > 0 || row.peerAverage >= 0.5)
    .sort((a, b) => b.peerAverage - a.peerAverage);
}

/**
 * How well a creator fits a brand, 0..1.
 *
 * Five signals, each 0..1, weighted. The breakdown is returned alongside the
 * total because "0.72" tells a user nothing they can act on, whereas "big
 * audience match, wrong country" does.
 */
export function matchScore(
  index: Index,
  creator: GraphNode,
  brand: GraphNode,
  now: Date = new Date(),
): MatchBreakdown {
  // Size: how close this creator is to the audience the brand already buys.
  const brandCreators = [...(index.creatorsByBrand.get(brand.id) ?? [])]
    .map((id) => index.nodeById.get(id)?.subscriberCount ?? 0)
    .filter((n) => n > 0);
  const typical =
    brandCreators.length > 0
      ? 10 ** (brandCreators.reduce((s, n) => s + Math.log10(n), 0) / brandCreators.length)
      : 0;
  const subs = creator.subscriberCount ?? 0;
  const sizeFit =
    typical > 0 && subs > 0
      ? Math.max(0, 1 - Math.abs(Math.log10(subs) - Math.log10(typical)) / 2)
      : 0.5;

  // Genre: overlap with the genres the brand already sponsors.
  const brandGenres = new Set<string>();
  for (const id of index.creatorsByBrand.get(brand.id) ?? []) {
    for (const g of index.nodeById.get(id)?.genre ?? []) brandGenres.add(g);
  }
  const own = creator.genre ?? [];
  const genreFit =
    brandGenres.size === 0 || own.length === 0
      ? 0.5
      : own.filter((g) => brandGenres.has(g)).length / own.length;

  // Region: does the brand already work in this creator's market?
  const brandCountries = new Set<string>();
  for (const id of index.creatorsByBrand.get(brand.id) ?? []) {
    const c = index.nodeById.get(id)?.country;
    if (c) brandCountries.add(c);
  }
  const regionFit = !creator.country
    ? 0.5
    : brandCountries.size === 0
      ? 0.5
      : brandCountries.has(creator.country)
        ? 1
        : 0.25;

  // Whitespace: is the creator's category slot actually free?
  const category = brand.category;
  let whitespace = 1;
  if (category) {
    for (const edge of index.edgesByCreator.get(creator.id) ?? []) {
      if (index.nodeById.get(edge.target)?.category === category) {
        whitespace = edge.target === brand.id ? 0 : 0.35;
        break;
      }
    }
  }

  // Recency: is this creator currently active with anyone?
  const edges = index.edgesByCreator.get(creator.id) ?? [];
  const latest = edges.reduce((max, e) => (e.lastSeen > max ? e.lastSeen : max), "");
  const recency = latest ? recencyWeight(latest, now) : 0.3;

  const total =
    sizeFit * 0.25 + genreFit * 0.25 + regionFit * 0.15 + whitespace * 0.2 + recency * 0.15;

  const round = (n: number) => Number(n.toFixed(3));
  return {
    total: round(total),
    sizeFit: round(sizeFit),
    genreFit: round(genreFit),
    regionFit: round(regionFit),
    whitespace: round(whitespace),
    recency: round(recency),
  };
}

// ---------------------------------------------------------------------------
// Creator Gap - the brand side (Phase 3)
// ---------------------------------------------------------------------------

/**
 * Creators a brand's competitors sponsor, but the brand itself never has.
 *
 * The mirror of Sponsor Gap, and the reason brand-categories.json exists: a
 * "competitor" is a brand in the same category. Where the category is unknown,
 * fall back to brands that share creators with this one - weaker, but it beats
 * refusing to answer.
 *
 * `profile` narrows the candidates to the audience the brand actually wants,
 * which is what makes the answer actionable rather than a list of everyone.
 */
export function computeCreatorGap(
  index: Index,
  brandId: string,
  profile: GraphFilter = {},
  now: Date = new Date(),
): CreatorGapResult | null {
  const brand = index.nodeById.get(brandId);
  if (!brand || brand.type !== "brand") return null;

  const category = brand.category ?? null;

  // ---- 1. competitive set ------------------------------------------------
  let competitors = category
    ? index.brands.filter((b) => b.id !== brandId && b.category === category)
    : [];
  let basis: CreatorGapResult["basis"] = "category-competitors";

  if (competitors.length === 0) {
    basis = "co-sponsored-brands";
    const myCreators = index.creatorsByBrand.get(brandId) ?? new Set<string>();
    const shared = new Map<string, number>();
    for (const creatorId of myCreators) {
      for (const other of index.brandsByCreator.get(creatorId) ?? []) {
        if (other === brandId) continue;
        shared.set(other, (shared.get(other) ?? 0) + 1);
      }
    }
    competitors = [...shared.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 8)
      .map(([id]) => index.nodeById.get(id))
      .filter((n): n is GraphNode => Boolean(n));
  }

  // ---- 2. creators the competitors reach, minus our own ------------------
  const ourCreators = index.creatorsByBrand.get(brandId) ?? new Set<string>();
  const candidates = new Map<string, { competitors: string[]; mostRecent: string }>();

  for (const competitor of competitors) {
    for (const creatorId of index.creatorsByBrand.get(competitor.id) ?? []) {
      if (ourCreators.has(creatorId)) continue;

      const creator = index.nodeById.get(creatorId);
      if (!creator || !creatorMatches(creator, profile)) continue;

      const edge = index.edgeByPair.get(`${creatorId}|${competitor.id}`);
      if (!edge) continue;

      let acc = candidates.get(creatorId);
      if (!acc) {
        acc = { competitors: [], mostRecent: edge.lastSeen };
        candidates.set(creatorId, acc);
      }
      acc.competitors.push(competitor.label);
      if (edge.lastSeen > acc.mostRecent) acc.mostRecent = edge.lastSeen;
    }
  }

  // ---- 3. score and rank -------------------------------------------------
  // Ranked by fit, not by raw competitor count. A creator sponsored by three
  // rivals but in the wrong country and the wrong size band is a worse pitch
  // than one rival's creator who matches the brand's actual buying pattern.
  // `score` keeps the documented competitorCount x recency formula so the
  // contract holds; `match` is what the ordering uses.
  const gaps: GapCreator[] = [...candidates.entries()]
    .map(([creatorId, acc]) => {
      const creator = index.nodeById.get(creatorId)!;
      const unique = new Set(acc.competitors);
      const match = matchScore(index, creator, brand, now);
      return {
        creatorId,
        creatorLabel: creator.label,
        subscriberCount: creator.subscriberCount ?? 0,
        country: creator.country ?? null,
        language: creator.language ?? null,
        genre: creator.genre ?? [],
        competitors: [...unique],
        competitorCount: unique.size,
        mostRecentDate: acc.mostRecent,
        score: unique.size * recencyWeight(acc.mostRecent, now),
        match,
      };
    })
    .sort(
      (a, b) =>
        b.match.total - a.match.total ||
        b.score - a.score ||
        b.subscriberCount - a.subscriberCount ||
        a.creatorId.localeCompare(b.creatorId),
    )
    .slice(0, GAP_CONFIG.MAX_GAP_CREATORS);

  return {
    brandId,
    brandLabel: brand.label,
    category,
    competitorLabels: competitors.map((c) => c.label),
    basis,
    gaps,
  };
}

export function getCreatorGap(
  brandId: string,
  profile: GraphFilter = {},
): CreatorGapResult | null {
  return computeCreatorGap(getIndex(), brandId, profile);
}

// ---------------------------------------------------------------------------
// Sponsor Gap - the headline feature
// ---------------------------------------------------------------------------

/**
 * Recency weight: 1.0 for anything in the last 3 months, decaying linearly to
 * 0.3 at 12 months, flat at 0.3 beyond that.
 */
export function recencyWeight(dateISO: string, now: Date = new Date()): number {
  const then = new Date(dateISO).getTime();
  if (!Number.isFinite(then)) return GAP_CONFIG.FLOOR_WEIGHT;

  const months = (now.getTime() - then) / (1000 * 60 * 60 * 24 * 30.44);
  if (months <= GAP_CONFIG.FULL_WEIGHT_MONTHS) return 1;
  if (months >= GAP_CONFIG.FLOOR_WEIGHT_MONTHS) return GAP_CONFIG.FLOOR_WEIGHT;

  const span = GAP_CONFIG.FLOOR_WEIGHT_MONTHS - GAP_CONFIG.FULL_WEIGHT_MONTHS;
  const progress = (months - GAP_CONFIG.FULL_WEIGHT_MONTHS) / span;
  return 1 - progress * (1 - GAP_CONFIG.FLOOR_WEIGHT);
}

/**
 * Brands that sponsor a creator's peers but have never sponsored them.
 *
 *   1. Peers = creators sharing >= 2 brands with the target. If that yields
 *      fewer than 5, fall back to same-niche creators ranked by log10
 *      subscriber distance.
 *   2. Cap the peer set at 12.
 *   3. Gap brands = (union of peer brands) - (target's brands).
 *   4. Score = peerCount * recencyWeight(most recent peer sponsorship).
 *   5. Return the top 15.
 *
 * Takes an explicit index so it can be tested against a fixture graph.
 */
export function computeSponsorGap(
  index: Index,
  creatorId: string,
  now: Date = new Date(),
): SponsorGapResult | null {
  const target = index.nodeById.get(creatorId);
  if (!target || target.type !== "creator") return null;

  const targetBrands = index.brandsByCreator.get(creatorId) ?? new Set<string>();

  // ---- 1. peers ----------------------------------------------------------
  const sharedCounts = new Map<string, number>();
  for (const brandId of targetBrands) {
    for (const otherId of index.creatorsByBrand.get(brandId) ?? []) {
      if (otherId === creatorId) continue;
      sharedCounts.set(otherId, (sharedCounts.get(otherId) ?? 0) + 1);
    }
  }

  let peerIds = [...sharedCounts.entries()]
    .filter(([, shared]) => shared >= GAP_CONFIG.MIN_SHARED_BRANDS)
    .sort((a, b) => {
      if (b[1] !== a[1]) return b[1] - a[1];
      const an = index.nodeById.get(a[0]);
      const bn = index.nodeById.get(b[0]);
      return (bn?.totalSponsorships ?? 0) - (an?.totalSponsorships ?? 0);
    })
    .map(([id]) => id);

  let peerBasis: SponsorGapResult["peerBasis"] = "shared-brands";

  if (peerIds.length < GAP_CONFIG.MIN_PEERS_BEFORE_FALLBACK) {
    peerBasis = "same-niche-similar-size";
    const targetSubs = Math.max(1, target.subscriberCount ?? 1);
    peerIds = index.creators
      .filter((c) => c.id !== creatorId && c.niche === target.niche)
      .map((c) => ({
        id: c.id,
        distance: Math.abs(
          Math.log10(Math.max(1, c.subscriberCount ?? 1)) - Math.log10(targetSubs),
        ),
        weight: c.totalSponsorships,
      }))
      .sort((a, b) => a.distance - b.distance || b.weight - a.weight)
      .map((c) => c.id);
  }

  // ---- 2. cap ------------------------------------------------------------
  peerIds = peerIds.slice(0, GAP_CONFIG.MAX_PEERS);
  const peerNames = peerIds.map((id) => index.nodeById.get(id)?.label ?? id);

  // ---- 3. gap brands -----------------------------------------------------
  type Accumulator = { peers: string[]; mostRecent: string };
  const gapAccumulator = new Map<string, Accumulator>();

  for (const peerId of peerIds) {
    for (const brandId of index.brandsByCreator.get(peerId) ?? []) {
      if (targetBrands.has(brandId)) continue;

      const edge = index.edgeByPair.get(`${peerId}|${brandId}`);
      if (!edge) continue;

      let acc = gapAccumulator.get(brandId);
      if (!acc) {
        acc = { peers: [], mostRecent: edge.lastSeen };
        gapAccumulator.set(brandId, acc);
      }
      acc.peers.push(peerId);
      if (edge.lastSeen > acc.mostRecent) acc.mostRecent = edge.lastSeen;
    }
  }

  // ---- 4 + 5. score and rank --------------------------------------------
  const gaps: GapBrand[] = [...gapAccumulator.entries()]
    .map(([brandId, acc]) => ({
      brandId,
      brandLabel: index.nodeById.get(brandId)?.label ?? brandId,
      peerCount: acc.peers.length,
      peerNames: acc.peers.map((id) => index.nodeById.get(id)?.label ?? id),
      mostRecentDate: acc.mostRecent,
      score: acc.peers.length * recencyWeight(acc.mostRecent, now),
    }))
    .sort(
      (a, b) =>
        b.score - a.score ||
        b.peerCount - a.peerCount ||
        b.mostRecentDate.localeCompare(a.mostRecentDate) ||
        a.brandId.localeCompare(b.brandId),
    )
    .slice(0, GAP_CONFIG.MAX_GAPS);

  return {
    creatorId,
    creatorLabel: target.label,
    peerIds,
    peerNames,
    peerBasis,
    gaps,
  };
}

export function getSponsorGap(creatorId: string): SponsorGapResult | null {
  return computeSponsorGap(getIndex(), creatorId);
}

// ---------------------------------------------------------------------------
// Brand detail
// ---------------------------------------------------------------------------

export function getBrandDetail(brandId: string): BrandDetail | null {
  const index = getIndex();
  const node = index.nodeById.get(brandId);
  if (!node || node.type !== "brand") return null;

  const edges = index.edgesByBrand.get(brandId) ?? [];

  const creators = edges
    .map((e) => {
      const creator = index.nodeById.get(e.source);
      return {
        creatorId: e.source,
        label: creator?.label ?? e.source,
        niche: creator?.niche,
        subscriberCount: creator?.subscriberCount,
        count: e.count,
        lastSeen: e.lastSeen,
        mentionTypes: e.mentionTypes,
      };
    })
    .sort((a, b) => b.lastSeen.localeCompare(a.lastSeen) || b.count - a.count);

  // Monthly buckets from first activity to now, zero-filled so the sparkline
  // shows gaps as gaps rather than closing over them.
  const monthly = new Map<string, number>();
  for (const e of edges) {
    const first = e.firstSeen.slice(0, 7);
    const last = e.lastSeen.slice(0, 7);
    monthly.set(last, (monthly.get(last) ?? 0) + e.count);
    if (first !== last) monthly.set(first, monthly.get(first) ?? 0);
  }

  const months = [...monthly.keys()].sort();
  const timeline: TimelinePoint[] = [];
  if (months.length > 0) {
    const [startY, startM] = months[0].split("-").map(Number);
    const [endY, endM] = months[months.length - 1].split("-").map(Number);
    let y = startY;
    let m = startM;
    while (y < endY || (y === endY && m <= endM)) {
      const key = `${y}-${String(m).padStart(2, "0")}`;
      timeline.push({ month: key, count: monthly.get(key) ?? 0 });
      m++;
      if (m > 12) {
        m = 1;
        y++;
      }
    }
  }

  return {
    brandId,
    label: node.label,
    totalSponsorships: node.totalSponsorships,
    creators,
    timeline,
    category: node.category ?? null,
    momentum: getBrandMomentum(brandId),
    competitiveSet: getCompetitiveSet(brandId),
    similar: getSimilarBrands(brandId),
  };
}

// ---------------------------------------------------------------------------
// Creator detail
// ---------------------------------------------------------------------------

/** Everything the creator panel needs, in one call. */
export function getCreatorDetail(creatorId: string): CreatorDetail | null {
  const index = getIndex();
  const node = index.nodeById.get(creatorId);
  if (!node || node.type !== "creator") return null;

  const edges = index.edgesByCreator.get(creatorId) ?? [];

  return {
    creatorId,
    label: node.label,
    niche: node.niche,
    country: node.country ?? null,
    language: node.language ?? null,
    genre: node.genre ?? [],
    subscriberCount: node.subscriberCount ?? 0,
    totalSponsorships: node.totalSponsorships,
    brands: edges
      .map((e) => ({
        brandId: e.target,
        label: index.nodeById.get(e.target)?.label ?? e.target,
        category: index.nodeById.get(e.target)?.category ?? null,
        count: e.count,
        firstSeen: e.firstSeen,
        lastSeen: e.lastSeen,
        mentionTypes: e.mentionTypes,
      }))
      .sort((a, b) => b.lastSeen.localeCompare(a.lastSeen) || b.count - a.count),
    lapsed: getLapsedDeals(creatorId),
    saturation: getCategorySaturation(creatorId),
    similar: getSimilarCreators(creatorId),
  };
}

export function getCreatorBrands(creatorId: string) {
  const index = getIndex();
  const node = index.nodeById.get(creatorId);
  if (!node || node.type !== "creator") return null;

  const edges = index.edgesByCreator.get(creatorId) ?? [];
  return {
    creatorId,
    label: node.label,
    niche: node.niche as Niche | undefined,
    subscriberCount: node.subscriberCount,
    totalSponsorships: node.totalSponsorships,
    brands: edges
      .map((e) => ({
        brandId: e.target,
        label: index.nodeById.get(e.target)?.label ?? e.target,
        count: e.count,
        firstSeen: e.firstSeen,
        lastSeen: e.lastSeen,
        mentionTypes: e.mentionTypes,
        videoIds: e.videoIds,
      }))
      .sort((a, b) => b.lastSeen.localeCompare(a.lastSeen) || b.count - a.count),
  };
}
