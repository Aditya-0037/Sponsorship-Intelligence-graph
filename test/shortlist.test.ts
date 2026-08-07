/**
 * CSV export tests.
 *
 * Creator names contain commas, quotes and the occasional emoji or newline.
 * A naive join produces a file that opens misaligned in Excel and nobody
 * notices until a column of subscriber counts has shifted one to the left.
 */

import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { csvCell, toCsv, type ShortlistEntry } from "../lib/shortlist";

const entry = (over: Partial<ShortlistEntry> = {}): ShortlistEntry => ({
  id: "UC123",
  type: "creator",
  label: "Test Creator",
  subscriberCount: 1_000_000,
  country: "US",
  genre: ["technology"],
  category: null,
  totalSponsorships: 12,
  addedAt: "2026-01-01T00:00:00.000Z",
  ...over,
});

describe("csvCell", () => {
  it("leaves plain values alone", () => {
    assert.equal(csvCell("Marques Brownlee"), "Marques Brownlee");
    assert.equal(csvCell(42), "42");
  });

  it("quotes and escapes a value containing a comma", () => {
    assert.equal(csvCell("Smith, John"), '"Smith, John"');
  });

  it("doubles embedded quotes", () => {
    assert.equal(csvCell('He said "hi"'), '"He said ""hi"""');
  });

  it("quotes a value containing a newline", () => {
    assert.equal(csvCell("line1\nline2"), '"line1\nline2"');
  });

  it("renders null and undefined as empty, not as the word", () => {
    assert.equal(csvCell(null), "");
    assert.equal(csvCell(undefined), "");
  });
});

describe("toCsv", () => {
  it("emits a header row", () => {
    const csv = toCsv([]);
    assert.ok(csv.includes("type,name,id,subscribers"));
  });

  it("starts with a UTF-8 BOM so Excel reads it correctly", () => {
    assert.equal(toCsv([]).charCodeAt(0), 0xfeff);
  });

  it("uses CRLF line endings", () => {
    const csv = toCsv([entry()]);
    assert.ok(csv.includes("\r\n"));
  });

  it("keeps column counts stable when a name contains a comma", () => {
    const csv = toCsv([entry({ label: "Doe, Jane" })]);
    const rows = csv.replace(/^﻿/, "").trim().split("\r\n");
    // Count commas OUTSIDE quotes - that is the real column separator count.
    const countSeparators = (line: string) => {
      let inQuotes = false;
      let n = 0;
      for (let i = 0; i < line.length; i++) {
        if (line[i] === '"') inQuotes = !inQuotes;
        else if (line[i] === "," && !inQuotes) n++;
      }
      return n;
    };
    assert.equal(countSeparators(rows[1]), countSeparators(rows[0]));
  });

  it("includes a usable YouTube URL for creators", () => {
    assert.ok(toCsv([entry()]).includes("https://www.youtube.com/channel/UC123"));
  });

  it("leaves the URL blank for brands", () => {
    const csv = toCsv([entry({ type: "brand", id: "nordvpn", label: "NordVPN" })]);
    assert.ok(!csv.includes("youtube.com/channel/nordvpn"));
  });

  it("survives an entry with everything missing", () => {
    const sparse = {
      id: "x",
      type: "brand" as const,
      label: "",
      totalSponsorships: 0,
      addedAt: "",
    };
    assert.doesNotThrow(() => toCsv([sparse]));
  });

  it("writes one row per entry", () => {
    const csv = toCsv([entry({ id: "a" }), entry({ id: "b" }), entry({ id: "c" })]);
    const rows = csv.replace(/^﻿/, "").trim().split("\r\n");
    assert.equal(rows.length, 4); // header + 3
  });
});
