/**
 * COSMO Gravity On-Chain Decoder, Apollo SSR Parser, & Whale Analytics Engine
 *
 * Pure, Cloudflare-Workers-safe (zero eval/Function) module shared across:
 * - `packages/indexer` (dual-chain Polygon + Abstract historical backfill)
 * - `apps/web` (1-minute live cron sync, server queries, and interactive charts)
 */

export type GravityArtistId = "triples" | "artms";
export type GravityChain = "polygon" | "abstract" | "base";

export const ABSTRACT_GRAVITY_MIGRATION_ISO = "2025-04-18T11:24:00.000Z";
export const ABSTRACT_GRAVITY_MIGRATION_MS = Date.parse(
  ABSTRACT_GRAVITY_MIGRATION_ISO,
);
export const BASE_GRAVITY_MIGRATION_ISO = "2026-12-07T17:37:06.000Z";
export const BASE_GRAVITY_MIGRATION_MS = Date.parse(BASE_GRAVITY_MIGRATION_ISO);

export const GRAVITY_CONTRACTS = {
  BASE_GRAVITY: "0x06e4f92d6284d12848ff4fa2e9394236bdf2ec12",
  BASE_COMO: "0x15dce03f0e2e8bdb6f3b0e737cf7c38f7fea7f5b",
  ABSTRACT_GRAVITY: "0xf1a787da84af2a6e8227ad87112a21181b7b9b39",
  ABSTRACT_COMO: "0xd0ee3ba23a384a8eefd43f33a957ded60ed12706",
  POLYGON_GOVERNOR_TRIPLES: "0xc3e5ad11ae2f00c740e74b81f134426a3331d950",
  POLYGON_GOVERNOR_ARTMS: "0x8466e6e218f0fe438ac8f403f684451d20e59ee3",
} as const;

export const GRAVITY_TOPICS = {
  // Abstract unified Gravity contract (ERC-1155 COMO, 0 decimals)
  ABSTRACT_POLL_CREATED:
    "0x79fb617314647013123901234cea859ab2df200423a4048a35d9cf59437a9b64",
  ABSTRACT_VOTED:
    "0x0f066129e5902e103e22209fff5d12a79f07dc9ef7c78fe10ff64c741a20c8ec",
  ABSTRACT_REVEALED:
    "0xa02957988806bd9d30dcd2845b047aa4f45bede519fbd15ebafe428505b0900f",
  ABSTRACT_FINALIZED:
    "0x069cb9cf3066619f9a83be465993a22843ea7baba731ac97ac208899985dc007",
  // Polygon per-artist Governor contracts (ERC-20 COMO, 18 decimals)
  POLYGON_POLL_CREATED:
    "0xab0309b6731a34e8750174d3c2c9591a34a2bf0c1425a30b34122be08d050739",
  POLYGON_VOTED:
    "0x0f066129e5902e103e22209fff5d12a79f07dc9ef7c78fe10ff64c741a20c8ec",
  POLYGON_REVEALED:
    "0x7162321ecace9c982905ec8d8000eb292887b6befedc98e18dbb27fa95e752d7",
  POLYGON_FINALIZED:
    "0xb968440accd1ce5fa60b00de8bb8d8487eb2fda3c3701fb30fea3f69aa910a48",
} as const;

export const GRAVITY_SELECTORS = {
  // reveal(uint256 tokenId, uint256 pollId, (uint256 votedCandidateId, bytes32 salt)[] data, uint256 offset)
  ABSTRACT_REVEAL: "0x63cf5547",
  // reveal(uint256 pollId, (uint256 votedCandidateId, bytes32 salt)[] data, uint256 offset)
  POLYGON_REVEAL: "0x0f9acac6",
  // votesPerCandidates(uint256 tokenId, uint256 pollId) returns (uint256[])
  ABSTRACT_VOTES_PER_CANDIDATES: "0x28833187",
  // ERC-1155 balanceOf(address account, uint256 id) returns (uint256)
  ERC1155_BALANCE_OF: "0x00fdd58e",
} as const;

const ONE_E18 = 1_000_000_000_000_000_000n;

export function normalizeGravityArtistId(
  raw: string | null | undefined,
): GravityArtistId | null {
  if (!raw) return null;
  const lower = raw.trim().toLowerCase();
  if (lower === "triples") return "triples";
  if (lower === "artms") return "artms";
  return null;
}

export function getComoTokenId(artistId: GravityArtistId): number {
  return artistId === "artms" ? 2 : 1;
}

export function getArtistIdFromComoTokenId(
  tokenId: number,
): GravityArtistId | null {
  if (tokenId === 1) return "triples";
  if (tokenId === 2) return "artms";
  return null;
}

export function getGravityChainAt(dateIso: string | Date): GravityChain {
  const ms =
    dateIso instanceof Date ? dateIso.getTime() : Date.parse(dateIso);
  if (Number.isNaN(ms)) return "base";
  if (ms < ABSTRACT_GRAVITY_MIGRATION_MS) return "polygon";
  if (ms < BASE_GRAVITY_MIGRATION_MS) return "abstract";
  return "base";
}

/**
 * Resolves the exact on-chain poll ID for a COSMO poll across Polygon, Abstract, and Base.
 *
 * Matches verified Modhaus / Apollo historical ID rules:
 * - Abstract & Base: on-chain pollId always equals COSMO `pollCosmoId`.
 * - Polygon Gravity #2 ("Our First Grand Gravity"): on-chain pollIds sit 1 behind COSMO pollIds.
 * - Polygon Gravities <= #11: COSMO reused `pollCosmoId` directly on-chain.
 * - Polygon Gravities > #11: uses `pollIdOnChain`.
 */
export function resolveOnChainPollId(input: {
  chain: GravityChain;
  gravityCosmoId: number;
  pollCosmoId: number;
  pollIdOnChain: number;
}): number {
  if (input.chain === "abstract" || input.chain === "base") {
    return input.pollCosmoId;
  }
  if (input.gravityCosmoId === 2) {
    return input.pollCosmoId - 1;
  }
  if (input.gravityCosmoId <= 11) {
    return input.pollCosmoId;
  }
  return input.pollIdOnChain;
}

// ---------------------------------------------------------------------------
// On-chain EVM Log & Calldata Decoders (zero external ABI dependencies)
// ---------------------------------------------------------------------------

function strip0x(hex: string): string {
  return hex.startsWith("0x") || hex.startsWith("0X") ? hex.slice(2) : hex;
}

function readWordBigInt(hexNoPrefix: string, wordIndex: number): bigint {
  const start = wordIndex * 64;
  if (start + 64 > hexNoPrefix.length) return 0n;
  return BigInt("0x" + hexNoPrefix.slice(start, start + 64));
}

function readWordAddress(hexNoPrefix: string, wordIndex: number): string {
  const start = wordIndex * 64;
  if (start + 64 > hexNoPrefix.length) {
    return "0x0000000000000000000000000000000000000000";
  }
  return ("0x" + hexNoPrefix.slice(start + 24, start + 64)).toLowerCase();
}

export interface DecodedAbstractVoteLog {
  tokenId: number;
  pollId: number;
  voter: string;
  comoAmount: number;
  commitHash: string;
}

export function decodeAbstractVotedLog(log: {
  topics: string[];
  data: string;
}): DecodedAbstractVoteLog | null {
  if (
    log.topics.length < 3 ||
    log.topics[0]!.toLowerCase() !== GRAVITY_TOPICS.ABSTRACT_VOTED
  ) {
    return null;
  }
  const data = strip0x(log.data);
  if (data.length < 192) return null;
  const tokenId = Number(BigInt(log.topics[1]!));
  const pollId = Number(BigInt(log.topics[2]!));
  const voter = readWordAddress(data, 0);
  const rawAmount = readWordBigInt(data, 1);
  const comoAmount = Number(rawAmount);
  const commitHash = "0x" + data.slice(128, 192).toLowerCase();
  if (!Number.isSafeInteger(comoAmount) || comoAmount < 0) return null;
  return { tokenId, pollId, voter, comoAmount, commitHash };
}

export interface DecodedPolygonVoteLog {
  pollId: number;
  voteIndex: number;
  voter: string;
  comoAmount: number;
  commitHash: string;
}

