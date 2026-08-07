"""
03 - Fetch English transcripts for every ingested video.

  in:  data/videos.json
  out: data/transcripts/{videoId}.json
       data/transcripts/_failures.json   (so dead videos aren't retried forever)

This is the one Python script in the project. `youtube-transcript-api` is
materially more reliable than the JS equivalents, and this script writes JSON
to disk and nothing else depends on it at runtime.

Design notes:
  * Resumable. Every transcript is written the instant it arrives, so
    Ctrl-C at any point loses at most the one in flight.
  * Failures are classified. "This video has no captions" is permanent and
    never retried; "YouTube blocked this IP" is transient and retried on the
    next run. Without that split, a run that trips rate limiting would
    poison the cache.
  * 15-25% failure is expected and fine. The description extractor (04) is
    the insurance policy that keeps the graph complete regardless.

Usage:
    python ingest/03-transcripts.py [--retry-failed] [--limit N] [--sleep 1.5]
"""

from __future__ import annotations

import argparse
import json
import os
import signal
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

try:
    from youtube_transcript_api import YouTubeTranscriptApi
    from youtube_transcript_api import (
        AgeRestricted,
        CouldNotRetrieveTranscript,
        InvalidVideoId,
        IpBlocked,
        NoTranscriptFound,
        RequestBlocked,
        TranscriptsDisabled,
        VideoUnavailable,
        VideoUnplayable,
        YouTubeRequestFailed,
    )
except ImportError:
    sys.exit(
        "\n  ERROR  youtube-transcript-api is not installed.\n"
        "         pip install -r requirements.txt\n"
    )

ROOT = Path(__file__).resolve().parent.parent
VIDEOS_FILE = ROOT / "data" / "videos.json"
TRANSCRIPT_DIR = ROOT / "data" / "transcripts"
FAILURES_FILE = TRANSCRIPT_DIR / "_failures.json"

LANGUAGES = ("en", "en-US", "en-GB", "en-CA", "en-AU", "en-IN")

# Nothing will change on a retry - the captions do not exist.
PERMANENT = (
    TranscriptsDisabled,
    NoTranscriptFound,
    VideoUnavailable,
    VideoUnplayable,
    InvalidVideoId,
    AgeRestricted,
)
# Worth another go on the next run.
TRANSIENT = (IpBlocked, RequestBlocked, YouTubeRequestFailed)

_interrupted = False


def _handle_sigint(signum, frame):  # noqa: ARG001
    global _interrupted
    if _interrupted:  # second Ctrl-C: get out now
        sys.exit(130)
    _interrupted = True
    print("\n  Ctrl-C received - finishing the current video, then stopping.")
    print("  Re-run to resume; everything fetched so far is on disk.")


signal.signal(signal.SIGINT, _handle_sigint)
# Windows consoles also deliver Ctrl+Break, which is a separate signal and
# would otherwise kill the run outright instead of stopping it cleanly.
if hasattr(signal, "SIGBREAK"):
    signal.signal(signal.SIGBREAK, _handle_sigint)


def load_failures() -> dict:
    if not FAILURES_FILE.exists():
        return {}
    try:
        return json.loads(FAILURES_FILE.read_text(encoding="utf-8"))
    except (json.JSONDecodeError, OSError):
        return {}


def save_failures(failures: dict) -> None:
    TRANSCRIPT_DIR.mkdir(parents=True, exist_ok=True)
    FAILURES_FILE.write_text(
        json.dumps(failures, indent=2, sort_keys=True), encoding="utf-8"
    )


def fmt_duration(seconds: float) -> str:
    m, s = divmod(int(seconds), 60)
    h, m = divmod(m, 60)
    return f"{h}h{m:02d}m" if h else f"{m}m{s:02d}s"


