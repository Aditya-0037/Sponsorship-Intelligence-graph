/** Presentation helpers shared by the panels. */

export function formatCompact(value: number | undefined): string {
  if (value === undefined || !Number.isFinite(value)) return "—";
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(value >= 10_000_000 ? 0 : 1)}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(value >= 10_000 ? 0 : 1)}K`;
  return String(value);
}

/**
 * Plain-language recency. The demo copy says "3 weeks ago", never
 * "2025-11-14T00:00:00Z".
 */
export function timeAgo(dateISO: string, now: Date = new Date()): string {
  const then = new Date(dateISO).getTime();
  if (!Number.isFinite(then)) return "at an unknown date";

  const days = Math.floor((now.getTime() - then) / 86_400_000);
  if (days <= 0) return "today";
  if (days === 1) return "yesterday";
  if (days < 14) return `${days} days ago`;

  const weeks = Math.floor(days / 7);
  if (weeks < 9) return `${weeks} weeks ago`;

  const months = Math.floor(days / 30.44);
  if (months < 24) return `${months} months ago`;
  return `${Math.floor(months / 12)} years ago`;
}

export function formatMonth(month: string): string {
  const [y, m] = month.split("-").map(Number);
  if (!y || !m) return month;
  return new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString("en-US", {
    month: "short",
    year: "2-digit",
    timeZone: "UTC",
  });
}

export const MENTION_LABELS: Record<string, string> = {
  dedicated_read: "dedicated read",
  affiliate: "affiliate link",
  passing: "passing mention",
};
