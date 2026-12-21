import { fetchAbstractWalletLogs, type CosmoIdentity } from "./wallet-service";
import {
  fetchBaseHistory,
  findAbstractOwner,
  matchesMigration,
  type BaseHistory,
} from "../base-history";

type AbstractHistory = Awaited<ReturnType<typeof fetchAbstractWalletLogs>> & {
  address: string;
};
interface History {
  needsBaseRefresh?: boolean;
  base: BaseHistory | null;
  abstract: AbstractHistory | null;
}

async function linkAbstract(
  ids: number[],
  rpc: string,
): Promise<AbstractHistory | null> {
  const address = await findAbstractOwner(ids, rpc);
  if (!address) return null;
  const result = await fetchAbstractWalletLogs(address, rpc);
  return matchesMigration(address, result.logs, ids)
    ? { address, ...result }
    : null;
}

export async function loadWalletHistory(
  identity: CosmoIdentity,
  rpc: string,
  snapshots: R2Bucket,
  scope: "auto" | "base" | "abstract" | "polygon" = "auto",
): Promise<History> {
  const { address } = identity;
  const direct = async () => {
    const result = await fetchAbstractWalletLogs(address, rpc);
    return {
      base: null,
      abstract: result.logs.length ? { address, ...result } : null,
    };
  };
  if (scope === "polygon") return { base: null, abstract: null };
  if (scope === "abstract") return direct();
  // v1 could contain Abstract dates synthesized from wall-clock time.
  const key = "wallet-history/v2/" + address + ".json";
  const cached = await snapshots
    .get(key)
    .then((r) => r?.json<History>())
    .catch(() => null);
  const previous = cached?.base?.address === address ? cached.base : null;
  const linked =
    scope === "auto" &&
    previous?.openingTokenIds.length &&
    cached?.abstract &&
    matchesMigration(
      cached.abstract.address,
      cached.abstract.logs,
      previous.openingTokenIds,
    )
      ? cached.abstract
      : null;
  let base: BaseHistory;
  try {
    base = await fetchBaseHistory(address, previous, 0);
  } catch (err) {
    console.warn(
      "Base refresh deferred",
      err instanceof Error ? err.message : "Unknown error",
    );
    return {
      base: previous,
      abstract: linked,
      needsBaseRefresh: true,
    };
  }
  if (scope === "base") return { base, abstract: null };
  if (
    !base.openingTokenIds.length &&
    !base.logs.length &&
    identity.inputType === "address"
  ) {
    return direct();
  }
  const abstract =
    linked ??
    (base.openingTokenIds.length
      ? await linkAbstract(base.openingTokenIds, rpc).catch(() => null)
      : null);
  const history = { base, abstract };
  if (
    (base.logs.length || base.openingTokenIds.length) &&
    (base !== cached?.base || abstract !== cached?.abstract)
  ) {
    await snapshots.put(key, JSON.stringify(history)).catch(() => {});
  }
  return history;
}
