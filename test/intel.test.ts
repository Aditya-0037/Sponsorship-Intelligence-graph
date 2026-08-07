/**
 * Phase 4 intelligence tests.
 *
 * The thing worth testing here is not that the numbers are computed, but that
 * the GATES hold. On a corpus this size most brands have too little history
 * for a trend to mean anything, and a confident number derived from three data
 * points is worse than an honest "not enough data".
 */

import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import {
  INTEL_CONFIG,
  computeBrandMomentum,
  computeCategorySaturation,
  computeCompetitiveSet,
  computeLapsedDeals,
  computeSimilarBrands,
  computeSimilarCreators,
  indexGraph,
  matchScore,
} from "../lib/graph";
import type { EdgeEvidence, Graph, GraphEdge, GraphNode } from "../lib/types";

const NOW = new Date("2026-01-01T00:00:00.000Z");
const daysAgo = (n: number) =>
  new Date(NOW.getTime() - n * 86_400_000).toISOString();

type CSpec = {
  id: string;
  subs?: number;
  country?: string | null;
  niche?: string;
  genre?: GraphNode["genre"];
};
type BSpec = { id: string; category?: string | null };
type ESpec = { creator: string; brand: string; dates: number[] };

function build(creators: CSpec[], brands: BSpec[], specs: ESpec[]): Graph {
  const edges: GraphEdge[] = specs.map((s) => {
    const sorted = [...s.dates].sort((a, b) => a - b);
    const evidence: EdgeEvidence[] = sorted.map((d, i) => ({
      videoId: `v-${s.creator}-${s.brand}-${i}`,
      title: "fixture",
      publishedAt: daysAgo(d),
      startTs: null,
      source: "description",
      mentionType: "affiliate",
    }));
    return {
      source: s.creator,
      target: s.brand,
      count: sorted.length,
      firstSeen: daysAgo(sorted[sorted.length - 1]),
      lastSeen: daysAgo(sorted[0]),
      mentionTypes: ["affiliate"],
      videoIds: evidence.map((e) => e.videoId),
      evidence,
      dates: sorted.map((d) => daysAgo(d).slice(0, 10)),
    };
  });

  const weight = new Map<string, number>();
  for (const e of edges) {
    weight.set(e.source, (weight.get(e.source) ?? 0) + e.count);
    weight.set(e.target, (weight.get(e.target) ?? 0) + e.count);
  }

  return {
    nodes: [
      ...creators.map<GraphNode>((c) => ({
        id: c.id,
        type: "creator",
        label: c.id.toUpperCase(),
        niche: c.niche ?? "tech",
        subscriberCount: c.subs ?? 100_000,
        totalSponsorships: weight.get(c.id) ?? 0,
        country: c.country === undefined ? "US" : c.country,
        language: "en",
        genre: c.genre ?? ["technology"],
      })),
      ...brands.map<GraphNode>((b) => ({
        id: b.id,
        type: "brand",
        label: b.id.toUpperCase(),
        totalSponsorships: weight.get(b.id) ?? 0,
        category: b.category ?? null,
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

describe("brand momentum", () => {
  // Momentum is share-based, so every fixture needs a corpus to be measured
  // against. `filler` is that corpus: a bulk brand whose activity is itself
  // front-loaded into the recent window, exactly like the real data. A brand
  // is only "rising" if it grew faster than that.
  const RECENT = [5, 15, 25, 35, 45, 55, 65, 75, 85];
  const OLD = [120, 150, 200, 250, 300, 350, 400, 430];
  const fillerDates = [...RECENT, ...RECENT.map((d) => d + 1), ...OLD];

  function withCorpus(brandDates: number[]) {
    return build(
      [{ id: "c1" }, { id: "c2" }],
      [{ id: "b1" }, { id: "filler" }],
      [
        { creator: "c1", brand: "b1", dates: brandDates },
        { creator: "c2", brand: "filler", dates: fillerDates },
      ],
    );
  }

  it("reports rising only when the brand outgrows the corpus", () => {
    // All activity in the recent window, none before - unambiguous growth.
    const m = computeBrandMomentum(
      indexGraph(withCorpus([5, 10, 20, 30, 40, 50, 60])),
      "b1",
      NOW,
    )!;
    assert.equal(m.sufficient, true);
    assert.equal(m.recentCount, 7);
    assert.equal(m.direction, "rising");
  });

  it("reports falling when activity has dried up", () => {
    const m = computeBrandMomentum(
      indexGraph(withCorpus([120, 140, 160, 200, 240, 300, 340, 400])),
      "b1",
      NOW,
    )!;
    assert.equal(m.recentCount, 0);
    assert.equal(m.direction, "falling");
  });

  it("does NOT call a brand rising just because the corpus is front-loaded", () => {
    // This brand's dates mirror the corpus exactly. Under the naive
    // own-trailing-average version it reported "rising"; it must not here.
    const m = computeBrandMomentum(indexGraph(withCorpus(fillerDates)), "b1", NOW)!;
    assert.equal(
      m.direction,
      "steady",
      `a brand tracking the corpus must be steady, got ${m.direction}`,
    );
  });

  it("flags insufficient data below the sample threshold", () => {
    const m = computeBrandMomentum(indexGraph(withCorpus([10, 20])), "b1", NOW)!;
    assert.equal(m.sufficient, false);
    assert.equal(m.sampleSize, 2);
    assert.ok(m.sampleSize < INTEL_CONFIG.MOMENTUM_MIN_SAMPLE);
  });

  it("returns null for a creator id", () => {
    assert.equal(computeBrandMomentum(indexGraph(withCorpus([10])), "c1", NOW), null);
  });
});

describe("lapsed deals", () => {
  const g = build(
    [{ id: "c1" }],
    [{ id: "repeat_old" }, { id: "repeat_recent" }, { id: "once_old" }],
    [
      // 3 sponsorships, silent 10 months -> lapsed
      { creator: "c1", brand: "repeat_old", dates: [300, 340, 400] },
      // 3 sponsorships, still active -> not lapsed
      { creator: "c1", brand: "repeat_recent", dates: [10, 60, 100] },
      // silent, but only ever once -> not a relationship worth re-pitching
      { creator: "c1", brand: "once_old", dates: [400] },
    ],
  );
  const lapsed = computeLapsedDeals(indexGraph(g), "c1", NOW);

  it("finds repeat sponsors that went quiet", () => {
    assert.deepEqual(lapsed.map((l) => l.brandId), ["repeat_old"]);
  });

  it("ignores relationships that are still active", () => {
    assert.ok(!lapsed.some((l) => l.brandId === "repeat_recent"));
  });

  it("ignores one-off sponsorships", () => {
    assert.ok(!lapsed.some((l) => l.brandId === "once_old"));
  });

  it("reports how long the silence has run", () => {
    assert.ok(lapsed[0].monthsSince >= INTEL_CONFIG.LAPSED_MONTHS);
  });
});

describe("competitive set", () => {
  const g = build(
    [{ id: "c1" }, { id: "c2" }, { id: "c3" }],
    [{ id: "big", category: "vpn" }, { id: "small", category: "vpn" }, { id: "lonely", category: "meal-kit" }],
    [
      { creator: "c1", brand: "big", dates: [10, 20, 30] },
      { creator: "c2", brand: "big", dates: [40] },
      { creator: "c3", brand: "small", dates: [50] },
      { creator: "c1", brand: "lonely", dates: [60] },
    ],
  );
  const index = indexGraph(g);

  it("computes share of voice within the category", () => {
    const set = computeCompetitiveSet(index, "big")!;
    assert.equal(set.category, "vpn");
    assert.equal(set.totalSponsorships, 5);
    const self = set.brands.find((b) => b.isSelf)!;
    assert.equal(self.sponsorships, 4);
    assert.equal(self.sharePct, 80);
  });

  it("ranks the category by volume", () => {
    const set = computeCompetitiveSet(index, "small")!;
    assert.deepEqual(set.brands.map((b) => b.brandId), ["big", "small"]);
  });

  it("flags a category with only one brand as insufficient", () => {
    const set = computeCompetitiveSet(index, "lonely")!;
    assert.equal(set.sufficient, false);
  });

  it("returns null for a creator id", () => {
    assert.equal(computeCompetitiveSet(index, "c1"), null);
  });
});

describe("similarity", () => {
  const g = build(
    [{ id: "c1" }, { id: "c2" }, { id: "c3" }],
    [{ id: "b1" }, { id: "b2" }, { id: "b3" }],
    [
      { creator: "c1", brand: "b1", dates: [10] },
      { creator: "c1", brand: "b2", dates: [10] },
      { creator: "c2", brand: "b1", dates: [10] },
      { creator: "c2", brand: "b2", dates: [10] },
      { creator: "c3", brand: "b3", dates: [10] },
    ],
  );
  const index = indexGraph(g);

  it("finds creators with overlapping sponsors", () => {
    const similar = computeSimilarCreators(index, "c1");
    assert.deepEqual(similar.map((s) => s.id), ["c2"]);
    assert.equal(similar[0].shared, 2);
    assert.equal(similar[0].similarity, 1);
  });

  it("excludes anyone below the shared-neighbour threshold", () => {
    assert.ok(!computeSimilarCreators(index, "c1").some((s) => s.id === "c3"));
  });

  it("finds brands sponsoring the same creators", () => {
    const similar = computeSimilarBrands(index, "b1");
    assert.deepEqual(similar.map((s) => s.id), ["b2"]);
  });

  it("never returns the node itself", () => {
    assert.ok(!computeSimilarCreators(index, "c1").some((s) => s.id === "c1"));
  });
});

describe("category saturation", () => {
  // 4 tech creators. c1 has no vpn deals; the three peers each have one.
  const g = build(
    [{ id: "c1" }, { id: "p1" }, { id: "p2" }, { id: "p3" }],
    [{ id: "v1", category: "vpn" }, { id: "s1", category: "supplements" }],
    [
      { creator: "c1", brand: "s1", dates: [10, 20] },
      { creator: "p1", brand: "v1", dates: [10] },
      { creator: "p2", brand: "v1", dates: [10] },
      { creator: "p3", brand: "v1", dates: [10] },
    ],
  );
  const rows = computeCategorySaturation(indexGraph(g), "c1");

  it("flags a category the peers monetise and this creator does not", () => {
    const vpn = rows.find((r) => r.category === "vpn")!;
    assert.equal(vpn.own, 0);
    assert.equal(vpn.peerAverage, 1);
    assert.equal(vpn.status, "under");
  });

  it("flags a category this creator over-indexes in", () => {
    const supp = rows.find((r) => r.category === "supplements")!;
    assert.equal(supp.own, 2);
    assert.equal(supp.status, "over");
  });

  it("returns nothing when there are too few peers", () => {
    const thin = build(
      [{ id: "x1" }, { id: "x2" }],
      [{ id: "b1", category: "vpn" }],
      [{ creator: "x2", brand: "b1", dates: [10] }],
    );
    assert.deepEqual(computeCategorySaturation(indexGraph(thin), "x1"), []);
  });
});

describe("match score", () => {
  const g = build(
    [
      { id: "ideal", subs: 1_000_000, country: "US", genre: ["technology"] },
      { id: "wrongsize", subs: 2_000, country: "US", genre: ["technology"] },
      { id: "wrongplace", subs: 1_000_000, country: "JP", genre: ["technology"] },
      { id: "wronggenre", subs: 1_000_000, country: "US", genre: ["food"] },
      { id: "taken", subs: 1_000_000, country: "US", genre: ["technology"] },
      { id: "anchor", subs: 1_000_000, country: "US", genre: ["technology"] },
    ],
    [{ id: "brand", category: "vpn" }, { id: "rival", category: "vpn" }],
    [
      { creator: "anchor", brand: "brand", dates: [10] },
      { creator: "ideal", brand: "rival", dates: [10] },
      { creator: "wrongsize", brand: "rival", dates: [10] },
      { creator: "wrongplace", brand: "rival", dates: [10] },
      { creator: "wronggenre", brand: "rival", dates: [10] },
      { creator: "taken", brand: "rival", dates: [10] },
    ],
  );
  const index = indexGraph(g);
  const brand = index.nodeById.get("brand")!;
  const score = (id: string) => matchScore(index, index.nodeById.get(id)!, brand, NOW).total;

  it("always produces a value between 0 and 1", () => {
    for (const id of ["ideal", "wrongsize", "wrongplace", "wronggenre", "taken"]) {
      const s = score(id);
      assert.ok(s >= 0 && s <= 1, `${id} scored ${s}`);
    }
  });

  it("penalises a mismatched audience size", () => {
    assert.ok(score("ideal") > score("wrongsize"));
  });

  it("penalises a market the brand does not buy in", () => {
    assert.ok(score("ideal") > score("wrongplace"));
  });

  it("penalises an unrelated genre", () => {
    assert.ok(score("ideal") > score("wronggenre"));
  });

  it("penalises a creator whose category slot is already filled", () => {
    const m = matchScore(index, index.nodeById.get("taken")!, brand, NOW);
    assert.ok(m.whitespace < 1, "a rival already occupies this slot");
  });

  it("exposes the reasoning, not just a total", () => {
    const m = matchScore(index, index.nodeById.get("ideal")!, brand, NOW);
    for (const key of ["sizeFit", "genreFit", "regionFit", "whitespace", "recency"] as const) {
      assert.ok(typeof m[key] === "number", `${key} missing`);
      assert.ok(m[key] >= 0 && m[key] <= 1);
    }
  });
});
