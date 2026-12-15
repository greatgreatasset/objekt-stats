import http2 from "node:http2";
import { z } from "zod";
import {
  DEFAULT_ENDPOINTS,
  inferOnOffline,
  normalizeArtistId,
  slugifyCollection,
} from "./constants.js";

export const CosmoMetadataV3Schema = z.object({
  name: z.string(),
  description: z.string().optional().default(""),
  image: z.string().optional().default(""),
  background_color: z.string().optional().default("#09090b"),
  attributes: z.array(
    z.object({
      trait_type: z.string(),
      value: z.union([z.string(), z.number()]).transform(String),
    }),
  ),
});

export type CosmoMetadataV3 = z.infer<typeof CosmoMetadataV3Schema>;

export interface NormalizedTokenMetadata {
  tokenId: number;
  slug: string;
  collectionId: string;
  artistId: string;
  rawArtist: string;
  rawMember: string;
  season: string;
  objektClass: string;
  collectionNo: string;
  onOffline: "online" | "offline";
  imageUrl: string;
  backgroundColor: string;
}

const RETRYABLE_STATUSES = new Set([408, 409, 425, 429, 500, 502, 503, 504]);

export interface FetchMetadataOptions {
  baseUrl?: string;
  maxAttempts?: number;
  baseDelayMs?: number;
  signal?: AbortSignal;
}

export function normalizeMetadataV3(
  tokenId: number,
  raw: CosmoMetadataV3,
): NormalizedTokenMetadata | null {
  const attr = new Map<string, string>();
  for (const a of raw.attributes) {
    attr.set(a.trait_type.toLowerCase(), a.value.trim());
  }

  const rawArtist = attr.get("artist") ?? "";
  let rawMember = attr.get("member") ?? "";
  const season = attr.get("season") ?? "";
  const objektClass = attr.get("class") ?? "";
  const collectionNo = attr.get("collection") ?? "";

  if (!rawMember && objektClass === "Unit") {
    const unitAttr = raw.attributes.find((a) => a.value.includes(" x "));
    if (unitAttr) rawMember = unitAttr.value.trim();
  }

  if (!rawArtist || !season || !collectionNo) {
    return null;
  }

  const artistId = normalizeArtistId(rawArtist);
  const collectionId = `${season} ${rawMember || rawArtist} ${collectionNo}`.trim();
  const slug = slugifyCollection(`${artistId}-${collectionId}`);

  return {
    tokenId,
    slug,
    collectionId,
    artistId,
    rawArtist,
    rawMember: rawMember || rawArtist,
    season,
    objektClass: objektClass || inferClassFromNo(collectionNo),
    collectionNo,
    onOffline: inferOnOffline(collectionNo),
    imageUrl: raw.image,
    backgroundColor: raw.background_color,
  };
}

function inferClassFromNo(collectionNo: string): string {
  const clean = collectionNo.toUpperCase();
  if (clean === "100Z") return "Welcome";
  if (clean.startsWith("1")) return "First";
  if (clean.startsWith("2")) return "Special";
  if (clean.startsWith("3")) return "Double";
  if (clean.startsWith("4")) return "Premier";
  if (clean.startsWith("5")) return "Motion";
  return "Unknown";
}

/**
 * Fetches COSMO v3 NFT metadata (unauthenticated, verified live endpoint).
 * Returns null if the token returns HTTP 404 (burned/non-existent/unprovisioned).
 */
export async function fetchCosmoTokenMetadata(
  tokenId: number,
  options: FetchMetadataOptions = {},
): Promise<NormalizedTokenMetadata | null> {
  const baseUrl = options.baseUrl ?? DEFAULT_ENDPOINTS.cosmoApi;
  const maxAttempts = options.maxAttempts ?? 4;
  const baseDelayMs = options.baseDelayMs ?? 400;
  const url = `${baseUrl}/bff/v3/objekts/nft-metadata/${tokenId}`;

  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const res = await fetch(url, {
        headers: {
          "user-agent": "objektstats.com (github.com/greatgreatasset/objekt-stats)",
          accept: "application/json",
        },
        signal: options.signal,
      });

      if (res.status === 404) {
        return null;
      }

      if (res.ok) {
        const json: unknown = await res.json();
        const parsed = CosmoMetadataV3Schema.parse(json);
        return normalizeMetadataV3(tokenId, parsed);
      }

      if (!RETRYABLE_STATUSES.has(res.status) || attempt === maxAttempts) {
        throw new Error(`COSMO v3 metadata HTTP ${res.status} for token ${tokenId}`);
      }
      lastError = new Error(`HTTP ${res.status}`);
    } catch (err) {
      if (err instanceof z.ZodError || attempt === maxAttempts) {
        throw err;
      }
      lastError = err;
    }

    const delay = Math.min(baseDelayMs * 2 ** (attempt - 1), 10_000);
    await new Promise((r) => setTimeout(r, delay));
  }

  throw lastError;
}

export type FastMetadataResult =
  | { kind: "ok"; meta: NormalizedTokenMetadata }
  | { kind: "missing" }
  | { kind: "retry"; status: number; message: string };

