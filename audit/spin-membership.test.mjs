import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../apps/web/test/live-fixture.mjs";
import { fingerprint } from "./site-template.mjs";
import { seedMembership } from "./spin-membership.mjs";

const wallets = ["1", "2"].map((n) => "0x" + n.repeat(40));
const sample = {
  wallets,
  proof: { distinct: 2, inputs: 3, wallets: fingerprint(wallets) },
  summary: ["artms", 3, 1, 2, 0, 0, 0, 2, "2026-11-22", "2026-11-24"],
};

function local(t) {
  const f = fixture();
  t.after(() => f.db.close());
  f.db.exec(`
    INSERT INTO artists(id,name,cosmo_artist_name,is_primary,accent_color,debut_date)
    VALUES('artms','ARTMS','ARTMS',0,'#fff','2024-05-31');
    INSERT INTO spin_outcome_stats VALUES('artms',3,1,2,0,0,0,2,'2026-11-22','2026-11-24','saved');
    INSERT INTO spin_wallet_coverage VALUES('artms',0,0);
    INSERT INTO spin_wallets VALUES('triples','${wallets[0]}');
  `);
  return f;
}

test("ARTMS coverage rejects a different address set, time window or reward classification with the same total", async (t) => {
  const { db, DB, one } = local(t);
  await assert.rejects(
    seedMembership(DB, {
      ...sample,
      wallets: [wallets[0], "0x" + "3".repeat(40)],
    }),
    /Changed ARTMS/,
  );
  for (const patch of [
    "UPDATE spin_outcome_stats SET sample_end_at='2026-11-25'",
    "UPDATE spin_outcome_stats SET blank_count=0,fco_count=3",
    "UPDATE spin_wallet_coverage SET outcomes=1,wallets=1",
    "INSERT INTO spin_wallets VALUES('artms','0x3333333333333333333333333333333333333333')",
  ]) {
    db.exec("SAVEPOINT prior; " + patch);
    await assert.rejects(seedMembership(DB, sample), /untouched November/);
    db.exec("ROLLBACK TO prior; RELEASE prior");
  }
  assert.equal(one("SELECT count(*) n FROM spin_wallets").n, 1);
});

test("ARTMS address seed and coverage commit together once and leave the saved summary unchanged", async (t) => {
  const { db, DB, options, one } = local(t);
  const before = one("SELECT * FROM spin_outcome_stats");
  options.fail = "UPDATE spin_wallet_coverage";
  await assert.rejects(seedMembership(DB, sample), /injected failure/);
  assert.equal(
    one("SELECT count(*) n FROM spin_wallets WHERE artist_id='artms'").n,
    0,
  );
  assert.equal(one("SELECT outcomes FROM spin_wallet_coverage").outcomes, 0);
  options.fail = "";
  options.failAfter = "UPDATE spin_wallet_coverage";
  await assert.rejects(seedMembership(DB, sample), /lost acknowledgement/);
  await assert.rejects(seedMembership(DB, sample), /untouched November/);
  assert.deepEqual(one("SELECT * FROM spin_outcome_stats"), before);
  assert.deepEqual(
    db
      .prepare(
        "SELECT wallet FROM spin_wallets WHERE artist_id='artms' ORDER BY wallet",
      )
      .all()
      .map((r) => r.wallet),
    wallets,
  );
  assert.equal(
    one("SELECT count(*) n FROM spin_wallets WHERE artist_id='triples'").n,
    1,
  );
  assert.deepEqual(
    Object.values(one("SELECT outcomes,wallets FROM spin_wallet_coverage")),
    [3, 2],
  );
});
