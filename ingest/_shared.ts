/**
 * Shared plumbing for the ingest scripts. Not a numbered step - hence the
 * underscore. Nothing in here is imported by the web app.
 *
 * Three rules this module exists to enforce:
 *   1. Every network response is written to disk BEFORE it is parsed.
 *   2. A cached response is never re-fetched (unless --refresh).
 *   3. Every call that costs quota is counted and reported.
 */

import fs from "node:fs";
import path from "node:path";
import dotenv from "dotenv";

// ---------------------------------------------------------------------------
// Paths
// ---------------------------------------------------------------------------

export const ROOT = process.cwd();
export const DATA_DIR = path.join(ROOT, "data");
export const RAW_DIR = path.join(DATA_DIR, "raw");
export const TRANSCRIPTS_DIR = path.join(DATA_DIR, "transcripts");
export const EXTRACTED_DIR = path.join(DATA_DIR, "extracted");

/** Guard against being run from the wrong cwd - all paths here are relative to it. */
export function assertRepoRoot(): void {
  if (!fs.existsSync(path.join(ROOT, "package.json"))) {
    fail(
      `Run ingest scripts from the repo root (cwd is ${ROOT}).\n` +
        `Use the npm scripts, e.g. \`npm run ingest:channels\`.`,
    );
  }
}

// ---------------------------------------------------------------------------
// Env
// ---------------------------------------------------------------------------

/**
 * Load secrets. `.env.local` wins where both define the same key, matching
 * Next.js precedence; `.env` is accepted because that is where people
 * actually put them. Neither is ever committed - see .gitignore.
 */
export function loadEnv(): void {
  for (const file of [".env.local", ".env"]) {
    const full = path.join(ROOT, file);
    if (fs.existsSync(full)) dotenv.config({ path: full });
  }
}

export function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    fail(
      `${name} is not set.\n` +
        `Copy .env.example to .env.local and fill it in. ` +
        `Ingest scripts need it; the deployed app never does.`,
    );
  }
  return value;
}

// ---------------------------------------------------------------------------
// Console
// ---------------------------------------------------------------------------

export function fail(message: string): never {
  console.error(`\n  ERROR  ${message}\n`);
  process.exit(1);
}

export function info(message: string): void {
  console.log(message);
}

export function step(message: string): void {
  console.log(`\n${message}`);
}

export const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

// ---------------------------------------------------------------------------
// Disk
// ---------------------------------------------------------------------------

export function ensureDir(dir: string): void {
  fs.mkdirSync(dir, { recursive: true });
}

export function readJson<T>(file: string): T | null {
  if (!fs.existsSync(file)) return null;
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as T;
  } catch (err) {
    console.warn(`  warn   corrupt cache file, ignoring: ${file}`);
    return null;
  }
}

export function writeJson(file: string, data: unknown): void {
  ensureDir(path.dirname(file));
  fs.writeFileSync(file, JSON.stringify(data, null, 2), "utf8");
}

/** Filesystem-safe cache key. Handles keep their identity, minus the @. */
export function cacheKey(raw: string): string {
  return raw.replace(/^@/, "").replace(/[^a-zA-Z0-9._-]/g, "_");
}

// ---------------------------------------------------------------------------
// CLI args
// ---------------------------------------------------------------------------

export type Args = { refresh: boolean; limit: number | null };

export function parseArgs(argv: string[] = process.argv.slice(2)): Args {
  const refresh = argv.includes("--refresh");
  const limitFlag = argv.find((a) => a.startsWith("--limit="));
  const limit = limitFlag ? Number(limitFlag.split("=")[1]) : null;
  if (limit !== null && (!Number.isFinite(limit) || limit <= 0)) {
    fail(`--limit must be a positive number, got "${limitFlag}"`);
  }
  return { refresh, limit };
}

// ---------------------------------------------------------------------------
// Quota accounting
// ---------------------------------------------------------------------------

type QuotaLine = { calls: number; units: number; cacheHits: number };

/**
 * YouTube Data API quota is 10,000 units/day and search.list costs 100 of
 * them. We never call search.list. Everything we do call costs 1.
 */
export class Quota {
  private lines = new Map<string, QuotaLine>();

  private line(endpoint: string): QuotaLine {
    let l = this.lines.get(endpoint);
    if (!l) {
      l = { calls: 0, units: 0, cacheHits: 0 };
      this.lines.set(endpoint, l);
    }
    return l;
  }

  spend(endpoint: string, units: number): void {
    const l = this.line(endpoint);
    l.calls += 1;
    l.units += units;
  }

  hit(endpoint: string): void {
    this.line(endpoint).cacheHits += 1;
  }

  get totalUnits(): number {
    let total = 0;
    for (const l of this.lines.values()) total += l.units;
    return total;
  }

  get totalCacheHits(): number {
    let total = 0;
    for (const l of this.lines.values()) total += l.cacheHits;
    return total;
  }

  report(): void {
    step("  Quota");
    const pad = (s: string, n: number) => s.padEnd(n);
    info(
      `    ${pad("endpoint", 22)}${pad("calls", 8)}${pad("units", 8)}cache hits`,
    );
    for (const [endpoint, l] of this.lines) {
      info(
        `    ${pad(endpoint, 22)}${pad(String(l.calls), 8)}${pad(String(l.units), 8)}${l.cacheHits}`,
      );
    }
    info(`    ${"-".repeat(46)}`);
    info(
      `    ${pad("TOTAL", 30)}${pad(String(this.totalUnits), 8)}${this.totalCacheHits}`,
    );
    info(`\n    Daily quota is 10,000 units. Budget for this phase is 600.`);
  }
}

