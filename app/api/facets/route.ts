import { NextResponse } from "next/server";
import { getFacets } from "@/lib/graph";

/**
 * GET /api/facets
 *
 * The options the discovery panel offers, derived from the data rather than
 * hardcoded - so a filter can never present a value that matches nothing.
 */
export function GET() {
  return NextResponse.json(getFacets(), {
    headers: { "Cache-Control": "public, max-age=0, s-maxage=3600" },
  });
}