export function decodePolygonVotedLog(log: {
  topics: string[];
  data: string;
}): DecodedPolygonVoteLog | null {
  if (
    log.topics.length < 2 ||
    log.topics[0]!.toLowerCase() !== GRAVITY_TOPICS.POLYGON_VOTED
  ) {
    return null;
  }
  const data = strip0x(log.data);
  if (data.length < 256) return null;
  const pollId = Number(BigInt(log.topics[1]!));
  const voteIndex = Number(readWordBigInt(data, 0));
  const voter = readWordAddress(data, 1);
  const rawWei = readWordBigInt(data, 2);
  // Polygon COMO is 18-decimal ERC-20; divide cleanly with rounding for dust
  const comoBig = (rawWei + ONE_E18 / 2n) / ONE_E18;
  const comoAmount = Number(comoBig);
  const commitHash = "0x" + data.slice(192, 256).toLowerCase();
  if (!Number.isSafeInteger(comoAmount) || comoAmount < 0) return null;
  return { pollId, voteIndex, voter, comoAmount, commitHash };
}

export interface DecodedAbstractReveal {
  tokenId: number;
  pollId: number;
  offset: number;
  candidateIds: number[];
}

/**
 * Decodes Abstract Gravity `reveal(uint256 tokenId, uint256 pollId, (uint256, bytes32)[] data, uint256 offset)`.
 */
export function decodeAbstractRevealCalldata(
  inputHex: string,
): DecodedAbstractReveal | null {
  if (!inputHex || inputHex.length < 10) return null;
  const selector = inputHex.slice(0, 10).toLowerCase();
  if (selector !== GRAVITY_SELECTORS.ABSTRACT_REVEAL) return null;
  const body = inputHex.slice(10);
  if (body.length < 4 * 64) return null;

  const tokenId = Number(readWordBigInt(body, 0));
  const pollId = Number(readWordBigInt(body, 1));
  const arrayByteOffset = Number(readWordBigInt(body, 2));
  const offset = Number(readWordBigInt(body, 3));

  const arrayWordStart = Math.floor(arrayByteOffset / 32);
  if (arrayByteOffset !== 128 || arrayWordStart * 64 + 64 > body.length ||
      ![tokenId, pollId, offset].every(Number.isSafeInteger)) return null;
  const length = Number(readWordBigInt(body, arrayWordStart));
  if (!Number.isFinite(length) || length < 0 || length > 10_000) return null;

  const candidateIds: number[] = [];
  for (let i = 0; i < length; i++) {
    const tupleWord = arrayWordStart + 1 + i * 2;
    if ((tupleWord + 2) * 64 > body.length) return null;
    const candidate = Number(readWordBigInt(body, tupleWord));
    if (!Number.isSafeInteger(candidate)) return null;
    candidateIds.push(candidate);
  }

  return { tokenId, pollId, offset, candidateIds };
}

export interface DecodedPolygonReveal {
  pollId: number;
  offset: number;
  candidateIds: number[];
}

/**
 * Decodes Polygon Governor `reveal(uint256 pollId, (uint256, bytes32)[] data, uint256 offset)`.
 */
export function decodePolygonRevealCalldata(
  inputHex: string,
): DecodedPolygonReveal | null {
  if (!inputHex || inputHex.length < 10) return null;
  const selector = inputHex.slice(0, 10).toLowerCase();
  if (selector !== GRAVITY_SELECTORS.POLYGON_REVEAL) return null;
  const body = inputHex.slice(10);
  if (body.length < 3 * 64) return null;

  const pollId = Number(readWordBigInt(body, 0));
  const arrayByteOffset = Number(readWordBigInt(body, 1));
  const offset = Number(readWordBigInt(body, 2));

  const arrayWordStart = Math.floor(arrayByteOffset / 32);
  if (arrayWordStart * 64 + 64 > body.length) return null;
  const length = Number(readWordBigInt(body, arrayWordStart));
  if (!Number.isFinite(length) || length < 0 || length > 10_000) return null;

  const candidateIds: number[] = [];
  for (let i = 0; i < length; i++) {
    const tupleWord = arrayWordStart + 1 + i * 2;
    if ((tupleWord + 2) * 64 > body.length) break;
    candidateIds.push(Number(readWordBigInt(body, tupleWord)));
  }

  return { pollId, offset, candidateIds };
}

export function decodeVotesPerCandidatesResult(resultHex: string): number[] {
  const body = strip0x(resultHex);
  if (body.length < 128) return [];
  const offsetWords = Number(readWordBigInt(body, 0)) / 32;
  if (!Number.isInteger(offsetWords) || offsetWords < 0) return [];
  const len = Number(readWordBigInt(body, offsetWords));
  if (!Number.isFinite(len) || len < 0 || len > 500) return [];
  const out: number[] = [];
  for (let i = 0; i < len; i++) {
    out.push(Number(readWordBigInt(body, offsetWords + 1 + i)));
  }
  return out;
}

export function encodeVotesPerCandidatesCall(
  tokenId: number,
  pollId: number,
): string {
  const t = BigInt(tokenId).toString(16).padStart(64, "0");
  const p = BigInt(pollId).toString(16).padStart(64, "0");
  return `${GRAVITY_SELECTORS.ABSTRACT_VOTES_PER_CANDIDATES}${t}${p}`;
}

export function encodeErc1155BalanceOfCall(
  walletAddress: string,
  tokenId: number,
): string {
  const addr = walletAddress.toLowerCase().replace(/^0x/, "").padStart(64, "0");
  const id = BigInt(tokenId).toString(16).padStart(64, "0");
  return `${GRAVITY_SELECTORS.ERC1155_BALANCE_OF}${addr}${id}`;
}

// ---------------------------------------------------------------------------
// Safe Zero-Eval Seroval Parser for Apollo SSR Gravity HTML
// ---------------------------------------------------------------------------

class SerovalCursor {
  pos: number;
  readonly src: string;
  readonly refs: Map<number, unknown>;

  constructor(src: string, startPos = 0, refs = new Map<number, unknown>()) {
    this.src = src;
    this.pos = startPos;
    this.refs = refs;
  }

  skipWs(): void {
    while (this.pos < this.src.length) {
      const ch = this.src.charCodeAt(this.pos);
      if (ch === 32 || ch === 9 || ch === 10 || ch === 13) {
        this.pos++;
      } else {
        break;
      }
    }
  }

  peek(): string {
    return this.src[this.pos] ?? "";
  }

  startsWith(s: string): boolean {
    return this.src.startsWith(s, this.pos);
  }

  parseValue(depth = 0): unknown {
    if (depth > 40) return null;
    this.skipWs();
    if (this.pos >= this.src.length) return undefined;

    // Handle $R[n]=expr or $R[n] reference
    if (this.startsWith("$R[")) {
      const closeIdx = this.src.indexOf("]", this.pos + 3);
      if (closeIdx > this.pos + 3) {
        const keyRaw = this.src.slice(this.pos + 3, closeIdx);
        const refId = /^\d+$/.test(keyRaw) ? Number(keyRaw) : -1;
        this.pos = closeIdx + 1;
        this.skipWs();
        if (this.peek() === "=") {
          this.pos++;
          const val = this.parseValue(depth + 1);
          if (refId >= 0) this.refs.set(refId, val);
          return val;
        }
        return refId >= 0 ? this.refs.get(refId) : undefined;
      }
    }

    const ch = this.peek();

    if (ch === "{") return this.parseObject(depth + 1);
    if (ch === "[") return this.parseArray(depth + 1);
    if (ch === '"' || ch === "'") return this.parseString();

    if (this.startsWith("new Date(")) {
      this.pos += "new Date(".length;
      const inner = this.parseValue(depth + 1);
      this.skipWs();
      if (this.peek() === ")") this.pos++;
      if (typeof inner === "string") return inner;
      if (typeof inner === "number") return new Date(inner).toISOString();
      return null;
    }

    if (this.startsWith("void 0")) {
      this.pos += 6;
      return undefined;
    }
    if (this.startsWith("!0")) {
      this.pos += 2;
      return true;
    }
    if (this.startsWith("!1")) {
      this.pos += 2;
      return false;
    }
    if (this.startsWith("true")) {
      this.pos += 4;
      return true;
    }
    if (this.startsWith("false")) {
      this.pos += 5;
      return false;
    }
    if (this.startsWith("null")) {
      this.pos += 4;
      return null;
    }
    if (this.startsWith("undefined")) {
      this.pos += 9;
      return undefined;
    }
    if (this.startsWith("NaN")) {
      this.pos += 3;
      return NaN;
    }
    if (this.startsWith("Infinity")) {
      this.pos += 8;
      return Infinity;
    }

    if (ch === "-" || (ch >= "0" && ch <= "9")) {
      return this.parseNumber();
    }

    // Fallback: skip unknown constructor/identifier expression cleanly up to delimiter
    const start = this.pos;
    let parens = 0;
    while (this.pos < this.src.length) {
      const c = this.src[this.pos]!;
      if (c === "(") parens++;
      else if (c === ")") {
        if (parens === 0) break;
        parens--;
      } else if (parens === 0 && (c === "," || c === "}" || c === "]")) {
        break;
      }
      this.pos++;
    }
    return this.src.slice(start, this.pos).trim();
  }

