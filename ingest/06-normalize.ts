/**
 * 06 - Collapse brand-name variants onto canonical ids.
 *
 *   in:  /data/extracted/descriptions.json, /data/extracted/transcripts.json
 *        /data/aliases.json, /data/blocklist.json
 *   out: /data/review.json                        (default: propose)
 *        /data/extracted/mentions.normalized.json (--apply)
 *        /data/brands.json                        (--apply)
 *
 * Duplicate brand nodes are the single most visible failure mode in the
 * finished graph - "Squarespace", "squarespace.com" and "Square Space"
 * sitting as three separate hubs reads as broken from across the room.
 *
 * Two modes, on purpose:
 *   npm run normalize             propose. Writes review.json and prints the
 *                                 top 60 groups. Changes nothing else.
 *   npm run normalize -- --apply  apply aliases.json and write the output.
 *
 * The fuzzy grouping in review.json is a SUGGESTION ENGINE for a human. It
 * never merges anything on its own - only aliases.json does that. That split
 * is the whole point: at this scale a hand-written map for the top brands
 * beats any auto-merge, and auto-merge failures are invisible until they are
 * on screen.
 *
 * Run: npm run normalize            (then hand-edit data/aliases.json)
 *      npm run normalize -- --apply
 */

import path from "node:path";
import type { SponsorMention } from "../lib/types";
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

const DESCRIPTIONS_FILE = path.join(EXTRACTED_DIR, "descriptions.json");
const TRANSCRIPTS_FILE = path.join(EXTRACTED_DIR, "transcripts.json");
const ALIASES_FILE = path.join(DATA_DIR, "aliases.json");
const BLOCKLIST_FILE = path.join(DATA_DIR, "blocklist.json");
const SPONSORS_FILE = path.join(DATA_DIR, "known-sponsors.json");
const REVIEW_FILE = path.join(DATA_DIR, "review.json");
const OUTPUT_FILE = path.join(EXTRACTED_DIR, "mentions.normalized.json");
const BRANDS_FILE = path.join(DATA_DIR, "brands.json");

type AliasFile = { aliases: Record<string, string>; labels: Record<string, string> };
type Blocklist = { brands: string[] };
type SponsorFile = { sponsors: string[] };

/**
 * Evidence gate.
 *
 * On the real corpus 697 of 728 brands had exactly one creator - almost all of
 * them one-off outbound links rather than sponsorships. A brand therefore has
 * to clear one of three bars:
 *
 *   - it appears in data/known-sponsors.json, or
 *   - it was mentioned at least twice, or
 *   - at least one of its mentions carried an affiliate / tracking parameter,
 *     which is money changing hands and is evidence on its own.
 *
 * A single untagged link, mentioned once, by one creator, is not a sponsorship.
 */
const MIN_MENTIONS_UNKNOWN_BRAND = 2;

const STRIPPABLE_TLDS =
  /\.(com|net|org|io|co|gg|tv|app|ai|shop|store|us|uk|de|fr|xyz|link|deals?)\b/g;

/**
 * The canonical text transform, applied everywhere a brand string is compared.
 * Lowercase, drop possessives, drop trailing TLDs, punctuation to spaces,
 * drop a leading "the".
 */
