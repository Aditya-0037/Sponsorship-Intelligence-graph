/**
 * 05 - Extract sponsors from transcripts with Gemini.
 *
 *   in:  /data/videos.json, /data/transcripts/{videoId}.json
 *   out: /data/extracted/{videoId}.json      per-video, resumable
 *        /data/extracted/transcripts.json    aggregated SponsorMention[]
 *
 * Model: gemini-2.5-flash-lite via @google/generative-ai, keyed by
 * GEMINI_API_KEY (an AI Studio key). The free tier is limited by requests
 * per day rather than tokens, so videos are batched 6-8 per call - which is
 * why this reads as one prompt containing several labelled documents rather
 * than one call per video.
 *
 * We never send a full transcript. Per video the input is:
 *   - the first 30% of the transcript (where the pre-roll read lives), plus
 *   - a +/-45s window around every sponsorship trigger phrase,
 *   - overlapping windows merged, whole thing capped at ~4000 tokens.
 *
 * The model is asked for JSON only, and is told to report a brand only if
 * its name literally appears in the supplied text. It is not trusted on
 * either count: `stripFences` handles it wrapping JSON in markdown anyway,
 * and the hallucination guard below re-checks every returned brand against
 * the input string before the mention is allowed through.
 *
 * Run: npm run extract:transcripts [-- --limit=20] [-- --refresh]
 */

import path from "node:path";
import fs from "node:fs";
import { GoogleGenerativeAI } from "@google/generative-ai";
import type { MentionType, SponsorMention, Video } from "../lib/types";
import {
  DATA_DIR,
  EXTRACTED_DIR,
  TRANSCRIPTS_DIR,
  assertRepoRoot,
  fail,
  info,
  loadEnv,
  parseArgs,
  readJson,
  requireEnv,
  sleep,
  step,
  writeJson,
} from "./_shared";

/**
 * The brief specifies gemini-2.5-flash-lite. That model id still appears in
 * models.list, but generateContent returns:
 *
 *   404 - "This model models/gemini-2.5-flash-lite is no longer available to
 *          new users. Please update your code to use a newer model."
 *
 * so a key issued today cannot call it. gemini-flash-lite-latest is the same
 * flash-lite tier - the cheap bulk-classification model the brief wanted -
 * and resolves for new keys. Override with GEMINI_MODEL to pin a specific
 * version (gemini-3.1-flash-lite works) or to go back to 2.5 on an older key.
 */
const DEFAULT_MODEL = "gemini-flash-lite-latest";
const VIDEOS_FILE = path.join(DATA_DIR, "videos.json");
const AGGREGATE_FILE = path.join(EXTRACTED_DIR, "transcripts.json");

const BATCH_SIZE = 7; // 6-8 videos per call
const CONCURRENCY = 2; // batches in flight; free tier is RPM-limited too
const PAUSE_BETWEEN_BATCHES_MS = 500;
const BACKOFF_MS = [1000, 2000, 4000, 8000, 16000];

const INTRO_FRACTION = 0.3;
const TRIGGER_WINDOW_SEC = 45;
const MAX_TOKENS_PER_VIDEO = 4000;
const CHARS_PER_TOKEN = 4;
const MAX_CHARS_PER_VIDEO = MAX_TOKENS_PER_VIDEO * CHARS_PER_TOKEN;

const MIN_CONFIDENCE = 0.6;

const TRIGGERS = [
  "sponsor", "sponsored", "sponsoring", "brought to you by", "thanks to",
  "thank you to", "check out", "link in the description", "link below",
  "use code", "promo code", "coupon code", "discount code", "partner",
  "partnered", "partnership", "free trial", "sign up at", "head to",
  "go to", "first 100", "% off",
];

export type TranscriptSegment = { text: string; start: number; duration: number };
type TranscriptFile = { videoId: string; segments: TranscriptSegment[] };

type ModelSponsor = {
  brand?: unknown;
  product?: unknown;
  mention_type?: unknown;
  start_ts?: unknown;
  confidence?: unknown;
};
type ModelResult = { video_id?: unknown; sponsors?: unknown };

