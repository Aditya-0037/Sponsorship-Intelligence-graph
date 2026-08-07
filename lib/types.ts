/**
 * Data contracts for the Sponsorship Intelligence Graph.
 *
 * These are defined before anything else and everything downstream conforms
 * to them: the ingest scripts write them, the graph builder collapses them,
 * the API serves them, the frontend renders them.
 *
 * Nothing here is allowed to drift. If a shape needs to change, change it
 * here first and let the type errors show you the blast radius.
 */

export type Niche = "tech" | "finance" | "fitness";

/**
 * Genre tags derived from YouTube's own topicCategories (Wikipedia-backed),
 * not hand-assigned. Coarser than `niche` but automatic and extensible, which
 * is what a discovery filter needs.
 */
export type Genre =
  | "technology"
  | "finance"
  | "fitness"
  | "health"
  | "gaming"
  | "education"
  | "lifestyle"
  | "food"
  | "business"
  | "entertainment"
  | "music"
  | "sports"
  | "society"
  | "vehicles"
  | "hobbies";

/** A creator, resolved from a handle via the YouTube `channels.list` endpoint. */
export type Channel = {
  channelId: string;
  handle: string;
  title: string;
  niche: Niche;
  subscriberCount: number;
  uploadsPlaylistId: string;

  // ---- discovery metadata (Phase 1) -------------------------------------
  /** ISO 3166-1 alpha-2, self-reported by the channel. Often absent. */
  country: string | null;
  /** BCP-47 base code ("en"), the mode of defaultAudioLanguage across uploads. */
  language: string | null;
  /** Raw topicCategories, e.g. ["Technology", "Lifestyle (sociology)"]. */
  topics: string[];
  /** Normalized, filterable genre tags derived from `topics`. */
  genre: Genre[];
  videoCount: number;
  viewCount: number;
};

/** A single video with the metadata the extractors need. */
export type Video = {
  videoId: string;
  channelId: string;
  title: string;
  description: string;
  publishedAt: string; // ISO 8601
  viewCount: number;
  durationSec: number;
};

/** Where a sponsor mention came from. */
export type MentionSource = "description" | "transcript";

/**
 * How the brand showed up.
 * - dedicated_read: a scripted ad segment ("this video is brought to you by...")
 * - passing:        named without a formal read
 * - affiliate:      a tracked/referral link, usually description-only
 */
export type MentionType = "dedicated_read" | "passing" | "affiliate";

/**
 * One brand mention in one video. This is the atomic unit of the whole
 * pipeline - both extractors emit these, normalization rewrites `brandId`
 * on them, and the graph builder collapses them into edges.
 */
export type SponsorMention = {
  videoId: string;
  channelId: string;
  rawBrand: string; // as it appeared, pre-normalization
  brandId: string; // post-normalization slug
  product: string | null;
  source: MentionSource;
  mentionType: MentionType;
  startTs: number | null; // seconds; null for description-sourced
  confidence: number; // 0..1
};

export type NodeType = "creator" | "brand";

export type GraphNode = {
  id: string;
  type: NodeType;
  label: string;
  niche?: string; // creators only
  subscriberCount?: number; // creators only
  totalSponsorships: number; // degree weight, drives node size

  // ---- creators only, discovery metadata (Phase 1) ----------------------
  country?: string | null;
  language?: string | null;
  genre?: Genre[];

  // ---- brands only (Phase 3) -------------------------------------------
  /** Product category, e.g. "vpn". Drives competitor logic. */
  category?: string | null;
};

/**
 * One verifiable occurrence behind an edge. `startTs` is present only for
 * transcript-derived mentions - that is what makes a deep link to the exact
 * second of the sponsor read possible.
 */
export type EdgeEvidence = {
  videoId: string;
  title: string;
  publishedAt: string;
  startTs: number | null;
  source: MentionSource;
  mentionType: MentionType;
};

export type GraphEdge = {
  source: string; // creator id
  target: string; // brand id
  count: number;
  firstSeen: string; // ISO date
  lastSeen: string;
  mentionTypes: string[];
  videoIds: string[]; // capped at 10 most recent
  /** Same 10 videos, with the detail needed to verify the claim. */
  evidence: EdgeEvidence[];
  /**
   * EVERY sponsorship date on this edge, "YYYY-MM-DD", newest first - not
   * capped. `evidence` is truncated to 10 for display, which silently
   * destroys the history of exactly the high-volume edges that trend
   * analysis cares about. Dates are ~11 bytes each; the whole corpus adds
   * about 12KB.
   */
  dates: string[];
};

export type GraphMeta = {
  builtAt: string;
  channelCount: number;
  videoCount: number;
  transcriptCount: number;
  sponsorshipCount: number;
  brandCount: number;
};

export type Graph = {
  nodes: GraphNode[];
  edges: GraphEdge[];
  meta: GraphMeta;
};

// ---------------------------------------------------------------------------
// Query-layer shapes (Phase 7+). Derived from the contracts above, never
// persisted to graph.json.
// ---------------------------------------------------------------------------

