import Explorer from "@/components/Explorer";
import EmptyState from "@/components/EmptyState";
import Masthead from "@/components/Masthead";
import { getFacets, getGraph } from "@/lib/graph";

/**
 * Server component. Reads the in-memory graph and hands it to the client in
 * one shot - no request-time fetch, no loading waterfall. The API routes exist
 * for the gap and brand lookups the client makes on demand.
 */
export default function Page() {
  const graph = getGraph();

  if (graph.nodes.length === 0) {
    return (
      <div className="flex h-[100dvh] flex-col overflow-hidden">
        <Masthead meta={graph.meta} />
        <div className="min-h-0 flex-1 overflow-y-auto">
          <EmptyState />
        </div>
      </div>
    );
  }

  // Facets are derived server-side from the same in-memory graph, so the
  // discovery panel can never offer a filter value that matches nothing.
  return <Explorer graph={graph} facets={getFacets()} />;
}