  parseString(): string {
    const quote = this.src[this.pos++];
    let out = "";
    while (this.pos < this.src.length) {
      const ch = this.src[this.pos++]!;
      if (ch === quote) break;
      if (ch === "\\" && this.pos < this.src.length) {
        const esc = this.src[this.pos++]!;
        switch (esc) {
          case "n":
            out += "\n";
            break;
          case "r":
            out += "\r";
            break;
          case "t":
            out += "\t";
            break;
          case '"':
          case "'":
          case "\\":
          case "/":
            out += esc;
            break;
          case "x": {
            const hex = this.src.slice(this.pos, this.pos + 2);
            if (/^[0-9a-fA-F]{2}$/.test(hex)) {
              out += String.fromCharCode(parseInt(hex, 16));
              this.pos += 2;
            }
            break;
          }
          case "u": {
            const hex = this.src.slice(this.pos, this.pos + 4);
            if (/^[0-9a-fA-F]{4}$/.test(hex)) {
              out += String.fromCharCode(parseInt(hex, 16));
              this.pos += 4;
            }
            break;
          }
          default:
            out += esc;
            break;
        }
      } else {
        out += ch;
      }
    }
    return out;
  }

  parseNumber(): number {
    const start = this.pos;
    if (this.peek() === "-") this.pos++;
    while (this.pos < this.src.length) {
      const c = this.src[this.pos]!;
      if ((c >= "0" && c <= "9") || c === "." || c === "e" || c === "E" || c === "+" || c === "-") {
        if ((c === "+" || c === "-") && this.pos > start && this.src[this.pos - 1] !== "e" && this.src[this.pos - 1] !== "E") {
          break;
        }
        this.pos++;
      } else {
        break;
      }
    }
    const raw = this.src.slice(start, this.pos);
    // Handle trailing BigInt 'n' suffix in seroval if encountered
    if (this.peek() === "n") this.pos++;
    return Number(raw);
  }

  parseArray(depth: number): unknown[] {
    this.pos++; // skip '['
    const arr: unknown[] = [];
    while (this.pos < this.src.length) {
      this.skipWs();
      if (this.peek() === "]") {
        this.pos++;
        break;
      }
      if (this.peek() === ",") {
        this.pos++;
        continue;
      }
      arr.push(this.parseValue(depth));
      this.skipWs();
      if (this.peek() === ",") this.pos++;
    }
    return arr;
  }

  parseObject(depth: number): Record<string, unknown> {
    this.pos++; // skip '{'
    const obj: Record<string, unknown> = {};
    while (this.pos < this.src.length) {
      this.skipWs();
      if (this.peek() === "}") {
        this.pos++;
        break;
      }
      if (this.peek() === ",") {
        this.pos++;
        continue;
      }

      let key: string;
      if (this.peek() === '"' || this.peek() === "'") {
        key = this.parseString();
      } else {
        const keyStart = this.pos;
        while (this.pos < this.src.length) {
          const c = this.src[this.pos]!;
          if (c === ":" || c === "}" || c === "," || c === " " || c === "\n") {
            break;
          }
          this.pos++;
        }
        key = this.src.slice(keyStart, this.pos).trim();
      }

      this.skipWs();
      if (this.peek() !== ":") {
        // Recover from unexpected token inside object
        while (this.pos < this.src.length && this.peek() !== "," && this.peek() !== "}") {
          this.pos++;
        }
        continue;
      }
      this.pos++; // skip ':'
      const val = this.parseValue(depth);
      if (key) obj[key] = val;
      this.skipWs();
      if (this.peek() === ",") this.pos++;
    }
    return obj;
  }
}

export interface ParsedApolloGravityListItem {
  cosmoId: number;
  artistId: GravityArtistId;
  title: string;
  description: string | null;
  bannerImageUrl: string | null;
  gravityType: string;
  pollType: string;
  startAt: string;
  endAt: string;
  pollStartAt: string | null;
  pollEndAt: string | null;
}

function cleanText(val: unknown): string | null {
  if (typeof val !== "string") return null;
  const cleaned = val.replace(/\s+/g, " ").trim();
  return cleaned.length > 0 ? cleaned : null;
}

function toIsoOrNull(val: unknown): string | null {
  if (typeof val !== "string" || !val.trim()) return null;
  const ms = Date.parse(val);
  if (Number.isNaN(ms)) return null;
  return new Date(ms).toISOString();
}

/**
 * Extracts active & past Gravity summary cards from Apollo's SSR `/gravity` HTML.
 */
export function parseApolloGravityListHtml(
  html: string,
): ParsedApolloGravityListItem[] {
  const byId = new Map<number, ParsedApolloGravityListItem>();
  const re = /\{id:\d+,artist:"([^"]+)",cosmoId:(\d+),title:/g;

  for (const match of html.matchAll(re)) {
    const startIdx = match.index;
    if (startIdx === undefined) continue;
    const cursor = new SerovalCursor(html, startIdx);
    const parsed = cursor.parseValue() as Record<string, unknown> | null;
    if (!parsed || typeof parsed !== "object") continue;

    const artistId = normalizeGravityArtistId(String(parsed.artist ?? ""));
    if (!artistId) continue;

    const cosmoId = Number(parsed.cosmoId);
    if (!Number.isInteger(cosmoId) || cosmoId <= 0) continue;

    const title = cleanText(parsed.title);
    const startAt = toIsoOrNull(parsed.startDate);
    const endAt = toIsoOrNull(parsed.endDate);
    if (!title || !startAt || !endAt) continue;

    if (!byId.has(cosmoId)) {
      byId.set(cosmoId, {
        cosmoId,
        artistId,
        title,
        description: cleanText(parsed.description),
        bannerImageUrl:
          typeof parsed.image === "string" && parsed.image.trim()
            ? parsed.image.trim()
            : null,
        gravityType:
          typeof parsed.gravityType === "string" && parsed.gravityType
            ? parsed.gravityType
            : "event-gravity",
        pollType:
          typeof parsed.pollType === "string" && parsed.pollType
            ? parsed.pollType
            : "single-poll",
        startAt,
        endAt,
        pollStartAt: toIsoOrNull(parsed.pollStartDate),
        pollEndAt: toIsoOrNull(parsed.pollEndDate),
      });
    }
  }

  return Array.from(byId.values()).sort((a, b) => b.cosmoId - a.cosmoId);
}

export interface ParsedApolloOfficialVoteResult {
  rank: number;
  choiceName: string;
  choiceImageUrl: string | null;
  comoUsed: number;
}

export interface ParsedApolloPollChoice {
  candidateId: number;
  cosmoChoiceId: string;
  title: string;
  description: string | null;
  imageUrl: string | null;
  slotChoiceNames?: string[];
}

export interface ParsedApolloPoll {
  cosmoPollId: number;
  pollIdOnChain: number;
  indexInGravity: number;
  title: string;
  pollType: string;
  imageUrl: string | null;
  startAt: string;
  endAt: string;
  revealAt: string | null;
  finalized: boolean;
  officialTotalComo: number | null;
  officialResults: ParsedApolloOfficialVoteResult[];
  choices: ParsedApolloPollChoice[];
}

export interface ParsedApolloGravityDetail {
  cosmoId: number;
  artistId: GravityArtistId;
  title: string;
  description: string | null;
  bannerImageUrl: string | null;
  gravityType: string;
  pollType: string;
  startAt: string;
  endAt: string;
  chain: GravityChain;
  polls: ParsedApolloPoll[];
  selectedPollId: number | null;
  nicknames?: Array<{ wallet: string; nickname: string }>;
}

/**
 * Parses a full Apollo `/gravity/{artist}/{id}` (or `?poll={pollId}`) SSR HTML page
 * to extract Gravity metadata, ALL polls in the Gravity, official COSMO results,
 * and the selected poll's exact 0-indexed `choices[]` (matching on-chain `candidateId`).
 */