/** One row of the Sponsor Gap result - the headline feature. */
export type GapBrand = {
  brandId: string;
  brandLabel: string;
  peerCount: number; // how many of the peer set sponsor this brand
  peerNames: string[];
  mostRecentDate: string; // ISO date of the most recent peer sponsorship
  score: number; // peerCount * recencyWeight
};

export type SponsorGapResult = {
  creatorId: string;
  creatorLabel: string;
  /** Peer creators the gap was computed against, in selection order. */
  peerIds: string[];
  peerNames: string[];
  /** How the peer set was chosen - surfaced in the UI copy. */
  peerBasis: "shared-brands" | "same-niche-similar-size";
  gaps: GapBrand[];
};

/** Filters accepted by `GET /api/graph`. */
export type GraphFilter = {
  niche?: Niche;
  since?: string; // ISO date; drops edges whose lastSeen is older
  minWeight?: number; // drops edges with count below this

  // ---- discovery filters (Phase 2) --------------------------------------
  minSubs?: number;
  maxSubs?: number;
  /** Empty or omitted means "any". */
  language?: string[];
  country?: string[];
  genre?: Genre[];
};

/** Options available in the discovery panel, derived from the loaded graph. */
export type Facets = {
  countries: Array<{ value: string; count: number }>;
  languages: Array<{ value: string; count: number }>;
  genres: Array<{ value: Genre; count: number }>;
  subscriberRange: { min: number; max: number };
};

export type SearchHit = {
  id: string;
  label: string;
  type: NodeType;
  sublabel: string;
  totalSponsorships: number;
};

/** One row of the brand-side Creator Gap. */
export type GapCreator = {
  creatorId: string;
  creatorLabel: string;
  subscriberCount: number;
  country: string | null;
  language: string | null;
  genre: Genre[];
  /** Same-category brands already sponsoring this creator. */
  competitors: string[];
  competitorCount: number;
  mostRecentDate: string;
  /** competitorCount x recencyWeight - the documented formula. */
  score: number;
  /** Fit, 0..1, with reasoning. This is what the ordering uses. */
  match: MatchBreakdown;
};

// ---------------------------------------------------------------------------
// Intelligence layer (Phase 4)
// ---------------------------------------------------------------------------

/**
 * How well one creator fits one brand, 0..1, with the reasoning exposed.
 * A single opaque number is not actionable; the breakdown says why.
 */
export type MatchBreakdown = {
  total: number;
  sizeFit: number;
  genreFit: number;
  regionFit: number;
  whitespace: number;
  recency: number;
};

export type Momentum = {
  brandId: string;
  label: string;
  recentCount: number;
  priorAverage: number;
  direction: "rising" | "steady" | "falling";
  changePct: number;
  /** False when there is too little history for a trend to mean anything. */
  sufficient: boolean;
  sampleSize: number;
};

/** A dormant relationship: repeat sponsor, silent for months. */
export type LapsedDeal = {
  brandId: string;
  brandLabel: string;
  count: number;
  lastSeen: string;
  monthsSince: number;
};

export type CompetitiveSet = {
  category: string | null;
  totalSponsorships: number;
  sufficient: boolean;
  brands: Array<{
    brandId: string;
    label: string;
    sponsorships: number;
    creators: number;
    sharePct: number;
    isSelf: boolean;
  }>;
};

export type SimilarNode = {
  id: string;
  label: string;
  shared: number;
  similarity: number;
};

/** Where a creator is over- or under-indexed against their peers. */
export type SaturationRow = {
  category: string;
  own: number;
  peerAverage: number;
  index: number;
  status: "over" | "under" | "even";
};

export type CreatorDetail = {
  creatorId: string;
  label: string;
  niche?: string;
  country: string | null;
  language: string | null;
  genre: Genre[];
  subscriberCount: number;
  totalSponsorships: number;
  brands: Array<{
    brandId: string;
    label: string;
    category: string | null;
    count: number;
    firstSeen: string;
    lastSeen: string;
    mentionTypes: string[];
  }>;
  lapsed: LapsedDeal[];
  saturation: SaturationRow[];
  similar: SimilarNode[];
};

export type CreatorGapResult = {
  brandId: string;
  brandLabel: string;
  category: string | null;
  /** Same-category brands used as the competitive reference set. */
  competitorLabels: string[];
  /** How the candidate pool was chosen - surfaced in the UI copy. */
  basis: "category-competitors" | "co-sponsored-brands";
  gaps: GapCreator[];
};

/** One month bucket in a brand's activity timeline. */
export type TimelinePoint = {
  month: string; // "YYYY-MM"
  count: number;
};

/** Payload for `GET /api/brand/[id]`. */
export type BrandDetail = {
  brandId: string;
  label: string;
  totalSponsorships: number;
  creators: Array<{
    creatorId: string;
    label: string;
    niche?: string;
    subscriberCount?: number;
    count: number;
    lastSeen: string;
    mentionTypes: string[];
  }>;
  timeline: TimelinePoint[];

  // ---- intelligence layer (Phase 4) -------------------------------------
  category?: string | null;
  momentum?: Momentum | null;
  competitiveSet?: CompetitiveSet | null;
  similar?: SimilarNode[];
};
