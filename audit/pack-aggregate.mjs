// Seal a new pairing only. Never edit the historical baseline or apply this
// scenario as a live rule. All source names refer to the stopped Dec 18 build.
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { frozenSource } from "../packages/indexer/src/history-cli.ts";
import { digest, reject } from "./custody.mjs";
import { aggregate } from "./aggregate-summary.mjs";
import { policyInputs } from "./purchase-policy.mjs";
import { inputs, baseline, projection, reviewFormat } from "./pack-review.mjs";
export const review = "data/raw/shadow-pack-review-2026-12-18-v1.sqlite";
export const reportHash =
  "6c73c9a422c77312ac84da857589a74574d0311ef9116f6b18542860a8921582";
const projectionHash =
  "8db269664da7ee7a1415ee1c8f5d84e09afbd1b7bd47eabdcb4ef35dc968fa12";
const originalPolicy =
  "407b123251bc72b99dd9d4f6537440ac112db888fb0c1b8742aa1f12ecb7aa89";

export function applyDecisions(db) {
  // Compare card identity, original policy and event scope before changing
  // any group. No positive override and no change to Spin eligibility.
  reject(
    db,
    `SELECT 1 FROM k.reviewed d LEFT JOIN policy p USING(card_id)
      LEFT JOIN releases r ON r.rid=p.rid LEFT JOIN k.roster v USING(card_id)
      LEFT JOIN cards c USING(card_id)
      WHERE (p.basis,p.member_id,r.slug,c.artist_id,c.season,c.member,c.objekt_class,c.collection_no)
      IS NOT (d.basis,d.member_id,d.old_slug,d.artist_id,v.season,v.member,v.cls,v.number)
      OR d.event_key IS NULL OR d.event_id IS NOT v.event_id OR v.reviewed IS NOT 1
      OR (d.basis='shop_inferred' AND (p.eligible<>1 OR p.curated_mechanic IS NOT NULL))
    UNION ALL SELECT 1 FROM policy p LEFT JOIN k.reviewed d USING(card_id)
      WHERE p.basis IN ('shop_inferred','conflict') AND d.card_id IS NULL LIMIT 1`,
    "Mismatched policy or card",
  );
  db.exec(`
    CREATE TABLE pack_findings AS SELECT * FROM k.findings;
    CREATE TABLE pack_policy AS SELECT d.card_id,d.old_slug,d.basis AS old_basis,d.event_id,d.event_slug,
      d.event_key,f.basis AS evidence,coalesce(f.hold,0) AS hold
      FROM k.reviewed d LEFT JOIN pack_findings f USING(event_key);
    CREATE UNIQUE INDEX pack_card ON pack_policy(card_id);
    INSERT INTO releases(slug,artist_id)
      SELECT DISTINCT d.event_key,d.artist_id FROM k.reviewed d
      WHERE d.basis='shop_inferred' AND d.event_key<>d.old_slug ORDER BY 1;
    UPDATE policy AS p SET rid=r.rid,eligible=1-x.hold,
      basis=CASE WHEN x.hold THEN 'hold_'||x.evidence ELSE p.basis END
      FROM pack_policy x JOIN releases r ON r.slug=x.event_key
      WHERE p.card_id=x.card_id AND p.basis='shop_inferred';
    DELETE FROM releases WHERE rid NOT IN (SELECT rid FROM policy);
  `);
  reject(
    db,
    `SELECT 1 FROM pack_policy d JOIN policy p USING(card_id) JOIN releases r USING(rid)
    WHERE (d.old_basis='shop_inferred' AND (r.slug<>d.event_key OR p.eligible<>1-d.hold))
       OR (d.old_basis='conflict' AND (p.eligible<>0 OR r.slug<>d.old_slug OR p.basis<>'conflict'))
       OR (d.hold AND d.old_basis<>'shop_inferred') LIMIT 1`,
    "Unexpected pack override",
  );
}

export async function seal(file) {
  const uri = frozenSource(review);
  if ((await digest(review)) !== reportHash)
    throw Error("Wrong pack evidence digest");
  const pairedHash = await digest(file);
  return aggregate(
    file,
    projection,
    policyInputs(),
    console.error,
    (db, policy) => {
      db.prepare("ATTACH DATABASE ? AS k").run(uri);
      const m = db.prepare("SELECT * FROM k.manifest").get();
      if (
        m?.format !== reviewFormat ||
        m.stage !== "sealed" ||
        policy !== originalPolicy ||
        db.prepare("SELECT projection_sha256 FROM generation").get()
          ?.projection_sha256 !== projectionHash ||
        !Object.entries(inputs).every(
          ([name, [, hash]]) => JSON.parse(m.hashes)[name] === hash,
        )
      )
        throw Error("Wrong evidence baseline");
      applyDecisions(db);
      db.exec(
        "CREATE TABLE pack_version(review_sha256 TEXT,baseline_sha256 TEXT,paired_sha256 TEXT,inputs TEXT)",
      );
      db.prepare("INSERT INTO pack_version VALUES(?,?,?,?)").run(
        reportHash,
        inputs.a[1],
        pairedHash,
        m.hashes,
      );
    },
  );
}

