/**
 * Node sizing for the graph canvas.
 *
 * Extracted from the canvas component so it can be unit-tested: everything is
 * drawn in GRAPH units, which the canvas transform multiplies by the current
 * zoom, and getting that conversion wrong makes the whole plate render empty
 * without throwing anything. That failure is invisible to type checking and
 * to every other test in this project, so it gets its own.
 */

/** Smallest a node may appear ON SCREEN, in CSS pixels, at any zoom. */
export const MIN_SCREEN_PX = { creator: 2.8, brand: 2.4 } as const;

/** Smallest a node may be in graph units, before the screen floor applies. */
export const MIN_GRAPH_UNITS = { creator: 3.2, brand: 2.6 } as const;

export type SizedNode = {
  type: "creator" | "brand";
  totalSponsorships: number;
};

/**
 * Radius in graph units. Scales with zoom exactly like the layout does.
 * sqrt scaling, because linear lets hub nodes swallow the plate.
 */
export function baseRadius(node: SizedNode, maxWeight: number): number {
  const safeMax = Math.max(1, maxWeight);
  const scaled = Math.sqrt(Math.max(0, node.totalSponsorships) / safeMax) * 11;
  return Math.max(MIN_GRAPH_UNITS[node.type], scaled);
}

/**
 * Radius in graph units, floored so the node never renders smaller than
 * MIN_SCREEN_PX on screen.
 *
 * Framing ~300 nodes drives the zoom to roughly 0.1. At that scale a
 * 3.2-unit creator occupies a third of a pixel and vanishes, so the graph
 * looks broken while every node is in fact being painted. Dividing the
 * screen-pixel floor by the current scale converts it back into graph units.
 */
export function visibleRadius(
  node: SizedNode,
  maxWeight: number,
  scale: number,
): number {
  const safeScale = Math.max(scale, 0.001);
  return Math.max(baseRadius(node, maxWeight), MIN_SCREEN_PX[node.type] / safeScale);
}

/** What the user actually sees, in CSS pixels. */
export function screenRadius(
  node: SizedNode,
  maxWeight: number,
  scale: number,
): number {
  return visibleRadius(node, maxWeight, scale) * scale;
}
