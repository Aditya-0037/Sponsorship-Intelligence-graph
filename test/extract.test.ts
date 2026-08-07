/**
 * Tests for the extraction logic that cannot be reached without API keys.
 *
 * Step 05 needs GEMINI_API_KEY to run end to end, so the parts that decide
 * what gets SENT and what gets BELIEVED are tested here directly. Those are
 * the parts that matter: segment selection controls cost, and the
 * hallucination guard is the only thing standing between a model's
 * confident invention and a brand node in the finished graph.
 *
 * Run: npm test
 */

import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import {
  coerceMentionType,
  isRateLimit,
  normalizeForMatch,
  selectInput,
  stripFences,
  type TranscriptSegment,
} from "../ingest/05-extract-transcripts";
import { normalizeBrand } from "../ingest/06-normalize";

function segments(
  specs: Array<[start: number, text: string]>,
): TranscriptSegment[] {
  return specs.map(([start, text]) => ({ start, text, duration: 3 }));
}

/** A long, sponsor-free transcript so the 30% intro rule is observable. */
function filler(count: number, startAt = 0, step = 5): TranscriptSegment[] {
  return Array.from({ length: count }, (_, i) => ({
    start: startAt + i * step,
    text: `ordinary filler sentence number ${i} with nothing of interest in it`,
    duration: step,
  }));
}

describe("stripFences", () => {
  it("passes bare JSON through", () => {
    assert.equal(stripFences('[{"video_id":"a"}]'), '[{"video_id":"a"}]');
  });

  it("unwraps ```json fences", () => {
    const raw = '```json\n[{"video_id":"a"}]\n```';
    assert.equal(stripFences(raw), '[{"video_id":"a"}]');
  });

  it("unwraps bare ``` fences", () => {
    assert.equal(stripFences('```\n[{"a":1}]\n```'), '[{"a":1}]');
  });

  it("strips leading prose the model was told not to write", () => {
    const raw = 'Here is the JSON you requested:\n[{"video_id":"a"}]';
    assert.equal(stripFences(raw), '[{"video_id":"a"}]');
  });

  it("strips prose on both sides", () => {
    const raw = 'Sure!\n```json\n[{"x":1}]\n```\nLet me know if you need more.';
    assert.deepEqual(JSON.parse(stripFences(raw)), [{ x: 1 }]);
  });

  it("survives whitespace padding", () => {
    assert.deepEqual(JSON.parse(stripFences('  \n [{"x":2}] \n ')), [{ x: 2 }]);
  });

  it("produces parseable output for every wrapper style", () => {
    const payload = '[{"video_id":"v1","sponsors":[]}]';
    for (const raw of [
      payload,
      "```json\n" + payload + "\n```",
      "```\n" + payload + "\n```",
      "Here you go:\n" + payload,
      "```json\n" + payload + "```",
    ]) {
      assert.doesNotThrow(() => JSON.parse(stripFences(raw)), `failed on: ${raw}`);
    }
  });
});

describe("normalizeForMatch (hallucination guard)", () => {
  it("ignores case and punctuation", () => {
    assert.equal(normalizeForMatch("Athletic Greens"), "athleticgreens");
    assert.equal(normalizeForMatch("athletic-greens!"), "athleticgreens");
    assert.equal(normalizeForMatch("A.G.1"), "ag1");
  });

  it("accepts a brand that really is in the text", () => {
    const input = normalizeForMatch("today's video is brought to you by Squarespace");
    assert.ok(input.includes(normalizeForMatch("Squarespace")));
  });

  it("accepts across a punctuation mismatch", () => {
    const input = normalizeForMatch("go to athletic greens dot com slash channel");
    assert.ok(input.includes(normalizeForMatch("Athletic Greens")));
  });

  it("rejects a brand that is NOT in the text", () => {
    const input = normalizeForMatch("this video is sponsored by Squarespace");
    assert.ok(!input.includes(normalizeForMatch("NordVPN")));
  });

  it("rejects a plausible-but-absent competitor", () => {
    // The exact failure mode this guard exists for: models pattern-match
    // "VPN sponsorship" and emit the most famous VPN brand.
    const input = normalizeForMatch("use code LINUS at Surfshark to get started");
    assert.ok(!input.includes(normalizeForMatch("NordVPN")));
    assert.ok(input.includes(normalizeForMatch("Surfshark")));
  });

  it("rejects the empty brand", () => {
    assert.equal(normalizeForMatch("!!!"), "");
  });
});

describe("coerceMentionType", () => {
  it("passes the three valid values through", () => {
    assert.equal(coerceMentionType("dedicated_read"), "dedicated_read");
    assert.equal(coerceMentionType("affiliate"), "affiliate");
    assert.equal(coerceMentionType("passing"), "passing");
  });

  it("falls back to passing for anything invented", () => {
    for (const bad of ["sponsored", "AD", null, undefined, 7, {}, []]) {
      assert.equal(coerceMentionType(bad), "passing");
    }
  });
});