export async function compare(file) {
  const db = new DatabaseSync(":memory:");
  try {
    for (const [name, path] of Object.entries({
      b: baseline,
      v: file,
      k: review,
      i: "data/raw/shadow-member-impact-2026-12-18-v1.sqlite",
      m: "data/raw/shadow-member-review-2026-12-18-v1.sqlite",
    })) {
      const uri = frozenSource(path);
      const expected = {
        b: inputs.a[1],
        k: reportHash,
        i: inputs.i[1],
        m: inputs.m[1],
      }[name];
      if (expected && (await digest(path)) !== expected)
        throw Error("Mismatched comparison input");
      db.prepare("ATTACH DATABASE ? AS " + name).run(uri);
    }
    db.exec(
      "PRAGMA temp_store=MEMORY; PRAGMA b.mmap_size=2147418112; PRAGMA v.mmap_size=2147418112",
    );
    const version = db.prepare("SELECT * FROM v.pack_version").get();
    if (
      version.review_sha256 !== reportHash ||
      version.baseline_sha256 !== inputs.a[1] ||
      db
        .prepare(
          "SELECT projection_sha256 FROM v.generation WHERE stage='sealed' AND status='incomplete'",
        )
        .get()?.projection_sha256 !== projectionHash
    )
      throw Error("Wrong pack aggregation");
    // Independent of v2 card and release membership. Recalculate the
    // deduction at address level using v1 observations and the review.
    db.exec(`CREATE TEMP TABLE removed AS SELECT d.artist_id,o.wallet_id,sum(o.eligible) n
      FROM k.findings f JOIN k.reviewed d USING(event_key)
      CROSS JOIN m.observations o ON o.card_id=d.card_id
      WHERE f.hold GROUP BY 1,2;
      CREATE UNIQUE INDEX change_id ON removed(artist_id,wallet_id);
      CREATE TEMP TABLE balances AS SELECT w.artist_id,w.wallet_id,
        w.before_pairing-coalesce(x.n,0) before_pairing,w.eligible-coalesce(x.n,0) eligible,
        w.eligible240-coalesce(x.n,0) eligible240
        FROM b.artist_wallets w LEFT JOIN removed x USING(artist_id,wallet_id);`);
    reject(
      db,
      `SELECT 1 WHERE (SELECT sum(n) FROM removed)<>358258
      OR EXISTS(SELECT * FROM balances WHERE before_pairing>0 EXCEPT SELECT * FROM v.artist_wallets)
      OR EXISTS(SELECT * FROM v.artist_wallets EXCEPT SELECT * FROM balances WHERE before_pairing>0)
      OR EXISTS(SELECT * FROM b.window_comparison EXCEPT SELECT * FROM v.window_comparison)
      OR EXISTS(SELECT * FROM b.spin_seasons EXCEPT SELECT * FROM v.spin_seasons)
      OR EXISTS(SELECT * FROM b.scenarios EXCEPT SELECT * FROM v.scenarios)
      OR EXISTS(SELECT * FROM b.polygon_alternatives EXCEPT SELECT * FROM v.polygon_alternatives)
      OR EXISTS(SELECT * FROM b.events e LEFT JOIN v.events t ON t.id=e.id WHERE
        (e.src,e.block_number,e.log_index,e.token_id,e.wallet_id,e.card_id,e.role,e.at,e.tx_id,e.wallet_mints,e.input90,e.input240,e.choices90,e.choices240)
        IS NOT (t.src,t.block_number,t.log_index,t.token_id,t.wallet_id,t.card_id,t.role,t.at,t.tx_id,t.wallet_mints,t.input90,t.input240,t.choices90,t.choices240))
      OR EXISTS(SELECT 1 FROM b.card_totals s LEFT JOIN v.card_totals t ON s.card_id IS t.card_id
        LEFT JOIN k.reviewed d ON d.card_id=s.card_id LEFT JOIN k.findings f USING(event_key)
        WHERE (s.supply,s.paired,s.recipients) IS NOT (t.supply,t.paired,t.recipients)
        OR t.eligible IS NOT iif(f.hold,0,s.eligible) OR t.eligible240 IS NOT iif(f.hold,0,s.eligible240))`,
      "Regression in v2 replay",
    );
    const all = (sql) => db.prepare(sql).all();
    return {
      totals: all("SELECT * FROM v.all_time"),
      rankings:
        all(`SELECT scenario,count(DISTINCT rid) releases,count(*) members,sum(anomaly) flags
      FROM v.rankings GROUP BY 1`),
      changes:
        all(`SELECT x.scenario,count(*) common,sum(x.wallet_rank<>y.wallet_rank) ranks,
      sum(x.rolling5 IS NOT y.rolling5) rolling5,sum(x.rolling10 IS NOT y.rolling10) rolling10,
      sum(x.anomaly<>y.anomaly) flags
      FROM i.rankings x JOIN v.releases r USING(slug) JOIN v.rankings y USING(rid,member_id)
      WHERE y.scenario='primary' GROUP BY 1`),
    };
  } finally {
    db.close();
  }
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const [mode, file] = process.argv.slice(2);
  if (process.argv.length !== 4 || !["seal", "compare"].includes(mode))
    throw Error("Pass seal PAIRED or compare SEALED");
  console.log(JSON.stringify(await (mode === "seal" ? seal : compare)(file)));
}
