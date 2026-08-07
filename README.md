# Sponsorship Intelligence Graph

Find sponsorship opportunities on YouTube from both sides of the deal.

A creator asks *which brands sponsor people like me but not me?* A brand asks
*which creators do my competitors sponsor that I don't?* Both questions run
against the same bipartite creator↔brand graph, built offline from 3,347 real
videos across 100 channels.

```
100 creators · 3,347 videos · 1,062 sponsorships · 240 brands · 362 connections
```

---

## Contents

- [What it does](#what-it-does)
- [Quick start](#quick-start)
- [How the data is built](#how-the-data-is-built)
- [Running the pipeline](#running-the-pipeline)
- [Architecture](#architecture)
- [The two gap algorithms](#the-two-gap-algorithms)
- [Data quality](#data-quality)
- [Design](#design)
- [Testing](#testing)
- [Known limitations](#known-limitations)
- [Deploying](#deploying)

---

## What it does

### Discovery

Set the audience you care about — subscriber range, genre, country, language —
and the graph narrows to matching creators.

| Filter | Values in the current index |
| --- | --- |
| Audience size | 1K → 26M, log-scale dual slider |
| Genre | `technology=40 finance=35 education=33 fitness=27 health=25` … |
| Country | `US=48 CA=11 IN=9 AU=5 GB=4 ES=4 BR=3 DE=2 FR=1` |
| Language | `en=74 hi=6 es=3 pt=3 de=1 fr=1` |

Filtering runs client-side against a pre-built index: instant, no API calls, no
quota. Filter state lives in the URL, so any view can be shared.

### Sponsor Gap — the creator side

Pick a creator, hit **Find sponsor gaps**. The graph centres them, dims
everything else, and circles the brands that sponsor their peers but have never
sponsored them — in grease-pencil red, the way a media buyer circles openings on
a printed ratings sheet.

> **Anker** — Sponsors 4 of their 7 closest peers. Most recently 3 months ago.

### Creator Gap — the brand side

The mirror image. Pick a brand, hit **Find creators to pitch**, and get creators
its *category competitors* sponsor and it doesn't — ranked by fit against the
audience profile already set in the discovery panel.

> **Private Internet Access** (vpn) → 3 competitors → 7 creators to pitch
> → narrowed to 3 with `minSubs=2M, country=US`

### Evidence

Every creator↔brand link has a **Proof** button listing the videos behind it.
Where the sponsorship came from a transcript, the link jumps to the exact second
the read begins:

```
https://www.youtube.com/watch?v=ohsu1fJcZl8&t=335s
```

This is the difference between a tool that asserts and one you can check.

### Intelligence

| Feature | What it answers | Gate |
| --- | --- | --- |
| Match score | How well does this creator fit this brand? | — |
| Momentum | Is this brand gaining or losing share? | ≥5 sponsorships |
| Lapsed deals | Which dormant relationships are worth re-pitching? | ≥2 prior, 6mo quiet |
| Share of voice | Who owns this category? | ≥2 brands in category |
| Similar brands/creators | Who else looks like this? | ≥2 shared |
| Category saturation | Where is this creator under-monetised? | ≥3 peers |

Every one is **gated**. Where the history is too thin, the UI says so instead of
inventing a trend — see [Data quality](#data-quality) for why that matters here.

### Pitch list

Star creators and brands, export to CSV. Stored in `localStorage`; no accounts,
no backend.

---

## Quick start

```bash
npm install
npm run dev
```

That's it. **No environment variables, no database, no API keys.** The app reads
one committed file, `data/graph.json` (451 KB), and never calls an external API
at request time.

Keys are only needed to *rebuild* that file.

---

## How the data is built

Ingestion is entirely offline. Seven scripts run on your machine and produce one
artifact that the web app serves.

```
YouTube Data API ──► 01 channels ──► 02 videos ──┬─► 03 transcripts (Python)
                                                 │
                                                 ├─► 04 descriptions (no LLM)
                                                 │
                                                 └─► 05 transcripts (Gemini)
                                                            │
                                       06 normalize ◄────────┘
                                            │
                                       07 build-graph ──► data/graph.json
```

**Why offline.** YouTube blocks transcript requests from datacenter IPs, and a
single live user query would cost ~200 quota units against a 10,000/day
allowance — about 50 searches per day *total*, across all users. Pre-indexing
gives identical UX with none of that.

**`search.list` is never called.** It costs 100 quota units per request; the
uploads-playlist path costs 1. The entire 100-channel corpus was built for
**~290 quota units**.

**Two extraction layers.** Descriptions (step 04) are pure string processing —
no LLM, no network — and supply the overwhelming majority of mentions. Transcript
extraction (step 05) adds timestamps and dedicated-read detection on top. The
description layer is the insurance policy: if every transcript fetch fails, the
graph is still complete.

---

## Running the pipeline

You need two keys in `.env.local` or `.env`:

| Key | Where to get it | Used by |
| --- | --- | --- |
| `YOUTUBE_API_KEY` | [Google Cloud Console](https://console.cloud.google.com/apis/credentials) → YouTube Data API v3 | steps 01–02 |
| `GEMINI_API_KEY` | [Google AI Studio](https://aistudio.google.com/app/apikey) — **not** a Vertex/GCP key | step 05 |

```bash
npm run ingest:channels          # handles -> channel ids, uploads playlists
npm run ingest:videos            # last 18 months, 40 per channel

pip install -r requirements.txt
python -u ingest/03-transcripts.py    # -u matters: without it a backgrounded
                                      # run buffers stdout and looks dead

npm run extract:descriptions     # links + affiliate codes, no LLM
npm run extract:transcripts      # sponsor reads via Gemini

npm run normalize                # writes data/review.json — READ IT
# hand-edit data/aliases.json and data/blocklist.json, then:
npm run normalize -- --apply
npm run build:graph              # writes data/graph.json — commit it
```

Or chain everything with `npm run ingest:all`.

**Every step caches to disk.** Re-running is free and never re-hits an API for
data it already has. `--refresh` forces a re-fetch; `--limit=5` makes a trial run
cheap.

### Quota

| Endpoint | Cost | Calls for 100 channels |
| --- | --- | --- |
| `channels.list` | 1 unit | ~100 |
| `playlistItems.list` | 1 unit | ~100 |
| `videos.list` | 1 unit (50 ids) | ~70 |
| `search.list` | **100 units** | **0 — never called** |

Roughly **290 units** total. Each script prints its real usage on exit.

### Gemini model

The brief specified `gemini-2.5-flash-lite`, but that model returns
`404 — no longer available to new users` for keys issued today. The default is
now `gemini-flash-lite-latest` (same tier, same cost profile). Override with
`GEMINI_MODEL` in `.env.local` to pin a specific version.

---

## Architecture

```
ingest/          numbered pipeline steps — run by hand, never at request time
  _shared.ts       disk cache, retry/backoff, quota ledger
  01-channels.ts   handles -> channel ids, country, topics, genre
  02-videos.ts     uploads playlists -> video metadata, derives language
  03-transcripts.py  the only Python — youtube-transcript-api is the most
                     reliable option and nothing depends on it at runtime
  04-extract-descriptions.ts   URL/affiliate extraction, no LLM
  05-extract-transcripts.ts    Gemini, batched 7 videos/call
  06-normalize.ts  brand-variant collapsing + evidence gate
  07-build-graph.ts  mentions -> edges -> data/graph.json

data/
  channels.json          hand-curated input list
  aliases.json           brand variant -> canonical slug
  blocklist.json         what is NOT a sponsor
  known-sponsors.json    gazetteer used as an evidence gate
  brand-categories.json  brand -> category, powers competitor logic
  graph.json             THE build artifact — committed
  raw/ transcripts/ extracted/   caches, gitignored

lib/
  types.ts         every data contract
  graph.ts         loads graph.json once, indexes it, answers everything
  filter.ts        pure filter predicates — kept separate from graph.ts so the
                   client never pulls graph.json into the bundle twice
  node-scale.ts    canvas node sizing (unit-tested; see Testing)
  shortlist.ts     localStorage + CSV export
  format.ts        presentation helpers

app/api/
  graph            filtered graph
  search           creators + brands, one box
  facets           filter options, derived from the data
  creator/[id]     detail + lapsed deals + saturation + similar
  creator/[id]/gap Sponsor Gap
  brand/[id]       detail + momentum + share of voice + similar
  brand/[id]/gap   Creator Gap
  evidence/[creatorId]/[brandId]   videos behind one claim

components/      the explorer UI
test/            143 tests
```

**No database.** The graph is ~340 nodes and ~360 edges — an in-memory object
scanned in JS is faster than any round trip. `graph.json` is `import`ed rather
than read from disk so the bundler traces it into the deployment.

---

## The two gap algorithms

### Sponsor Gap (creator → brands)

1. **Peers** = creators sharing ≥2 brands with the target. Fewer than 5 of those,
   and it falls back to same-niche creators at the nearest subscriber count
   (log₁₀ distance).
2. Cap the peer set at 12.
3. **Gap brands** = (union of peer brands) − (target's brands).
4. **Score** = `peerCount × recencyWeight`, where recency decays from 1.0
   (≤3 months) to 0.3 (>12 months).
5. Return the top 15.

### Creator Gap (brand → creators)

1. **Competitors** = brands in the same category. Where the category is unknown,
   fall back to brands sharing creators with this one.
2. **Candidates** = creators those competitors sponsor, minus our own, filtered
   to the requested audience profile.
3. Ranked by **match score**: audience-size proximity, genre overlap, region fit,
   category whitespace, recency — weighted, with the breakdown exposed so the
   ranking is explicable rather than a bare number.

Both are unit-tested against hand-built fixtures with a frozen clock.

---

## Data quality

Extraction from free text is adversarial. The measures that matter:

**Evidence gate.** A brand qualifies only if it is in the curated gazetteer, or
carries an affiliate/tracking parameter, or was mentioned twice. A single
untagged link, mentioned once, by one creator, is not a sponsorship. This alone
took the brand count from **728 → 240**; 697 of the original 728 had exactly one
creator.

**Creator-owned domains, detected two ways.** A domain used by one creator
across ≥40% of their videos is their own store. A domain one creator links ≥5
times with *never* a tracking parameter is a citation, not a sponsorship —
sponsors pay for attribution and always tag their links. Together these caught
131 domains where frequency alone caught 91.

**Citation ≠ sponsorship.** Creators cite sources. Reuters, the NYT, Tom's
Hardware and `federalreserve.gov` were becoming some of the highest-degree nodes
in the graph until they were blocklisted.

**Link wrappers.** `onelink.to`, `bit.ly`, `geni.us` and friends hide the real
destination. They are counted and dropped rather than followed.

**Hallucination guard.** Every brand the LLM returns is re-checked against the
transcript text as a punctuation-stripped substring, and anything below 0.6
confidence is dropped. Enforced in code, not by asking the model nicely.

**Two measurement bugs worth knowing about**, both found by checking output
against raw data rather than by any test:

1. Momentum initially reported *32 of 36 brands rising*. That was a sampling
   artifact: `02-videos.ts` caps at 40 videos per channel, so a channel uploading
   3×/week contributes only its last three months while a monthly uploader
   contributes eighteen. **58.6% of the corpus falls in the most recent 90 days**
   against the 16.7% an even spread would give. Momentum is now measured as
   change in *share* of all activity, so the bias cancels.
2. That fix changed nothing on its own, because momentum was reading `evidence`,
   which is capped at 10 items per edge for display. A 118-sponsorship brand was
   being measured on 40. Edges now also carry an uncapped `dates` array.
   Distribution went from `32/1/3` to `14 rising / 5 steady / 17 falling`.

---

## Design

**"The rate card."** The reference is the printed media-buying artifact —
Nielsen ratings sheets, two-colour rate cards, insertion orders — not generic
dataviz.

| Token | Hex | Role |
| --- | --- | --- |
| `--paper` | `#f2ede3` | Warm newsprint stock, not `#fff` |
| `--ink` | `#17140f` | Offset ink. Text + **creator** nodes |
| `--rule` | `#c9c0ae` | Hairline rules, the printed grid |
| `--stamp` | `#1d4e5f` | The second ink of a two-colour press. **Brand** nodes |
| `--grease` | `#c8341f` | Grease pencil. **Reserved for gap results only** |
| `--highlight` | `#e8c547` | Amber highlighter for search matches |

Archivo (display) / IBM Plex Sans (body) / IBM Plex Mono (**every figure**).

Creators are circles, brands are squares — shape carries type, so the
distinction survives greyscale and colour-blindness. Node radius uses sqrt
scaling with a floor in *screen* pixels, not graph units, so nodes stay legible
when the view is zoomed out to frame ~340 of them.

The signature element is the **grease-pencil ring**: gap brands get hand-drawn
ellipses stroked onto the canvas with real jitter and a deliberate overshoot,
animating over 600ms. A media buyer circling opportunities on a printed sheet.

Quality floor: responsive to 365px with no horizontal overflow, visible keyboard
focus throughout, `prefers-reduced-motion` respected, `aria-valuetext` on the
log-scale sliders so their position announces meaningfully.

---

## Testing

```bash
npm test          # 143 tests
npm run lint
npm run typecheck
npm audit         # 0 vulnerabilities
```

| Suite | Covers |
| --- | --- |
| `graph.test.ts` | Sponsor Gap: peer selection, fallback, scoring, recency ordering |
| `discovery.test.ts` | Filter predicates, Creator Gap, URL round-tripping |
| `intel.test.ts` | Every intelligence gate, match-score reasoning |
| `extract.test.ts` | Fence stripping, hallucination guard, segment selection |
| `node-scale.test.ts` | Canvas sizing across the zoom range |
| `shortlist.test.ts` | CSV quoting, BOM, column stability |

`node-scale.test.ts` exists because of a real bug: framing ~300 nodes drops the
zoom to ~0.1, and with radii expressed only in graph units every node rendered
below one pixel. The canvas came back blank while the code dutifully painted all
of them. Nothing threw, types were fine, and no other test noticed.

---

## Known limitations

Stated plainly, because a tool that hides its gaps is worse than one that names
them.

**Transcript coverage is 28 of 3,347.** YouTube IP-blocked this host after ~31
requests and the block persisted for hours. Only **3 of 362 edges** carry a video
timestamp; the rest link to the video without a jump point. Description
extraction supplies the graph regardless. Re-running
`python -u ingest/03-transcripts.py` from a residential connection would fill
this in — the script is fully resumable and everything already fetched is cached.

**83 of 240 brands are categorised.** Uncategorised brands fall back to
co-sponsorship inference for Creator Gap rather than guessing a category, since a
wrong category invents a rivalry that doesn't exist.

**The corpus is 100 hand-picked channels**, English-dominant (74 of 100). It is a
demonstration index, not a census of YouTube. Discovery filters what is indexed;
they do not search YouTube live.

**Momentum is available for roughly 60% of brands.** The rest report
"not enough history" rather than a number derived from three data points.

**A long tail of single-creator brands survives.** The min-weight slider is the
intended remedy; occasional junk labels still slip past the blocklist.

---

## Deploying

```bash
npx vercel --prod
```

Works from a clean clone with **zero environment variables** — `graph.json` is
committed, so the deployment needs no keys at all.

---

## Stack

Next.js 15 (App Router) · TypeScript · Tailwind · `react-force-graph-2d` ·
Gemini `flash-lite` for extraction · Python only for the transcript fetcher.

~8,600 lines across 43 source files. No database, no authentication, no
request-time network calls.