describe("isRateLimit", () => {
  it("recognises the shapes Gemini actually returns", () => {
    assert.ok(isRateLimit(new Error("[429] Too Many Requests")));
    assert.ok(isRateLimit(new Error("RESOURCE_EXHAUSTED")));
    assert.ok(isRateLimit(new Error("Quota exceeded for quota metric")));
    assert.ok(isRateLimit(new Error("rate limit reached")));
  });

  it("does not swallow genuine errors as rate limits", () => {
    assert.ok(!isRateLimit(new Error("[400] API key not valid")));
    assert.ok(!isRateLimit(new Error("ECONNRESET")));
    assert.ok(!isRateLimit(new Error("[500] Internal error")));
  });
});

describe("selectInput (segment selection)", () => {
  it("returns nothing for an empty transcript", () => {
    assert.equal(selectInput([]), "");
  });

  it("keeps a trigger window from deep in a long video", () => {
    const long = [
      ...filler(120, 0, 10), // 0..1200s of nothing
      ...segments([[1300, "this video is sponsored by Squarespace"]]),
      ...filler(60, 1310, 10),
    ];
    const out = selectInput(long);
    assert.ok(
      out.toLowerCase().includes("squarespace"),
      "a sponsor read at 1300s must survive selection",
    );
  });

  it("includes context either side of the trigger, not just the hit", () => {
    const t = [
      ...filler(60, 0, 10),
      ...segments([
        [1000, "before the ad marker here"],
        [1020, "use code TEST at checkout"],
        [1040, "after the ad marker here"],
      ]),
      ...filler(60, 1100, 10),
    ];
    const out = selectInput(t);
    assert.ok(out.includes("before the ad marker"), "missing -45s context");
    assert.ok(out.includes("after the ad marker"), "missing +45s context");
  });

  it("keeps the opening of the video even with no trigger", () => {
    const t = filler(100, 0, 10);
    const out = selectInput(t);
    assert.ok(out.includes("number 0"), "the intro must always be included");
  });

  it("drops the tail of a trigger-free video", () => {
    const t = filler(100, 0, 10); // 1000s total, intro cutoff at 300s
    const out = selectInput(t);
    assert.ok(!out.includes("number 99"), "the final segment is past 30%");
  });

  it("emits timestamps the model can quote back as start_ts", () => {
    const t = [...filler(40, 0, 10), ...segments([[500, "brought to you by Brilliant"]])];
    const out = selectInput(t);
    assert.match(out, /\[\d+s\]/);
    assert.ok(out.includes("[500s]"));
  });

  it("stays inside the ~4000 token budget on a huge transcript", () => {
    // Three hours, sponsor language throughout - worst case for windowing.
    const huge = Array.from({ length: 2000 }, (_, i) => ({
      start: i * 5,
      text: `check out this thing and use code TEST number ${i} for a discount`,
      duration: 5,
    }));
    const out = selectInput(huge);
    assert.ok(
      out.length <= 4000 * 4,
      `input was ${out.length} chars, over the 16000 budget`,
    );
  });

  it("prefers trigger windows over intro when the budget bites", () => {
    const t = [
      ...filler(1200, 0, 5), // enormous filler intro
      ...segments([[7000, "sponsored by Squarespace today"]]),
    ];
    const out = selectInput(t);
    assert.ok(
      out.toLowerCase().includes("squarespace"),
      "the sponsor read must not be evicted by intro filler",
    );
    assert.ok(out.length <= 4000 * 4);
  });

  it("does not duplicate segments when trigger windows overlap", () => {
    const t = [
      ...filler(20, 0, 10),
      ...segments([
        [300, "our sponsor today"],
        [310, "thanks to them"],
        [320, "use code OVERLAP"],
      ]),
      ...filler(20, 400, 10),
    ];
    const out = selectInput(t);
    const occurrences = out.split("use code OVERLAP").length - 1;
    assert.equal(occurrences, 1, "overlapping windows must be merged");
  });

  it("keeps segments in chronological order", () => {
    const t = [
      ...filler(30, 0, 10),
      ...segments([[600, "sponsored by Brilliant"]]),
    ];
    const out = selectInput(t);
    const stamps = [...out.matchAll(/\[(\d+)s\]/g)].map((m) => Number(m[1]));
    assert.deepEqual(stamps, [...stamps].sort((a, b) => a - b));
  });
});

describe("normalizeBrand (step 06)", () => {
  it("lowercases and strips punctuation", () => {
    assert.equal(normalizeBrand("NordVPN!"), "nordvpn");
    assert.equal(normalizeBrand("Morning  Brew"), "morning brew");
  });

  it("strips possessives", () => {
    assert.equal(normalizeBrand("Squarespace's"), "squarespace");
    assert.equal(normalizeBrand("Squarespace’s"), "squarespace");
  });

  it("strips trailing TLDs", () => {
    assert.equal(normalizeBrand("squarespace.com"), "squarespace");
    assert.equal(normalizeBrand("brilliant.org"), "brilliant");
    assert.equal(normalizeBrand("surfshark.deals"), "surfshark");
  });

  it("drops a leading 'the'", () => {
    assert.equal(normalizeBrand("The Ridge Wallet"), "ridge wallet");
  });

  it("collapses the variants that would otherwise become separate nodes", () => {
    const variants = ["Squarespace", "squarespace.com", "SQUARESPACE", "Squarespace's"];
    const normalized = new Set(variants.map(normalizeBrand));
    assert.equal(normalized.size, 1, `got ${[...normalized].join(", ")}`);
  });

  it("returns empty for a string with no letters", () => {
    assert.equal(normalizeBrand("!!! ???"), "");
  });
});
