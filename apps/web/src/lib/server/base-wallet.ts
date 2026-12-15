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
): Promise<History> {
  const { address } = identity;
  const key = "wallet-history/v1/" + address + ".json";
  const cached = await snapshots
    .get(key)
    .then((r) => r?.json<History>())
    .catch(() => null);
  // An explicitly pasted historical address still works without a Base scan.
  let abstractUnavailable = false;
  if (identity.inputType === "address" && !cached?.base) {
    const direct = await fetchAbstractWalletLogs(address, rpc).catch(
      () => null,
    );
    abstractUnavailable = !direct;
    if (direct?.logs.length)
      return { abstract: { address, ...direct }, base: null };
  }
  let base: BaseHistory;
  try {
    base = await fetchBaseHistory(address, cached?.base, 0);
  } catch (err) {
    console.warn(
      "Base refresh deferred",
      err instanceof Error ? err.message : "Unknown error",
    );
    return {
      base: cached?.base ?? null,
      abstract: cached?.abstract ?? null,
      needsBaseRefresh: true,
    };
  }
  if (
    !base.openingTokenIds.length &&
    !base.logs.length &&
    identity.inputType === "address"
  ) {
    if (abstractUnavailable)
      throw new Error("Could not check the Abstract archive. Please retry.");
    return { abstract: null, base: null };
  }
  const abstract =
    cached?.abstract ??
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
