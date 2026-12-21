import { walletBody, walletLimit } from "./wallet-requests";
import { type AppDatabase } from "@objekt-stats/db";
import { makeApolloDropKey, toApolloSlug } from "@objekt-stats/stats";
import { enrichApolloCollectionsWithCache } from "./apollo-service";
import { readCachedTokenMetadata } from "./wallet-service";

// A 60-token request with 16-digit IDs fits comfortably in 2 KiB. Count
// actual bytes too, since streamed requests need not have a Content-Length.
export async function readWalletTokenIds(
  request: Request,
  limit: number,
): Promise<number[] | Response> {
  const bad = () =>
    Response.json(
      {
        error:
          "Expected a JSON object with a tokenIds array of positive integers.",
      },
      { status: 400 },
    );
  const large = () =>
    Response.json({ error: "Token request too large." }, { status: 413 });
  const body = walletLimit(request) ?? (await walletBody(request));
  if (body instanceof Response) return body;
  if (!Array.isArray(body.tokenIds) || Object.keys(body).length !== 1)
    return bad();
  const ids: unknown[] = body.tokenIds;
  if (ids.length > limit) return large();
  if (
    !ids.every(
      (id): id is number =>
        typeof id === "number" && Number.isSafeInteger(id) && id > 0,
    )
  )
    return bad();
  return [...new Set(ids)];
}

// The client can select tokens but cannot supply slugs, artists, drop keys,
// prices or distribution classifications. Missing metadata can be retried.
export async function readWalletApollo(db: AppDatabase, tokenIds: number[]) {
  const { found } = await readCachedTokenMetadata(db, tokenIds);
  const targets = Object.values(found)
    .filter((m) => m.memberName && m.season && m.collectionNo)
    .map((m) => ({
      apolloSlug: toApolloSlug(m.season, m.memberName, m.collectionNo),
      dropKey: makeApolloDropKey(m.artistId, m.season, m.collectionNo),
      artistId: m.artistId,
      season: m.season,
      collectionNo: m.collectionNo,
      objektClass: m.objektClass,
      onOffline: m.onOffline,
    }));
  return enrichApolloCollectionsWithCache(db, targets, 15);
}