export function normalizeBrand(raw: string): string {
  let s = raw.toLowerCase().trim();
  s = s.replace(/['’]s\b/g, "");
  s = s.replace(STRIPPABLE_TLDS, "");
  s = s.replace(/[^a-z0-9]+/g, " ");
  s = s.replace(/^\s*the\s+/, "");
  return s.replace(/\s+/g, " ").trim();
}

function toSlug(normalized: string): string {
  return normalized.replace(/\s+/g, "-").replace(/^-+|-+$/g, "");
}

/** Title-case fallback for brands with no hand-written label. */
function fallbackLabel(normalized: string): string {
  return normalized
    .split(" ")
    .map((w) => (w.length <= 2 ? w.toUpperCase() : w[0].toUpperCase() + w.slice(1)))
    .join(" ");
}

function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (a.length === 0) return b.length;
  if (b.length === 0) return a.length;

  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const curr = [i];
    for (let j = 1; j <= b.length; j++) {
      curr[j] = Math.min(
        prev[j] + 1,
        curr[j - 1] + 1,
        prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
    prev = curr;
  }
  return prev[b.length];
}

/** Close enough to be worth a human glance - never close enough to auto-merge. */
function looksRelated(a: string, b: string): boolean {
  const sa = a.replace(/\s+/g, "");
  const sb = b.replace(/\s+/g, "");
  if (sa === sb) return true;

  const [short, long] = sa.length <= sb.length ? [sa, sb] : [sb, sa];
  if (short.length < 3) return false;

  // Containment, not just a shared prefix. Sponsor landing pages are
  // overwhelmingly named drinkag1.com / joinhoney.com / getroman.com, so the
  // brand is embedded in the middle or end of the domain rather than at the
  // front. Prefix-only matching silently misses every one of those, which is
  // precisely the duplicate-node failure this file exists to prevent.
  if (long.includes(short)) return true;

  if (short.length < 4) return false;
  const threshold = Math.min(sa.length, sb.length) >= 8 ? 2 : 1;
  return levenshtein(sa, sb) <= threshold;
}

type Variant = { raw: string; normalized: string; count: number; creators: Set<string> };

function main() {
  assertRepoRoot();
  const apply = process.argv.slice(2).includes("--apply");

  const descriptions = readJson<SponsorMention[]>(DESCRIPTIONS_FILE) ?? [];
  const transcripts = readJson<SponsorMention[]>(TRANSCRIPTS_FILE) ?? [];
  const aliasFile = readJson<AliasFile>(ALIASES_FILE);
  if (!aliasFile) fail(`${ALIASES_FILE} not found.`);
  const blocklist = readJson<Blocklist>(BLOCKLIST_FILE);
  if (!blocklist) fail(`${BLOCKLIST_FILE} not found.`);
  const sponsorFile = readJson<SponsorFile>(SPONSORS_FILE);
  if (!sponsorFile) fail(`${SPONSORS_FILE} not found.`);
  const knownSponsors = new Set(
    sponsorFile.sponsors.map((s) => toSlug(normalizeBrand(s))),
  );

  const mentions = [...descriptions, ...transcripts];
  if (mentions.length === 0) {
    fail(
      "No mentions found. Run `npm run extract:descriptions` " +
        "(and optionally `npm run extract:transcripts`) first.",
    );
  }

  const aliases = new Map(
    Object.entries(aliasFile.aliases).map(([k, v]) => [normalizeBrand(k), v]),
  );
  const labels = new Map(Object.entries(aliasFile.labels));
  const blockedBrands = new Set(blocklist.brands.map((b) => normalizeBrand(b)));

  // ---- group raw strings by normalized form ------------------------------
  const variants = new Map<string, Variant>();
  for (const m of mentions) {
    const normalized = normalizeBrand(m.rawBrand);
    if (!normalized) continue;
    const key = `${normalized}::${m.rawBrand.toLowerCase()}`;
    let v = variants.get(key);
    if (!v) {
      v = { raw: m.rawBrand, normalized, count: 0, creators: new Set() };
      variants.set(key, v);
    }
    v.count++;
    v.creators.add(m.channelId);
  }

  // ---- resolve every normalized form to a canonical slug -----------------
  function canonicalSlug(normalized: string): string {
    return aliases.get(normalized) ?? toSlug(normalized);
  }

  type Group = {
    canonical: string;
    label: string;
    count: number;
    creators: Set<string>;
    variants: Variant[];
    blocked: boolean;
    hasAlias: boolean;
  };

  const groups = new Map<string, Group>();
  for (const v of variants.values()) {
    const slug = canonicalSlug(v.normalized);
    let g = groups.get(slug);
    if (!g) {
      g = {
        canonical: slug,
        label: labels.get(slug) ?? fallbackLabel(v.normalized),
        count: 0,
        creators: new Set(),
        variants: [],
        blocked: blockedBrands.has(v.normalized) || blockedBrands.has(slug),
        hasAlias: aliases.has(v.normalized),
      };
      groups.set(slug, g);
    }
    g.count += v.count;
    g.variants.push(v);
    for (const c of v.creators) g.creators.add(c);
    if (aliases.has(v.normalized)) g.hasAlias = true;
    if (blockedBrands.has(v.normalized)) g.blocked = true;
  }

  const ranked = [...groups.values()].sort(
    (a, b) => b.creators.size - a.creators.size || b.count - a.count,
  );

  // ---- suggest merges a human should look at -----------------------------
  const live = ranked.filter((g) => !g.blocked);
  const suggestions: Array<{ a: string; b: string; aCount: number; bCount: number }> = [];
  for (let i = 0; i < live.length; i++) {
    for (let j = i + 1; j < live.length; j++) {
      if (looksRelated(live[i].canonical, live[j].canonical)) {
        suggestions.push({
          a: live[i].canonical,
          b: live[j].canonical,
          aCount: live[i].count,
          bCount: live[j].count,
        });
      }
    }
  }

  // ---- review.json -------------------------------------------------------
  const review = {
    generatedAt: new Date().toISOString(),
    note:
      "Hand-edit data/aliases.json, then re-run. Nothing here is applied " +
      "automatically. `suggestedMerges` are similarity hints for a human, " +
      "not decisions.",
    totals: {
      mentions: mentions.length,
      distinctRawStrings: variants.size,
      distinctBrandsAfterAliases: groups.size,
      blockedGroups: ranked.filter((g) => g.blocked).length,
    },
    suggestedMerges: suggestions.slice(0, 80),
    brands: ranked.map((g) => ({
      canonical: g.canonical,
      label: g.label,
      mentions: g.count,
      creators: g.creators.size,
      blocked: g.blocked,
      hasAlias: g.hasAlias,
      variants: g.variants
        .sort((a, b) => b.count - a.count)
        .map((v) => ({ raw: v.raw, normalized: v.normalized, count: v.count })),
    })),
  };
  writeJson(REVIEW_FILE, review);

  // ---- report ------------------------------------------------------------
  step("  Normalization");
  info(`    mentions in              ${mentions.length}`);
  info(`      from descriptions      ${descriptions.length}`);
  info(`      from transcripts       ${transcripts.length}`);
  info(`    distinct raw strings     ${variants.size}`);
  info(`    distinct brands          ${groups.size}`);
  info(`    blocked as non-brand     ${ranked.filter((g) => g.blocked).length}`);
  info(`    merge suggestions        ${suggestions.length}`);

  step("  Top 60 brands after normalization");
  info(
    `    ${"#".padEnd(5)}${"canonical".padEnd(24)}${"label".padEnd(26)}` +
      `${"creators".padEnd(10)}${"mentions".padEnd(10)}variants`,
  );
  for (const [i, g] of live.slice(0, 60).entries()) {
    info(
      `    ${String(i + 1).padEnd(5)}${g.canonical.slice(0, 23).padEnd(24)}` +
        `${g.label.slice(0, 25).padEnd(26)}${String(g.creators.size).padEnd(10)}` +
        `${String(g.count).padEnd(10)}${g.variants.length}`,
    );
  }

  if (suggestions.length > 0) {
    step("  Possible duplicates - add to aliases.json if these are the same brand");
    for (const s of suggestions.slice(0, 25)) {
      info(`    ${s.a} (${s.aCount})  <->  ${s.b} (${s.bCount})`);
    }
  }

  if (!apply) {
    step("  Proposed only - nothing written to the pipeline");
    info(`    Wrote ${REVIEW_FILE}`);
    info(`    Review it, edit data/aliases.json, then:`);
    info(`      npm run normalize -- --apply`);
    return;
  }

  // ---- apply -------------------------------------------------------------
  // Pass 1: resolve every mention to a canonical slug and tally the evidence
  // behind each one, so the gate can be applied per brand rather than per
  // mention.
  type Resolved = { mention: SponsorMention; slug: string };
  const resolved: Resolved[] = [];
  const evidence = new Map<string, { mentions: number; affiliate: number }>();
  let droppedBlocked = 0;
  let droppedEmpty = 0;

  for (const m of mentions) {
    const norm = normalizeBrand(m.rawBrand);
    if (!norm) {
      droppedEmpty++;
      continue;
    }
    const slug = canonicalSlug(norm);
    if (blockedBrands.has(norm) || blockedBrands.has(slug)) {
      droppedBlocked++;
      continue;
    }
    resolved.push({ mention: m, slug });

    let e = evidence.get(slug);
    if (!e) {
      e = { mentions: 0, affiliate: 0 };
      evidence.set(slug, e);
    }
    e.mentions++;
    if (m.mentionType === "affiliate") e.affiliate++;
  }

  // Pass 2: apply the evidence gate.
  const admitted = new Set<string>();
  const rejected: Array<{ slug: string; mentions: number }> = [];
  let admittedByGazetteer = 0;
  let admittedByRepetition = 0;
  let admittedByAffiliate = 0;

  for (const [slug, e] of evidence) {
    if (knownSponsors.has(slug)) {
      admitted.add(slug);
      admittedByGazetteer++;
    } else if (e.affiliate > 0) {
      admitted.add(slug);
      admittedByAffiliate++;
    } else if (e.mentions >= MIN_MENTIONS_UNKNOWN_BRAND) {
      admitted.add(slug);
      admittedByRepetition++;
    } else {
      rejected.push({ slug, mentions: e.mentions });
    }
  }

  const normalized: SponsorMention[] = resolved
    .filter((r) => admitted.has(r.slug))
    .map((r) => ({ ...r.mention, brandId: r.slug }));

  const droppedByGate = resolved.length - normalized.length;

  const finalBrands = new Map<string, string>();
  for (const m of normalized) {
    if (!finalBrands.has(m.brandId)) {
      finalBrands.set(
        m.brandId,
        labels.get(m.brandId) ?? fallbackLabel(normalizeBrand(m.rawBrand)),
      );
    }
  }

  writeJson(OUTPUT_FILE, normalized);
  writeJson(BRANDS_FILE, Object.fromEntries([...finalBrands].sort()));

  step("  Applied");
  info(`    mentions in              ${mentions.length}`);
  info(`    dropped as non-brand     ${droppedBlocked}`);
  info(`    dropped as empty         ${droppedEmpty}`);
  info(`    dropped by evidence gate ${droppedByGate}  (${rejected.length} brands)`);
  info(`    mentions kept            ${normalized.length}`);

  step("  Evidence gate");
  info(`    brands considered        ${evidence.size}`);
  info(`    admitted - in gazetteer  ${admittedByGazetteer}`);
  info(`    admitted - affiliate tag ${admittedByAffiliate}`);
  info(`    admitted - 2+ mentions   ${admittedByRepetition}`);
  info(`    rejected - single weak   ${rejected.length}`);

  step("  Result");
  info(`    final distinct brands    ${finalBrands.size}`);
  info(`    unlabelled brands        ${[...finalBrands.keys()].filter((k) => !labels.has(k)).length}`);
  const TARGET = [100, 250] as const;
  if (finalBrands.size < TARGET[0] || finalBrands.size > TARGET[1]) {
    info(
      `\n    NOTE: ${finalBrands.size} is outside the ${TARGET[0]}-${TARGET[1]} target. ` +
        `Inspect data/review.json before accepting this.`,
    );
  } else {
    info(`    within the ${TARGET[0]}-${TARGET[1]} target`);
  }
  info(`\n    Wrote ${OUTPUT_FILE}`);
  info(`    Wrote ${BRANDS_FILE}`);
}

// Only run when invoked as a script. normalizeBrand is imported by
// test/extract.test.ts, and importing a module must never have side effects.
if (/06-normalize/.test(process.argv[1] ?? "")) {
  try {
    main();
  } catch (err) {
    fail((err as Error).stack ?? String(err));
  }
}
