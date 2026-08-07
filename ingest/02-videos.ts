/**
 * 02 - Collect videos for every resolved channel.
 *
 *   in:  /data/channels.resolved.json
 *   out: /data/videos.json           Video[]
 *   raw: /data/raw/playlist-items/{playlistId}--p{n}.json
 *        /data/raw/videos/{videoId}.json
 *
 * Two passes:
 *   a) playlistItems.list on each channel's uploads playlist (1 unit/page,
 *      50 items/page) -> video ids from the last 18 months, capped at 40.
 *   b) videos.list in batches of 50 ids (1 unit/batch) -> full metadata.
 *
 * search.list is never called. It costs 100 units; the uploads-playlist
 * path above costs 1.
 *
 * Because uploads playlists are newest-first and the per-channel cap (40)
 * is below the page size (50), pass (a) resolves in a single page for
 * essentially every channel. MAX_PAGES is a seatbelt, not a workhorse.
 *
 * Run: npm run ingest:videos [-- --refresh] [-- --limit=5]
 */

import path from "node:path";
import fs from "node:fs";
import type { Channel, Video } from "../lib/types";
import {
  DATA_DIR,
  RAW_DIR,
  Quota,
  assertRepoRoot,
  cachedApiCall,
  fail,
  info,
  loadEnv,
  parseArgs,
  parseISODuration,
  readJson,
  requireEnv,
  step,
  toInt,
  writeJson,
} from "./_shared";

const MONTHS_BACK = 18;
const MAX_VIDEOS_PER_CHANNEL = 40;
const PAGE_SIZE = 50;
const MAX_PAGES = 3;

const CHANNELS_FILE = path.join(DATA_DIR, "channels.resolved.json");
const OUTPUT_FILE = path.join(DATA_DIR, "videos.json");
const RAW_PLAYLIST = path.join(RAW_DIR, "playlist-items");
const RAW_VIDEOS = path.join(RAW_DIR, "videos");
const MISSING_FILE = path.join(RAW_DIR, "videos-missing.json");

type PlaylistItemsResponse = {
  nextPageToken?: string;
  items?: Array<{
    contentDetails?: { videoId?: string; videoPublishedAt?: string };
  }>;
};

type VideoItem = {
  id: string;
  snippet?: {
    title?: string;
    description?: string;
    publishedAt?: string;
    channelId?: string;
    defaultAudioLanguage?: string;
    defaultLanguage?: string;
  };
  statistics?: { viewCount?: string };
  contentDetails?: { duration?: string };
};

type VideosListResponse = { items?: VideoItem[] };

function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/**
 * Pass (a): walk one channel's uploads playlist, newest first, and take
 * video ids until we hit the cap or fall out of the 18-month window.
 */
async function collectVideoIds(
  channel: Channel,
  cutoffISO: string,
  apiKey: string,
  quota: Quota,
  refresh: boolean,
): Promise<string[]> {
  const ids: string[] = [];
  let pageToken: string | undefined;

  for (let page = 0; page < MAX_PAGES; page++) {
    const res = await cachedApiCall<PlaylistItemsResponse>({
      cacheFile: path.join(
        RAW_PLAYLIST,
        `${channel.uploadsPlaylistId}--p${page}.json`,
      ),
      endpoint: "playlistItems.list",
      params: {
        part: "contentDetails",
        playlistId: channel.uploadsPlaylistId,
        maxResults: PAGE_SIZE,
        ...(pageToken ? { pageToken } : {}),
      },
      apiKey,
      quota,
      refresh,
    });

    let sawOlder = false;
    for (const item of res.items ?? []) {
      const videoId = item.contentDetails?.videoId;
      const publishedAt = item.contentDetails?.videoPublishedAt;
      if (!videoId || !publishedAt) continue;

      if (publishedAt < cutoffISO) {
        sawOlder = true;
        continue;
      }
      ids.push(videoId);
      if (ids.length >= MAX_VIDEOS_PER_CHANNEL) return ids;
    }

    // Newest-first ordering: once we've seen anything older than the
    // cutoff, every later page is older still.
    if (sawOlder || !res.nextPageToken) break;
    pageToken = res.nextPageToken;
  }

  return ids;
}

