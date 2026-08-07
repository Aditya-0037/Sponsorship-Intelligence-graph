"use client";

import dynamic from "next/dynamic";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { Graph, GraphEdge, GraphNode, SponsorGapResult } from "@/lib/types";
import { baseRadius as baseRadiusOf, visibleRadius } from "@/lib/node-scale";
import {
  creatorMatchesFilter,
  toGraphFilter,
  type Filters as FilterState,
} from "@/lib/filter";

const ForceGraph2D = dynamic(() => import("react-force-graph-2d"), {
  ssr: false,
});

// Ink, drawn straight onto the canvas. Kept in sync with globals.css by hand -
// canvas cannot read CSS custom properties without a getComputedStyle round
// trip on every frame.
const INK = "#17140f";
const INK_SOFT = "#5c554a";
const RULE = "#c9c0ae";
const STAMP = "#1d4e5f";
const GREASE = "#c8341f";
const PAPER = "#f2ede3";

const GAP_ANIM_MS = 600;

export type { Filters } from "@/lib/filter";

type GNode = GraphNode & { x?: number; y?: number; vx?: number; vy?: number };
type GLink = Omit<GraphEdge, "source" | "target"> & {
  source: string | GNode;
  target: string | GNode;
};

function linkNodeId(end: string | GNode): string {
  return typeof end === "string" ? end : end.id;
}

