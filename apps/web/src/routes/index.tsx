import { createFileRoute } from "@tanstack/react-router";
import { OverviewView } from "../components/OverviewView";
import { getArtistOverview } from "../lib/server/queries";

export const Route = createFileRoute("/")({
  loaderDeps: ({ search }) => ({ evidence: search.evidence }),
  loader: ({ deps }) =>
    getArtistOverview({ data: { artist: "triples", ...deps } }),
  component: HomePage,
});

function HomePage() {
  const data = Route.useLoaderData();
  return <OverviewView data={data} artistSlug="triples" />;
}
