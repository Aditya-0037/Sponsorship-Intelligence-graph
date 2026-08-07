import { NextResponse } from "next/server";
import { searchAll } from "@/lib/graph";

/**
 * GET /api/search?q=nord
 *
 * One box, both node types. Creators outrank brands at equal relevance,
 * because "who is this person" is the more common question here.
 */
export function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const q = params.get("q") ?? "";
  const limit = Math.min(25, Math.max(1, Number(params.get("limit")) || 10));

  return NextResponse.json(
    { query: q, hits: searchAll(q, limit) },
    { headers: { "Cache-Control": "public, max-age=0, s-maxage=3600" } },
  );
}