def main() -> int:
    parser = argparse.ArgumentParser(description="Fetch YouTube transcripts.")
    parser.add_argument(
        "--retry-failed",
        action="store_true",
        help="also retry videos previously marked permanently failed",
    )
    parser.add_argument("--limit", type=int, default=None, help="stop after N fetches")
    parser.add_argument(
        "--sleep",
        type=float,
        default=1.5,
        help="seconds between requests (default 1.5)",
    )
    args = parser.parse_args()

    if not VIDEOS_FILE.exists():
        sys.exit(
            f"\n  ERROR  {VIDEOS_FILE} not found.\n"
            "         Run `npm run ingest:videos` first.\n"
        )

    videos = json.loads(VIDEOS_FILE.read_text(encoding="utf-8"))
    TRANSCRIPT_DIR.mkdir(parents=True, exist_ok=True)
    failures = load_failures()

    # Work out what actually needs fetching before touching the network.
    todo = []
    already = 0
    skipped_permanent = 0

    for video in videos:
        vid = video["videoId"]
        if (TRANSCRIPT_DIR / f"{vid}.json").exists():
            already += 1
            continue
        prior = failures.get(vid)
        if prior and prior.get("permanent") and not args.retry_failed:
            skipped_permanent += 1
            continue
        todo.append(video)

    if args.limit:
        todo = todo[: args.limit]

    total = len(videos)
    print(f"\n  Transcripts")
    print(f"    videos in dataset     {total}")
    print(f"    already on disk       {already}")
    print(f"    skipped (no captions) {skipped_permanent}")
    print(f"    to fetch              {len(todo)}")
    if todo:
        eta = len(todo) * (args.sleep + 0.6)
        print(f"    estimated time        ~{fmt_duration(eta)}\n")

    api = YouTubeTranscriptApi()
    ok = 0
    failed_permanent = 0
    failed_transient = 0
    started = time.time()

    for i, video in enumerate(todo, start=1):
        if _interrupted:
            break

        vid = video["videoId"]
        title = (video.get("title") or "")[:48]
        position = f"[{i:>4}/{len(todo)}]"

        try:
            fetched = api.fetch(vid, languages=LANGUAGES)
            segments = fetched.to_raw_data()

            payload = {
                "videoId": vid,
                "channelId": video.get("channelId"),
                "fetchedAt": datetime.now(timezone.utc).isoformat(),
                "segmentCount": len(segments),
                "segments": segments,
            }
            tmp = TRANSCRIPT_DIR / f".{vid}.tmp"
            tmp.write_text(json.dumps(payload), encoding="utf-8")
            os.replace(tmp, TRANSCRIPT_DIR / f"{vid}.json")

            failures.pop(vid, None)
            ok += 1
            print(f"  {position} OK   {len(segments):>5} segs  {title}")

        except PERMANENT as err:
            failures[vid] = {
                "permanent": True,
                "error": type(err).__name__,
                "at": datetime.now(timezone.utc).isoformat(),
            }
            save_failures(failures)
            failed_permanent += 1
            print(f"  {position} SKIP {type(err).__name__:<22} {title}")

        except TRANSIENT as err:
            failures[vid] = {
                "permanent": False,
                "error": type(err).__name__,
                "at": datetime.now(timezone.utc).isoformat(),
            }
            save_failures(failures)
            failed_transient += 1
            print(f"  {position} RETRY {type(err).__name__:<21} {title}")
            # Being blocked means backing off, not hammering harder.
            time.sleep(args.sleep * 4)

        except CouldNotRetrieveTranscript as err:
            failures[vid] = {
                "permanent": False,
                "error": type(err).__name__,
                "at": datetime.now(timezone.utc).isoformat(),
            }
            save_failures(failures)
            failed_transient += 1
            print(f"  {position} FAIL {type(err).__name__:<22} {title}")

        except Exception as err:  # noqa: BLE001 - never die mid-run
            failures[vid] = {
                "permanent": False,
                "error": f"{type(err).__name__}: {err}"[:200],
                "at": datetime.now(timezone.utc).isoformat(),
            }
            save_failures(failures)
            failed_transient += 1
            print(f"  {position} FAIL {type(err).__name__:<22} {title}")

        if i < len(todo) and not _interrupted:
            time.sleep(args.sleep)

    save_failures(failures)

    on_disk = len(list(TRANSCRIPT_DIR.glob("*.json"))) - (
        1 if FAILURES_FILE.exists() else 0
    )
    attempted = ok + failed_permanent + failed_transient
    rate = (ok / attempted * 100) if attempted else 0.0
    coverage = (on_disk / total * 100) if total else 0.0

    print(f"\n  Result{' (interrupted)' if _interrupted else ''}")
    print(f"    attempted             {attempted}")
    print(f"    succeeded             {ok}  ({rate:.1f}%)")
    print(f"    no captions           {failed_permanent}")
    print(f"    transient failures    {failed_transient}")
    print(f"    transcripts on disk   {on_disk}/{total}  ({coverage:.1f}% coverage)")
    print(f"    elapsed               {fmt_duration(time.time() - started)}")

    if failed_transient:
        print(f"\n    {failed_transient} transient failures - re-run to retry them.")

    return 0


if __name__ == "__main__":
    sys.exit(main())
