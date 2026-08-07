import { NextResponse } from "next/server";
import { getEvidence } from "@/lib/graph";

/**
 * GET /api/evidence/{creatorId}/{brandId}
 *
 * The videos behind one claim, with deep links to the exact second where a
 * transcript-derived sponsor read begins. This is what turns "the system says
 * X sponsored Y" into something the user can go and check.
 */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ creatorId: string; brandId: string }> },
) {
  const { creatorId, brandId } = await params;
  const evidence = getEvidence(creatorId, brandId);

  if (!evidence) {
    return NextResponse.json(
      { error: "No link between that creator and brand." },
      { status: 404 },
    );
  }

  return NextResponse.json(evidence, {
    headers: { "Cache-Control": "public, max-age=0, s-maxage=3600" },
  });
}
