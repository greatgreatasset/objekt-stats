// Private, immutable inputs shared by all local website projections. The
// workspace indexer and D1 store are never opened by this tool.
import { DatabaseSync } from "node:sqlite";
import { closeSync, openSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { digest, reject } from "./custody.mjs";
import { report, reviewDigest } from "./checkout-register.mjs";
import { inputs } from "./pack-review.mjs";
import { frozenSource } from "../packages/indexer/src/history-cli.ts";

export const version = "objekt-stats/site-facts/1";
export const aggregate = "data/raw/shadow-aggregate-2026-12-18-v2.sqlite";
export const aggregateHash =
  "467c129a0d7bb2e3f39aaaf66255620db51bb5492b3663765ebf1720bba3c9c5";
export const impact = "data/raw/shadow-member-impact-2026-12-18-v1.sqlite";
export const scenarios = ["baseline", "exclude65", "joint"];
export function fresh(file) {
  if (!file.endsWith(".sqlite")) throw Error("Pass a fresh SQLite path");
  closeSync(openSync(file, "wx", 0o600));
  return new DatabaseSync(file);
}
export async function attach(db, alias, file, hash) {
  if (!/^[a-z]+$/.test(alias)) throw Error("Bad schema");
  const uri = frozenSource(file);
  if (!hash || (await digest(file)) !== hash)
    throw Error("Wrong digest for " + alias);
  db.prepare("ATTACH DATABASE ? AS " + alias).run(uri);
}
export async function checkout() {
  if ((await digest(report)) !== reviewDigest)
    throw Error("Wrong checkout supplement");
  const data = JSON.parse(readFileSync(report, "utf8"));
  if (
    data.hashes.v !== aggregateHash ||
    data.hashes.i !== inputs.i[1] ||
    data.status !== "incomplete"
  )
    throw Error("Mismatched evidence");
  return data;
}

export function exclusions(db, data) {
  db.exec(
    "CREATE TABLE exclusions(rid INTEGER PRIMARY KEY,original TEXT NOT NULL UNIQUE,cohort TEXT NOT NULL) STRICT",
  );
  const put =
    db.prepare(`INSERT INTO exclusions SELECT r.rid,r.slug,? FROM a.release_totals r
    LEFT JOIN a.pack_findings f ON f.event_key=r.slug
    WHERE r.slug=? AND r.eligible=? AND r.eligible240=r.eligible AND r.eligible=r.supply
      AND r.paired=0 AND ((?='open' AND f.basis='unresolved' AND f.scope='flagged' AND NOT f.hold)
        OR (?='companion' AND r.slug='artms-binary01-dco-320z' AND f.event_key IS NULL))`);
  for (const r of data.rows.filter((x) =>
    ["open", "companion"].includes(x.cohort),
  )) {
    if (
      put.run(r.cohort, r.event_key, r.eligible, r.cohort, r.cohort).changes !==
      1
    )
      throw Error("Wrong exclusion " + r.event_key);
  }
  reject(
    db,
    `SELECT 1 WHERE (SELECT count(*) FROM exclusions WHERE cohort='open')<>65
    OR (SELECT count(*) FROM exclusions WHERE cohort='companion')<>1
    OR (SELECT sum(eligible) FROM a.release_totals JOIN exclusions USING(rid) WHERE cohort='open') IS NOT 436096
    OR EXISTS(SELECT 1 FROM a.policy p JOIN exclusions x USING(rid)
      WHERE basis<>'shop_inferred' OR p.curated_mechanic IS NOT NULL OR NOT p.eligible)
    OR EXISTS(SELECT 1 FROM a.pack_findings f LEFT JOIN exclusions x ON x.original=f.event_key
       WHERE f.basis='unresolved' AND x.cohort IS NOT 'open')`,
    "Unsafe exclusion list",
  );
}

// Count raw recipients and both eligibility windows directly from tokens.
// Positive counts define the sets. A wallet appearing in several groups
// contributes once per applicable scope, including after an exclusion.
export function walletFacts(db) {
  db.exec(`
    CREATE TEMP TABLE holdings AS
      SELECT r.artist_id,p.member_id,s.wallet_id,count(*) supply,
        sum(s.eligible) n,sum(s.eligible240) n240,
        sum(CASE WHEN x.cohort='open' THEN s.eligible ELSE 0 END) held,
        sum(CASE WHEN x.cohort='companion' THEN s.eligible ELSE 0 END) sibling
      FROM a.supply s CROSS JOIN a.policy p USING(card_id) CROSS JOIN a.releases r USING(rid)
      LEFT JOIN exclusions x USING(rid) WHERE p.tracked GROUP BY 1,2,3;
    CREATE TEMP TABLE combined AS SELECT artist_id,wallet_id,sum(supply) supply,sum(n) n,sum(n240) n240,
      sum(held) held,sum(sibling) sibling FROM holdings GROUP BY 1,2;
    CREATE TABLE balances(scenario TEXT,artist_id TEXT,member_id TEXT,supply INTEGER,recipients INTEGER,
      eligible INTEGER,wallets INTEGER,eligible240 INTEGER,wallets240 INTEGER,
      PRIMARY KEY(scenario,artist_id,member_id)) WITHOUT ROWID;
  `);
  for (const [scenario, minus] of [
    ["baseline", "0"],
    ["exclude65", "held"],
    ["joint", "held+sibling"],
  ]) {
    for (const [from, member] of [
      ["holdings", "member_id"],
      ["combined", "''"],
    ]) {
      db.prepare(
        `INSERT INTO balances
        SELECT ?,artist_id,${member},sum(supply),count(*),
          sum(n-(${minus})),sum(n>(${minus})),sum(n240-(${minus})),sum(n240>(${minus}))
        FROM ${from} WHERE ${member} IS NOT NULL GROUP BY 2,3`,
      ).run(scenario);
    }
  }
  reject(
    db,
    `SELECT 1 FROM holdings WHERE held+sibling>min(n,n240)
    UNION ALL SELECT 1 FROM balances b JOIN a.all_time t USING(artist_id)
      WHERE b.scenario='baseline' AND b.member_id='' AND
        (b.eligible,b.wallets,b.eligible240,b.wallets240) IS NOT (t.eligible,t.wallets,t.eligible240,t.wallets240)
    UNION ALL SELECT 1 FROM balances b JOIN a.member_all_time t USING(member_id)
      WHERE b.scenario='baseline' AND
        (b.eligible,b.wallets,b.eligible240,b.wallets240) IS NOT (t.eligible,t.wallets,t.eligible240,t.wallets240)
    LIMIT 1`,
    "Wallet reconstruction failed",
  );
  db.exec("DROP TABLE temp.holdings; DROP TABLE temp.combined");
}

export async function build(file) {
  const data = await checkout();
  const db = fresh(file);
  try {
    await attach(db, "a", aggregate, aggregateHash);
    db.exec(
      "PRAGMA temp_store=FILE; PRAGMA cache_size=-262144; PRAGMA a.mmap_size=1073741824; BEGIN",
    );
    reject(
      db,
      `SELECT 1 WHERE (SELECT stage FROM a.generation WHERE status='incomplete'
      AND primary_seconds=90 AND alternate_seconds=240) IS NOT 'sealed'`,
      "Wrong ledger",
    );
    exclusions(db, data);
    console.error("Rebuilding distinct recipients and candidate balances");
    walletFacts(db);
    for (const t of data.alternatives) {
      for (const [scenario, n, w] of [
        ["baseline", t.baseline, t.wallets],
        ["exclude65", t.hold65, t.wallets65],
        ["joint", t.hold_joint, t.wallets_joint],
      ]) {
        const b = db
          .prepare(
            "SELECT * FROM balances WHERE scenario=? AND artist_id=? AND member_id=''",
          )
          .get(scenario, t.artist_id);
        if (b?.eligible !== n || b.wallets !== w)
          throw Error("Independent checkout comparison failed");
      }
    }
    console.error("Computing supply times and sale exclusions");
    db.exec(`
      CREATE TABLE periods AS SELECT s.card_id,min(e.at) first_at,max(e.at) last_at,count(*) n,
        sum(s.reason='opening_without_prior') opening,sum(s.reason='polygon_pair_first') polygon,
        sum(s.reason='direct_to_spin') direct,sum(s.paired AND s.candidate) deducted
      FROM a.supply s CROSS JOIN a.events e ON e.id=s.id GROUP BY 1;
      CREATE UNIQUE INDEX one_period ON periods(card_id);
      CREATE TABLE spin_days AS SELECT d.card_id,d.day,sum(d.inputs) n,sum(d.paired) paired
        FROM a.spin_daily d CROSS JOIN a.policy p USING(card_id) WHERE p.tracked GROUP BY 1,2;
      CREATE UNIQUE INDEX spin_time ON spin_days(card_id,day);
      CREATE TABLE spin_cards AS SELECT card_id,sum(n) n,sum(paired) paired FROM spin_days GROUP BY 1;
      CREATE UNIQUE INDEX spin_input ON spin_cards(card_id);
    `);
    console.error("Reconciling paired inputs and outputs");
    db.exec(`
      CREATE TEMP TABLE pairs AS
        SELECT i.wallet_id,i.at,s.artist_id,i.card_id sent,o.card_id pulled,s.objekt_class
        FROM a.events o INDEXED BY once90 CROSS JOIN a.events i ON i.id=o.input90
        CROSS JOIN a.cards s ON s.card_id=o.card_id WHERE o.input90 IS NOT NULL;
      CREATE TABLE spin_outcomes AS SELECT artist_id,count(*) n,count(distinct wallet_id) wallets,
        min(at) first_at,max(at) last_at,sum(objekt_class='First') fco,sum(objekt_class='Special') sco,
        sum(objekt_class='Premier') premier FROM pairs GROUP BY 1;
      CREATE TABLE spin_pulls AS SELECT pulled card_id,count(*) n,
        sum(objekt_class IN ('Special','Premier')) rare FROM pairs GROUP BY 1;
      CREATE UNIQUE INDEX spin_output ON spin_pulls(card_id);
      CREATE TABLE spin_seasons AS SELECT * FROM a.spin_seasons;
      CREATE TABLE scope AS SELECT * FROM a.sources;
    `);
    reject(
      db,
      `SELECT 1 WHERE (SELECT sum(n) FROM periods)<>25679170
      OR (SELECT sum(n) FROM spin_days)<>7661835 OR (SELECT sum(paired) FROM spin_days)<>6790397
      OR (SELECT sum(n) FROM spin_outcomes)<>6790397 OR (SELECT sum(deducted) FROM periods)<>6623700
      OR (SELECT sum(opening) FROM periods)<>1479 OR (SELECT sum(polygon) FROM periods)<>2397
      OR (SELECT sum(direct) FROM periods)<>3 OR (SELECT count(*) FROM balances)<>93
      OR EXISTS(SELECT 1 FROM a.card_totals t LEFT JOIN periods d ON d.card_id IS t.card_id
        LEFT JOIN spin_pulls s ON s.card_id=t.card_id WHERE t.supply IS NOT d.n OR t.paired<>coalesce(s.n,0))`,
      "Incomplete site facts",
    );
    db.exec(
      "CREATE TABLE manifest(format TEXT,aggregate_hash TEXT,checkout_hash TEXT,stage TEXT,status TEXT)",
    );
    db.prepare("INSERT INTO manifest VALUES(?,?,?,'sealed','incomplete')").run(
      version,
      aggregateHash,
      reviewDigest,
    );
    if (db.prepare("PRAGMA main.quick_check").get().quick_check !== "ok")
      throw Error("Damaged facts");
    db.exec("COMMIT");
    return db.prepare("SELECT * FROM balances WHERE member_id=''").all();
  } finally {
    db.close();
  }
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  if (process.argv.length !== 3) throw Error("Pass NEW.sqlite");
  console.table(await build(process.argv[2]));
}
