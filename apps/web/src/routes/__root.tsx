import {
  HeadContent,
  Outlet,
  Scripts,
  createRootRoute,
  retainSearchParams,
} from "@tanstack/react-router";
import type { ReactNode } from "react";
import { Layout } from "../components/Layout";
import appCss from "../styles/app.css?url";

export const Route = createRootRoute({
  validateSearch: (
    search: Record<string, unknown>,
  ): { evidence?: "confirmed" } =>
    search.evidence === "confirmed" ? { evidence: "confirmed" } : {},
  search: { middlewares: [retainSearchParams(["evidence"])] },
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1" },
      { title: "Objekt Stats — tripleS & ARTMS COSMO Sales & Popularity Analytics" },
      {
        name: "description",
        content:
          "Explore tripleS and ARTMS Objekt releases, card supply, wallet estimates and member trends across Polygon, Abstract and Base.",
      },
    ],
    links: [
      { rel: "stylesheet", href: appCss },
      { rel: "icon", type: "image/svg+xml", href: "/favicon.svg" },
    ],
  }),
  component: RootComponent,
});

function RootComponent() {
  return (
    <RootDocument>
      <Layout>
        <Outlet />
      </Layout>
    </RootDocument>
  );
}

function RootDocument({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className="dark">
      <head>
        <HeadContent />
      </head>
      <body>
        {children}
        <Scripts />
      </body>
    </html>
  );
}
