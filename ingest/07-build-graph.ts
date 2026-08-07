/**
 * 07 - Collapse mentions into the bipartite creator<->brand graph.
 *
 *   in:  /data/extracted/mentions.normalized.json, /data/channels.resolved.json,
 *        /data/videos.json, /data/brands.json
 *   out: /data/graph.json    THE build artifact - committed to git
 *
 * graph.json is the deployment artifact. The web app reads it and nothing
 * else; a clean clone with no API keys must serve the full experience from
 * this one file.
 *
 * Two decisions worth knowing about:
 *
 *   Deduplication. A brand found in both the description and the transcript
 *   of the same video is ONE sponsorship, not two. Mentions are deduped by
 *   (videoId, brandId), keeping the transcript-sourced record because it
 *   carries a timestamp and a real mention type.
 *
 *   Isolated creators are kept. A creator with no detected sponsorships is a
 *   real finding, not a gap in the data - and they are exactly who the
 *   Sponsor Gap feature is most useful for.
 *
 * Run: npm run build:graph
 */

import fs from "node:fs";
import path from "node:path";
import type {
  Channel,
  EdgeEvidence,
  Graph,
  GraphEdge,
  GraphNode,
  SponsorMention,
  Video,
} from "../lib/types";
import {
  DATA_DIR,
  EXTRACTED_DIR,
  TRANSCRIPTS_DIR,
  assertRepoRoot,
  fail,
  info,
  readJson,
  step,
  writeJson,
} from "./_shared";

const MENTIONS_FILE = path.join(EXTRACTED_DIR, "mentions.normalized.json");
const CHANNELS_FILE = path.join(DATA_DIR, "channels.resolved.json");
const VIDEOS_FILE = path.join(DATA_DIR, "videos.json");
const BRANDS_FILE = path.join(DATA_DIR, "brands.json");
const CATEGORIES_FILE = path.join(DATA_DIR, "brand-categories.json");
const OUTPUT_FILE = path.join(DATA_DIR, "graph.json");

/** Longest video title kept on an edge. Titles are display-only here. */
const MAX_TITLE_LEN = 110;

const MAX_VIDEO_IDS_PER_EDGE = 10;

