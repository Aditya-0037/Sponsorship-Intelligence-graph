/**
 * 01 - Resolve the hand-curated channel list to real YouTube channels.
 *
 *   in:  /data/channels.json          [{ handle, niche }, ...]
 *   out: /data/channels.resolved.json Channel[]
 *   raw: /data/raw/channels/{key}.json
 *
 * Cost: channels.list is 1 unit per call, one call per input entry.
 *
 * We deliberately do NOT batch the id-based lookups (channels.list accepts
 * 50 comma-separated ids for the same 1 unit). Handles cannot be batched at
 * all - `forHandle` takes exactly one - and handles are the expected input,
 * so batching would add a second code path to save ~2% of a 600-unit budget.
 * One call per entry keeps the cache one-file-per-channel and the resume
 * logic trivial.
 *
 * Run: npm run ingest:channels [-- --refresh] [-- --limit=5]
 */

import path from "node:path";
import fs from "node:fs";
import type { Channel, Genre, Niche } from "../lib/types";
import {
  DATA_DIR,
  RAW_DIR,
  Quota,
  assertRepoRoot,
  cacheKey,
  cachedApiCall,
  fail,
  info,
  loadEnv,
  parseArgs,
  readJson,
  requireEnv,
  step,
  toInt,
  writeJson,
} from "./_shared";

const NICHES: Niche[] = ["tech", "finance", "fitness"];

// topicDetails and brandingSettings cost nothing extra - channels.list is
// 1 unit regardless of how many parts are requested.
const CHANNEL_PARTS =
  "snippet,statistics,contentDetails,topicDetails,brandingSettings";

type ChannelInput = {
  handle?: string;
  channelId?: string;
  id?: string;
  niche: string;
};

type ChannelsListResponse = {
  items?: Array<{
    id: string;
    snippet?: { title?: string; customUrl?: string; country?: string };
    statistics?: {
      subscriberCount?: string;
      hiddenSubscriberCount?: boolean;
      videoCount?: string;
      viewCount?: string;
    };
    contentDetails?: { relatedPlaylists?: { uploads?: string } };
    topicDetails?: { topicCategories?: string[] };
    brandingSettings?: { channel?: { country?: string; keywords?: string } };
  }>;
};

/**
 * YouTube returns topics as Wikipedia URLs
 * (https://en.wikipedia.org/wiki/Physical_fitness). Map the article name onto
 * a filterable genre tag. Everything here comes from YouTube's own
 * classification rather than a hand-assigned label, so it stays correct as
 * the corpus grows.
 */
const TOPIC_TO_GENRE: Array<[RegExp, Genre]> = [
  [/technology|computer|software|electronics|robot/i, "technology"],
  [/finance|investment|economic|money|bank/i, "finance"],
  [/physical_fitness|bodybuilding|weight_training|exercise/i, "fitness"],
  [/health|medicine|nutrition|mental/i, "health"],
  [/video_game|gaming|game_culture|role-playing/i, "gaming"],
  [/education|knowledge|school|university/i, "education"],
  [/lifestyle|fashion|beauty|home|pet/i, "lifestyle"],
  [/food|cooking|drink|restaurant/i, "food"],
  [/business|entrepreneur|marketing|industry/i, "business"],
  [/entertainment|film|television|humou?r|performing/i, "entertainment"],
  [/music|song|band|hip_hop|rock_music|pop_music/i, "music"],
  [/sport|football|basketball|athletic|cycling/i, "sports"],
  [/society|politic|religion|social/i, "society"],
  [/vehicle|automobile|motorcycle|aviation/i, "vehicles"],
  [/hobby|craft|diy|woodworking|model/i, "hobbies"],
];

/** Wikipedia URL -> readable topic name. */
function topicName(url: string): string {
  const slug = url.split("/").pop() ?? "";
  return decodeURIComponent(slug).replace(/_/g, " ");
}

/**
 * YouTube attaches "Lifestyle (sociology)" and "Society" to a large majority
 * of channels regardless of what they actually cover - on this corpus,
 * lifestyle landed on 60 of 77. A filter value matching 78% of everything is
 * not a filter, so these are treated as fallbacks: kept only when nothing
 * more specific was found.
 */
const GENERIC_GENRES = new Set<Genre>(["lifestyle", "society", "entertainment"]);