export function parseApolloGravityDetailHtml(
  html: string,
  expectedCosmoId?: number,
): ParsedApolloGravityDetail | null {
  // Locate the main COSMO Gravity object containing `entireStartDate` and `polls:`
  const entireStartRe =
    /\{id:(\d+),artist:"([^"]+)",title:"(?:[^"\\]|\\.)*",description:/g;
  let gravityObj: Record<string, unknown> | null = null;

  for (const m of html.matchAll(entireStartRe)) {
    const startIdx = m.index;
    if (startIdx === undefined) continue;
    const idNum = Number(m[1]);
    if (expectedCosmoId !== undefined && idNum !== expectedCosmoId) continue;

    // Quickly verify this object has `entireStartDate` nearby before parsing
    const probe = html.slice(startIdx, startIdx + 2500);
    if (!probe.includes("entireStartDate:")) continue;

    const cursor = new SerovalCursor(html, startIdx);
    const parsed = cursor.parseValue() as Record<string, unknown> | null;
    if (parsed && typeof parsed === "object" && Array.isArray(parsed.polls)) {
      gravityObj = parsed;
      break;
    }
  }

  if (!gravityObj) return null;

  const cosmoId = Number(gravityObj.id);
  const artistId = normalizeGravityArtistId(String(gravityObj.artist ?? ""));
  const title = cleanText(gravityObj.title);
  const startAt = toIsoOrNull(gravityObj.entireStartDate);
  const endAt = toIsoOrNull(gravityObj.entireEndDate);

  if (!Number.isInteger(cosmoId) || !artistId || !title || !startAt || !endAt) {
    return null;
  }

  const chain = getGravityChainAt(endAt);

  // Extract loader's `polls` list (cosmoId, title, startDate, endDate) in case gravity.polls is partial
  const rawPolls = Array.isArray(gravityObj.polls) ? gravityObj.polls : [];
  const pollsById = new Map<number, ParsedApolloPoll>();

  for (const rawP of rawPolls) {
    if (!rawP || typeof rawP !== "object") continue;
    const p = rawP as Record<string, unknown>;
    const cosmoPollId = Number(p.id);
    if (!Number.isInteger(cosmoPollId) || cosmoPollId <= 0) continue;

    const pStart = toIsoOrNull(p.startDate) ?? startAt;
    const pEnd = toIsoOrNull(p.endDate) ?? endAt;
    const pReveal = toIsoOrNull(p.revealDate);
    const pollIdOnChain = Number.isFinite(Number(p.pollIdOnChain))
      ? Number(p.pollIdOnChain)
      : 0;
    const indexInGravity = Number.isFinite(Number(p.indexInGravity))
      ? Number(p.indexInGravity)
      : pollsById.size + 1;

    const officialResults: ParsedApolloOfficialVoteResult[] = [];
    let officialTotalComo: number | null = null;

    if (p.result && typeof p.result === "object") {
      const resObj = p.result as Record<string, unknown>;
      if (typeof resObj.totalComoUsed === "number" && Number.isFinite(resObj.totalComoUsed)) {
        officialTotalComo = Math.round(resObj.totalComoUsed);
      }
      if (Array.isArray(resObj.voteResults)) {
        for (const vr of resObj.voteResults) {
          if (!vr || typeof vr !== "object") continue;
          const vrObj = vr as Record<string, unknown>;
          const rank = Number(vrObj.rank) || officialResults.length + 1;
          if (vrObj.votedChoice && typeof vrObj.votedChoice === "object") {
            const vc = vrObj.votedChoice as Record<string, unknown>;
            const name = cleanText(vc.choiceName);
            const comoUsed = Number(vc.comoUsed);
            if (name && Number.isFinite(comoUsed)) {
              officialResults.push({
                rank,
                choiceName: name,
                choiceImageUrl:
                  typeof vc.choiceImageUrl === "string" ? vc.choiceImageUrl : null,
                comoUsed: Math.round(comoUsed),
              });
            }
          } else if (Array.isArray(vrObj.votedSlots) && vrObj.votedSlots.length > 0) {
            // Combination poll slot-grouped result
            const slots = vrObj.votedSlots as Array<Record<string, unknown>>;
            const label = slots
              .map((s) => `${cleanText(s.slotName) ?? ""}:${cleanText(s.slotChoiceName) ?? ""}`)
              .join(" / ");
            const comoUsed = Number(slots[0]?.comoUsed ?? 0);
            const img =
              typeof slots[0]?.slotChoiceCardImageUrl === "string"
                ? slots[0].slotChoiceCardImageUrl
                : null;
            if (label) {
              officialResults.push({
                rank,
                choiceName: label,
                choiceImageUrl: img,
                comoUsed: Math.round(comoUsed),
              });
            }
          }
        }
      }
    }

    pollsById.set(cosmoPollId, {
      cosmoPollId,
      pollIdOnChain,
      indexInGravity,
      title: cleanText(p.title) ?? `Poll ${indexInGravity}`,
      pollType:
        typeof p.type === "string" && p.type
          ? p.type
          : typeof gravityObj.pollType === "string"
            ? gravityObj.pollType
            : "single-poll",
      imageUrl: typeof p.imageUrl === "string" && p.imageUrl ? p.imageUrl : null,
      startAt: pStart,
      endAt: pEnd,
      revealAt: pReveal,
      finalized: Boolean(p.finalized),
      officialTotalComo,
      officialResults,
      choices: [],
    });
  }

  // Parse the streamed `pollDetail` object containing exact 0-indexed `choices[]`
  // Pattern: `{id:<pollId>,artist:"...",pollIdOnChain:...,gravityId:<cosmoId>,type:...,choices:[...]}`
  let selectedPollId: number | null = null;
  const pollDetailRe = /\{id:(\d+),artist:"([^"]+)",pollIdOnChain:(\d+),gravityId:(\d+),type:/g;

  for (const m of html.matchAll(pollDetailRe)) {
    const startIdx = m.index;
    if (startIdx === undefined) continue;
    const gId = Number(m[4]);
    if (gId !== cosmoId) continue;

    const cursor = new SerovalCursor(html, startIdx);
    const detail = cursor.parseValue() as Record<string, unknown> | null;
    if (!detail || !Array.isArray(detail.choices)) continue;

    const pId = Number(detail.id);
    selectedPollId = pId;

    // Build optional slot-choice name lookup for combination polls
    const slotChoiceNameById = new Map<string, string>();
    const choiceIdToSlotNames = new Map<string, string[]>();
    if (detail.pollViewMetadata && typeof detail.pollViewMetadata === "object") {
      const pvm = detail.pollViewMetadata as Record<string, unknown>;
      if (Array.isArray(pvm.slotChoices)) {
        for (const sc of pvm.slotChoices) {
          if (sc && typeof sc === "object") {
            const scObj = sc as Record<string, unknown>;
            const sid = String(scObj.id ?? "");
            const sname = cleanText(scObj.name) ?? cleanText(scObj.alias) ?? sid;
            if (sid) slotChoiceNameById.set(sid, sname);
          }
        }
      }
      if (Array.isArray(pvm.choiceIdToSlotChoicesMapTable)) {
        for (const row of pvm.choiceIdToSlotChoicesMapTable) {
          if (row && typeof row === "object") {
            const rObj = row as Record<string, unknown>;
            const cid = String(rObj.choiceId ?? "");
            const scIds = Array.isArray(rObj.slotChoiceIds)
              ? rObj.slotChoiceIds.map((x) => String(x))
              : [];
            if (cid && scIds.length > 0) {
              choiceIdToSlotNames.set(
                cid,
                scIds.map((id) => slotChoiceNameById.get(id) ?? id),
              );
            }
          }
        }
      }
    }

    const choices: ParsedApolloPollChoice[] = [];
    for (let i = 0; i < detail.choices.length; i++) {
      const rawC = detail.choices[i];
      if (!rawC || typeof rawC !== "object") continue;
      const c = rawC as Record<string, unknown>;
      const cid = String(c.id ?? i);
      const cTitle = cleanText(c.title) ?? cid;
      const cDesc = cleanText(c.description);
      const cImg =
        typeof c.txImageUrl === "string" && c.txImageUrl
          ? c.txImageUrl
          : Array.isArray(c.txImagePairUrls) && typeof c.txImagePairUrls[0] === "string"
            ? c.txImagePairUrls[0]
            : null;
      choices.push({
        candidateId: i,
        cosmoChoiceId: cid,
        title: cTitle,
        description: cDesc,
        imageUrl: cImg,
        slotChoiceNames: choiceIdToSlotNames.get(cid),
      });
    }

    const existingPoll = pollsById.get(pId);
    if (existingPoll) {
      existingPoll.choices = choices;
    } else {
      pollsById.set(pId, {
        cosmoPollId: pId,
        pollIdOnChain: Number(detail.pollIdOnChain) || 0,
        indexInGravity: Number(detail.indexInGravity) || 1,
        title: cleanText(detail.title) ?? title,
        pollType: typeof detail.type === "string" ? detail.type : "single-poll",
        imageUrl: typeof detail.imageUrl === "string" ? detail.imageUrl : null,
        startAt: toIsoOrNull(detail.startDate) ?? startAt,
        endAt: toIsoOrNull(detail.endDate) ?? endAt,
        revealAt: toIsoOrNull(detail.revealDate),
        finalized: Boolean(detail.finalized),
        officialTotalComo: null,
        officialResults: [],
        choices,
      });
    }
  }

  // Also capture multi-day polls listed in Apollo's route loader `polls: [{cosmoId, title, startDate, endDate}]`
  // (Older Polygon Grand Gravities like Gravity #2 and #3 only put Day 1 in `gravity.polls`
  // while Apollo's loader lists all days so each day can be fetched via `?poll={cosmoId}`.)
  const loaderPollRe = /\{cosmoId:(\d+),title:"(?:[^"\\]|\\.)*",startDate:/g;
  for (const m of html.matchAll(loaderPollRe)) {
    const startIdx = m.index;
    if (startIdx === undefined) continue;
    const cursor = new SerovalCursor(html, startIdx);
    const lp = cursor.parseValue() as Record<string, unknown> | null;
    if (!lp || typeof lp !== "object") continue;
    // Skip gravity list cards which also have `artist:` / `gravityType:`
    if ("artist" in lp || "gravityType" in lp) continue;
    const lpId = Number(lp.cosmoId);
    if (!Number.isInteger(lpId) || lpId <= 0 || pollsById.has(lpId)) continue;
    const lpStart = toIsoOrNull(lp.startDate) ?? startAt;
    const lpEnd = toIsoOrNull(lp.endDate) ?? endAt;
    pollsById.set(lpId, {
      cosmoPollId: lpId,
      pollIdOnChain: 0,
      indexInGravity: pollsById.size + 1,
      title: cleanText(lp.title) ?? `Poll ${pollsById.size + 1}`,
      pollType:
        typeof gravityObj.pollType === "string" && gravityObj.pollType
          ? gravityObj.pollType
          : "single-poll",
      imageUrl: null,
      startAt: lpStart,
      endAt: lpEnd,
      revealAt: null,
      finalized: Date.parse(lpEnd) < Date.now(),
      officialTotalComo: null,
      officialResults: [],
      choices: [],
    });
  }

  // Harvest embedded COSMO leaderboard nicknames (works for both Polygon and Abstract gravities!)
  const embeddedNicknames: Array<{ wallet: string; nickname: string }> = [];
  if (gravityObj.leaderboard && typeof gravityObj.leaderboard === "object") {
    const lb = gravityObj.leaderboard as Record<string, unknown>;
    if (Array.isArray(lb.userRanking)) {
      for (const entry of lb.userRanking) {
        if (!entry || typeof entry !== "object") continue;
        const user = (entry as Record<string, unknown>).user;
        if (!user || typeof user !== "object") continue;
        const u = user as Record<string, unknown>;
        const addr = typeof u.address === "string" ? u.address.trim().toLowerCase() : "";
        const nick = typeof u.nickname === "string" ? u.nickname.trim() : "";
        if (/^0x[a-f0-9]{40}$/.test(addr) && nick) {
          embeddedNicknames.push({ wallet: addr, nickname: nick });
        }
      }
    }
  }

  const polls = Array.from(pollsById.values()).sort(
    (a, b) => a.indexInGravity - b.indexInGravity || a.cosmoPollId - b.cosmoPollId,
  );

  return {
    cosmoId,
    artistId,
    title,
    description: cleanText(gravityObj.description),
    bannerImageUrl:
      typeof gravityObj.bannerImageUrl === "string" && gravityObj.bannerImageUrl
        ? gravityObj.bannerImageUrl
        : null,
    gravityType:
      typeof gravityObj.type === "string" && gravityObj.type
        ? gravityObj.type
        : "event-gravity",
    pollType:
      typeof gravityObj.pollType === "string" && gravityObj.pollType
        ? gravityObj.pollType
        : "single-poll",
    startAt,
    endAt,
    chain,
    polls,
    selectedPollId,
    nicknames: embeddedNicknames,
  };
}

