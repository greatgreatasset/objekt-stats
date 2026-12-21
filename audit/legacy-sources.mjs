import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { digest } from "./custody.mjs";
import { frozenSource } from "../packages/indexer/src/history-cli.ts";

export const pinned = {
  logs: [
    "data/raw/shadow-events-2026-12-17-v2.sqlite",
    "d4cd810f2262f6fb9bc7427c745cf0e9c0ff4055a69da1c322cf4cf80b6ff903",
  ],
  projection: [
    "data/raw/shadow-projection-2026-12-18-v1.sqlite",
    "8db269664da7ee7a1415ee1c8f5d84e09afbd1b7bd47eabdcb4ef35dc968fa12",
  ],
  idx: [
    "data/raw/indexer.sqlite",
    "9eb1a653bdb799676f90e567d2cb7fe8388e2e3658c0193975be6c66961bc830",
  ],
  trades: [
    "data/raw/trades-abstract.sqlite",
    "f072a9feb7a9a6ed72b778e0dda761e8e3d39801455e248bd83dc217b7075df3",
  ],
  web: [
    "data/raw/backups/2026-12-16T04-15-34.489Z/local-d1.sqlite",
    "596a6d7f622ccc401341f910c1a196f8e8e918d78732346a537583cd06c9e6f4",
  ],
  gravity: [
    "data/raw/gravity.sqlite",
    "2001b51adc776fafce71c1847e4dbf787c64ced9230127ef62099ae4f93e5e6f",
  ],
  published: [
    "packages/db/generated/sync-trades-full.sql",
    "13fcb9db08523f3762525b774daee0aa85eb444a721494d3126557daae7aa97b",
  ],
  spinExport: [
    "packages/db/generated/sync-spins.sql",
    "d3bf9d200b24409243bd92929e7ac93d9a86d8df1d72d871a2150ca233ffa8c5",
  ],
  spinLog: [
    "data/raw/original-spin-2026-11-24-v1.log",
    "7e1de117261dd756f606ad4a4c564da1b451a679906ecb8281a05091c96f92b0",
  ],
  spinReview: [
    "data/raw/artms-spin-01a29685-fd93-795c-a8b7-54c3d7be8cd0.json",
    "86df1fbde94f547c4d678540a356195bdc3e22c3763edf993828841cd2e07792",
  ],
  spinCandidates: [
    "data/raw/spin-candidates-01a296ad-56af-7e4f-be93-4989cc166936.json",
    "065f59fa68b4fdad25b826cb05f925cd63b9842ca8bc73a8b6600c8dd30b4a72",
  ],
  spinLookup: [
    "data/raw/shadow-projection-metadata-2026-12-18.sqlite",
    "f5ad3cb304ed9609028fe0f0d04289d86eceb22458fd03c53e3b68ef9c359eda",
  ],
  spinBase: [
    "data/raw/base-backfill.sqlite",
    "2656f6bab14611fc4f457ad272f7e0159e9de71c001f791ff7ce0cb340feec13",
  ],
  spinCatalog: [
    "data/apollo-collections-cache.json",
    "85d28d8b38068253343ee69df73884079024f8587fc0c3bc139937b22bd9f797",
  ],
  spinCustody: [
    "data/raw/shadow-custody-2026-12-18.sqlite",
    "54574019f63357a1bcae220b7abe53883d88826c2b371bf00912519db049465d",
  ],
  spinAggregate: [
    "data/raw/shadow-aggregate-2026-12-18-v2.sqlite",
    "467c129a0d7bb2e3f39aaaf66255620db51bb5492b3663765ebf1720bba3c9c5",
  ],
  state: [
    "data/raw/gravity-state-2026-12-20-v2.json",
    "6b49f5e1eb73f7c188e050f37f8a52473eb1317eb65b5e8056d42a7575ad654a",
  ],
  transferWindow: [
    "data/raw/phase4-worker-2026-12-18-1797622320554/events.sqlite",
    "21cbcf7c4ca55ae20136cd7e7b7d4b1e7706da24c1a0fa2fb5c4a99f7341423f",
  ],
  directGap: [
    "data/raw/direct-gap-2026-12-20-v4.json",
    "c38f6d12a5666740a67756e75b88031996d58ab14bd9d824cb1f1534ea373d7d",
  ],
  firstAlternatives: [
    "data/raw/direct-gap-2026-12-20-v3.json",
    "32f6fa75413d2727bfdce8d4da36e5e9b90e8d42b25174b5371c50d4bd325f34",
  ],
  matchedDrill: [
    "data/raw/trade-drill-2026-12-20-matched-v3.json",
    "972a85f3723fab4290d2c5d5e7b862df63bd52135d9788940104473290f1548f",
  ],
  tradeSeed: [
    "data/raw/trade-seed-2026-12-20-v2.sqlite",
    "296175bdd15ad726203c3881628d9b4a6350a5ce993c14d3b233eadeec70bd6f",
  ],
  roundedSeed: [
    "data/raw/trade-seed-2026-12-20-v1.sqlite",
    "f3c0efdba1cfcf031dc593ef9f2072823ca649cf1e3774c90d752c5b1ceff903",
  ],
  tradeEnd: [
    "data/raw/trade-control-2026-12-20-v1/replay.sql",
    "393209941f413fedf6b2e757ae6c1deb547451c7ad4b96395229fbc3880e3f53",
  ],
  extendedStage: [
    "data/raw/trade-control-2026-12-20-v1/final.sqlite",
    "d46e1931298e020175537b921f19453a69a0dce8a25c4bd50942573fab4adc93",
  ],
  tradeStart: [
    "data/raw/trade-aggregate-2026-12-20-v2/replay.sql",
    "077357885015d6a83e77784ca8737e26d09923c80147bb1a97c36855b279aec1",
  ],
  roundedStart: [
    "data/raw/trade-aggregate-2026-12-20-v1/replay.sql",
    "d65e8be9ad4c3e9a2d625e05c46ddab48f5a4717bed17d12b9c10d7784c85963",
  ],
  fixture: [
    "data/raw/phase4-worker-2026-12-18-1797622320554/fixture.json",
    "a37f7b29df69e9057633cfbba807e8f039770f63457615c8cafc5485afd6bdca",
  ],
  stage: [
    "data/raw/trade-stage-2026-12-20-v1.sqlite",
    "02fc471d19a86402b7c128af8e28d14b1201a10b3100196dd13ef15c77149707",
  ],
  membership: [
    "data/raw/trade-membership-2026-12-20-v1.sqlite",
    "7660eea28d28ddf53308bc5ff9d9bbcd1b0f4ddd5c2681fabe9ecc08afc3c032",
  ],
  comparison: [
    "data/raw/trade-source-2026-12-20-v1.sqlite",
    "f00339d59314694c7f3a5e1768ef49a045a9d96711d5429ca422dfd4dc349e33",
  ],
  publicPolls: [
    "data/raw/gravity-public-2026-12-20-v1.json.gz",
    "0db09e1cfbcc870e7381855e49b09f4f21143e15eef67c0b8a3e19c81c31205f",
  ],
};
export async function verify(names, replacements = {}) {
  const files = {};
  for (const name of names) {
    const [original, sha] = pinned[name];
    const file = replacements[name] ?? original;
    frozenSource(file);
    assert.equal(await digest(file), sha, "Frozen evidence changed: " + name);
    files[name] = file;
  }
  return files;
}
export function inspect(inputs, fn) {
  const db = new DatabaseSync(":memory:");
  try {
    for (const [name, file] of Object.entries(inputs)) {
      if (!/^[a-z]+$/.test(name)) throw Error("Bad source name");
      db.prepare("ATTACH DATABASE ? AS " + name).run(frozenSource(file));
    }
    db.exec("PRAGMA query_only=ON");
    return fn(db);
  } finally {
    db.close();
  }
}
