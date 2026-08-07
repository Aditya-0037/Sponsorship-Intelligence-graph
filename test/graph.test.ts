/**
 * Sponsor Gap unit tests.
 *
 * This is the one piece of logic in the project that must be provably
 * correct - everything else is either plumbing or presentation. Tests run
 * against hand-built fixture graphs with a frozen clock, never against
 * data/graph.json, so they stay valid no matter what the pipeline produces.
 *
 * Run: npm test
 */

import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { GAP_CONFIG, computeSponsorGap, indexGraph, recencyWeight } from "../lib/graph";
import type { Graph, GraphEdge, GraphNode } from "../lib/types";

// Frozen clock. Every date in the fixtures is expressed relative to this.
const NOW = new Date("2026-01-01T00:00:00.000Z");

const RECENT = "2025-12-01T00:00:00.000Z"; // ~1 month  -> weight 1.0
const MID = "2025-04-01T00:00:00.000Z"; // ~9 months -> weight ~0.53
const OLD = "2024-06-01T00:00:00.000Z"; // ~19 months -> weight 0.3

type CreatorSpec = { id: string; label: string; niche: string; subs: number };
type EdgeSpec = {
  creator: string;
  brand: string;
  count?: number;
  firstSeen?: string;
  lastSeen?: string;
};

function makeGraph(creators: CreatorSpec[], edgeSpecs: EdgeSpec[]): Graph {
  const edges: GraphEdge[] = edgeSpecs.map((e) => ({
    source: e.creator,
    target: e.brand,
    count: e.count ?? 1,
    firstSeen: e.firstSeen ?? e.lastSeen ?? RECENT,
    lastSeen: e.lastSeen ?? RECENT,
    mentionTypes: ["dedicated_read"],
    videoIds: [`v-${e.creator}-${e.brand}`],
    dates: [(e.lastSeen ?? RECENT).slice(0, 10)],
    evidence: [
      {
        videoId: `v-${e.creator}-${e.brand}`,
        title: `${e.creator} on ${e.brand}`,
        publishedAt: e.lastSeen ?? RECENT,
        startTs: 120,
        source: "transcript" as const,
        mentionType: "dedicated_read" as const,
      },
    ],
  }));

  const creatorWeight = new Map<string, number>();
  const brandWeight = new Map<string, number>();
  for (const e of edges) {
    creatorWeight.set(e.source, (creatorWeight.get(e.source) ?? 0) + e.count);
    brandWeight.set(e.target, (brandWeight.get(e.target) ?? 0) + e.count);
  }

  const creatorNodes: GraphNode[] = creators.map((c) => ({
    id: c.id,
    type: "creator",
    label: c.label,
    niche: c.niche,
    subscriberCount: c.subs,
    totalSponsorships: creatorWeight.get(c.id) ?? 0,
  }));

  const brandNodes: GraphNode[] = [...new Set(edges.map((e) => e.target))].map((id) => ({
    id,
    type: "brand",
    label: id.toUpperCase(),
    totalSponsorships: brandWeight.get(id) ?? 0,
  }));

  return {
    nodes: [...creatorNodes, ...brandNodes],
    edges,
    meta: {
      builtAt: NOW.toISOString(),
      channelCount: creators.length,
      videoCount: edges.length,
      transcriptCount: 0,
      sponsorshipCount: edges.length,
      brandCount: brandNodes.length,
    },
  };
}

// ---------------------------------------------------------------------------
// Primary fixture
//
//   target  shares b1+b2 with c2..c6, so those five are shared-brand peers.
//   c7      shares only b1 -> below the >=2 threshold, must be excluded.
//
//   gap brands and their expected peer counts:
//     b3  c2, c3, c4   (3 peers, OLD)     -> 3 * 0.3  = 0.9
//     b8  c2, c3       (2 peers, RECENT)  -> 2 * 1.0  = 2.0
//     b4  c5           (1 peer,  RECENT)  -> 1 * 1.0  = 1.0
//     b5  c6           (1 peer,  MID)     -> 1 * ~0.53
//     b9  c7 only      -> c7 is not a peer, so b9 must not appear at all
// ---------------------------------------------------------------------------