function toGenres(topics: string[], niche: Niche): Genre[] {
  const found = new Set<Genre>();
  for (const topic of topics) {
    for (const [pattern, genre] of TOPIC_TO_GENRE) {
      if (pattern.test(topic)) found.add(genre);
    }
  }
  // The hand-assigned niche is a reliable signal too - keep it so a channel
  // whose topicCategories are missing or useless is still filterable.
  const fromNiche: Record<Niche, Genre> = {
    tech: "technology",
    finance: "finance",
    fitness: "fitness",
  };
  found.add(fromNiche[niche]);

  const specific = [...found].filter((g) => !GENERIC_GENRES.has(g));
  return (specific.length > 0 ? specific : [...found]).sort();
}

const INPUT_FILE = path.join(DATA_DIR, "channels.json");
const OUTPUT_FILE = path.join(DATA_DIR, "channels.resolved.json");
const RAW_CHANNELS = path.join(RAW_DIR, "channels");

/** A YouTube channel id: literally "UC" + 22 chars. */
function isChannelId(value: string): boolean {
  return /^UC[A-Za-z0-9_-]{22}$/.test(value);
}

function loadInput(): ChannelInput[] {
  if (!fs.existsSync(INPUT_FILE)) {
    fail(
      `${INPUT_FILE} not found.\n\n` +
        `  This file is hand-curated - the brief says not to invent one.\n` +
        `  Expected shape (60-100 entries):\n\n` +
        `    [\n` +
        `      { "handle": "@mkbhd", "niche": "tech" },\n` +
        `      { "handle": "@GrahamStephan", "niche": "finance" },\n` +
        `      { "handle": "@JeffNippard", "niche": "fitness" }\n` +
        `    ]\n\n` +
        `  niche must be one of: ${NICHES.join(" | ")}\n` +
        `  A "channelId" (UC...) may be used instead of "handle".`,
    );
  }

  const raw = readJson<ChannelInput[]>(INPUT_FILE);
  if (!raw) fail(`${INPUT_FILE} is not valid JSON.`);
  if (!Array.isArray(raw)) fail(`${INPUT_FILE} must be a JSON array.`);
  if (raw.length === 0) fail(`${INPUT_FILE} is empty.`);

  const seen = new Set<string>();
  const problems: string[] = [];

  raw.forEach((entry, i) => {
    const ref = entry.handle ?? entry.channelId ?? entry.id;
    if (!ref) {
      problems.push(`  [${i}] has no "handle" or "channelId"`);
      return;
    }
    if (!NICHES.includes(entry.niche as Niche)) {
      problems.push(
        `  [${i}] ${ref}: niche "${entry.niche}" is not ${NICHES.join(" | ")}`,
      );
    }
    const key = ref.toLowerCase().replace(/^@/, "");
    if (seen.has(key)) problems.push(`  [${i}] ${ref}: duplicate entry`);
    seen.add(key);
  });

  if (problems.length > 0) {
    fail(`${INPUT_FILE} has ${problems.length} problem(s):\n${problems.join("\n")}`);
  }

  return raw;
}

