import { NextResponse } from "next/server";
import { getSponsorGap } from "@/lib/graph";

/**
 * GET /api/creator/{channelId}/gap
 *
 * Brands that sponsor this creator's peer set but have never sponsored them.
 * The headline feature - see computeSponsorGap in lib/graph.ts.
 */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const result = getSponsorGap(id);

  if (!result) {
    return NextResponse.json(
      { error: "No creator with that id." },
      { status: 404 },
    );
  }

  return NextResponse.json(result, {
    headers: { "Cache-Control": "public, max-age=0, s-maxage=3600" },
  });
}