// ---------------------------------------------------------------------------
// Member Matching for Member-Selection / Unit / Combination Gravities
// ---------------------------------------------------------------------------

export interface GravityMemberRef {
  id: string;
  artistId: string;
  code: string; // e.g. "S1", "S5", "A1"
  name: string; // e.g. "Seoyeon", "Yooyeon", "HeeJin"
  cosmoName: string;
}

export interface CandidateMemberMatch {
  /** Set ONLY when this candidate represents a single solo member */
  primaryMemberId: string | null;
  /** All distinct members represented in this choice (solo or pair/unit) */
  memberIds: string[];
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function normalizeMemberToken(s: string): string {
  return s
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]/g, "");
}

/**
 * Matches a Gravity poll candidate label/choiceId/slot-names to our tracked artist members.
 * Uses strict token/word-boundary checks so song titles or unrelated words never false-match.
 */
export function matchCandidateMembers(
  choiceTitle: string,
  cosmoChoiceId: string | null | undefined,
  artistId: string,
  members: readonly GravityMemberRef[],
  slotChoiceNames?: readonly string[],
): CandidateMemberMatch {
  const artistMembers = members.filter(
    (m) => m.artistId.toLowerCase() === artistId.toLowerCase(),
  );
  if (artistMembers.length === 0) {
    return { primaryMemberId: null, memberIds: [] };
  }

  const byNormName = new Map<string, string>();
  const byCode = new Map<string, string>();
  for (const m of artistMembers) {
    byNormName.set(normalizeMemberToken(m.name), m.id);
    byNormName.set(normalizeMemberToken(m.cosmoName), m.id);
    byCode.set(m.code.toUpperCase(), m.id);
  }

  const matched = new Set<string>();

  // 1. Check explicit combination-poll slotChoiceNames first (highest confidence)
  if (slotChoiceNames && slotChoiceNames.length > 0) {
    for (const raw of slotChoiceNames) {
      const norm = normalizeMemberToken(raw);
      const id = byNormName.get(norm) ?? byCode.get(raw.trim().toUpperCase());
      if (id) matched.add(id);
    }
  }

  // 2. Direct exact match of entire choice title or choiceId (e.g. "Yooyeon", "S5 Yooyeon", "Kim Lip")
  const normTitle = normalizeMemberToken(choiceTitle);
  const direct = byNormName.get(normTitle);
  if (direct) {
    return { primaryMemberId: direct, memberIds: [direct] };
  }

  // Match exact solo prefixed formats like "S5 Yooyeon", "S05 Yooyeon", "[S5] Yooyeon"
  // (Only short-circuit when the remainder IS that same member's name so pair titles like
  // "S4-EVOLution, S2-LOVElution" are never misclassified as solo!)
  const prefixedSolo = /^\s*\[?([SA])0?(\d{1,2})\]?[\s._:\-/]+(.+)$/i.exec(
    choiceTitle.trim(),
  );
  if (prefixedSolo) {
    const code = `${prefixedSolo[1]!.toUpperCase()}${Number(prefixedSolo[2])}`;
    const restNorm = normalizeMemberToken(prefixedSolo[3]!);
    const byC = byCode.get(code);
    const byN = byNormName.get(restNorm);
    if (byC && byN && byN === byC) {
      return { primaryMemberId: byC, memberIds: [byC] };
    }
  }

  // 3. Extract explicit member codes (S1..S24, A1..A5) with word boundaries (e.g. "AAA:S7 KRE:S1", "S2+S6")
  const combinedSource = `${choiceTitle} ${cosmoChoiceId ?? ""}`;
  for (const codeMatch of combinedSource.matchAll(/\b([SA])0?(\d{1,2})\b/gi)) {
    const code = `${codeMatch[1]!.toUpperCase()}${Number(codeMatch[2])}`;
    const id = byCode.get(code);
    if (id) matched.add(id);
  }

  // 4. Word-boundary search for member names (only when title is short or separated like "Yooyeon & Nakyoung", "HeeJin / Kim Lip")
  const cleanForWords = choiceTitle
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
  for (const m of artistMembers) {
    const variants = Array.from(new Set([m.name, m.cosmoName])).filter(
      (v) => v.length >= 3,
    );
    for (const v of variants) {
      const re = new RegExp(`(^|[^a-zA-Z0-9])${escapeRegExp(v)}([^a-zA-Z0-9]|$)`, "i");
      if (re.test(cleanForWords)) {
        matched.add(m.id);
      }
    }
  }

  const memberIds = Array.from(matched);
  // Only set primaryMemberId if the choice title clearly represents that single solo member
  // (avoid tagging e.g. "AAA:S7 KRE:S1" or a 2-member unit as a solo member)
  let primaryMemberId: string | null = null;
  if (memberIds.length === 1) {
    const m = artistMembers.find((x) => x.id === memberIds[0]);
    if (m) {
      const stripped = choiceTitle
        .replace(/\b[SA]0?\d{1,2}\b/gi, "")
        .replace(new RegExp(escapeRegExp(m.name), "gi"), "")
        .replace(new RegExp(escapeRegExp(m.cosmoName), "gi"), "")
        .replace(/[\s\-_.:()[\]/&+]+/g, "")
        .trim();
      // If nothing else substantial remains in the label (e.g. "S5 Yooyeon", "Yooyeon", "S5"), it's a solo member candidate!
      if (stripped.length <= 2) {
        primaryMemberId = memberIds[0]!;
      }
    }
  }

  return { primaryMemberId, memberIds };
}

