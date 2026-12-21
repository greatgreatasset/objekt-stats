import { createFileRoute } from "@tanstack/react-router";
import { env } from "cloudflare:workers";
import { createWalletDb } from "../../../lib/server/wallet-service";
import {
  readWalletApollo,
  readWalletTokenIds,
} from "../../../lib/server/wallet-token-requests";

export const Route = createFileRoute("/api/wallet/apollo-enrich")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const ids = await readWalletTokenIds(request, 15);
        if (ids instanceof Response) return ids;
        try {
          return Response.json(
            await readWalletApollo(createWalletDb(env.DB), ids),
          );
        } catch {
          return Response.json(
            { error: "Could not load Apollo metadata." },
            { status: 502 },
          );
        }
      },
    },
  },
});