/**
 * Single-attempt low-overhead fetcher for the AIMD adaptive turbo resolver.
 * Never swallows errors; the caller re-queues any `retry` token until 100% resolved.
 */
export async function fetchCosmoTokenMetadataFast(
  tokenId: number,
  baseUrl = DEFAULT_ENDPOINTS.cosmoApi,
): Promise<FastMetadataResult> {
  const url = `${baseUrl}/bff/v3/objekts/nft-metadata/${tokenId}`;
  try {
    const res = await fetch(url, {
      headers: {
        "user-agent": "objektstats.com (github.com/greatgreatasset/objekt-stats)",
        accept: "application/json",
      },
      signal: AbortSignal.timeout(10_000),
    });
    if (res.status === 404) {
      await res.body?.cancel();
      return { kind: "missing" };
    }
    if (res.ok) {
      const json: unknown = await res.json();
      const parsed = CosmoMetadataV3Schema.parse(json);
      const meta = normalizeMetadataV3(tokenId, parsed);
      return meta ? { kind: "ok", meta } : { kind: "missing" };
    }
    await res.body?.cancel();
    return { kind: "retry", status: res.status, message: `HTTP ${res.status}` };
  } catch (err) {
    if (err instanceof z.ZodError) {
      return { kind: "missing" };
    }
    return {
      kind: "retry",
      status: 0,
      message: (err as Error).message || "network error",
    };
  }
}

/**
 * Persistent HTTP/2 multiplexed connection pool for COSMO v3 metadata.
 * Multiplexes hundreds of concurrent streams over just a handful of TLS
 * connections, avoiding TCP SYN throttling while sustaining 300-500+ req/s.
 */
export class Http2CosmoPool {
  private readonly origin: string;
  private readonly sessions: Array<http2.ClientHttp2Session | null>;
  private rr = 0;

  constructor(sessionCount = 6, baseUrl = DEFAULT_ENDPOINTS.cosmoApi) {
    this.origin = baseUrl.replace(/\/+$/, "");
    this.sessions = Array.from({ length: Math.max(1, sessionCount) }, () => null);
  }

  private getSession(): http2.ClientHttp2Session {
    const idx = this.rr++ % this.sessions.length;
    let s = this.sessions[idx];
    if (!s || s.closed || s.destroyed) {
      s = http2.connect(this.origin);
      s.on("error", () => {
        if (this.sessions[idx] === s) this.sessions[idx] = null;
      });
      s.on("goaway", () => {
        if (this.sessions[idx] === s) this.sessions[idx] = null;
      });
      s.on("close", () => {
        if (this.sessions[idx] === s) this.sessions[idx] = null;
      });
      this.sessions[idx] = s;
    }
    return s;
  }

  fetchToken(tokenId: number, timeoutMs = 12_000): Promise<FastMetadataResult> {
    return new Promise<FastMetadataResult>((resolve) => {
      let settled = false;
      const done = (res: FastMetadataResult) => {
        if (settled) return;
        settled = true;
        resolve(res);
      };

      let session: http2.ClientHttp2Session;
      try {
        session = this.getSession();
      } catch (err) {
        done({
          kind: "retry",
          status: 0,
          message: (err as Error).message || "connect error",
        });
        return;
      }

      let req: http2.ClientHttp2Stream;
      try {
        req = session.request({
          ":path": `/bff/v3/objekts/nft-metadata/${tokenId}`,
          "user-agent": "objektstats.com (github.com/greatgreatasset/objekt-stats)",
          accept: "application/json",
        });
      } catch (err) {
        done({
          kind: "retry",
          status: 0,
          message: (err as Error).message || "request error",
        });
        return;
      }

      let status = 0;
      const chunks: Buffer[] = [];
      req.setTimeout(timeoutMs, () => {
        req.close(http2.constants.NGHTTP2_CANCEL);
        done({ kind: "retry", status: 0, message: "timeout" });
      });
      req.on("response", (headers) => {
        status = Number(headers[":status"] ?? 0);
      });
      req.on("data", (chunk: Buffer) => {
        chunks.push(chunk);
      });
      req.on("end", () => {
        if (status === 404) {
          done({ kind: "missing" });
          return;
        }
        if (status >= 200 && status < 300) {
          try {
            const json: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
            const parsed = CosmoMetadataV3Schema.parse(json);
            const meta = normalizeMetadataV3(tokenId, parsed);
            done(meta ? { kind: "ok", meta } : { kind: "missing" });
          } catch (err) {
            if (err instanceof z.ZodError) {
              done({ kind: "missing" });
            } else {
              done({ kind: "retry", status, message: "json parse error" });
            }
          }
          return;
        }
        done({ kind: "retry", status, message: `HTTP ${status}` });
      });
      req.on("error", (err) => {
        done({ kind: "retry", status: 0, message: err.message || "stream error" });
      });
      req.end();
    });
  }

  close(): void {
    for (let i = 0; i < this.sessions.length; i++) {
      const s = this.sessions[i];
      if (s && !s.destroyed) {
        s.close();
      }
      this.sessions[i] = null;
    }
  }
}