// ---------------------------------------------------------------------------
// Pure Poll, Whale Concentration, Timeline, & Correlation Analytics
// ---------------------------------------------------------------------------

export interface RawGravityVoteInput {
  txHash: string;
  logIndex: number;
  blockNumber: number;
  votedAt: string; // ISO
  voter: string; // lowercase 0x
  comoAmount: number;
  candidateId: number | null;
}

export interface CandidateDescriptorInput {
  candidateId: number;
  cosmoChoiceId?: string | null;
  title: string;
  description?: string | null;
  imageUrl?: string | null;
  memberId?: string | null;
  memberIds?: string[];
  officialComoUsed?: number | null;
  officialRank?: number | null;
}

export interface ComputedCandidateStat {
  candidateId: number;
  cosmoChoiceId: string | null;
  title: string;
  description: string | null;
  imageUrl: string | null;
  memberId: string | null;
  memberIds: string[];
  comoAmount: number;
  voteCount: number;
  uniqueVoters: number;
  comoSharePct: number;
  voterSharePct: number;
  comoRank: number;
  voterRank: number;
  avgComoPerVoter: number;
  officialComoUsed: number | null;
  officialRank: number | null;
}

export interface ComputedTimelineBucket {
  bucketStartAt: string;
  bucketMinutes: number;
  voteCount: number;
  comoAmount: number;
  uniqueVoters: number;
  candidateComo: Record<string, number>;
}

export interface ComputedTopVoter {
  rank: number;
  wallet: string;
  nickname: string | null;
  totalComo: number;
  voteCount: number;
  sharePct: number;
  primaryCandidateId: number | null;
  candidates: Array<{ candidateId: number | null; como: number; votes: number }>;
  firstVoteAt: string;
  lastVoteAt: string;
}

export interface ComputedTopVote {
  rank: number;
  txHash: string;
  logIndex: number;
  wallet: string;
  nickname: string | null;
  comoAmount: number;
  candidateId: number | null;
  votedAt: string;
  blockNumber: number;
}

export interface ComputedWalletPollTotal {
  wallet: string;
  totalComo: number;
  voteCount: number;
  primaryCandidateId: number | null;
  candidates: Record<string, number>;
  votedForWinner: number | null;
  firstVoteAt: string;
  lastVoteAt: string;
}

