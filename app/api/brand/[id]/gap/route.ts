import { NextResponse } from "next/server";
import { getCreatorGap } from "@/lib/graph";
import type { Genre, GraphFilter } from "@/lib/types";

const GENRES: Genre[] = [
  "technology", "finance", "fitness", "health", "gaming", "education",
  "lifestyle", "food", "business", "entertainment", "music", "sports",
  "society", "vehicles", "hobbies",
];

/**
 * GET /api/brand/{brandId}/gap?minSubs=&maxSubs=&language=&country=&genre=
 *
 * The brand side of the product: creators this brand's competitors sponsor
 * and it does not, narrowed to the audience profile it actually wants.
 */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const search = new URL(request.url).searchParams;

  const profile: GraphFilter = {};

  // Absent param must stay undefined - Number(null) is 0, and a maxSubs of 0
  // would exclude every creator rather than meaning "no upper bound".
  const num = (key: string): number | undefined => {
    const raw = search.get(key);
    if (raw === null || raw.trim() === "") return undefined;
    const n = Number(raw);
    return Number.isFinite(n) && n >= 0 ? n : undefined;
  };
  profile.minSubs = num("minSubs");
  profile.maxSubs = num("maxSubs");
  if (
    profile.minSubs !== undefined &&
    profile.maxSubs !== undefined &&
    profile.minSubs > profile.maxSubs
  ) {
    [profile.minSubs, profile.maxSubs] = [profile.maxSubs, profile.minSubs];
  }

  const language = search.get("language");
  if (language) {
    const v = language.split(",").map((s) => s.trim()).filter(Boolean);
    if (v.length) profile.language = v;
  }
  const country = search.get("country");
  if (country) {
    const v = country.split(",").map((s) => s.trim().toUpperCase()).filter(Boolean);
    if (v.length) profile.country = v;
  }
  const genre = search.get("genre");
  if (genre) {
    const v = genre
      .split(",")
      .map((s) => s.trim())
      .filter((s): s is Genre => (GENRES as string[]).includes(s));
    if (v.length) profile.genre = v;
  }

  const result = getCreatorGap(id, profile);
  if (!result) {
    return NextResponse.json({ error: "No brand with that id." }, { status: 404 });
  }

  return NextResponse.json(result, {
    headers: { "Cache-Control": "public, max-age=0, s-maxage=3600" },
  });
}
