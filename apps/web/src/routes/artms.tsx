import { createFileRoute } from "@tanstack/react-router";
import { OverviewView } from "../components/OverviewView";
import { getArtistOverview } from "../lib/server/queries";

export const Route = createFileRoute("/artms")({
  loaderDeps: ({ search }) => ({ evidence: search.evidence }),
  loader: ({ deps }) =>
    getArtistOverview({ data: { artist: "artms", ...deps } }),
  component: ArtmsPage,
});

function ArtmsPage() {
  const data = Route.useLoaderData();
  return <OverviewView data={data} artistSlug="artms" />;
}