function main() {
  assertRepoRoot();

  const mentions = readJson<SponsorMention[]>(MENTIONS_FILE);
  if (!mentions) {
    fail(
      `${MENTIONS_FILE} not found.\n` +
        `         Run \`npm run normalize -- --apply\` first.`,
    );
  }
  const channels = readJson<Channel[]>(CHANNELS_FILE);
  if (!channels) fail(`${CHANNELS_FILE} not found.`);
  const videos = readJson<Video[]>(VIDEOS_FILE);
  if (!videos) fail(`${VIDEOS_FILE} not found.`);
  const brandLabels = readJson<Record<string, string>>(BRANDS_FILE) ?? {};

  // brand slug -> category. Inverted from the category -> [brands] file,
  // which is the shape a human can actually maintain.
  const categoryFile =
    readJson<{ categories: Record<string, string[]> }>(CATEGORIES_FILE);
  const brandCategory = new Map<string, string>();
  for (const [category, brands] of Object.entries(categoryFile?.categories ?? {})) {
    for (const brand of brands) brandCategory.set(brand, category);
  }

  const videoById = new Map(videos.map((v) => [v.videoId, v] as const));
  const channelById = new Map(channels.map((c) => [c.channelId, c] as const));

  // ---- dedupe (videoId, brandId), preferring the transcript record --------
  const perVideoBrand = new Map<string, SponsorMention>();
  let droppedUnknownVideo = 0;

  for (const m of mentions) {
    if (!videoById.has(m.videoId)) {
      droppedUnknownVideo++;
      continue;
    }
    const key = `${m.videoId}|${m.brandId}`;
    const existing = perVideoBrand.get(key);
    if (!existing || (existing.source === "description" && m.source === "transcript")) {
      perVideoBrand.set(key, m);
    }
  }
  const deduped = [...perVideoBrand.values()];

  // ---- collapse into edges ------------------------------------------------
  type EdgeAccumulator = {
    source: string;
    target: string;
    count: number;
    firstSeen: string;
    lastSeen: string;
    mentionTypes: Set<string>;
    videos: EdgeEvidence[];
  };

  const edgeMap = new Map<string, EdgeAccumulator>();

  for (const m of deduped) {
    const video = videoById.get(m.videoId)!;
    const publishedAt = video.publishedAt;
    const key = `${m.channelId}|${m.brandId}`;

    let edge = edgeMap.get(key);
    if (!edge) {
      edge = {
        source: m.channelId,
        target: m.brandId,
        count: 0,
        firstSeen: publishedAt,
        lastSeen: publishedAt,
        mentionTypes: new Set(),
        videos: [],
      };
      edgeMap.set(key, edge);
    }

    edge.count++;
    edge.mentionTypes.add(m.mentionType);
    edge.videos.push({
      videoId: m.videoId,
      title: video.title.slice(0, MAX_TITLE_LEN),
      publishedAt,
      startTs: m.startTs,
      source: m.source,
      mentionType: m.mentionType,
    });
    if (publishedAt < edge.firstSeen) edge.firstSeen = publishedAt;
    if (publishedAt > edge.lastSeen) edge.lastSeen = publishedAt;
  }

  const edges: GraphEdge[] = [...edgeMap.values()].map((e) => {
    const sorted = e.videos.sort((a, b) =>
      b.publishedAt.localeCompare(a.publishedAt),
    );
    const evidence = sorted.slice(0, MAX_VIDEO_IDS_PER_EDGE);
    return {
      source: e.source,
      target: e.target,
      count: e.count,
      firstSeen: e.firstSeen,
      lastSeen: e.lastSeen,
      mentionTypes: [...e.mentionTypes].sort(),
      videoIds: evidence.map((v) => v.videoId),
      evidence,
      // Uncapped, so trend analysis sees the whole history rather than the
      // ten most recent videos of a busy edge.
      dates: sorted.map((v) => v.publishedAt.slice(0, 10)),
    };
  });

  // ---- nodes --------------------------------------------------------------
  const creatorWeight = new Map<string, number>();
  const brandWeight = new Map<string, number>();
  for (const e of edges) {
    creatorWeight.set(e.source, (creatorWeight.get(e.source) ?? 0) + e.count);
    brandWeight.set(e.target, (brandWeight.get(e.target) ?? 0) + e.count);
  }

  const creatorNodes: GraphNode[] = channels.map((c) => ({
    id: c.channelId,
    type: "creator",
    label: c.title,
    niche: c.niche,
    subscriberCount: c.subscriberCount,
    totalSponsorships: creatorWeight.get(c.channelId) ?? 0,
    // Discovery metadata - what the Phase 2 filters run against.
    country: c.country ?? null,
    language: c.language ?? null,
    genre: c.genre ?? [],
  }));

  const brandNodes: GraphNode[] = [...brandWeight.keys()].sort().map((brandId) => ({
    id: brandId,
    type: "brand",
    label: brandLabels[brandId] ?? brandId,
    totalSponsorships: brandWeight.get(brandId) ?? 0,
    category: brandCategory.get(brandId) ?? null,
  }));

  // Node ids share one namespace in the rendered graph. Channel ids are
  // "UC"+22 chars and brand ids are slugs, so a collision means something
  // upstream is wrong - fail loudly rather than render a corrupt graph.
  const collisions = brandNodes.filter((b) => channelById.has(b.id));
  if (collisions.length > 0) {
    fail(
      `brand id collides with a channel id: ${collisions.map((c) => c.id).join(", ")}`,
    );
  }

  const nodes = [...creatorNodes, ...brandNodes];

  // ---- meta ---------------------------------------------------------------
  const transcriptCount = fs.existsSync(TRANSCRIPTS_DIR)
    ? fs.readdirSync(TRANSCRIPTS_DIR).filter((f) => f.endsWith(".json") && !f.startsWith("_")).length
    : 0;

  const graph: Graph = {
    nodes,
    edges,
    meta: {
      builtAt: new Date().toISOString(),
      channelCount: channels.length,
      videoCount: videos.length,
      transcriptCount,
      // Total sponsorship events after dedupe - one per (video, brand).
      // Distinct creator-brand relationships is edges.length.
      sponsorshipCount: deduped.length,
      brandCount: brandNodes.length,
    },
  };

  writeJson(OUTPUT_FILE, graph);

  // ---- report -------------------------------------------------------------
  const creatorsWithEdges = creatorNodes.filter((n) => n.totalSponsorships > 0).length;
  const topBrands = [...brandNodes]
    .sort((a, b) => b.totalSponsorships - a.totalSponsorships)
    .slice(0, 15);
  const brandReach = new Map<string, number>();
  for (const e of edges) brandReach.set(e.target, (brandReach.get(e.target) ?? 0) + 1);

  step("  Graph built");
  info(`    creator nodes            ${creatorNodes.length}`);
  info(`      with >=1 sponsorship   ${creatorsWithEdges}`);
  info(`    brand nodes              ${brandNodes.length}`);
  info(`    edges                    ${edges.length}`);
  info(`    mentions in              ${mentions.length}`);
  info(`    after dedupe             ${deduped.length}`);
  if (droppedUnknownVideo > 0) {
    info(`    dropped (unknown video)  ${droppedUnknownVideo}`);
  }

  const withCountry = creatorNodes.filter((n) => n.country).length;
  const withLanguage = creatorNodes.filter((n) => n.language).length;
  const withGenre = creatorNodes.filter((n) => (n.genre?.length ?? 0) > 0).length;

  const categorised = brandNodes.filter((b) => b.category).length;
  const withTimestamps = edges.filter((e) =>
    e.evidence.some((v) => v.startTs !== null),
  ).length;

  step("  Phase 3 fields");
  info(`    brands categorised       ${categorised}/${brandNodes.length}`);
  info(`    categories in use        ${new Set(brandNodes.map((b) => b.category).filter(Boolean)).size}`);
  info(`    edges with a timestamp   ${withTimestamps}/${edges.length}`);

  step("  Discovery metadata on creator nodes");
  info(`    country                  ${withCountry}/${creatorNodes.length}`);
  info(`    language                 ${withLanguage}/${creatorNodes.length}`);
  info(`    genre                    ${withGenre}/${creatorNodes.length}`);

  step("  meta - these are the numbers for the demo");
  for (const [k, v] of Object.entries(graph.meta)) {
    info(`    ${k.padEnd(24)}${v}`);
  }

  step("  Top 15 brands by creator reach");
  info(`    ${"brand".padEnd(28)}${"creators".padEnd(11)}sponsorships`);
  for (const b of topBrands) {
    info(
      `    ${b.label.slice(0, 27).padEnd(28)}` +
        `${String(brandReach.get(b.id) ?? 0).padEnd(11)}${b.totalSponsorships}`,
    );
  }

  info(`\n  Wrote ${OUTPUT_FILE}`);
  info(`  Commit it - it is the deployment artifact.`);
}

// Only run when invoked as a script, so importing anything from this file
// cannot overwrite data/graph.json as a side effect.
if (/07-build-graph/.test(process.argv[1] ?? "")) {
  try {
    main();
  } catch (err) {
    fail((err as Error).stack ?? String(err));
  }
}