type Drop = { videoId: string; brand: string; reason: string };

type CachedExtraction = {
  videoId: string;
  extractedAt: string;
  model: string;
  inputChars: number;
  mentions: SponsorMention[];
  dropped: Drop[];
};

// ---------------------------------------------------------------------------
// Segment selection
// ---------------------------------------------------------------------------

type Interval = { start: number; end: number };

function mergeIntervals(intervals: Interval[]): Interval[] {
  if (intervals.length === 0) return [];
  const sorted = [...intervals].sort((a, b) => a.start - b.start);
  const merged: Interval[] = [sorted[0]];
  for (const next of sorted.slice(1)) {
    const last = merged[merged.length - 1];
    if (next.start <= last.end) {
      last.end = Math.max(last.end, next.end);
    } else {
      merged.push({ ...next });
    }
  }
  return merged;
}

function inAnyInterval(t: number, intervals: Interval[]): boolean {
  return intervals.some((iv) => t >= iv.start && t <= iv.end);
}

function formatSegments(segments: TranscriptSegment[]): string {
  return segments
    .map((s) => `[${Math.round(s.start)}s] ${s.text.replace(/\s+/g, " ").trim()}`)
    .filter((line) => line.length > 6)
    .join("\n");
}

/**
 * Build the model input for one video: intro + trigger windows, merged,
 * chronological, and inside the char budget.
 *
 * When the budget bites, the intro is trimmed rather than the trigger
 * windows - a keyword hit is a much stronger signal than "this is near the
 * start of the video".
 */
export function selectInput(segments: TranscriptSegment[]): string {
  if (segments.length === 0) return "";

  const last = segments[segments.length - 1];
  const totalDuration = last.start + (last.duration || 0);
  const introEnd = totalDuration * INTRO_FRACTION;

  const triggerIntervals: Interval[] = [];
  for (const seg of segments) {
    const text = seg.text.toLowerCase();
    if (TRIGGERS.some((t) => text.includes(t))) {
      triggerIntervals.push({
        start: Math.max(0, seg.start - TRIGGER_WINDOW_SEC),
        end: seg.start + TRIGGER_WINDOW_SEC,
      });
    }
  }
  const triggers = mergeIntervals(triggerIntervals);

  const triggerSegs = segments.filter((s) => inAnyInterval(s.start, triggers));
  const introSegs = segments.filter(
    (s) => s.start <= introEnd && !inAnyInterval(s.start, triggers),
  );

  let text = formatSegments(
    [...triggerSegs, ...introSegs].sort((a, b) => a.start - b.start),
  );
  if (text.length <= MAX_CHARS_PER_VIDEO) return text;

  // Over budget: keep every trigger window, then as much intro as fits.
  const triggerText = formatSegments(triggerSegs);
  const remaining = MAX_CHARS_PER_VIDEO - triggerText.length;
  if (remaining <= 0) return triggerText.slice(0, MAX_CHARS_PER_VIDEO);

  const kept: TranscriptSegment[] = [];
  let used = 0;
  for (const seg of introSegs) {
    const cost = seg.text.length + 12;
    if (used + cost > remaining) break;
    kept.push(seg);
    used += cost;
  }
  return formatSegments([...triggerSegs, ...kept].sort((a, b) => a.start - b.start));
}

// ---------------------------------------------------------------------------
// Prompt
// ---------------------------------------------------------------------------

