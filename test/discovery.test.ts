/**
 * Phase 2 + 3 tests: discovery filtering and the brand-side Creator Gap.
 *
 * Run against hand-built fixtures with a frozen clock, never against
 * data/graph.json.
 */

import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { computeCreatorGap, creatorMatches, indexGraph } from "../lib/graph";
import {
  EMPTY_FILTERS,
  filtersFromQuery,
  filtersToQuery,
  toGraphFilter,
  type Filters,
} from "../lib/filter";
import type { Genre, Graph, GraphEdge, GraphNode } from "../lib/types";

const NOW = new Date("2026-01-01T00:00:00.000Z");
const RECENT = "2025-12-01T00:00:00.000Z";
const OLD = "2024-06-01T00:00:00.000Z";

type C = {
  id: string;
  subs: number;
  country: string | null;
  language: string | null;
  genre: Genre[];
  niche?: string;
};

function creatorNode(c: C, weight: number): GraphNode {
  return {
    id: c.id,
    type: "creator",
    label: c.id.toUpperCase(),
    niche: c.niche ?? "tech",
    subscriberCount: c.subs,
    totalSponsorships: weight,
    country: c.country,
    language: c.language,
    genre: c.genre,
  };
}

function build(
  creators: C[],
  brands: Array<{ id: string; category: string | null }>,
  edgeSpecs: Array<{ creator: string; brand: string; lastSeen?: string }>,
): Graph {
  const edges: GraphEdge[] = edgeSpecs.map((e) => ({
    source: e.creator,
    target: e.brand,
    count: 1,
    firstSeen: e.lastSeen ?? RECENT,
    lastSeen: e.lastSeen ?? RECENT,
    mentionTypes: ["dedicated_read"],
    videoIds: [`v-${e.creator}-${e.brand}`],
    dates: [(e.lastSeen ?? RECENT).slice(0, 10)],
    evidence: [
      {
        videoId: `v-${e.creator}-${e.brand}`,
        title: "fixture video",
        publishedAt: e.lastSeen ?? RECENT,
        startTs: 90,
        source: "transcript",
        mentionType: "dedicated_read",
      },
    ],
  }));

  const weight = new Map<string, number>();
  for (const e of edges) {
    weight.set(e.source, (weight.get(e.source) ?? 0) + 1);
    weight.set(e.target, (weight.get(e.target) ?? 0) + 1);
  }

  return {
    nodes: [
      ...creators.map((c) => creatorNode(c, weight.get(c.id) ?? 0)),
      ...brands.map<GraphNode>((b) => ({
        id: b.id,
        type: "brand",
        label: b.id.toUpperCase(),
        totalSponsorships: weight.get(b.id) ?? 0,
        category: b.category,
      })),
    ],
    edges,
    meta: {
      builtAt: NOW.toISOString(),
      channelCount: creators.length,
      videoCount: edges.length,
      transcriptCount: 0,
      sponsorshipCount: edges.length,
      brandCount: brands.length,
    },
  };
}

// ---------------------------------------------------------------------------
// creatorMatches - the discovery filter
// ---------------------------------------------------------------------------

const sample = creatorNode(
  { id: "c1", subs: 500_000, country: "US", language: "en", genre: ["technology", "education"] },
  10,
);

describe("creatorMatches", () => {
  it("an empty filter matches everyone", () => {
    assert.equal(creatorMatches(sample, {}), true);
  });

  it("never matches a brand node", () => {
    const brand: GraphNode = { id: "b", type: "brand", label: "B", totalSponsorships: 3 };
    assert.equal(creatorMatches(brand, {}), false);
  });

  it("filters on a subscriber range, inclusive at both ends", () => {
    assert.equal(creatorMatches(sample, { minSubs: 500_000 }), true);
    assert.equal(creatorMatches(sample, { maxSubs: 500_000 }), true);
    assert.equal(creatorMatches(sample, { minSubs: 500_001 }), false);
    assert.equal(creatorMatches(sample, { maxSubs: 499_999 }), false);
    assert.equal(creatorMatches(sample, { minSubs: 100_000, maxSubs: 1_000_000 }), true);
  });

  it("filters on country", () => {
    assert.equal(creatorMatches(sample, { country: ["US"] }), true);
    assert.equal(creatorMatches(sample, { country: ["US", "CA"] }), true);
    assert.equal(creatorMatches(sample, { country: ["GB"] }), false);
  });

  it("filters on language", () => {
    assert.equal(creatorMatches(sample, { language: ["en"] }), true);
    assert.equal(creatorMatches(sample, { language: ["de"] }), false);
  });

  it("matches a creator holding ANY of the requested genres", () => {
    assert.equal(creatorMatches(sample, { genre: ["technology"] }), true);
    assert.equal(creatorMatches(sample, { genre: ["education"] }), true);
    assert.equal(creatorMatches(sample, { genre: ["fitness", "education"] }), true);
    assert.equal(creatorMatches(sample, { genre: ["fitness"] }), false);
  });

  it("treats an empty array as no constraint, not as 'match nothing'", () => {
    assert.equal(creatorMatches(sample, { country: [], language: [], genre: [] }), true);
  });

  it("excludes creators missing the field being filtered on", () => {
    const unknown = creatorNode(
      { id: "c2", subs: 1000, country: null, language: null, genre: [] },
      0,
    );
    assert.equal(creatorMatches(unknown, { country: ["US"] }), false);
    assert.equal(creatorMatches(unknown, { language: ["en"] }), false);
    assert.equal(creatorMatches(unknown, { genre: ["technology"] }), false);
    assert.equal(creatorMatches(unknown, {}), true);
  });

  it("ANDs across fields", () => {
    assert.equal(creatorMatches(sample, { country: ["US"], language: ["en"] }), true);
    assert.equal(creatorMatches(sample, { country: ["US"], language: ["de"] }), false);
  });
});