export interface ComputedPollAnalytics {
  totalComo: number;
  revealedComo: number;
  totalVotes: number;
  revealedVotes: number;
  uniqueVoters: number;
  avgComoPerVoter: number;
  medianComoPerVoter: number;
  maxSingleVoteComo: number;
  maxWalletComo: number;
  top1VoterSharePct: number;
  top10VoterSharePct: number;
  top25VoterSharePct: number;
  oneComoVoterCount: number;
  oneComoVoterPct: number;
  whaleWalletCount: number; // >= 100 COMO
  whaleComoSharePct: number;
  giniCoefficient: number;
  lastHourComo: number;
  lastHourComoPct: number;
  lastHourWindowMinutes: number;
  comoWinnerCandidateId: number | null;
  voterWinnerCandidateId: number | null;
  flippedByWhales: boolean;
  winningMarginComo: number;
  winningMarginPct: number;
  decisiveTopVoters: number | null;
  firstVoteBlock: number | null;
  lastVoteBlock: number | null;
  candidates: ComputedCandidateStat[];
  timeline: ComputedTimelineBucket[];
  topVoters: ComputedTopVoter[];
  topVotes: ComputedTopVote[];
  walletTotals: ComputedWalletPollTotal[];
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function round4(n: number): number {
  return Math.round(n * 10_000) / 10_000;
}

/**
 * Exact Lorenz-curve Gini coefficient in [0, 1] for an array of non-negative values.
 */
export function computeGiniCoefficient(values: readonly number[]): number {
  const n = values.length;
  if (n <= 1) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  let sum = 0;
  let weightedSum = 0;
  for (let i = 0; i < n; i++) {
    const v = Math.max(0, sorted[i]!);
    sum += v;
    weightedSum += (2 * (i + 1) - n - 1) * v;
  }
  if (sum <= 0) return 0;
  return round4(Math.max(0, Math.min(1, weightedSum / (n * sum))));
}

export function computePollAnalytics(input: {
  votes: readonly RawGravityVoteInput[];
  candidates: readonly CandidateDescriptorInput[];
  startAt: string;
  endAt: string;
  nicknames?: ReadonlyMap<string, string>;
}): ComputedPollAnalytics {
  const { votes, startAt, endAt, nicknames } = input;

  // Determine adaptive bucket & snipe-window size based on poll duration
  const startMs = Date.parse(startAt);
  const endMs = Date.parse(endAt);
  const durationMinutes =
    !Number.isNaN(startMs) && !Number.isNaN(endMs) && endMs > startMs
      ? (endMs - startMs) / 60_000
      : 1440;
  const bucketMinutes = durationMinutes <= 120 ? 5 : durationMinutes <= 360 ? 15 : 30;
  const bucketMs = bucketMinutes * 60_000;
  const lastHourWindowMinutes =
    durationMinutes <= 90 ? 10 : durationMinutes <= 180 ? 30 : 60;
  const snipeStartMs = !Number.isNaN(endMs)
    ? endMs - lastHourWindowMinutes * 60_000
    : NaN;

  let totalComo = 0;
  let revealedComo = 0;
  let totalVotes = 0;
  let revealedVotes = 0;
  let maxSingleVoteComo = 0;
  let lastHourComo = 0;
  let firstVoteBlock: number | null = null;
  let lastVoteBlock: number | null = null;

  // Per-wallet accumulators
  interface WalletAcc {
    totalComo: number;
    voteCount: number;
    byCandidate: Map<number | null, { como: number; votes: number }>;
    firstVoteAt: string;
    lastVoteAt: string;
  }
  const walletMap = new Map<string, WalletAcc>();

  // Per-candidate accumulators
  interface CandAcc {
    comoAmount: number;
    voteCount: number;
    voters: Set<string>;
    voterComo: Map<string, number>;
  }
  const candMap = new Map<number, CandAcc>();
  for (const c of input.candidates) {
    candMap.set(c.candidateId, {
      comoAmount: 0,
      voteCount: 0,
      voters: new Set<string>(),
      voterComo: new Map<string, number>(),
    });
  }

  // Per-time-bucket accumulators
  interface BucketAcc {
    voteCount: number;
    comoAmount: number;
    voters: Set<string>;
    candidateComo: Record<string, number>;
  }
  const bucketMap = new Map<number, BucketAcc>();

  for (const v of votes) {
    if (v.comoAmount <= 0) continue;
    const wallet = v.voter.toLowerCase();
    totalVotes++;
    totalComo += v.comoAmount;
    if (v.comoAmount > maxSingleVoteComo) maxSingleVoteComo = v.comoAmount;
    if (firstVoteBlock === null || v.blockNumber < firstVoteBlock) {
      firstVoteBlock = v.blockNumber;
    }
    if (lastVoteBlock === null || v.blockNumber > lastVoteBlock) {
      lastVoteBlock = v.blockNumber;
    }

    const voteMs = Date.parse(v.votedAt);
    if (!Number.isNaN(voteMs) && !Number.isNaN(snipeStartMs)) {
      if (voteMs >= snipeStartMs && voteMs <= endMs + 120_000) {
        lastHourComo += v.comoAmount;
      }
    }

    if (v.candidateId !== null && v.candidateId !== undefined) {
      revealedVotes++;
      revealedComo += v.comoAmount;
      let cAcc = candMap.get(v.candidateId);
      if (!cAcc) {
        cAcc = {
          comoAmount: 0,
          voteCount: 0,
          voters: new Set<string>(),
          voterComo: new Map<string, number>(),
        };
        candMap.set(v.candidateId, cAcc);
      }
      cAcc.comoAmount += v.comoAmount;
      cAcc.voteCount++;
      cAcc.voters.add(wallet);
      cAcc.voterComo.set(wallet, (cAcc.voterComo.get(wallet) ?? 0) + v.comoAmount);
    }

    let wAcc = walletMap.get(wallet);
    if (!wAcc) {
      wAcc = {
        totalComo: 0,
        voteCount: 0,
        byCandidate: new Map(),
        firstVoteAt: v.votedAt,
        lastVoteAt: v.votedAt,
      };
      walletMap.set(wallet, wAcc);
    }
    wAcc.totalComo += v.comoAmount;
    wAcc.voteCount++;
    if (v.votedAt < wAcc.firstVoteAt) wAcc.firstVoteAt = v.votedAt;
    if (v.votedAt > wAcc.lastVoteAt) wAcc.lastVoteAt = v.votedAt;

    const cKey = v.candidateId ?? null;
    const prevC = wAcc.byCandidate.get(cKey);
    if (prevC) {
      prevC.como += v.comoAmount;
      prevC.votes++;
    } else {
      wAcc.byCandidate.set(cKey, { como: v.comoAmount, votes: 1 });
    }

    if (!Number.isNaN(voteMs)) {
      const bStart = Math.floor(voteMs / bucketMs) * bucketMs;
      let bAcc = bucketMap.get(bStart);
      if (!bAcc) {
        bAcc = {
          voteCount: 0,
          comoAmount: 0,
          voters: new Set<string>(),
          candidateComo: {},
        };
        bucketMap.set(bStart, bAcc);
      }
      bAcc.voteCount++;
      bAcc.comoAmount += v.comoAmount;
      bAcc.voters.add(wallet);
      if (v.candidateId !== null && v.candidateId !== undefined) {
        const k = String(v.candidateId);
        bAcc.candidateComo[k] = (bAcc.candidateComo[k] ?? 0) + v.comoAmount;
      }
    }
  }

  // Wallet concentration stats
  const uniqueVoters = walletMap.size;
  const walletComoList: number[] = [];
  let oneComoVoterCount = 0;
  let whaleWalletCount = 0;
  let whaleComoSum = 0;

  for (const acc of walletMap.values()) {
    walletComoList.push(acc.totalComo);
    if (acc.totalComo === 1) oneComoVoterCount++;
    if (acc.totalComo >= 100) {
      whaleWalletCount++;
      whaleComoSum += acc.totalComo;
    }
  }

  walletComoList.sort((a, b) => b - a);
  const maxWalletComo = walletComoList[0] ?? 0;
  const avgComoPerVoter =
    uniqueVoters > 0 ? round2(totalComo / uniqueVoters) : 0;

  let medianComoPerVoter = 0;
  if (uniqueVoters > 0) {
    const mid = Math.floor(uniqueVoters / 2);
    medianComoPerVoter =
      uniqueVoters % 2 === 1
        ? walletComoList[mid]!
        : round2((walletComoList[mid - 1]! + walletComoList[mid]!) / 2);
  }

  const sumTop = (k: number) =>
    walletComoList.slice(0, k).reduce((s, x) => s + x, 0);

  const top1VoterSharePct =
    totalComo > 0 ? round2((sumTop(1) / totalComo) * 100) : 0;
  const top10VoterSharePct =
    totalComo > 0 ? round2((sumTop(10) / totalComo) * 100) : 0;
  const top25VoterSharePct =
    totalComo > 0 ? round2((sumTop(25) / totalComo) * 100) : 0;
  const oneComoVoterPct =
    uniqueVoters > 0 ? round2((oneComoVoterCount / uniqueVoters) * 100) : 0;
  const whaleComoSharePct =
    totalComo > 0 ? round2((whaleComoSum / totalComo) * 100) : 0;
  const giniCoefficient = computeGiniCoefficient(walletComoList);
  const lastHourComoPct =
    totalComo > 0 ? round2((lastHourComo / totalComo) * 100) : 0;

  // Candidate standings by unique supporters and COMO
  const descriptorById = new Map<number, CandidateDescriptorInput>();
  for (const c of input.candidates) {
    descriptorById.set(c.candidateId, c);
  }

  const allCandidateIds = Array.from(
    new Set([...descriptorById.keys(), ...candMap.keys()]),
  ).sort((a, b) => a - b);

  const totalCandidateVoterVotes = allCandidateIds.reduce(
    (s, cid) => s + (candMap.get(cid)?.voters.size ?? 0),
    0,
  );

  const rawCandidates = allCandidateIds.map((cid) => {
    const desc = descriptorById.get(cid);
    const acc = candMap.get(cid);
    const comoAmount = acc?.comoAmount ?? 0;
    const voteCount = acc?.voteCount ?? 0;
    const cVoters = acc?.voters.size ?? 0;
    return {
      candidateId: cid,
      cosmoChoiceId: desc?.cosmoChoiceId ?? null,
      title: desc?.title ?? `Candidate #${cid + 1}`,
      description: desc?.description ?? null,
      imageUrl: desc?.imageUrl ?? null,
      memberId: desc?.memberId ?? null,
      memberIds: desc?.memberIds ?? [],
      comoAmount,
      voteCount,
      uniqueVoters: cVoters,
      comoSharePct:
        revealedComo > 0 ? round2((comoAmount / revealedComo) * 100) : 0,
      voterSharePct:
        totalCandidateVoterVotes > 0
          ? round2((cVoters / totalCandidateVoterVotes) * 100)
          : 0,
      comoRank: 0,
      voterRank: 0,
      avgComoPerVoter: cVoters > 0 ? round2(comoAmount / cVoters) : 0,
      officialComoUsed: desc?.officialComoUsed ?? null,
      officialRank: desc?.officialRank ?? null,
    };
  });

  // Assign competition ranks by COMO and by Unique Voters
  const byComo = [...rawCandidates].sort(
    (a, b) => b.comoAmount - a.comoAmount || a.candidateId - b.candidateId,
  );
  for (let i = 0; i < byComo.length; i++) {
    byComo[i]!.comoRank =
      i > 0 && byComo[i]!.comoAmount === byComo[i - 1]!.comoAmount
        ? byComo[i - 1]!.comoRank
        : i + 1;
  }

  const byVoters = [...rawCandidates].sort(
    (a, b) => b.uniqueVoters - a.uniqueVoters || b.comoAmount - a.comoAmount,
  );
  for (let i = 0; i < byVoters.length; i++) {
    byVoters[i]!.voterRank =
      i > 0 && byVoters[i]!.uniqueVoters === byVoters[i - 1]!.uniqueVoters
        ? byVoters[i - 1]!.voterRank
        : i + 1;
  }

  // Winner, Whale-Flip, Margin, & Decisive Whale Count
  let comoWinnerCandidateId: number | null = null;
  let voterWinnerCandidateId: number | null = null;
  let flippedByWhales = false;
  let winningMarginComo = 0;
  let winningMarginPct = 0;
  let decisiveTopVoters: number | null = null;

  if (revealedComo > 0 && byComo.length > 0 && byComo[0]!.comoAmount > 0) {
    if (byComo[0]!.comoAmount !== byComo[1]?.comoAmount)
      comoWinnerCandidateId = byComo[0]!.candidateId;
    if (byVoters[0]?.uniqueVoters && byVoters[0].uniqueVoters !== byVoters[1]?.uniqueVoters)
      voterWinnerCandidateId = byVoters[0].candidateId;
    flippedByWhales = comoWinnerCandidateId !== null && voterWinnerCandidateId !== null &&
      comoWinnerCandidateId !== voterWinnerCandidateId;

    if (byComo.length >= 2) {
      winningMarginComo = Math.max(
        0,
        byComo[0]!.comoAmount - byComo[1]!.comoAmount,
      );
      winningMarginPct = round2((winningMarginComo / revealedComo) * 100);

      // Find minimum top N voters of winner whose removal drops #1 strictly below #2
      const winnerAcc = comoWinnerCandidateId === null ? undefined : candMap.get(comoWinnerCandidateId);
      if (winnerAcc && winningMarginComo > 0) {
        const winnerVotersDesc = Array.from(winnerAcc.voterComo.values()).sort(
          (a, b) => b - a,
        );
        let removed = 0;
        let k = 0;
        for (const amt of winnerVotersDesc) {
          removed += amt;
          k++;
          if (removed > winningMarginComo) {
            decisiveTopVoters = k;
            break;
          }
        }
      }
    }
  }

  // Build sorted timeline buckets
  const timeline: ComputedTimelineBucket[] = Array.from(bucketMap.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([bStart, acc]) => ({
      bucketStartAt: new Date(bStart).toISOString(),
      bucketMinutes,
      voteCount: acc.voteCount,
      comoAmount: acc.comoAmount,
      uniqueVoters: acc.voters.size,
      candidateComo: acc.candidateComo,
    }));

  // Build wallet poll totals & Top 25 voters
  const walletEntries = Array.from(walletMap.entries()).map(
    ([wallet, acc]) => {
      const candBreakdown = Array.from(acc.byCandidate.entries())
        .map(([candidateId, stats]) => ({
          candidateId,
          como: stats.como,
          votes: stats.votes,
        }))
        .sort((a, b) => b.como - a.como || b.votes - a.votes);

      const primaryCandidateId = candBreakdown[0]?.candidateId ?? null;
      const candRecord: Record<string, number> = {};
      for (const item of candBreakdown) {
        const key = item.candidateId === null ? "unrevealed" : String(item.candidateId);
        candRecord[key] = item.como;
      }

      const votedForWinner =
        comoWinnerCandidateId !== null && primaryCandidateId !== null
          ? primaryCandidateId === comoWinnerCandidateId
            ? 1
            : 0
          : null;

      return {
        wallet,
        totalComo: acc.totalComo,
        voteCount: acc.voteCount,
        primaryCandidateId,
        candBreakdown,
        candRecord,
        votedForWinner,
        firstVoteAt: acc.firstVoteAt,
        lastVoteAt: acc.lastVoteAt,
      };
    },
  );

  walletEntries.sort(
    (a, b) =>
      b.totalComo - a.totalComo ||
      b.voteCount - a.voteCount ||
      a.wallet.localeCompare(b.wallet),
  );

  const topVoters: ComputedTopVoter[] = walletEntries.slice(0, 25).map((w, idx) => ({
    rank: idx + 1,
    wallet: w.wallet,
    nickname: nicknames?.get(w.wallet) ?? null,
    totalComo: w.totalComo,
    voteCount: w.voteCount,
    sharePct: totalComo > 0 ? round2((w.totalComo / totalComo) * 100) : 0,
    primaryCandidateId: w.primaryCandidateId,
    candidates: w.candBreakdown,
    firstVoteAt: w.firstVoteAt,
    lastVoteAt: w.lastVoteAt,
  }));

  const walletTotals: ComputedWalletPollTotal[] = walletEntries.map((w) => ({
    wallet: w.wallet,
    totalComo: w.totalComo,
    voteCount: w.voteCount,
    primaryCandidateId: w.primaryCandidateId,
    candidates: w.candRecord,
    votedForWinner: w.votedForWinner,
    firstVoteAt: w.firstVoteAt,
    lastVoteAt: w.lastVoteAt,
  }));

  // Top 25 single vote transactions
  const topVotes: ComputedTopVote[] = [...votes]
    .filter((v) => v.comoAmount > 0)
    .sort(
      (a, b) =>
        b.comoAmount - a.comoAmount ||
        a.blockNumber - b.blockNumber ||
        a.logIndex - b.logIndex,
    )
    .slice(0, 25)
    .map((v, idx) => {
      const wallet = v.voter.toLowerCase();
      return {
        rank: idx + 1,
        txHash: v.txHash.toLowerCase(),
        logIndex: v.logIndex,
        wallet,
        nickname: nicknames?.get(wallet) ?? null,
        comoAmount: v.comoAmount,
        candidateId: v.candidateId,
        votedAt: v.votedAt,
        blockNumber: v.blockNumber,
      };
    });

  return {
    totalComo,
    revealedComo,
    totalVotes,
    revealedVotes,
    uniqueVoters,
    avgComoPerVoter,
    medianComoPerVoter,
    maxSingleVoteComo,
    maxWalletComo,
    top1VoterSharePct,
    top10VoterSharePct,
    top25VoterSharePct,
    oneComoVoterCount,
    oneComoVoterPct,
    whaleWalletCount,
    whaleComoSharePct,
    giniCoefficient,
    lastHourComo,
    lastHourComoPct,
    lastHourWindowMinutes,
    comoWinnerCandidateId,
    voterWinnerCandidateId,
    flippedByWhales,
    winningMarginComo,
    winningMarginPct,
    decisiveTopVoters,
    firstVoteBlock,
    lastVoteBlock,
    candidates: rawCandidates.sort(
      (a, b) => a.comoRank - b.comoRank || a.candidateId - b.candidateId,
    ),
    timeline,
    topVoters,
    topVotes,
    walletTotals,
  };
}

// ---------------------------------------------------------------------------
// Member Gravity vs. Objekt Sales Correlation
// ---------------------------------------------------------------------------

export interface MemberGravityVsObjektPoint {
  memberId: string;
  gravityIndex: number; // 1.00 = average across poll candidates
  objektIndex: number; // 1.00 = average across round members
}

export interface GravityCorrelationSummary {
  sampleSize: number;
  pearsonR: number | null;
  spearmanRho: number | null;
}

export function computePearsonCorrelation(
  xs: readonly number[],
  ys: readonly number[],
): number | null {
  const n = Math.min(xs.length, ys.length);
  if (n < 3) return null;
  let sumX = 0;
  let sumY = 0;
  for (let i = 0; i < n; i++) {
    sumX += xs[i]!;
    sumY += ys[i]!;
  }
  const meanX = sumX / n;
  const meanY = sumY / n;
  let num = 0;
  let denX = 0;
  let denY = 0;
  for (let i = 0; i < n; i++) {
    const dx = xs[i]! - meanX;
    const dy = ys[i]! - meanY;
    num += dx * dy;
    denX += dx * dx;
    denY += dy * dy;
  }
  const denom = Math.sqrt(denX * denY);
  if (denom <= 1e-12) return null;
  return round4(num / denom);
}

function toAverageRanks(values: readonly number[]): number[] {
  const indexed = values.map((v, i) => ({ v, i })).sort((a, b) => a.v - b.v);
  const ranks = new Array<number>(values.length);
  let i = 0;
  while (i < indexed.length) {
    let j = i;
    while (j + 1 < indexed.length && indexed[j + 1]!.v === indexed[i]!.v) {
      j++;
    }
    const avgRank = (i + j) / 2 + 1;
    for (let k = i; k <= j; k++) {
      ranks[indexed[k]!.i] = avgRank;
    }
    i = j + 1;
  }
  return ranks;
}

export function computeMemberGravityCorrelation(
  points: readonly MemberGravityVsObjektPoint[],
): GravityCorrelationSummary {
  const valid = points.filter(
    (p) =>
      Number.isFinite(p.gravityIndex) &&
      p.gravityIndex > 0 &&
      Number.isFinite(p.objektIndex) &&
      p.objektIndex > 0,
  );
  if (valid.length < 3) {
    return { sampleSize: valid.length, pearsonR: null, spearmanRho: null };
  }
  const gx = valid.map((p) => p.gravityIndex);
  const ox = valid.map((p) => p.objektIndex);
  const pearsonR = computePearsonCorrelation(gx, ox);
  const spearmanRho = computePearsonCorrelation(
    toAverageRanks(gx),
    toAverageRanks(ox),
  );
  return { sampleSize: valid.length, pearsonR, spearmanRho };
}