// ---------------------------------------------------------------------------
// YouTube API
// ---------------------------------------------------------------------------

const API_BASE = "https://www.googleapis.com/youtube/v3";

/**
 * Google documents these as "channels.list" / "playlistItems.list", and the
 * quota ledger uses those names because that is what the quota dashboard
 * shows. The REST path, however, is just /channels. Map one to the other in
 * exactly one place.
 */
function endpointPath(endpoint: string): string {
  return endpoint.replace(/\.list$/, "");
}

export function apiUrl(
  endpoint: string,
  params: Record<string, string | number>,
  apiKey: string,
): string {
  const url = new URL(`${API_BASE}/${endpointPath(endpoint)}`);
  for (const [k, v] of Object.entries(params)) {
    url.searchParams.set(k, String(v));
  }
  url.searchParams.set("key", apiKey);
  return url.toString();
}

/** Redact the key so it never lands in a log or an error message. */
function redact(url: string): string {
  return url.replace(/([?&]key=)[^&]+/, "$1REDACTED");
}

type ApiError = { error?: { message?: string; errors?: { reason?: string }[] } };

/**
 * Fetch with backoff on transient failures. Quota exhaustion is fatal and
 * is NOT retried - retrying it just burns the rest of the day's budget.
 */
export async function fetchJson<T>(url: string, attempts = 4): Promise<T> {
  let lastErr = "";

  for (let attempt = 1; attempt <= attempts; attempt++) {
    let res: Response;
    try {
      res = await fetch(url);
    } catch (err) {
      lastErr = `network error: ${(err as Error).message}`;
      await sleep(1000 * 2 ** (attempt - 1));
      continue;
    }

    const body = await res.text();

    if (res.ok) {
      try {
        return JSON.parse(body) as T;
      } catch {
        fail(`API returned non-JSON for ${redact(url)}:\n${body.slice(0, 400)}`);
      }
    }

    let reason = "";
    let message = body.slice(0, 300);
    try {
      const parsed = JSON.parse(body) as ApiError;
      reason = parsed.error?.errors?.[0]?.reason ?? "";
      message = parsed.error?.message ?? message;
    } catch {
      /* keep the raw body */
    }

    if (reason === "quotaExceeded" || reason === "dailyLimitExceeded") {
      fail(
        `YouTube quota exhausted (${reason}). Everything fetched so far is ` +
          `cached, so re-run tomorrow and it will resume where it stopped.`,
      );
    }
    if (res.status === 400 || res.status === 404) {
      // Caller's problem (bad handle, deleted playlist) - surface, don't retry.
      // The path is included because a 404 with an empty body usually means
      // the URL itself is wrong, not that the resource is missing.
      throw new Error(
        `${res.status} ${reason || "badRequest"}: ${message || "(empty body)"} ` +
          `[${new URL(redact(url)).pathname}]`,
      );
    }
    if (res.status === 403 && reason && reason !== "rateLimitExceeded") {
      throw new Error(`403 ${reason}: ${message}`);
    }

    lastErr = `${res.status} ${reason}: ${message}`;
    await sleep(1000 * 2 ** (attempt - 1));
  }

  throw new Error(`gave up after ${attempts} attempts - ${lastErr}`);
}

/**
 * The workhorse. Returns the cached response if one exists; otherwise
 * fetches, writes the raw response to disk, THEN returns it.
 */
export async function cachedApiCall<T>(opts: {
  cacheFile: string;
  endpoint: string;
  params: Record<string, string | number>;
  apiKey: string;
  quota: Quota;
  units?: number;
  refresh?: boolean;
}): Promise<T> {
  const units = opts.units ?? 1;

  if (!opts.refresh) {
    const cached = readJson<T>(opts.cacheFile);
    if (cached !== null) {
      opts.quota.hit(opts.endpoint);
      return cached;
    }
  }

  const url = apiUrl(opts.endpoint, opts.params, opts.apiKey);
  const data = await fetchJson<T>(url);

  // Disk first, parsing second. If the process dies after this line the
  // work is already banked.
  writeJson(opts.cacheFile, data);
  opts.quota.spend(opts.endpoint, units);

  return data;
}

// ---------------------------------------------------------------------------
// Parsing helpers
// ---------------------------------------------------------------------------

/** ISO 8601 duration (PT1H2M3S, P1DT4M) -> seconds. Returns 0 if unparseable. */
export function parseISODuration(iso: string | undefined): number {
  if (!iso) return 0;
  const m = /^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(iso);
  if (!m) return 0;
  const [, d, h, min, s] = m;
  return (
    Number(d ?? 0) * 86400 +
    Number(h ?? 0) * 3600 +
    Number(min ?? 0) * 60 +
    Number(s ?? 0)
  );
}

export function toInt(value: string | number | undefined | null): number {
  if (value === undefined || value === null) return 0;
  const n = typeof value === "number" ? value : parseInt(value, 10);
  return Number.isFinite(n) ? n : 0;
}
