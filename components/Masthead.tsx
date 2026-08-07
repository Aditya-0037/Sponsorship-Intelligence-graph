import type { GraphMeta } from "@/lib/types";

/** The header row of a ratings sheet: what this run covers, in figures. */
export default function Masthead({
  meta,
  children,
}: {
  meta: GraphMeta;
  children?: React.ReactNode;
}) {
  const stats = [
    { label: "Creators", value: meta.channelCount },
    { label: "Videos", value: meta.videoCount },
    { label: "Transcripts", value: meta.transcriptCount },
    { label: "Sponsorships", value: meta.sponsorshipCount },
    { label: "Brands", value: meta.brandCount },
  ];

  return (
    <header className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 border-b border-ink bg-paper px-4 py-2.5 sm:px-5">
      <div className="flex items-baseline gap-3">
        <h1 className="font-display text-[15px] font-extrabold uppercase leading-none tracking-[0.02em]">
          Sponsorship Intelligence
        </h1>
        <span className="hidden font-mono text-[10px] uppercase tracking-[0.14em] text-ink-soft sm:inline">
          Creator &times; Brand
        </span>
      </div>

      <dl className="order-3 flex flex-wrap items-baseline gap-x-5 gap-y-1 md:order-2">
        {stats.map((stat) => (
          <div key={stat.label} className="flex items-baseline gap-1.5">
            <dt className="font-mono text-[10px] uppercase tracking-[0.1em] text-ink-soft">
              {stat.label}
            </dt>
            <dd className="figure text-[13px] font-medium">
              {stat.value.toLocaleString("en-US")}
            </dd>
          </div>
        ))}
      </dl>

      {children && <div className="order-2 md:order-3">{children}</div>}
    </header>
  );
}
