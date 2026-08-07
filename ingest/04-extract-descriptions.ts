/**
 * 04 - Extract sponsors from video descriptions. No LLM, no network.
 *
 *   in:  /data/videos.json, /data/channels.resolved.json, /data/blocklist.json
 *   out: /data/extracted/descriptions.json   SponsorMention[]
 *
 * This layer is the insurance policy. If every transcript fetch fails, the
 * project still has a complete graph, because sponsors put a tracked link in
 * the description essentially every time.
 *
 * Pipeline per description:
 *   1. pull every http(s) / www URL out of the text
 *   2. classify it as affiliate or not, BEFORE stripping tracking params
 *      (the tracking params are the evidence)
 *   3. reduce to the registrable domain
 *   4. drop platforms, creator-monetization hosts, and unresolvable shorteners
 *   5. drop each creator's own domain, detected by frequency (see below)
 *
 * Two deliberate simplifications, both to keep moving parts down:
 *   - Shortened and affiliate-network links (bit.ly, geni.us, pxf.io) are
 *     counted and dropped rather than resolved. Following them means network
 *     calls, redirect caching, and rate limits, for a single-digit percentage
 *     of links.
 *   - Results are written as one file, not per-video. This step is pure string
 *     processing over data already on disk; recomputing all of it takes
 *     seconds, so a 4000-file cache would buy nothing.
 *
 * Run: npm run extract:descriptions
 */

import path from "node:path";
import fs from "node:fs";
import type { Channel, SponsorMention, Video } from "../lib/types";
import {
  DATA_DIR,
  EXTRACTED_DIR,
  assertRepoRoot,
  fail,
  info,
  readJson,
  step,
  writeJson,
} from "./_shared";

const VIDEOS_FILE = path.join(DATA_DIR, "videos.json");
const CHANNELS_FILE = path.join(DATA_DIR, "channels.resolved.json");
const BLOCKLIST_FILE = path.join(DATA_DIR, "blocklist.json");
const OUTPUT_FILE = path.join(EXTRACTED_DIR, "descriptions.json");

type Blocklist = { domains: string[]; shorteners: string[]; brands: string[] };

/** A domain used by exactly one creator, in at least this share of their
 *  videos, is that creator's own store/site - not a sponsor. */
const SELF_DOMAIN_SHARE = 0.4;
const SELF_DOMAIN_MIN_HITS = 3;

/**
 * A second, weaker signature for the same problem: a domain one creator links
 * over and over with never a single tracking parameter. Sponsors are paying
 * for attribution, so they essentially always tag their links; a creator
 * habitually citing the same news site or wiki never does. Requires more
 * repetitions than the share test above precisely because it is weaker.
 */
const REFERENCE_MIN_HITS = 5;

const CONFIDENCE_AFFILIATE = 0.8;
const CONFIDENCE_PLAIN = 0.6;

// Suffixes where the registrable domain is three labels, not two.
const MULTI_PART_TLDS = new Set([
  "co.uk", "org.uk", "ac.uk", "gov.uk", "me.uk",
  "co.jp", "or.jp", "ne.jp", "co.kr", "co.in", "net.in", "org.in",
  "com.au", "net.au", "org.au", "co.nz", "com.br", "com.mx", "com.ar",
  "co.za", "com.sg", "com.hk", "co.il", "com.tr", "com.cn", "com.tw",
  "com.ua", "com.pl", "com.es", "com.pt", "com.ph", "com.my", "co.id",
]);

// Stripped from the URL after affiliate classification has already run.
const TRACKING_PARAMS = [
  /^utm_/, /^ref$/, /^ref_/, /^referrer$/, /^via$/, /^aff/, /^tag$/,
  /^fbclid$/, /^gclid$/, /^msclkid$/, /^dclid$/, /^twclid$/, /^igshid$/,
  /^mc_cid$/, /^mc_eid$/, /^irclickid$/, /^irgwc$/, /^cjevent$/,
  /^subid/, /^sub_id/, /^sid$/, /^si$/, /^partner/, /^promo/, /^coupon/,
  /^source$/, /^campaign$/, /^medium$/, /^clickid$/, /^epik$/, /^yclid$/,
];

/** Query keys that, when present, mean money is changing hands. */
const AFFILIATE_PARAMS = [
  /^via$/, /^ref$/, /^ref_/, /^aff/, /^tag$/, /^partner/, /^irclickid$/,
  /^cjevent$/, /^clickid$/, /^subid/, /^sub_id/, /^promo/, /^coupon/,
  /^discount/, /^utm_medium$/,
];

const AFFILIATE_PATH = /(?:^|\/)(?:ref|refer|referral|r|aff|affiliate|partner|invite)(?:[=/]|$)/i;

