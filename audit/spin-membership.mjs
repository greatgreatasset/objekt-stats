// Offline ARTMS input evidence only. Never derive membership from reward mints.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { reconstruct, reviewedSpinInserts } from "./artms-spin-evidence.mjs";
import { verify } from "./legacy-sources.mjs";
import { fingerprint } from "./site-template.mjs";
import { checkPages, parseRun } from "./spin-log.mjs";

export async function novemberSample() {
  const files = await verify([
    "logs",
    "projection",
    "idx",
    "spinLookup",
    "spinBase",
    "spinExport",
    "spinLog",
    "spinReview",
    "spinCandidates",
    "fixture",
  ]);
  const read = (name) => JSON.parse(readFileSync(files[name], "utf8"));
  const review = read("spinReview");
  const candidates = read("spinCandidates");
  const run = parseRun(readFileSync(files.spinLog, "utf8"));
  const { spins, mints, cards, proof, expected } = reconstruct(files, run);
  checkPages(run, spins, mints);
  // Includes the per-event assignments and frequencies, not just the set.
  assert.deepEqual(proof, review.proof);
  assert.deepEqual(proof.artms, candidates.proof);
  assert.deepEqual(expected.artms.summary, review.recorded);
  assert.deepEqual(run.summaries.artms, review.recorded.slice(1, 8));
  assert(review.withheld && candidates.withheld && !review.baseline.match);
  assert.equal(candidates.fallback.matches, 2);

  const senders = spins
    .filter((s) => cards.get(s.tokenId).artist === "artms")
    .map((s) => s.spinner);
  assert.equal(senders.length, proof.artms.inputs);
  return {
    roster: read("fixture").roster,
    inserts: reviewedSpinInserts(files.spinExport),
    summary: review.recorded,
    proof: proof.artms,
    wallets: [...new Set(senders)].sort(),
  };
}

// Single writer on an isolated 0026 fixture, before any simulated arrivals.
// A previous seed or partial coverage must never be merged into this sample.
export async function seedMembership(db, { summary, proof, wallets }) {
  assert.equal(summary[0], "artms");
  assert.deepEqual([proof.inputs, proof.distinct], [summary[1], summary[7]]);
  assert.equal(wallets.length, proof.distinct);
  assert.equal(fingerprint(wallets), proof.wallets, "Changed ARTMS wallet set");
  const row = await db
    .prepare(
      `SELECT artist_id,total_paired_spins,blank_count,fco_count,
    sco_count,premier_count,other_count,unique_spinners,sample_start_at,sample_end_at,
    outcomes,wallets,(SELECT count(*) FROM spin_wallets WHERE artist_id='artms')
    FROM spin_outcome_stats JOIN spin_wallet_coverage USING(artist_id)
    WHERE artist_id='artms'`,
    )
    .raw();
  assert.deepEqual(
    row,
    [[...summary, 0, 0, 0]],
    "Expected the untouched November sample",
  );

  await db.batch([
    db
      .prepare(
        "INSERT INTO spin_wallets(artist_id,wallet) SELECT 'artms',value FROM json_each(?)",
      )
      .bind(JSON.stringify(wallets)),
    db
      .prepare(
        "UPDATE spin_wallet_coverage SET outcomes=?, wallets=? WHERE artist_id='artms'",
      )
      .bind(proof.inputs, proof.distinct),
  ]);
}
