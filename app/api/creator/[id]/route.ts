import { NextResponse } from "next/server";
import { getCreatorDetail } from "@/lib/graph";

/**
 * GET /api/creator/{channelId}
 *
 * Their sponsors, plus the intelligence layer: lapsed deals worth re-pitching,
 * category saturation against peers, and similar creators.
 */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const detail = getCreatorDetail(id);

  if (!detail) {
    return NextResponse.json({ error: "No creator with that id." }, { status: 404 });
  }

  return NextResponse.json(detail, {
    headers: { "Cache-Control": "public, max-age=0, s-maxage=3600" },
  });
}
