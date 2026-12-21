// Verify the remaining Polygon exceptions independently of the fast resolver.
// Never follow a URL supplied by a contract. Only the fixed COSMO origin is queried.
import { closeSync, openSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { setTimeout as wait } from "node:timers/promises";
import { digest } from "./custody.mjs";
import { frozenSource } from "../packages/indexer/src/history-cli.ts";
import { networks } from "../packages/indexer/src/history-ledger.ts";
import {
  blockCall,
  historyRpc,
  header,
  quantity,
} from "../packages/indexer/src/history-scan.ts";
import { ownerResult } from "../packages/indexer/src/history-probe.ts";
import {
  DEFAULT_ENDPOINTS,
  POLYGON_END_BLOCK,
} from "../packages/indexer/src/constants.ts";
import {
  CosmoMetadataV3Schema,
  normalizeMetadataV3,
} from "../packages/indexer/src/cosmo-metadata.ts";

export function decodeUri(response) {
  if (
    typeof response !== "string" ||
    !/^0x(?:[\da-f]{64}){2,}$/i.test(response)
  )
    throw Error("Malformed tokenURI");
  const body = Buffer.from(response.slice(2), "hex");
  const length = Number("0x" + response.slice(66, 130));
  if (
    BigInt(response.slice(0, 66)) !== 32n ||
    !Number.isSafeInteger(length) ||
    body.length !== 64 + Math.ceil(length / 32) * 32 ||
    body.subarray(64 + length).some((b) => b !== 0)
  )
    throw Error("Invalid tokenURI encoding");
  return new TextDecoder("utf-8", { fatal: true }).decode(
    body.subarray(64, 64 + length),
  );
}

export async function checkPending(
  projection,
  review,
  out,
  rpc = historyRpc(networks["polygon-triples"].rpc),
  send = fetch,
) {
  const urls = [projection, review].map(frozenSource);
  const hash = await digest(review);
  closeSync(openSync(out, "wx", 0o600));
  const db = new DatabaseSync(out);
  try {
    db.prepare("ATTACH DATABASE ? AS projected").run(urls[0]);
    db.prepare("ATTACH DATABASE ? AS review").run(urls[1]);
    const manifest = db.prepare("SELECT * FROM projected.manifest").get();
    if (
      manifest.stage !== "sealed" ||
      JSON.parse(manifest.hashes).review !== hash
    )
      throw Error("Wrong scoped review");
    const ids = db
      .prepare(
        `SELECT q.source,q.token_id,e.contract,e.recipient
      FROM projected.unresolved q LEFT JOIN review.evidence e ON e.token_id=q.token_id AND e.source=q.source
        AND e.kind='mint' ORDER BY q.source,q.token_id`,
      )
      .all();
    if (
      ids.some(
        (r) =>
          networks[r.source]?.chain !== "polygon" ||
          networks[r.source].contract !== r.contract,
      )
    )
      throw Error("Unexpected pending position");
    const height = POLYGON_END_BLOCK;
    const anchor = async () => {
      const [chain, block, finalized] = await rpc([
        { method: "eth_chainId", params: [] },
        blockCall(height),
        blockCall("finalized"),
      ]);
      const h = header(block, height);
      if (
        quantity(chain) !== networks["polygon-triples"].id ||
        header(finalized).height < height ||
        db
          .prepare(
            "SELECT count(*) n FROM review.anchors WHERE source IN ('polygon-artms','polygon-triples') AND height=? AND time=? AND hash=?",
          )
          .get(height, h.time, h.hash).n !== 2
      )
        throw Error("Wrong Polygon anchor");
      return h;
    };
    const h = await anchor();
    db.exec(`BEGIN;
      CREATE TABLE anchor(height INTEGER,hash TEXT,time INTEGER,review_hash TEXT);
      CREATE TABLE checks(source TEXT,token_id INTEGER,contract TEXT,owner TEXT,unchanged INTEGER,
        uri TEXT,status INTEGER,card TEXT,checked_at INTEGER DEFAULT(unixepoch()),
        PRIMARY KEY(source,token_id)) WITHOUT ROWID;`);
    db.prepare("INSERT INTO anchor VALUES(?,?,?,?)").run(
      height,
      h.hash,
      h.time,
      hash,
    );
    const save = db.prepare(
      "INSERT INTO checks(source,token_id,contract,owner,unchanged,uri,status,card) VALUES(?,?,?,?,?,?,?,?)",
    );
    for (let i = 0; i < ids.length; i += 5) {
      if (i) await wait(550);
      const batch = ids.slice(i, i + 5);
      const responses = await rpc(
        batch.flatMap(({ contract, token_id }) =>
          ["0x6352211e", "0xc87b56dd"].map((selector) => ({
            method: "eth_call",
            params: [
              {
                to: contract,
                data: selector + token_id.toString(16).padStart(64, "0"),
              },
              "0x" + height.toString(16),
            ],
          })),
        ),
      );
      const rows = await Promise.all(
        batch.map(async ({ source, token_id, contract, recipient }, j) => {
          const { owner } = ownerResult(responses[2 * j], token_id);
          const uri = decodeUri(responses[2 * j + 1]);
          const r = await send(
            DEFAULT_ENDPOINTS.cosmoApi +
              "/bff/v3/objekts/nft-metadata/" +
              token_id,
            {
              redirect: "error",
              signal: AbortSignal.timeout(15000),
              headers: { accept: "application/json" },
            },
          );
          let card = null;
          if (r.status === 200) {
            const parsed = CosmoMetadataV3Schema.safeParse(await r.json());
            if (parsed.success)
              card = normalizeMetadataV3(token_id, parsed.data);
          } else {
            await r.body?.cancel();
            if (r.status !== 404)
              throw Error("Unexpected COSMO status " + r.status);
          }
          return [
            source,
            token_id,
            contract,
            owner,
            Number(owner === recipient),
            uri,
            r.status,
            card ? JSON.stringify(card) : null,
          ];
        }),
      );
      for (const row of rows) save.run(...row);
    }
    await anchor();
    db.exec("COMMIT");
    return db
      .prepare(
        `SELECT source,status,count(*) n,sum(unchanged) same_owner,count(card) cards,
      sum(uri='https://api.cosmo.fans/objekt/v1/token/'||token_id) legacy_uri FROM checks GROUP BY 1,2`,
      )
      .all();
  } finally {
    db.close();
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  if (process.argv.length !== 5) throw Error("Pass PROJECTION REVIEW NEW");
  console.log(await checkPending(...process.argv.slice(2)));
}
