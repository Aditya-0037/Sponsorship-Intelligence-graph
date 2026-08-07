/**
 * Shown when data/graph.json has no nodes - i.e. the ingest pipeline has not
 * been run yet. Tells you what to do next rather than "no data available".
 */
export default function EmptyState() {
  const steps = [
    { cmd: "npm run ingest:channels", note: "resolve handles, capture uploads playlists" },
    { cmd: "npm run ingest:videos", note: "last 18 months, 40 per channel" },
    { cmd: "python ingest/03-transcripts.py", note: "English captions, resumable" },
    { cmd: "npm run extract:descriptions", note: "links and affiliate codes, no LLM" },
    { cmd: "npm run extract:transcripts", note: "sponsor reads via Gemini" },
    { cmd: "npm run normalize -- --apply", note: "collapse brand-name variants" },
    { cmd: "npm run build:graph", note: "write data/graph.json" },
  ];

  return (
    <div className="paper-grain flex min-h-full items-center justify-center px-5 py-12">
      <div className="w-full max-w-xl">
        <p className="label mb-2">No graph yet</p>
        <h2 className="font-display text-[28px] font-extrabold leading-tight tracking-tightest">
          Run the pipeline to fill this in.
        </h2>
        <p className="mt-3 text-[14px] leading-relaxed text-ink-soft">
          The app reads a single committed file,{" "}
          <code className="font-mono text-ink">data/graph.json</code>, and never
          calls an API at request time. That file is currently empty. Add{" "}
          <code className="font-mono text-ink">YOUTUBE_API_KEY</code> and{" "}
          <code className="font-mono text-ink">GEMINI_API_KEY</code> to{" "}
          <code className="font-mono text-ink">.env.local</code>, put your
          channel list in{" "}
          <code className="font-mono text-ink">data/channels.json</code>, then
          run these in order:
        </p>

        <ol className="mt-6 border-t border-rule">
          {steps.map((step, i) => (
            <li
              key={step.cmd}
              className="flex items-baseline gap-3 border-b border-rule py-2.5"
            >
              <span className="figure w-5 shrink-0 text-[11px] text-ink-soft">
                {String(i + 1).padStart(2, "0")}
              </span>
              <span className="min-w-0 flex-1">
                <code className="block break-all font-mono text-[12.5px]">
                  {step.cmd}
                </code>
                <span className="block text-[11.5px] text-ink-soft">
                  {step.note}
                </span>
              </span>
            </li>
          ))}
        </ol>

        <p className="mt-5 text-[12.5px] leading-relaxed text-ink-soft">
          Or run all seven at once with{" "}
          <code className="font-mono text-ink">npm run ingest:all</code>. Every
          step caches to disk, so re-running is free and safe.
        </p>
      </div>
    </div>
  );
}