function buildPrompt(batch: Array<{ video: Video; text: string }>): string {
  const documents = batch
    .map(
      ({ video, text }) =>
        `<video id="${video.videoId}" title="${video.title.replace(/"/g, "'")}">\n${text}\n</video>`,
    )
    .join("\n\n");

  return `You identify paid sponsorships in YouTube video transcripts.

You will be given ${batch.length} transcript excerpts, each wrapped in a <video> tag with an id.

For each video, find every brand that is being advertised. A sponsorship is a brand the creator is promoting on behalf of that brand - a read, a discount code, a referral, a "this video is brought to you by".

Do NOT report:
- brands merely reviewed, compared, or mentioned in passing with no promotional framing
- the creator's own products, channel, merch, Patreon, Discord, newsletter or courses
- platforms the video is hosted or discussed on (YouTube, Instagram, TikTok, Twitter, Reddit)

For each sponsor return:
  brand         the brand name exactly as it appears in the text
  product       the specific product named, or null
  mention_type  "dedicated_read" for a scripted ad segment,
                "affiliate" when a code or referral link is the main ask,
                "passing" for a brief promotional nod
  start_ts      integer seconds from the [Ns] marker where the mention starts, or null
  confidence    0.0 to 1.0, how certain you are this is a paid placement

Rules:
- Only report a brand whose name literally appears in that video's text.
- If a video has no sponsorship, return an empty sponsors array for it.
- Return an entry for every video id given, in the same order.

Return ONLY a JSON array. No prose, no markdown, no code fences.

Format:
[{"video_id":"abc123","sponsors":[{"brand":"Squarespace","product":"website builder","mention_type":"dedicated_read","start_ts":45,"confidence":0.95}]}]

${documents}`;
}

// ---------------------------------------------------------------------------
// Response handling
// ---------------------------------------------------------------------------

/** Gemini wraps JSON in ```json fences even when told not to. */
export function stripFences(raw: string): string {
  let text = raw.trim();

  const fenced = /^```(?:json)?\s*\n?([\s\S]*?)\n?```\s*$/.exec(text);
  if (fenced) text = fenced[1].trim();

  // Any leading prose that survived: take the outermost array.
  if (!text.startsWith("[")) {
    const first = text.indexOf("[");
    const last = text.lastIndexOf("]");
    if (first !== -1 && last > first) text = text.slice(first, last + 1);
  }
  return text.trim();
}

/** Punctuation-insensitive containment: "Athletic Greens" in "athleticgreens". */
export function normalizeForMatch(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, "");
}

function slugify(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}

export function coerceMentionType(value: unknown): MentionType {
  return value === "dedicated_read" || value === "affiliate" || value === "passing"
    ? value
    : "passing";
}

