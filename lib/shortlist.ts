/**
 * Shortlist persistence and CSV export.
 *
 * localStorage only - there are no accounts and no backend, and a pitch list
 * is exactly the kind of thing a user builds over an afternoon and would be
 * annoyed to lose on refresh.
 */

import type { GraphNode } from "./types";

export const SHORTLIST_KEY = "sig.shortlist.v1";

export type ShortlistEntry = {
  id: string;
  type: "creator" | "brand";
  label: string;
  subscriberCount?: number;
  country?: string | null;
  genre?: string[];
  category?: string | null;
  totalSponsorships: number;
  addedAt: string;
};

export function toEntry(node: GraphNode): ShortlistEntry {
  return {
    id: node.id,
    type: node.type,
    label: node.label,
    subscriberCount: node.subscriberCount,
    country: node.country ?? null,
    genre: node.genre ?? [],
    category: node.category ?? null,
    totalSponsorships: node.totalSponsorships,
    addedAt: new Date().toISOString(),
  };
}

export function loadShortlist(): ShortlistEntry[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(SHORTLIST_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as ShortlistEntry[]) : [];
  } catch {
    // Corrupt or unavailable storage must never take the app down with it.
    return [];
  }
}

export function saveShortlist(entries: ShortlistEntry[]): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(SHORTLIST_KEY, JSON.stringify(entries));
  } catch {
    /* quota or private mode - the in-memory list still works */
  }
}

/**
 * RFC 4180 quoting. Creator names contain commas, quotes and the occasional
 * newline; a naive join produces a file that silently corrupts in Excel.
 */
export function csvCell(value: unknown): string {
  const s = value === null || value === undefined ? "" : String(value);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(entries: ShortlistEntry[]): string {
  const headers = [
    "type",
    "name",
    "id",
    "subscribers",
    "country",
    "genre",
    "category",
    "sponsorships",
    "youtube_url",
    "added_at",
  ];
  const rows = entries.map((e) =>
    [
      e.type,
      e.label,
      e.id,
      e.subscriberCount ?? "",
      e.country ?? "",
      (e.genre ?? []).join(" "),
      e.category ?? "",
      e.totalSponsorships,
      e.type === "creator" ? `https://www.youtube.com/channel/${e.id}` : "",
      e.addedAt,
    ]
      .map(csvCell)
      .join(","),
  );
  // CRLF and a UTF-8 BOM so Excel opens it correctly on Windows.
  return `﻿${[headers.join(","), ...rows].join("\r\n")}\r\n`;
}

export function downloadCsv(entries: ShortlistEntry[], filename = "shortlist.csv"): void {
  const blob = new Blob([toCsv(entries)], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
