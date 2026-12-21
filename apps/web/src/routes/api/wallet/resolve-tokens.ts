import { readWalletTokenIds } from "../../../lib/server/wallet-token-requests";
import { createFileRoute } from "@tanstack/react-router";
import { env } from "cloudflare:workers";
import {
  createWalletDb,
  resolveTokensBatchWithCache,
} from "../../../lib/server/wallet-service";

export const Route = createFileRoute("/api/wallet/resolve-tokens")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        try {
          const tokenIds = await readWalletTokenIds(request, 60);
          if (tokenIds instanceof Response) return tokenIds;
          const db = createWalletDb(env.DB);
          const result = await resolveTokensBatchWithCache(
            db,
            env.DB,
            tokenIds,
            30,
          );

          return Response.json(result);
        } catch {
          return Response.json(
            { error: "Could not resolve token metadata." },
            { status: 502 },
          );
        }
      },
    },
  },
});