async function main() {
  assertRepoRoot();
  loadEnv();
  const apiKey = requireEnv("YOUTUBE_API_KEY");
  const args = parseArgs();
  const quota = new Quota();

  if (!fs.existsSync(CHANNELS_FILE)) {
    fail(`${CHANNELS_FILE} not found. Run \`npm run ingest:channels\` first.`);
  }
  let channels = readJson<Channel[]>(CHANNELS_FILE) ?? [];
  if (channels.length === 0) fail(`${CHANNELS_FILE} is empty.`);
  if (args.limit) channels = channels.slice(0, args.limit);

  const cutoff = new Date();
  cutoff.setMonth(cutoff.getMonth() - MONTHS_BACK);
  const cutoffISO = cutoff.toISOString();

  step(
    `  Pass 1/2  uploads playlists for ${channels.length} channels ` +
      `(since ${cutoffISO.slice(0, 10)}, max ${MAX_VIDEOS_PER_CHANNEL}/channel)`,
  );

  const idsByChannel = new Map<string, string[]>();
  for (const [i, channel] of channels.entries()) {
    const position = `[${String(i + 1).padStart(3)}/${channels.length}]`;
    try {
      const ids = await collectVideoIds(
        channel,
        cutoffISO,
        apiKey,
        quota,
        args.refresh,
      );
      idsByChannel.set(channel.channelId, ids);
      info(`  ${position} ${channel.title} -> ${ids.length} videos`);
    } catch (err) {
      idsByChannel.set(channel.channelId, []);
      info(`  ${position} ${channel.title} -> ERROR ${(err as Error).message}`);
    }
  }

  const allIds = [...new Set([...idsByChannel.values()].flat())];

  // Videos the API has already told us it can't return (deleted, private,
  // region-blocked). Without this they'd be re-requested on every run.
  const knownMissing = new Set(
    args.refresh ? [] : (readJson<string[]>(MISSING_FILE) ?? []),
  );

  const needFetch = allIds.filter(
    (id) =>
      !knownMissing.has(id) &&
      (args.refresh || !fs.existsSync(path.join(RAW_VIDEOS, `${id}.json`))),
  );

  step(
    `  Pass 2/2  metadata for ${allIds.length} videos ` +
      `(${needFetch.length} to fetch, ${allIds.length - needFetch.length} cached)`,
  );

  const batches = chunk(needFetch, PAGE_SIZE);
  for (const [i, batch] of batches.entries()) {
    const res = await cachedApiCall<VideosListResponse>({
      // Batch composition can shift between runs, so the envelope is keyed
      // by index only as a debugging artifact. The per-video files written
      // below are what idempotency actually keys off.
      cacheFile: path.join(RAW_DIR, "videos-batches", `batch-${i}.json`),
      endpoint: "videos.list",
      params: { part: "snippet,statistics,contentDetails", id: batch.join(",") },
      apiKey,
      quota,
      refresh: true, // envelope is a log; per-video files are the real cache
    });

    const returned = new Set<string>();
    for (const item of res.items ?? []) {
      writeJson(path.join(RAW_VIDEOS, `${item.id}.json`), item);
      returned.add(item.id);
    }
    for (const id of batch) {
      if (!returned.has(id)) knownMissing.add(id);
    }
    info(
      `  [${String(i + 1).padStart(3)}/${batches.length}] ` +
        `${returned.size}/${batch.length} returned`,
    );
  }

  writeJson(MISSING_FILE, [...knownMissing]);

  // ---- assemble -----------------------------------------------------------
  const videos: Video[] = [];
  let shorts = 0;

  // Channel language is derived here rather than in 01 because the signal
  // lives on videos, not channels: snippet.defaultLanguage is almost always
  // empty on a channel, while defaultAudioLanguage is present on ~96% of
  // videos. Take the mode across a channel's uploads. Costs nothing - the
  // video metadata is already cached.
  const langTally = new Map<string, Map<string, number>>();

  for (const channel of channels) {
    for (const videoId of idsByChannel.get(channel.channelId) ?? []) {
      const item = readJson<VideoItem>(path.join(RAW_VIDEOS, `${videoId}.json`));
      if (!item) continue;

      const durationSec = parseISODuration(item.contentDetails?.duration);
      if (durationSec > 0 && durationSec < 60) shorts++;

      const lang = item.snippet?.defaultAudioLanguage ?? item.snippet?.defaultLanguage;
      if (lang) {
        // "en-US" and "en-GB" are the same filter bucket.
        const base = lang.split("-")[0].toLowerCase();
        if (!langTally.has(channel.channelId)) langTally.set(channel.channelId, new Map());
        const tally = langTally.get(channel.channelId)!;
        tally.set(base, (tally.get(base) ?? 0) + 1);
      }

      videos.push({
        videoId: item.id,
        channelId: channel.channelId,
        title: item.snippet?.title ?? "",
        description: item.snippet?.description ?? "",
        publishedAt: item.snippet?.publishedAt ?? "",
        viewCount: toInt(item.statistics?.viewCount),
        durationSec,
      });
    }
  }

  videos.sort((a, b) => b.publishedAt.localeCompare(a.publishedAt));
  writeJson(OUTPUT_FILE, videos);

  // ---- write derived language back onto the channel records ---------------
  const allChannels = readJson<Channel[]>(CHANNELS_FILE) ?? [];
  let languageResolved = 0;
  const languageDist = new Map<string, number>();

  for (const channel of allChannels) {
    const tally = langTally.get(channel.channelId);
    if (!tally || tally.size === 0) continue;
    const [top] = [...tally.entries()].sort((a, b) => b[1] - a[1]);
    channel.language = top[0];
    languageResolved++;
    languageDist.set(top[0], (languageDist.get(top[0]) ?? 0) + 1);
  }
  writeJson(CHANNELS_FILE, allChannels);

  // ---- report -------------------------------------------------------------
  const perChannel = channels
    .map((c) => (idsByChannel.get(c.channelId) ?? []).length)
    .sort((a, b) => a - b);
  const withVideos = perChannel.filter((n) => n > 0).length;
  const median = perChannel.length
    ? perChannel[Math.floor(perChannel.length / 2)]
    : 0;
  const withDescriptions = videos.filter(
    (v) => v.description.trim().length > 0,
  ).length;

  step("  Result");
  info(`    channels              ${channels.length}`);
  info(`    channels with videos  ${withVideos}`);
  info(`    videos                ${videos.length}`);
  info(`    median per channel    ${median}`);
  info(`    with a description    ${withDescriptions}`);
  info(`    under 60s (shorts)    ${shorts}`);
  info(`    unavailable videos    ${knownMissing.size}`);
  info(
    `    language resolved     ${languageResolved}/${allChannels.length} ` +
      `(${[...languageDist].sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k}=${v}`).join(" ")})`,
  );

  quota.report();
  info(`\n  Wrote ${OUTPUT_FILE}`);
}

main().catch((err) => fail((err as Error).stack ?? String(err)));