async function main() {
  assertRepoRoot();
  const args = parseArgs();

  // Validate the hand-authored input before asking for a key, so the list
  // can be checked without one.
  let inputs = loadInput();
  if (args.limit) inputs = inputs.slice(0, args.limit);

  // `language` is derived by 02 from video audio tracks, not available here.
  // Carry any previously-derived value forward so re-running 01 on its own
  // does not blank it out.
  const priorLanguage = new Map(
    (readJson<Channel[]>(OUTPUT_FILE) ?? [])
      .filter((c) => c.language)
      .map((c) => [c.channelId, c.language] as const),
  );

  loadEnv();
  const apiKey = requireEnv("YOUTUBE_API_KEY");
  const quota = new Quota();

  step(`  Resolving ${inputs.length} channels`);
  if (args.refresh) info("  --refresh: ignoring cache, re-fetching everything");

  const resolved: Channel[] = [];
  const notFound: string[] = [];
  const errored: Array<{ ref: string; message: string }> = [];

  for (const [i, entry] of inputs.entries()) {
    const ref = (entry.handle ?? entry.channelId ?? entry.id)!;
    const byId = isChannelId(ref.replace(/^@/, ""));
    const key = cacheKey(ref);
    const position = `[${String(i + 1).padStart(3)}/${inputs.length}]`;

    try {
      const res = await cachedApiCall<ChannelsListResponse>({
        cacheFile: path.join(RAW_CHANNELS, `${key}.json`),
        endpoint: "channels.list",
        params: byId
          ? { part: CHANNEL_PARTS, id: ref.replace(/^@/, "") }
          : { part: CHANNEL_PARTS, forHandle: ref },
        apiKey,
        quota,
        refresh: args.refresh,
      });

      const item = res.items?.[0];
      if (!item) {
        notFound.push(ref);
        info(`  ${position} ${ref} -> NOT FOUND`);
        continue;
      }

      const uploads = item.contentDetails?.relatedPlaylists?.uploads;
      if (!uploads) {
        errored.push({ ref, message: "no uploads playlist" });
        info(`  ${position} ${ref} -> no uploads playlist`);
        continue;
      }

      const topics = (item.topicDetails?.topicCategories ?? []).map(topicName);

      const channel: Channel = {
        channelId: item.id,
        handle: item.snippet?.customUrl ?? ref,
        title: item.snippet?.title ?? ref,
        niche: entry.niche as Niche,
        subscriberCount: toInt(item.statistics?.subscriberCount),
        uploadsPlaylistId: uploads,

        country:
          item.snippet?.country ?? item.brandingSettings?.channel?.country ?? null,
        // Filled in by 02-videos.ts, which is where the audio-language data
        // actually lives. Null here is expected, not a failure.
        language: priorLanguage.get(item.id) ?? null,
        topics,
        genre: toGenres(topics, entry.niche as Niche),
        videoCount: toInt(item.statistics?.videoCount),
        viewCount: toInt(item.statistics?.viewCount),
      };
      resolved.push(channel);

      const subs = channel.subscriberCount.toLocaleString("en-US");
      const where = channel.country ?? "??";
      info(
        `  ${position} ${channel.title} (${where}, ${subs} subs, ${channel.genre.join("/")})`,
      );
    } catch (err) {
      const message = (err as Error).message;
      errored.push({ ref, message });
      info(`  ${position} ${ref} -> ERROR ${message}`);
    }
  }

  writeJson(OUTPUT_FILE, resolved);

  step("  Result");
  info(`    resolved      ${resolved.length}/${inputs.length}`);
  info(`    not found     ${notFound.length}`);
  info(`    errored       ${errored.length}`);

  const byNiche = new Map<string, number>();
  for (const c of resolved) byNiche.set(c.niche, (byNiche.get(c.niche) ?? 0) + 1);
  for (const [niche, count] of [...byNiche].sort()) {
    info(`    ${niche.padEnd(14)}${count}`);
  }

  // ---- discovery metadata coverage - these drive the Phase 2 filters ----
  const withCountry = resolved.filter((c) => c.country).length;
  const withGenre = resolved.filter((c) => c.genre.length > 0).length;
  const withTopics = resolved.filter((c) => c.topics.length > 0).length;

  step("  Discovery metadata coverage");
  info(
    `    country       ${withCountry}/${resolved.length} ` +
      `(${((withCountry / Math.max(1, resolved.length)) * 100).toFixed(0)}%)`,
  );
  info(
    `    topics        ${withTopics}/${resolved.length} ` +
      `(${((withTopics / Math.max(1, resolved.length)) * 100).toFixed(0)}%)`,
  );
  info(
    `    genre tags    ${withGenre}/${resolved.length} ` +
      `(${((withGenre / Math.max(1, resolved.length)) * 100).toFixed(0)}%)`,
  );

  const byCountry = new Map<string, number>();
  for (const c of resolved) {
    const key = c.country ?? "(none)";
    byCountry.set(key, (byCountry.get(key) ?? 0) + 1);
  }
  info(
    `    countries     ` +
      [...byCountry].sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k}=${v}`).join(" "),
  );

  const byGenre = new Map<string, number>();
  for (const c of resolved) {
    for (const g of c.genre) byGenre.set(g, (byGenre.get(g) ?? 0) + 1);
  }
  info(
    `    genres        ` +
      [...byGenre].sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k}=${v}`).join(" "),
  );

  if (notFound.length > 0) {
    step("  Not found - fix these handles in data/channels.json");
    for (const ref of notFound) info(`    ${ref}`);
  }
  if (errored.length > 0) {
    step("  Errors");
    for (const e of errored) info(`    ${e.ref}: ${e.message}`);
  }

  quota.report();
  info(`\n  Wrote ${OUTPUT_FILE}`);
}

main().catch((err) => fail((err as Error).stack ?? String(err)));
