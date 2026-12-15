/**
 * Verified Modhaus COSMO blockchain constants.
 *
 * Modhaus migrated COSMO from Polygon to Abstract on 2025-04-18T11:24:00Z.
 * Pre-migration sales timestamps and Polygon-era spun counts come from Polygon;
 * post-migration mints and live updates come from Abstract Mainnet (Chain ID 2741).
 */

export const BASE_CHAIN_ID = 8453;
export const ABSTRACT_CHAIN_ID = 2741;
export const POLYGON_CHAIN_ID = 137;

export const BASE_MIGRATION_ISO = "2026-12-07T17:37:06.000Z";
export const BASE_START_BLOCK = 67_373_256;

export const ABSTRACT_MIGRATION_ISO = "2025-04-18T11:24:00Z";
export const ABSTRACT_START_BLOCK = 6_363_806;
export const ABSTRACT_FIRST_NATIVE_TOKEN_ID = 9_419_276;

export const POLYGON_START_BLOCK = 29_388_703; // Exact tripleS Polygon Objekt genesis block (2022)
export const POLYGON_ARTMS_START_BLOCK = 44_048_396; // Exact ARTMS Polygon Objekt genesis block (2023)
export const POLYGON_END_BLOCK = 71_000_000; // Safely past April 18, 2025 Abstract migration

export const BASE_ADDRESSES = {
  NULL: "0x0000000000000000000000000000000000000000",
  OBJEKT: "0xfff1b07ea8439d571c35dd36e942c66e3f63f56c",
  COMO: "0x15dce03f0e2e8bdb6f3b0e737cf7c38f7fea7f5b",
  GRAVITY: "0x06e4f92d6284d12848ff4fa2e9394236bdf2ec12",
  SPIN: "0xd3d5f29881ad87bb10c1100e2c709c9596de345f",
} as const;

export const ABSTRACT_ADDRESSES = {
  NULL: "0x0000000000000000000000000000000000000000",
  OBJEKT: "0x99bb83ae9bb0c0a6be865cacf67760947f91cb70",
  COMO: "0xd0ee3ba23a384a8eefd43f33a957ded60ed12706",
  GRAVITY: "0xf1a787da84af2a6e8227ad87112a21181b7b9b39",
  SPIN: "0xd3d5f29881ad87bb10c1100e2c709c9596de345f",
} as const;

export const POLYGON_ADDRESSES = {
  NULL: "0x0000000000000000000000000000000000000000",
  OBJEKT: "0xa4b37be40f7b231ee9574c4b16b7ddb7eacdc99b",
  OBJEKT_ARTMS: "0x0fb69f54ba90f17578a59823e09e5a1f8f3fa200",
  SPIN: "0xd3d5f29881ad87bb10c1100e2c709c9596de345f",
  GOVERNOR_TRIPLES: "0xc3e5ad11ae2f00c740e74b81f134426a3331d950",
  GOVERNOR_ARTMS: "0x8466e6e218f0fe438ac8f403f684451d20e59ee3",
} as const;

export const DEFAULT_ENDPOINTS = {
  cosmoApi: "https://api.cosmo.fans",
  baseRpc: process.env.BASE_RPC_URL ?? "https://base-rpc.publicnode.com",
  baseFallbackRpcs: [
    "https://base-rpc.publicnode.com",
    "https://base.gateway.tenderly.co",
  ] as readonly string[],
  abstractRpc: process.env.ABSTRACT_RPC_URL ?? "https://api.mainnet.abs.xyz",
  polygonRpc:
    process.env.POLYGON_RPC_URL ?? "https://polygon.gateway.tenderly.co",
  sqdPolygonArchive:
    process.env.SQD_POLYGON_ARCHIVE_URL ??
    "https://portal.sqd.dev/datasets/polygon-mainnet/stream",
} as const;

export const ERC721_TRANSFER_TOPIC =
  "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";

export const ZERO_TOPIC =
  "0x0000000000000000000000000000000000000000000000000000000000000000";

export function addressToTopic(address: string): string {
  return "0x" + address.toLowerCase().replace(/^0x/, "").padStart(64, "0");
}

export function topicToAddress(topic: string): string {
  return "0x" + topic.slice(-40).toLowerCase();
}

export function slugifyCollection(collectionId: string): string {
  return collectionId
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^\w\s-]/g, "")
    .replace(/\s+/g, "-");
}

export function inferOnOffline(collectionNo: string): "online" | "offline" {
  return collectionNo.toUpperCase().includes("Z") ? "online" : "offline";
}

export function normalizeArtistId(rawArtist: string): string {
  const lower = rawArtist.trim().toLowerCase();
  if (lower === "triples") return "triples";
  if (lower === "artms") return "artms";
  return lower;
}