export function isRateLimit(err: unknown): boolean {
  const message = String((err as Error)?.message ?? err);
  return (
    message.includes("429") ||
    message.includes("RESOURCE_EXHAUSTED") ||
    message.toLowerCase().includes("rate limit") ||
    message.toLowerCase().includes("quota")
  );
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main() {
  assertRepoRoot();
  const args = parseArgs();
  loadEnv();
  const apiKey = requireEnv("GEMINI_API_KEY");
  // Resolved after loadEnv so GEMINI_MODEL can come from .env.local / .env.
  const MODEL = process.env.GEMINI_MODEL || DEFAULT_MODEL;

  const videos = readJson<Video[]>(VIDEOS_FILE);
  if (!videos) fail(`${VIDEOS_FILE} not found. Run \`npm run ingest:videos\` first.`);

  const genAI = new GoogleGenerativeAI(apiKey);
  const model = genAI.getGenerativeModel({ model: MODEL });

  // Only videos that have a transcript AND yielded usable text.
  const pending: Array<{ video: Video; text: string }> = [];
  let noTranscript = 0;
  let cached = 0;
  let emptyInput = 0;

  for (const video of videos) {
    const transcriptPath = path.join(TRANSCRIPTS_DIR, `${video.videoId}.json`);
    if (!fs.existsSync(transcriptPath)) {
      noTranscript++;
      continue;
    }
    const cachePath = path.join(EXTRACTED_DIR, `${video.videoId}.json`);
    if (!args.refresh && fs.existsSync(cachePath)) {
      cached++;
      continue;
    }
    const transcript = readJson<TranscriptFile>(transcriptPath);
    if (!transcript?.segments?.length) {
      noTranscript++;
      continue;
    }
    const text = selectInput(transcript.segments);
    if (text.length < 80) {
      emptyInput++;
      continue;
    }
    pending.push({ video, text });
  }

  const limited = args.limit ? pending.slice(0, args.limit) : pending;

  const batches: Array<Array<{ video: Video; text: string }>> = [];
  for (let i = 0; i < limited.length; i += BATCH_SIZE) {
    batches.push(limited.slice(i, i + BATCH_SIZE));
  }

  step(`  Sponsor extraction - ${MODEL}`);
  info(`    videos in dataset       ${videos.length}`);
  info(`    no transcript           ${noTranscript}`);
  info(`    already extracted       ${cached}`);
  info(`    transcript too thin     ${emptyInput}`);
  info(`    to process              ${limited.length}`);
  info(`    batches (${BATCH_SIZE}/call)        ${batches.length}`);

  if (batches.length === 0) {
    info("\n  Nothing to do.");
    aggregate(videos);
    return;
  }

  let processed = 0;
  let rateLimited = 0;
  let failedBatches = 0;
  let promptChars = 0;
  let responseChars = 0;
  const allDrops: Drop[] = [];

  async function runBatch(batch: Array<{ video: Video; text: string }>, index: number) {
    const prompt = buildPrompt(batch);
    promptChars += prompt.length;

    let raw = "";
    let succeeded = false;

    for (let attempt = 0; attempt <= BACKOFF_MS.length; attempt++) {
      try {
        const result = await model.generateContent(prompt);
        raw = result.response.text();
        succeeded = true;
        break;
      } catch (err) {
        if (isRateLimit(err) && attempt < BACKOFF_MS.length) {
          rateLimited++;
          const wait = BACKOFF_MS[attempt];
          info(`  [${index + 1}/${batches.length}] rate limited, waiting ${wait}ms`);
          await sleep(wait);
          continue;
        }
        info(
          `  [${index + 1}/${batches.length}] FAILED ${(err as Error).message.slice(0, 120)}`,
        );
        failedBatches++;
        return;
      }
    }
    if (!succeeded) {
      failedBatches++;
      return;
    }

    responseChars += raw.length;

    let parsed: ModelResult[];
    try {
      parsed = JSON.parse(stripFences(raw)) as ModelResult[];
      if (!Array.isArray(parsed)) throw new Error("not an array");
    } catch (err) {
      info(
        `  [${index + 1}/${batches.length}] unparseable response: ${(err as Error).message}`,
      );
      failedBatches++;
      return;
    }

    const byVideoId = new Map<string, ModelResult>();
    for (const entry of parsed) {
      if (typeof entry?.video_id === "string") byVideoId.set(entry.video_id, entry);
    }

    let batchKept = 0;
    let batchDropped = 0;

    for (const { video, text } of batch) {
      const entry = byVideoId.get(video.videoId);
      const sponsors = Array.isArray(entry?.sponsors)
        ? (entry!.sponsors as ModelSponsor[])
        : [];

      const normalizedInput = normalizeForMatch(text);
      const mentions: SponsorMention[] = [];
      const dropped: Drop[] = [];

      for (const sponsor of sponsors) {
        const brand = typeof sponsor.brand === "string" ? sponsor.brand.trim() : "";
        if (!brand) {
          dropped.push({ videoId: video.videoId, brand: "(blank)", reason: "no brand" });
          continue;
        }

        // Hallucination guard. The model was told to only name brands present
        // in the text; this is where that instruction is actually enforced.
        const normalizedBrand = normalizeForMatch(brand);
        if (!normalizedBrand || !normalizedInput.includes(normalizedBrand)) {
          dropped.push({
            videoId: video.videoId,
            brand,
            reason: "not in transcript",
          });
          continue;
        }

        const rawConfidence = Number(sponsor.confidence);
        const confidence = Number.isFinite(rawConfidence)
          ? Math.min(1, Math.max(0, rawConfidence))
          : 0;
        if (confidence < MIN_CONFIDENCE) {
          dropped.push({
            videoId: video.videoId,
            brand,
            reason: `confidence ${confidence.toFixed(2)}`,
          });
          continue;
        }

        const startTs = Number(sponsor.start_ts);
        mentions.push({
          videoId: video.videoId,
          channelId: video.channelId,
          rawBrand: brand,
          brandId: slugify(brand),
          product:
            typeof sponsor.product === "string" && sponsor.product.trim()
              ? sponsor.product.trim()
              : null,
          source: "transcript",
          mentionType: coerceMentionType(sponsor.mention_type),
          startTs: Number.isFinite(startTs) && startTs >= 0 ? Math.round(startTs) : null,
          confidence,
        });
      }

      const payload: CachedExtraction = {
        videoId: video.videoId,
        extractedAt: new Date().toISOString(),
        model: MODEL,
        inputChars: text.length,
        mentions,
        dropped,
      };
      writeJson(path.join(EXTRACTED_DIR, `${video.videoId}.json`), payload);

      allDrops.push(...dropped);
      batchKept += mentions.length;
      batchDropped += dropped.length;
      processed++;
    }

    info(
      `  [${String(index + 1).padStart(3)}/${batches.length}] ` +
        `${batch.length} videos -> ${batchKept} kept, ${batchDropped} dropped`,
    );
  }

  // Simple worker pool over the batch list.
  let cursor = 0;
  const workers = Array.from({ length: Math.min(CONCURRENCY, batches.length) }, async () => {
    while (cursor < batches.length) {
      const index = cursor++;
      await runBatch(batches[index], index);
      await sleep(PAUSE_BETWEEN_BATCHES_MS);
    }
  });
  await Promise.all(workers);

  // ---- report ------------------------------------------------------------
  const dropReasons = new Map<string, number>();
  for (const d of allDrops) {
    const key = d.reason.startsWith("confidence") ? "confidence below 0.6" : d.reason;
    dropReasons.set(key, (dropReasons.get(key) ?? 0) + 1);
  }

  const totals = aggregate(videos);

  step("  Result");
  info(`    videos processed        ${processed}`);
  info(`    batches failed          ${failedBatches}`);
  info(`    rate-limit backoffs     ${rateLimited}`);
  info(`    mentions kept           ${totals.mentions}`);
  info(`    mentions dropped        ${allDrops.length}`);
  for (const [reason, count] of [...dropReasons].sort((a, b) => b[1] - a[1])) {
    info(`      ${reason.padEnd(22)}${count}`);
  }
  info(`    distinct raw brands     ${totals.brands}`);

  const promptTokens = Math.round(promptChars / CHARS_PER_TOKEN);
  const responseTokens = Math.round(responseChars / CHARS_PER_TOKEN);
  step("  Approximate token spend");
  info(`    prompt                  ~${promptTokens.toLocaleString("en-US")}`);
  info(`    response                ~${responseTokens.toLocaleString("en-US")}`);
  info(`    total                   ~${(promptTokens + responseTokens).toLocaleString("en-US")}`);
  info(`    API calls               ${batches.length - failedBatches}`);

  info(`\n  Wrote ${AGGREGATE_FILE}`);
}

/** Collapse every per-video cache file into one SponsorMention[]. */
function aggregate(videos: Video[]): { mentions: number; brands: number } {
  const all: SponsorMention[] = [];
  for (const video of videos) {
    const cached = readJson<CachedExtraction>(
      path.join(EXTRACTED_DIR, `${video.videoId}.json`),
    );
    if (cached?.mentions?.length) all.push(...cached.mentions);
  }
  writeJson(AGGREGATE_FILE, all);
  return { mentions: all.length, brands: new Set(all.map((m) => m.brandId)).size };
}

// Only run when invoked as a script. The pure helpers above are imported
// directly by test/extract.test.ts, which must not trigger a Gemini run.
if (/05-extract-transcripts/.test(process.argv[1] ?? "")) {
  main().catch((err) => fail((err as Error).stack ?? String(err)));
}
