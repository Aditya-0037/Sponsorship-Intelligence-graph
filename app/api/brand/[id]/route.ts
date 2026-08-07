import { NextResponse } from "next/server";
import { getBrandDetail } from "@/lib/graph";

/**
 * GET /api/brand/{brandId}
 *
 * Every creator this brand has sponsored, most recent first, plus a
 * zero-filled monthly count timeline.
 */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const detail = getBrandDetail(id);

  if (!detail) {
    return NextResponse.json({ error: "No brand with that id." }, { status: 404 });
  }

  return NextResponse.json(detail, {
    headers: { "Cache-Control": "public, max-age=0, s-maxage=3600" },
  });
}