/** Deterministic per-node jitter, so a circle never redraws differently. */
function seededRandom(seed: string) {
  let h = 1779033703 ^ seed.length;
  for (let i = 0; i < seed.length; i++) {
    h = Math.imul(h ^ seed.charCodeAt(i), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  let state = h >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * The signature element: a grease-pencil ring, the way a media buyer circles
 * an opportunity on a printed ratings sheet. Two passes with independent
 * jitter and a deliberate overshoot past the closing point.
 */
function greasePencilRing(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  radius: number,
  seed: string,
  progress: number,
  scale: number,
) {
  const rand = seededRandom(seed);
  const tilt = (rand() - 0.5) * 0.6;
  const squash = 0.78 + rand() * 0.2;

  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(tilt);
  ctx.strokeStyle = GREASE;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  for (let pass = 0; pass < 2; pass++) {
    // Second pass overshoots the start, like a pencil closing past itself.
    const sweep = Math.PI * 2 * (pass === 0 ? 1.04 : 0.72) * progress;
    const start = pass === 0 ? -0.4 : 0.9;
    const wobble = pass === 0 ? 1 : 1.4;

    ctx.globalAlpha = (pass === 0 ? 0.95 : 0.5) * Math.min(1, progress * 1.4);
    ctx.lineWidth = (pass === 0 ? 1.9 : 1.1) / scale;
    ctx.beginPath();

    const steps = 44;
    for (let i = 0; i <= steps; i++) {
      const t = (i / steps) * sweep;
      if (t > sweep) break;
      const jx = (rand() - 0.5) * wobble * (radius * 0.09);
      const jy = (rand() - 0.5) * wobble * (radius * 0.09);
      const px = Math.cos(start + t) * radius + jx;
      const py = Math.sin(start + t) * radius * squash + jy;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.stroke();
  }

  ctx.restore();
}

export default function GraphCanvas({
  graph,
  filters,
  selectedId,
  gapResult,
  gapMode,
  focusToken,
  onSelect,
  reducedMotion,
  onSettled,
}: {
  graph: Graph;
  filters: FilterState;
  selectedId: string | null;
  gapResult: SponsorGapResult | null;
  gapMode: boolean;
  focusToken: { id: string; nonce: number } | null;
  onSelect: (node: GraphNode | null) => void;
  reducedMotion: boolean;
  onSettled: () => void;
}) {
  const fgRef = useRef<any>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [hoverId, setHoverId] = useState<string | null>(null);
  const gapStartRef = useRef<number>(0);
  const hasFittedRef = useRef(false);

  // Node objects are built ONCE and never rebuilt on a filter change. The
  // force simulation stores x/y on these objects, so replacing them would
  // relayout the whole graph every time the slider moves. Filtering runs
  // through nodeVisibility/linkVisibility instead, which keeps the slider
  // instant and the layout stable.
  const data = useMemo(() => {
    const nodes: GNode[] = graph.nodes.map((n) => ({ ...n }));
    const links: GLink[] = graph.edges.map((e) => ({ ...e }));
    return { nodes, links };
  }, [graph]);

  const nodeById = useMemo(
    () => new Map(data.nodes.map((n) => [n.id, n] as const)),
    [data],
  );

  const maxWeight = useMemo(
    () => Math.max(1, ...graph.nodes.map((n) => n.totalSponsorships)),
    [graph],
  );

  // ---- filtering ---------------------------------------------------------
  // Runs client-side against node objects that never get rebuilt, so dragging
  // a slider re-evaluates visibility without disturbing the layout.
  const visible = useMemo(() => {
    const graphFilter = toGraphFilter(filters);
    const matchingCreators = new Set(
      graph.nodes.filter((n) => creatorMatchesFilter(n, graphFilter)).map((n) => n.id),
    );

    const links = new Set<string>();
    const brands = new Set<string>();

    for (const e of graph.edges) {
      if (e.count < filters.minWeight) continue;
      if (filters.since && e.lastSeen < filters.since) continue;
      if (!matchingCreators.has(e.source)) continue;
      links.add(`${e.source}|${e.target}`);
      brands.add(e.target);
    }

    return { links, brands, creators: matchingCreators };
  }, [graph, filters]);

  const isNodeVisible = useCallback(
    (node: GNode) =>
      node.type === "creator" ? visible.creators.has(node.id) : visible.brands.has(node.id),
    [visible],
  );

  const isLinkVisible = useCallback(
    (link: GLink) =>
      visible.links.has(`${linkNodeId(link.source)}|${linkNodeId(link.target)}`),
    [visible],
  );

  // ---- emphasis ----------------------------------------------------------
  // Which nodes are "lit". Everything else dims toward the paper.
  const emphasis = useMemo(() => {
    const nodes = new Set<string>();
    const links = new Set<string>();

    if (gapMode && gapResult) {
      nodes.add(gapResult.creatorId);
      for (const p of gapResult.peerIds) nodes.add(p);
      for (const g of gapResult.gaps) nodes.add(g.brandId);
      for (const e of graph.edges) {
        const peerLinked =
          gapResult.peerIds.includes(e.source) &&
          gapResult.gaps.some((g) => g.brandId === e.target);
        if (peerLinked || e.source === gapResult.creatorId) {
          links.add(`${e.source}|${e.target}`);
        }
      }
      return { nodes, links, active: true };
    }

    const focus = hoverId ?? selectedId;
    if (!focus) return { nodes, links, active: false };

    nodes.add(focus);
    for (const e of graph.edges) {
      if (e.source === focus || e.target === focus) {
        nodes.add(e.source);
        nodes.add(e.target);
        links.add(`${e.source}|${e.target}`);
      }
    }
    return { nodes, links, active: true };
  }, [gapMode, gapResult, hoverId, selectedId, graph.edges]);

  const gapBrandIds = useMemo(
    () => new Set(gapResult?.gaps.map((g) => g.brandId) ?? []),
    [gapResult],
  );
  const peerIds = useMemo(
    () => new Set(gapResult?.peerIds ?? []),
    [gapResult],
  );

  useEffect(() => {
    if (gapMode) gapStartRef.current = performance.now();
  }, [gapMode, gapResult]);

  // ---- sizing ------------------------------------------------------------
  // Measured synchronously on mount rather than waiting on the observer's
  // first callback: ResizeObserver delivers during the rendering steps, which
  // a backgrounded or non-compositing tab can defer indefinitely. The
  // observer then handles genuine resizes.
  useLayoutEffect(() => {
    const el = wrapRef.current;
    if (!el) return;

    const measure = () => {
      const { width, height } = el.getBoundingClientRect();
      setSize((prev) =>
        Math.abs(prev.width - width) < 1 && Math.abs(prev.height - height) < 1
          ? prev
          : { width, height },
      );
    };

    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    window.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, []);

  // force-graph paints on a loop only while its simulation is hot, and
  // cooldownTicks deliberately stops that loop once the layout settles.
  // Changing width/height resizes the underlying canvas, which clears it -
  // with the loop already stopped, nothing ever repaints and the graph
  // silently disappears. Repaint explicitly on every size change.
  useEffect(() => {
    if (size.width === 0 || size.height === 0) return;
    const id = requestAnimationFrame(() => fgRef.current?.refresh?.());
    return () => cancelAnimationFrame(id);
  }, [size]);

  // ---- pan and zoom to a searched creator ---------------------------------
  useEffect(() => {
    if (!focusToken || !fgRef.current) return;
    const node = nodeById.get(focusToken.id);
    if (!node || node.x === undefined || node.y === undefined) return;
    fgRef.current.centerAt(node.x, node.y, reducedMotion ? 0 : 700);
    fgRef.current.zoom(2.6, reducedMotion ? 0 : 700);
  }, [focusToken, nodeById, reducedMotion]);

  // Centre the target when the gap view opens.
  useEffect(() => {
    if (!gapMode || !gapResult || !fgRef.current) return;
    const node = nodeById.get(gapResult.creatorId);
    if (!node || node.x === undefined || node.y === undefined) return;
    fgRef.current.centerAt(node.x, node.y, reducedMotion ? 0 : GAP_ANIM_MS);
    fgRef.current.zoom(1.5, reducedMotion ? 0 : GAP_ANIM_MS);
  }, [gapMode, gapResult, nodeById, reducedMotion]);

  // Sizing lives in lib/node-scale.ts so it can be unit-tested - a units bug
  // here renders the plate empty without throwing anything.
  const baseRadius = useCallback(
    (node: GNode) => baseRadiusOf(node, maxWeight),
    [maxWeight],
  );
  const nodeRadius = useCallback(
    (node: GNode, scale = 1) => visibleRadius(node, maxWeight, scale),
    [maxWeight],
  );

  const paintNode = useCallback(
    (node: GNode, ctx: CanvasRenderingContext2D, scale: number) => {
      const x = node.x ?? 0;
      const y = node.y ?? 0;
      const r = nodeRadius(node, scale);

      const lit = !emphasis.active || emphasis.nodes.has(node.id);
      const isGapBrand = gapMode && gapBrandIds.has(node.id);
      const isTarget = gapMode && gapResult?.creatorId === node.id;
      const isPeer = gapMode && peerIds.has(node.id);

      ctx.globalAlpha = lit ? 1 : 0.12;

      if (node.type === "creator") {
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fillStyle = isTarget ? GREASE : isPeer ? INK : lit ? INK : INK_SOFT;
        ctx.fill();
        if (isTarget) {
          ctx.lineWidth = 2 / scale;
          ctx.strokeStyle = PAPER;
          ctx.stroke();
        }
      } else {
        // Brands are struck as squares - shape carries the type, so the
        // distinction survives greyscale and colour-blindness.
        const s = r * 1.7;
        ctx.beginPath();
        ctx.rect(x - s / 2, y - s / 2, s, s);
        ctx.fillStyle = isGapBrand ? GREASE : STAMP;
        ctx.fill();
      }

      // Grease-pencil ring on gap brands.
      if (isGapBrand) {
        const elapsed = performance.now() - gapStartRef.current;
        const progress = reducedMotion
          ? 1
          : Math.max(0, Math.min(1, elapsed / GAP_ANIM_MS));
        ctx.globalAlpha = 1;
        greasePencilRing(ctx, x, y, r * 2.6 + 4, node.id, progress, scale);
      }

      // Labels: only where they can be read and are worth reading.
      const showLabel =
        lit &&
        (isGapBrand ||
          isTarget ||
          node.id === hoverId ||
          node.id === selectedId ||
          (scale > 1.6 && r > 5) ||
          scale > 3.4);

      if (showLabel) {
        const fontSize = Math.max(9, 11 / scale);
        ctx.font = `500 ${fontSize}px var(--font-mono), ui-monospace, monospace`;
        ctx.textAlign = "center";
        ctx.textBaseline = "top";
        const label = node.label.length > 26 ? `${node.label.slice(0, 25)}…` : node.label;
        const offset = isGapBrand ? r * 2.6 + 9 : r + 4;

        const width = ctx.measureText(label).width;
        ctx.globalAlpha = lit ? 0.92 : 0.1;
        ctx.fillStyle = PAPER;
        ctx.fillRect(x - width / 2 - 2, y + offset - 1, width + 4, fontSize + 2);

        ctx.globalAlpha = 1;
        ctx.fillStyle = isGapBrand ? GREASE : INK;
        ctx.fillText(label, x, y + offset);
      }

      ctx.globalAlpha = 1;
    },
    [
      nodeRadius,
      emphasis,
      gapMode,
      gapBrandIds,
      gapResult,
      peerIds,
      hoverId,
      selectedId,
      reducedMotion,
    ],
  );

  const pointerAreaPaint = useCallback(
    (node: GNode, color: string, ctx: CanvasRenderingContext2D, scale: number) => {
      // Hit area tracks the drawn size, plus a little slack for fat fingers.
      const r = nodeRadius(node, scale) + 3 / Math.max(scale, 0.01);
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(node.x ?? 0, node.y ?? 0, r, 0, Math.PI * 2);
      ctx.fill();
    },
    [nodeRadius],
  );

  const linkColor = useCallback(
    (link: GLink) => {
      const key = `${linkNodeId(link.source)}|${linkNodeId(link.target)}`;
      if (!emphasis.active) return "rgba(23,20,15,0.16)";
      if (!emphasis.links.has(key)) return "rgba(201,192,174,0.16)";
      if (gapMode) return "rgba(200,52,31,0.42)";
      return "rgba(23,20,15,0.45)";
    },
    [emphasis, gapMode],
  );

  const linkWidth = useCallback(
    (link: GLink) => Math.min(4.5, 0.5 + link.count * 0.4),
    [],
  );

  return (
    <div ref={wrapRef} className="absolute inset-0">
      {size.width > 0 && (
        <ForceGraph2D
          ref={fgRef}
          width={size.width}
          height={size.height}
          graphData={data as any}
          backgroundColor="rgba(0,0,0,0)"
          nodeRelSize={1}
          nodeVal={(n: any) => baseRadius(n)}
          nodeCanvasObject={paintNode as any}
          nodePointerAreaPaint={pointerAreaPaint as any}
          nodeVisibility={isNodeVisible as any}
          linkVisibility={isLinkVisible as any}
          linkColor={linkColor as any}
          linkWidth={linkWidth as any}
          linkDirectionalParticles={0}
          cooldownTicks={reducedMotion ? 0 : 140}
          warmupTicks={reducedMotion ? 60 : 12}
          d3AlphaDecay={0.022}
          d3VelocityDecay={0.32}
          onEngineStop={() => {
            // A ~300-node layout spreads over far more graph units than the
            // canvas shows at zoom 1, so without this the first paint is a
            // near-empty plate with a handful of stray nodes. Frame it once,
            // when the simulation settles - never again, or the view would
            // yank itself back every time a filter changed under the user.
            if (!hasFittedRef.current) {
              hasFittedRef.current = true;
              // Padding proportional to the viewport - a fixed 48px eats most
              // of a narrow phone canvas.
              const pad = Math.max(12, Math.min(48, size.width * 0.06));
              fgRef.current?.zoomToFit?.(reducedMotion ? 0 : 500, pad);
            }
            onSettled();
          }}
          onNodeHover={(n: any) => setHoverId(n?.id ?? null)}
          onNodeClick={(n: any) => onSelect(n ?? null)}
          onBackgroundClick={() => onSelect(null)}
          enableNodeDrag={!gapMode}
        />
      )}
    </div>
  );
}