// ---------------------------------------------------------------------------
// Creator Gap
//
//   target brand "nord" is a vpn. Competitors: "surf", "express".
//   nord already sponsors c1, so c1 must never appear.
//   c2 and c3 are sponsored by competitors -> gap.
//   c4 is sponsored only by "ag1" (a supplement, not a competitor) -> excluded.
// ---------------------------------------------------------------------------

const gapGraph = build(
  [
    { id: "c1", subs: 1_000_000, country: "US", language: "en", genre: ["technology"] },
    { id: "c2", subs: 900_000, country: "US", language: "en", genre: ["technology"] },
    { id: "c3", subs: 50_000, country: "GB", language: "en", genre: ["gaming"] },
    { id: "c4", subs: 700_000, country: "US", language: "en", genre: ["fitness"] },
  ],
  [
    { id: "nord", category: "vpn" },
    { id: "surf", category: "vpn" },
    { id: "express", category: "vpn" },
    { id: "ag1", category: "supplements" },
  ],
  [
    { creator: "c1", brand: "nord" },
    { creator: "c1", brand: "surf" },
    { creator: "c2", brand: "surf", lastSeen: RECENT },
    { creator: "c2", brand: "express", lastSeen: RECENT },
    { creator: "c3", brand: "express", lastSeen: OLD },
    { creator: "c4", brand: "ag1" },
  ],
);

const gapIndex = indexGraph(gapGraph);
const gap = computeCreatorGap(gapIndex, "nord", {}, NOW)!;

describe("computeCreatorGap", () => {
  it("returns null for an unknown brand", () => {
    assert.equal(computeCreatorGap(gapIndex, "nope", {}, NOW), null);
  });

  it("returns null when the id is a creator, not a brand", () => {
    assert.equal(computeCreatorGap(gapIndex, "c1", {}, NOW), null);
  });

  it("builds the competitive set from the same category", () => {
    assert.equal(gap.basis, "category-competitors");
    assert.deepEqual([...gap.competitorLabels].sort(), ["EXPRESS", "SURF"]);
  });

  it("never proposes a creator the brand already sponsors", () => {
    assert.ok(!gap.gaps.some((g) => g.creatorId === "c1"));
  });

  it("proposes creators reached only through competitors", () => {
    assert.deepEqual(gap.gaps.map((g) => g.creatorId).sort(), ["c2", "c3"]);
  });

  it("ignores creators sponsored outside the category", () => {
    assert.ok(!gap.gaps.some((g) => g.creatorId === "c4"));
  });

  it("counts how many competitors reach each creator", () => {
    const c2 = gap.gaps.find((g) => g.creatorId === "c2")!;
    assert.equal(c2.competitorCount, 2);
    assert.deepEqual([...c2.competitors].sort(), ["EXPRESS", "SURF"]);
  });

  it("ranks a recent 2-competitor creator above a stale 1-competitor one", () => {
    assert.equal(gap.gaps[0].creatorId, "c2");
  });

  it("scores as competitorCount * recencyWeight", () => {
    const c2 = gap.gaps.find((g) => g.creatorId === "c2")!;
    const c3 = gap.gaps.find((g) => g.creatorId === "c3")!;
    assert.equal(c2.score, 2 * 1);
    assert.equal(c3.score, 1 * 0.3);
  });

  it("carries the audience metadata a brand needs to judge fit", () => {
    const c3 = gap.gaps.find((g) => g.creatorId === "c3")!;
    assert.equal(c3.subscriberCount, 50_000);
    assert.equal(c3.country, "GB");
    assert.deepEqual(c3.genre, ["gaming"]);
  });
});