const primary = makeGraph(
  [
    { id: "target", label: "Target Creator", niche: "tech", subs: 1_000_000 },
    { id: "c2", label: "Peer Two", niche: "tech", subs: 900_000 },
    { id: "c3", label: "Peer Three", niche: "tech", subs: 800_000 },
    { id: "c4", label: "Peer Four", niche: "tech", subs: 700_000 },
    { id: "c5", label: "Peer Five", niche: "tech", subs: 600_000 },
    { id: "c6", label: "Peer Six", niche: "tech", subs: 500_000 },
    { id: "c7", label: "Not A Peer", niche: "tech", subs: 400_000 },
  ],
  [
    { creator: "target", brand: "b1" },
    { creator: "target", brand: "b2" },

    { creator: "c2", brand: "b1" },
    { creator: "c2", brand: "b2" },
    { creator: "c2", brand: "b3", lastSeen: OLD },
    { creator: "c2", brand: "b8", lastSeen: RECENT },

    { creator: "c3", brand: "b1" },
    { creator: "c3", brand: "b2" },
    { creator: "c3", brand: "b3", lastSeen: OLD },
    { creator: "c3", brand: "b8", lastSeen: RECENT },

    { creator: "c4", brand: "b1" },
    { creator: "c4", brand: "b2" },
    { creator: "c4", brand: "b3", lastSeen: OLD },

    { creator: "c5", brand: "b1" },
    { creator: "c5", brand: "b2" },
    { creator: "c5", brand: "b4", lastSeen: RECENT },

    { creator: "c6", brand: "b1" },
    { creator: "c6", brand: "b2" },
    { creator: "c6", brand: "b5", lastSeen: MID },

    { creator: "c7", brand: "b1" },
    { creator: "c7", brand: "b9", lastSeen: RECENT },
  ],
);

const primaryIndex = indexGraph(primary);
const gap = computeSponsorGap(primaryIndex, "target", NOW)!;

describe("recencyWeight", () => {
  it("is 1.0 inside the 3-month window", () => {
    assert.equal(recencyWeight("2025-12-15T00:00:00Z", NOW), 1);
    assert.equal(recencyWeight(NOW.toISOString(), NOW), 1);
  });

  it("floors at 0.3 past 12 months", () => {
    assert.equal(recencyWeight(OLD, NOW), 0.3);
    assert.equal(recencyWeight("2020-01-01T00:00:00Z", NOW), 0.3);
  });

  it("decays monotonically between 3 and 12 months", () => {
    const four = recencyWeight("2025-09-01T00:00:00Z", NOW);
    const nine = recencyWeight(MID, NOW);
    assert.ok(four < 1 && four > 0.3, `expected 0.3 < ${four} < 1`);
    assert.ok(nine < four, `expected ${nine} < ${four}`);
    assert.ok(nine > 0.3);
  });

  it("does not crash on a garbage date", () => {
    assert.equal(recencyWeight("not-a-date", NOW), 0.3);
  });
});

describe("peer selection", () => {
  it("picks creators sharing at least 2 brands", () => {
    assert.deepEqual([...gap.peerIds].sort(), ["c2", "c3", "c4", "c5", "c6"]);
    assert.equal(gap.peerBasis, "shared-brands");
  });

  it("excludes a creator sharing only 1 brand", () => {
    assert.ok(!gap.peerIds.includes("c7"));
  });

  it("never includes the target in its own peer set", () => {
    assert.ok(!gap.peerIds.includes("target"));
  });

  it("resolves peer names alongside ids", () => {
    assert.equal(gap.peerIds.length, gap.peerNames.length);
    assert.ok(gap.peerNames.includes("Peer Two"));
  });

  it("caps the peer set at 12", () => {
    const many = makeGraph(
      [
        { id: "t", label: "T", niche: "tech", subs: 1000 },
        ...Array.from({ length: 20 }, (_, i) => ({
          id: `p${i}`,
          label: `P${i}`,
          niche: "tech",
          subs: 1000,
        })),
      ],
      [
        { creator: "t", brand: "shared1" },
        { creator: "t", brand: "shared2" },
        ...Array.from({ length: 20 }, (_, i) => [
          { creator: `p${i}`, brand: "shared1" },
          { creator: `p${i}`, brand: "shared2" },
          { creator: `p${i}`, brand: `unique${i}` },
        ]).flat(),
      ],
    );
    const result = computeSponsorGap(indexGraph(many), "t", NOW)!;
    assert.equal(result.peerIds.length, GAP_CONFIG.MAX_PEERS);
  });
});

describe("peer fallback", () => {
  // f1 has no brands at all, so there are zero shared-brand peers and the
  // same-niche / nearest-subscriber-count path has to carry it.
  const finance = makeGraph(
    [
      { id: "f1", label: "Target Finance", niche: "finance", subs: 100_000 },
      { id: "f2", label: "Very Close", niche: "finance", subs: 90_000 },
      { id: "f3", label: "Also Close", niche: "finance", subs: 120_000 },
      { id: "f4", label: "Far Below", niche: "finance", subs: 1_000 },
      { id: "f5", label: "Far Above", niche: "finance", subs: 50_000_000 },
      { id: "t1", label: "Wrong Niche", niche: "tech", subs: 100_000 },
    ],
    [
      { creator: "f2", brand: "fb1", lastSeen: RECENT },
      { creator: "f3", brand: "fb2", lastSeen: RECENT },
      { creator: "f4", brand: "fb3", lastSeen: RECENT },
      { creator: "f5", brand: "fb4", lastSeen: RECENT },
      { creator: "t1", brand: "tb1", lastSeen: RECENT },
    ],
  );
  const result = computeSponsorGap(indexGraph(finance), "f1", NOW)!;

  it("falls back when there are fewer than 5 shared-brand peers", () => {
    assert.equal(result.peerBasis, "same-niche-similar-size");
  });

  it("stays inside the niche", () => {
    assert.ok(!result.peerIds.includes("t1"));
  });

  it("orders peers by log10 subscriber distance", () => {
    assert.deepEqual(result.peerIds.slice(0, 2), ["f2", "f3"]);
    assert.equal(result.peerIds[result.peerIds.length - 1], "f5");
  });

  it("still produces gap brands", () => {
    assert.ok(result.gaps.length > 0);
    assert.ok(result.gaps.some((g) => g.brandId === "fb1"));
  });
});