const URL_RE = /\b(?:https?:\/\/|www\.)[^\s<>"'`)\]}]+/gi;

function stripTrailingPunctuation(raw: string): string {
  return raw.replace(/[.,;:!?'"”’)\]}>]+$/g, "");
}

function registrableDomain(hostname: string): string {
  const parts = hostname.toLowerCase().replace(/^www\./, "").split(".");
  if (parts.length <= 2) return parts.join(".");
  const lastTwo = parts.slice(-2).join(".");
  if (MULTI_PART_TLDS.has(lastTwo)) return parts.slice(-3).join(".");
  return lastTwo;
}

function toUrl(raw: string): URL | null {
  const cleaned = stripTrailingPunctuation(raw);
  const withProtocol = /^https?:\/\//i.test(cleaned) ? cleaned : `https://${cleaned}`;
  try {
    const url = new URL(withProtocol);
    if (!url.hostname.includes(".")) return null;
    return url;
  } catch {
    return null;
  }
}

/**
 * Identify affiliate links. Runs on the raw URL - the tracking params are
 * the evidence, so this has to happen before they are stripped.
 */
function isAffiliate(url: URL, creatorTokens: string[]): boolean {
  for (const key of url.searchParams.keys()) {
    const k = key.toLowerCase();
    if (AFFILIATE_PARAMS.some((re) => re.test(k))) return true;
  }
  if (AFFILIATE_PATH.test(url.pathname)) return true;

  // A campaign named after the creator is a creator-specific deal.
  const campaign = (url.searchParams.get("utm_campaign") ?? "").toLowerCase();
  const source = (url.searchParams.get("utm_source") ?? "").toLowerCase();
  if (creatorTokens.some((t) => campaign.includes(t) || source.includes(t))) {
    return true;
  }

  // /squarespace.com/mkbhd style vanity paths.
  const firstSegment = url.pathname.split("/").filter(Boolean)[0]?.toLowerCase();
  if (firstSegment && creatorTokens.some((t) => firstSegment === t)) return true;

  return false;
}

function stripTracking(url: URL): URL {
  const copy = new URL(url.toString());
  for (const key of [...copy.searchParams.keys()]) {
    const k = key.toLowerCase();
    if (TRACKING_PARAMS.some((re) => re.test(k))) copy.searchParams.delete(key);
  }
  return copy;
}

/** Distinctive lowercase tokens from a channel's name and handle. */
function creatorTokens(channel: Channel): string[] {
  const source = `${channel.title} ${channel.handle}`.toLowerCase();
  const tokens = source
    .replace(/[^a-z0-9]+/g, " ")
    .split(" ")
    .filter((t) => t.length >= 4);
  const squashed = source.replace(/[^a-z0-9]+/g, "");
  if (squashed.length >= 4) tokens.push(squashed);
  return [...new Set(tokens)];
}

function slugify(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function main() {
  assertRepoRoot();

  const videos = readJson<Video[]>(VIDEOS_FILE);
  if (!videos) fail(`${VIDEOS_FILE} not found. Run \`npm run ingest:videos\` first.`);
  const channels = readJson<Channel[]>(CHANNELS_FILE);
  if (!channels) fail(`${CHANNELS_FILE} not found. Run \`npm run ingest:channels\` first.`);
  const blocklist = readJson<Blocklist>(BLOCKLIST_FILE);
  if (!blocklist) fail(`${BLOCKLIST_FILE} not found.`);

  const blockedDomains = new Set(blocklist.domains.map((d) => d.toLowerCase()));
  const shorteners = new Set(blocklist.shorteners.map((d) => d.toLowerCase()));
  const tokensByChannel = new Map(
    channels.map((c) => [c.channelId, creatorTokens(c)] as const),
  );
  const channelById = new Map(channels.map((c) => [c.channelId, c] as const));

  const videosPerChannel = new Map<string, number>();
  for (const v of videos) {
    videosPerChannel.set(v.channelId, (videosPerChannel.get(v.channelId) ?? 0) + 1);
  }

  step(`  Scanning ${videos.length} descriptions`);

  // ---- pass 1: pull candidate mentions out of every description ----------
  type Candidate = SponsorMention & { domain: string };
  const candidates: Candidate[] = [];

  let urlsSeen = 0;
  let droppedUnparseable = 0;
  let droppedBlocked = 0;
  let droppedShortener = 0;
  let videosWithLinks = 0;

  for (const video of videos) {
    const tokens = tokensByChannel.get(video.channelId) ?? [];
    const matches = video.description.match(URL_RE) ?? [];
    if (matches.length > 0) videosWithLinks++;

    // One mention per (video, domain). A description linking Squarespace
    // three times is one sponsorship.
    const seenDomains = new Set<string>();

    for (const rawUrl of matches) {
      urlsSeen++;
      const url = toUrl(rawUrl);
      if (!url) {
        droppedUnparseable++;
        continue;
      }

      const domain = registrableDomain(url.hostname);
      if (shorteners.has(domain)) {
        droppedShortener++;
        continue;
      }
      if (blockedDomains.has(domain)) {
        droppedBlocked++;
        continue;
      }
      if (seenDomains.has(domain)) continue;
      seenDomains.add(domain);

      const affiliate = isAffiliate(url, tokens);
      stripTracking(url); // normalized form is not persisted, only the domain

      const sld = domain.split(".")[0];
      candidates.push({
        videoId: video.videoId,
        channelId: video.channelId,
        rawBrand: sld,
        brandId: slugify(sld),
        product: null,
        source: "description",
        mentionType: affiliate ? "affiliate" : "passing",
        startTs: null,
        confidence: affiliate ? CONFIDENCE_AFFILIATE : CONFIDENCE_PLAIN,
        domain,
      });
    }
  }

  // ---- pass 2: drop each creator's own domain ----------------------------
  // A domain that only ever appears for one creator, across a large share of
  // that creator's videos, is their store or personal site. lttstore.com is
  // the canonical example. No hand-maintained list can keep up with these,
  // but the frequency signature is unmistakable.
  const domainStats = new Map<
    string,
    { creators: Set<string>; byCreator: Map<string, number>; affiliate: number }
  >();
  for (const c of candidates) {
    let stat = domainStats.get(c.domain);
    if (!stat) {
      stat = { creators: new Set(), byCreator: new Map(), affiliate: 0 };
      domainStats.set(c.domain, stat);
    }
    stat.creators.add(c.channelId);
    stat.byCreator.set(c.channelId, (stat.byCreator.get(c.channelId) ?? 0) + 1);
    if (c.mentionType === "affiliate") stat.affiliate++;
  }

  const selfDomains = new Map<string, string>(); // domain -> why it was dropped
  for (const [domain, stat] of domainStats) {
    if (stat.creators.size !== 1) continue;
    const [channelId] = [...stat.creators];
    const hits = stat.byCreator.get(channelId) ?? 0;
    const total = videosPerChannel.get(channelId) ?? 0;
    if (total === 0) continue;
    const title = channelById.get(channelId)?.title ?? channelId;

    if (hits >= SELF_DOMAIN_MIN_HITS && hits / total >= SELF_DOMAIN_SHARE) {
      selfDomains.set(domain, `${title} (own site)`);
      continue;
    }
    if (hits >= REFERENCE_MIN_HITS && stat.affiliate === 0) {
      selfDomains.set(domain, `${title} (cited, never tagged)`);
    }
  }

  const mentions: SponsorMention[] = candidates
    .filter((c) => !selfDomains.has(c.domain))
    .map(({ domain: _domain, ...mention }) => mention);

  writeJson(OUTPUT_FILE, mentions);

  // ---- report ------------------------------------------------------------
  const byBrand = new Map<string, { count: number; creators: Set<string>; affiliate: number }>();
  for (const m of mentions) {
    let b = byBrand.get(m.brandId);
    if (!b) {
      b = { count: 0, creators: new Set(), affiliate: 0 };
      byBrand.set(m.brandId, b);
    }
    b.count++;
    b.creators.add(m.channelId);
    if (m.mentionType === "affiliate") b.affiliate++;
  }

  const affiliateCount = mentions.filter((m) => m.mentionType === "affiliate").length;

  step("  Result");
  info(`    videos scanned          ${videos.length}`);
  info(`    videos with links       ${videosWithLinks}`);
  info(`    URLs seen               ${urlsSeen}`);
  info(`    dropped: unparseable    ${droppedUnparseable}`);
  info(`    dropped: blocklist      ${droppedBlocked}`);
  info(`    dropped: shortener      ${droppedShortener}`);
  info(`    dropped: own domain     ${candidates.length - mentions.length}`);
  info(`    mentions kept           ${mentions.length}`);
  info(`      of which affiliate    ${affiliateCount}`);
  info(`      of which passing      ${mentions.length - affiliateCount}`);
  info(`    distinct brands         ${byBrand.size}`);

  if (selfDomains.size > 0) {
    step(`  Creator-owned domains dropped (${selfDomains.size})`);
    for (const [domain, title] of [...selfDomains].slice(0, 20)) {
      info(`    ${domain.padEnd(34)} ${title}`);
    }
  }

  const top = [...byBrand.entries()]
    .sort((a, b) => b[1].creators.size - a[1].creators.size || b[1].count - a[1].count)
    .slice(0, 20);

  step("  Top 20 brands by creator reach - sanity-check these");
  info(`    ${"brand".padEnd(26)}${"creators".padEnd(11)}${"mentions".padEnd(11)}affiliate`);
  for (const [brandId, b] of top) {
    info(
      `    ${brandId.padEnd(26)}${String(b.creators.size).padEnd(11)}` +
        `${String(b.count).padEnd(11)}${b.affiliate}`,
    );
  }

  info(`\n  Wrote ${OUTPUT_FILE}`);
}

// Only run when invoked as a script, so importing anything from this file
// cannot trigger a pipeline pass.
if (/04-extract-descriptions/.test(process.argv[1] ?? "")) {
  try {
    main();
  } catch (err) {
    fail((err as Error).stack ?? String(err));
  }
}