describe("computeCreatorGap - audience profile", () => {
  it("narrows candidates by subscriber range", () => {
    const r = computeCreatorGap(gapIndex, "nord", { minSubs: 100_000 }, NOW)!;
    assert.deepEqual(r.gaps.map((g) => g.creatorId), ["c2"]);
  });

  it("narrows candidates by country", () => {
    const r = computeCreatorGap(gapIndex, "nord", { country: ["GB"] }, NOW)!;
    assert.deepEqual(r.gaps.map((g) => g.creatorId), ["c3"]);
  });

  it("narrows candidates by genre", () => {
    const r = computeCreatorGap(gapIndex, "nord", { genre: ["gaming"] }, NOW)!;
    assert.deepEqual(r.gaps.map((g) => g.creatorId), ["c3"]);
  });

  it("can legitimately return nothing", () => {
    const r = computeCreatorGap(gapIndex, "nord", { country: ["DE"] }, NOW)!;
    assert.equal(r.gaps.length, 0);
  });
});

// ---------------------------------------------------------------------------
// Filter serialization
//
// Regression cover for a real bug: Number(null) and Number("") are both 0, so
// the obvious way to parse an optional numeric param yields maxSubs = 0 when
// the caller omits it - which excludes every creator instead of meaning "no
// upper bound". The API returned an empty graph for every unfiltered request
// and nothing threw.
// ---------------------------------------------------------------------------

describe("filter serialization", () => {
  it("an absent numeric param is undefined, never 0", () => {
    const f = filtersFromQuery("");
    assert.equal(f.minSubs, null);
    assert.equal(f.maxSubs, null);

    const g = toGraphFilter(f);
    assert.equal(g.minSubs, undefined);
    assert.equal(g.maxSubs, undefined, "maxSubs=0 would exclude every creator");
  });

  it("an empty-string param is undefined, never 0", () => {
    const g = toGraphFilter(filtersFromQuery("minSubs=&maxSubs="));
    assert.equal(g.minSubs, undefined);
    assert.equal(g.maxSubs, undefined);
  });

  it("the default filter matches every creator", () => {
    const g = toGraphFilter(EMPTY_FILTERS);
    assert.equal(creatorMatches(sample, g), true);
  });

  it("round-trips a fully populated filter", () => {
    const original: Filters = {
      niche: "tech",
      minWeight: 3,
      since: "2025-06-01T00:00:00.000Z",
      minSubs: 100_000,
      maxSubs: 5_000_000,
      language: ["en"],
      country: ["US", "CA"],
      genre: ["technology", "finance"],
    };
    const back = filtersFromQuery(filtersToQuery(original));
    assert.equal(back.niche, "tech");
    assert.equal(back.minWeight, 3);
    assert.equal(back.minSubs, 100_000);
    assert.equal(back.maxSubs, 5_000_000);
    assert.deepEqual(back.language, ["en"]);
    assert.deepEqual(back.country, ["US", "CA"]);
    assert.deepEqual(back.genre, ["technology", "finance"]);
    assert.equal(back.since?.slice(0, 10), "2025-06-01");
  });

  it("omits defaults from the query string", () => {
    assert.equal(filtersToQuery(EMPTY_FILTERS), "");
  });

  it("ignores junk rather than throwing", () => {
    const f = filtersFromQuery(
      "niche=nonsense&minWeight=999&minSubs=abc&genre=notagenre&country=&since=whenever",
    );
    assert.equal(f.niche, null);
    assert.equal(f.minWeight, 1);
    assert.equal(f.minSubs, null);
    assert.deepEqual(f.genre, []);
    assert.deepEqual(f.country, []);
    assert.equal(f.since, null);
  });

  it("uppercases country codes so ?country=us works", () => {
    assert.deepEqual(filtersFromQuery("country=us,ca").country, ["US", "CA"]);
  });

  it("drops unknown genres but keeps the valid ones", () => {
    assert.deepEqual(filtersFromQuery("genre=technology,bogus,fitness").genre, [
      "technology",
      "fitness",
    ]);
  });
});

describe("computeCreatorGap - uncategorised fallback", () => {
  // "solo" has no category, so there is no competitive set to derive. It must
  // fall back to brands it shares creators with rather than refusing.
  const fallbackGraph = build(
    [
      { id: "d1", subs: 100_000, country: "US", language: "en", genre: ["technology"] },
      { id: "d2", subs: 120_000, country: "US", language: "en", genre: ["technology"] },
    ],
    [
      { id: "solo", category: null },
      { id: "buddy", category: null },
    ],
    [
      { creator: "d1", brand: "solo" },
      { creator: "d1", brand: "buddy" },
      { creator: "d2", brand: "buddy" },
    ],
  );
  const r = computeCreatorGap(indexGraph(fallbackGraph), "solo", {}, NOW)!;

  it("falls back to co-sponsored brands", () => {
    assert.equal(r.basis, "co-sponsored-brands");
    assert.equal(r.category, null);
  });

  it("still finds the creator it is missing", () => {
    assert.deepEqual(r.gaps.map((g) => g.creatorId), ["d2"]);
  });
});
