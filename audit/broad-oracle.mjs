// Compare the entire final table in member-sized chunks, independent of
// page boundaries. Nothing here writes to a Worker, seed or source.
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { checkBinding } from "./broad-seed.mjs";
import { attach } from "./site-facts.mjs";
import { fingerprint } from "./site-template.mjs";

export const versions = {
  before: {
    path: "data/raw/shadow-broad-2026-12-19-before-v2.sqlite",
    hash: "ff44c1252794a0c020e0f44e5627ef8d5434283dde2618c4d3f345469aa42417",
  },
  reviewed: {
    path: "data/raw/shadow-broad-2026-12-19-reviewed-v2.sqlite",
    hash: "913947213b90ca3a270f366408a99493318cf118f049a7bf999e8e0f0fc9f919",
  },
};

const checks = readFileSync(
  new URL("seasonal-checks.sql", import.meta.url),
  "utf8",
);
const balanceKey = (member, season, wallet) =>
  [member, season, wallet].join("|");

// Independent decisions for this particular tail. Retain all the raw mints
// and compare actual per-token credit markers, including the excluded ones.
async function tail(reviewed) {
  const { events, expected, meta } = await import("./worker-handoff.mjs");
  const deltas = new Map(),
    markers = new Set(),
    objects = new Map();
  let added = 0,
    grids = 0;
  for (const e of events) {
    if (e.kind !== "mint" || expected.get(e.token_id).input) continue;
    const c = meta.get(e.token_id);
    if (!c.member_id || c.held) continue;
    const grid =
      c.objektClass === "Special" && ["205Z", "206Z"].includes(c.collectionNo);
    const physical = c.basis === "physical_scan" && c.objektClass === "Double";
    const sale =
      c.basis === "unverified" &&
      reviewed &&
      ((c.artistId === "triples" &&
        c.season === "Divine02" &&
        ["311Z", "312Z", "313Z"].includes(c.collectionNo)) ||
        (c.artistId === "artms" &&
          c.season === "Atom02" &&
          c.collectionNo === "503Z"));
    if (!grid && !physical && !sale && c.basis !== "seasonal") continue;
    const k = c.member_id + "|" + c.season;
    if (!deltas.has(k)) deltas.set(k, new Map());
    const m = deltas.get(k),
      w = e.recipient;
    const delta = m.get(w) ?? [0, 0];
    delta[grid ? 1 : 0]++;
    m.set(w, delta);
    markers.add(e.token_id);
    if (grid) grids++;
    else {
      added++;
      objects.set(balanceKey(c.member_id, c.season, w), delta[0]);
    }
  }
  assert.equal(added, reviewed ? 1766 : 1400);
  assert.equal(grids, 46);
  return { deltas, objects, markers, added, grids };
}

export function mergeGroup(rows, extra, counts) {
  const remaining = new Map(extra);
  for (const row of rows) {
    const [wallet, o, g] = row;
    const change = remaining.get(wallet);
    if (!change) continue;
    if (change[0] && o > 0) counts.returningObjects++;
    if (change[1] && g > 0) counts.returningGrids++;
    row[1] += change[0];
    row[2] += change[1];
    remaining.delete(wallet);
  }
  for (const [wallet, [o, g]] of remaining) rows.push([wallet, o, g]);
  if (remaining.size)
    rows.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  counts.newKeys += remaining.size;
}

export function walletDigest(db, deltas = new Map()) {
  const keys = db
    .prepare(
      "SELECT artist_id,season,member_id FROM seasonal_leaderboard_cutoffs ORDER BY 1,2,3",
    )
    .all();
  const get =
    db.prepare(`SELECT wallet,objekt_count,grid_count FROM seasonal_wallet_leaderboard
   WHERE artist_id=? AND season=? AND member_id=? ORDER BY wallet`);
  get.setReturnArrays(true);
  const hash = createHash("sha256");
  const counts = { newKeys: 0, returningObjects: 0, returningGrids: 0 };
  let count = 0,
    matched = 0;
  for (const { artist_id, season, member_id } of keys) {
    const group = deltas.get(member_id + "|" + season);
    const rows = get.all(artist_id, season, member_id);
    if (group) {
      mergeGroup(rows, group, counts);
      matched++;
    }
    count += rows.length;
    hash.update(JSON.stringify([artist_id, season, member_id, rows]));
  }
  assert.equal(matched, deltas.size, "Tail lies outside seeded roster");
  assert.equal(
    count,
    db.prepare("SELECT count(*) n FROM seasonal_wallet_leaderboard").get().n +
      counts.newKeys,
  );
  return { digest: hash.digest("hex"), count, ...counts };
}

export async function oracle(mode) {
  const src = versions[mode],
    db = new DatabaseSync(":memory:");
  try {
    await attach(db, "source", src.path, src.hash);
    db.exec("PRAGMA query_only=ON;PRAGMA source.cache_size=-262144");
    const totals = checkBinding(db, mode);
    const { deltas, objects, markers, added, grids } = await tail(
      mode === "reviewed",
    );
    const reference = walletDigest(db, deltas);
    assert.equal(reference.count, totals.rows + reference.newKeys);
    console.log("Expected", mode, reference);
    return {
      objects: totals.objects,
      expectWallets(map) {
        assert(
          map.size === objects.size &&
            [...objects].every(([k, n]) => map.get(k) === n),
          "Unexpected seasonal deltas",
        );
      },
      inspect(actual, trial) {
        const marked = actual
          .prepare(
            "SELECT token_id FROM live_mint_events WHERE wallet_applied=1",
          )
          .all();
        assert(
          marked.length === markers.size &&
            marked.every((r) => markers.has(r.token_id)),
          "Unexpected credit markers",
        );
        assert.equal(
          actual
            .prepare(
              "SELECT sum(grid_count) n FROM seasonal_wallet_leaderboard",
            )
            .get().n,
          totals.grids + grids,
        );
        assert(!actual.prepare(checks).get(), "Full distribution check failed");
        const got = walletDigest(actual);
        assert.equal(
          got.digest,
          reference.digest,
          "Final wallet balances differ",
        );
        trial.result.seasonal_wallet_leaderboard = got.digest;
        trial.summary.rows = got.count;
        trial.summary.objects = totals.objects + added;
        trial.summary.grids = totals.grids + grids;
        trial.summary.digest = fingerprint(trial.result);
        console.log("Verified", mode, trial.summary.digest);
      },
    };
  } finally {
    db.close();
  }
}