describe("gap brands", () => {
  it("excludes every brand the target already has", () => {
    const ids = gap.gaps.map((g) => g.brandId);
    assert.ok(!ids.includes("b1"));
    assert.ok(!ids.includes("b2"));
  });

  it("excludes brands reachable only through a non-peer", () => {
    assert.ok(!gap.gaps.map((g) => g.brandId).includes("b9"));
  });

  it("is exactly the union of peer brands minus the target's", () => {
    assert.deepEqual(gap.gaps.map((g) => g.brandId).sort(), ["b3", "b4", "b5", "b8"]);
  });

  it("counts how many peers sponsor each brand", () => {
    const byId = new Map(gap.gaps.map((g) => [g.brandId, g]));
    assert.equal(byId.get("b3")!.peerCount, 3);
    assert.equal(byId.get("b8")!.peerCount, 2);
    assert.equal(byId.get("b4")!.peerCount, 1);
  });

  it("lists the peers by name", () => {
    const b3 = gap.gaps.find((g) => g.brandId === "b3")!;
    assert.deepEqual([...b3.peerNames].sort(), ["Peer Four", "Peer Three", "Peer Two"]);
  });

  it("reports the most recent peer sponsorship date", () => {
    const byId = new Map(gap.gaps.map((g) => [g.brandId, g]));
    assert.equal(byId.get("b3")!.mostRecentDate, OLD);
    assert.equal(byId.get("b8")!.mostRecentDate, RECENT);
  });
});

describe("scoring", () => {
  it("is peerCount * recencyWeight", () => {
    const byId = new Map(gap.gaps.map((g) => [g.brandId, g]));
    assert.equal(byId.get("b3")!.score, 3 * 0.3);
    assert.equal(byId.get("b8")!.score, 2 * 1);
    assert.equal(byId.get("b4")!.score, 1 * 1);
  });

  it("ranks a recent 2-peer brand above a stale 3-peer brand", () => {
    // The whole point of the recency weight: b3 has more peers than b8 but
    // every one of them is over a year old.
    const ids = gap.gaps.map((g) => g.brandId);
    assert.ok(
      ids.indexOf("b8") < ids.indexOf("b3"),
      `expected b8 before b3, got ${ids.join(", ")}`,
    );
  });

  it("returns results sorted by score descending", () => {
    const scores = gap.gaps.map((g) => g.score);
    assert.deepEqual(scores, [...scores].sort((a, b) => b - a));
  });

  it("caps results at 15", () => {
    const wide = makeGraph(
      [
        { id: "t", label: "T", niche: "tech", subs: 1000 },
        { id: "p1", label: "P1", niche: "tech", subs: 1000 },
        { id: "p2", label: "P2", niche: "tech", subs: 1000 },
      ],
      [
        { creator: "t", brand: "s1" },
        { creator: "t", brand: "s2" },
        { creator: "p1", brand: "s1" },
        { creator: "p1", brand: "s2" },
        { creator: "p2", brand: "s1" },
        { creator: "p2", brand: "s2" },
        ...Array.from({ length: 40 }, (_, i) => ({
          creator: "p1",
          brand: `g${i}`,
          lastSeen: RECENT,
        })),
      ],
    );
    const result = computeSponsorGap(indexGraph(wide), "t", NOW)!;
    assert.equal(result.gaps.length, GAP_CONFIG.MAX_GAPS);
  });
});

describe("edge cases", () => {
  it("returns null for an unknown creator", () => {
    assert.equal(computeSponsorGap(primaryIndex, "nope", NOW), null);
  });

  it("returns null when the id is a brand, not a creator", () => {
    assert.equal(computeSponsorGap(primaryIndex, "b1", NOW), null);
  });

  it("handles a creator with no sponsorships at all", () => {
    const lonely = makeGraph(
      [
        { id: "solo", label: "Solo", niche: "fitness", subs: 5000 },
        { id: "other", label: "Other", niche: "fitness", subs: 5200 },
      ],
      [{ creator: "other", brand: "ob1", lastSeen: RECENT }],
    );
    const result = computeSponsorGap(indexGraph(lonely), "solo", NOW)!;
    assert.equal(result.peerBasis, "same-niche-similar-size");
    assert.deepEqual(
      result.gaps.map((g) => g.brandId),
      ["ob1"],
    );
  });

  it("handles an empty graph without throwing", () => {
    const empty = makeGraph([], []);
    assert.equal(computeSponsorGap(indexGraph(empty), "anyone", NOW), null);
  });
});
