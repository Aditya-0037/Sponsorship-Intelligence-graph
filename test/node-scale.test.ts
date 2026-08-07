/**
 * Node sizing tests.
 *
 * These exist because of a real bug: framing ~300 nodes drops the zoom to
 * about 0.1, and with radii expressed only in graph units every node rendered
 * below one pixel. The canvas came back essentially blank while the code was
 * dutifully painting all 298 of them. Nothing threw, types were fine, and no
 * other test noticed - so the conversion between graph units and screen
 * pixels is pinned here.
 */

import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import {
  MIN_SCREEN_PX,
  baseRadius,
  screenRadius,
  visibleRadius,
} from "../lib/node-scale";

const MAX = 118; // the real corpus: Private Internet Access, 118 sponsorships

const creator = (n: number) => ({ type: "creator" as const, totalSponsorships: n });
const brand = (n: number) => ({ type: "brand" as const, totalSponsorships: n });

describe("baseRadius", () => {
  it("uses sqrt scaling, not linear", () => {
    // 4x the sponsorships should be 2x the radius, not 4x.
    const a = baseRadius(brand(25), 100);
    const b = baseRadius(brand(100), 100);
    assert.ok(Math.abs(b / a - 2) < 0.01, `expected ~2x, got ${(b / a).toFixed(2)}x`);
  });

  it("never returns less than the graph-unit floor", () => {
    assert.equal(baseRadius(creator(0), MAX), 3.2);
    assert.equal(baseRadius(brand(0), MAX), 2.6);
  });

  it("gives the heaviest node the full radius", () => {
    assert.equal(baseRadius(brand(MAX), MAX), 11);
  });

  it("survives a zero or negative max weight", () => {
    assert.ok(Number.isFinite(baseRadius(brand(5), 0)));
    assert.ok(Number.isFinite(baseRadius(brand(5), -3)));
  });

  it("survives a negative sponsorship count", () => {
    assert.equal(baseRadius(brand(-10), MAX), 2.6);
  });
});

describe("visibleRadius - the bug this file exists for", () => {
  it("keeps a zero-sponsorship creator visible when zoomed out to fit", () => {
    // 0.1 is roughly the zoom zoomToFit picks for ~300 nodes.
    const onScreen = screenRadius(creator(0), MAX, 0.1);
    assert.ok(
      onScreen >= MIN_SCREEN_PX.creator,
      `creator rendered at ${onScreen.toFixed(2)}px, below the ${MIN_SCREEN_PX.creator}px floor`,
    );
  });

  it("keeps every node above one pixel across the whole plausible zoom range", () => {
    const zooms = [0.02, 0.05, 0.1, 0.25, 0.5, 1, 2, 4];
    const nodes = [creator(0), creator(1), creator(50), brand(0), brand(1), brand(MAX)];
    for (const scale of zooms) {
      for (const node of nodes) {
        const px = screenRadius(node, MAX, scale);
        assert.ok(
          px >= 1,
          `${node.type}(${node.totalSponsorships}) at zoom ${scale} -> ${px.toFixed(3)}px`,
        );
      }
    }
  });

  it("does not inflate nodes when zoomed in - relative sizes are preserved", () => {
    // At zoom 1 the screen floor is irrelevant, so sizing is purely by weight.
    for (const n of [creator(0), creator(30), brand(0), brand(MAX)]) {
      assert.equal(visibleRadius(n, MAX, 1), baseRadius(n, MAX));
    }
  });

  it("keeps a hub bigger than a leaf at every zoom", () => {
    for (const scale of [0.05, 0.1, 0.5, 1, 3]) {
      const hub = visibleRadius(brand(MAX), MAX, scale);
      const leaf = visibleRadius(brand(1), MAX, scale);
      assert.ok(hub >= leaf, `hub ${hub} < leaf ${leaf} at zoom ${scale}`);
    }
  });

  it("does not divide by zero at zoom 0", () => {
    const r = visibleRadius(creator(5), MAX, 0);
    assert.ok(Number.isFinite(r), `got ${r}`);
  });

  it("draws creators at least as large as brands of equal weight", () => {
    // Creators are the thing users search for; they must not be the harder
    // of the two to see.
    for (const scale of [0.05, 0.2, 1]) {
      assert.ok(
        screenRadius(creator(10), MAX, scale) >= screenRadius(brand(10), MAX, scale),
      );
    }
  });
});
