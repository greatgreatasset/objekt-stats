// Scenario analysis only. Never change the sealed policy or its Spin pairs.
import { closeSync, openSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { frozenSource } from "../packages/indexer/src/history-cli.ts";
import { computeArtistSeriesStats } from "../packages/stats/src/metrics.ts";
import { digest, reject } from "./custody.mjs";
import { format } from "./member-review.mjs";

function prepare(db) {
  // The same number can span different members' anniversaries. Split on
  // verified event identity. Consolidate numbers only within a one-member
  // event in this scope, never just on similar titles or adjacent dates.
  db.exec(`
    CREATE TABLE decisions AS
      SELECT c.card_id,c.artist_id,c.member_id,c.rid,c.old_slug,c.collection_no,
        c.basis,e.event_id,e.event_slug,e.signal,r.event_count,v.members AS event_members,
        c.eligible,c.supply,
        CASE WHEN e.event_id IS NULL THEN NULL
          WHEN v.members=1 THEN 'solo/'||c.artist_id||'/'||c.season||'/'||c.objekt_class||'/'||c.member_id||'/'||e.event_id
          WHEN r.event_count>1 THEN c.old_slug||'/'||e.event_id
          ELSE c.old_slug END AS event_key,
        c.basis='shop_inferred' AND e.signal IN ('shop_sale','member_sale') AS sale_supported
      FROM m.cards c JOIN m.evidence e USING(card_id) JOIN m.releases r USING(rid)
      LEFT JOIN m.events v ON c.artist_id=v.artist_id AND c.season=v.season AND v.event_id=e.event_id;
    CREATE UNIQUE INDEX decision_card ON decisions(card_id);
    CREATE TEMP TABLE focus AS SELECT o.id,o.at,o.tx_id,o.wallet_id,o.wallet_mints,
      d.artist_id,d.rid,d.member_id,d.card_id,d.old_slug,d.event_key,d.sale_supported,d.signal,
      o.eligible,o.day
      FROM m.observations o CROSS JOIN decisions d USING(card_id);
    CREATE TABLE bundles AS
      WITH x AS (
        SELECT event_key,tx_id,wallet_id,count(*) AS n,count(DISTINCT member_id) AS members
        FROM focus WHERE eligible AND sale_supported GROUP BY 1,2,3
        HAVING count(*)=max(wallet_mints) AND count(*)>=2
      ) SELECT event_key,count(*) AS batches,sum(members>1) AS mixed FROM x GROUP BY 1;
    CREATE UNIQUE INDEX bundle_id ON bundles(event_key);
    CREATE TABLE flagged AS SELECT event_key FROM bundles WHERE batches>=20 AND mixed*10>=9*batches;
    CREATE UNIQUE INDEX flagged_event ON flagged(event_key);
    CREATE TABLE wallet_changes AS
      SELECT artist_id,wallet_id,
        sum(CASE WHEN eligible AND signal='gift' THEN 1 ELSE 0 END) AS gifts,
        sum(CASE WHEN eligible AND NOT sale_supported THEN 1 ELSE 0 END) AS text_removed,
        sum(CASE WHEN eligible AND (NOT sale_supported OR f.event_key IS NOT NULL) THEN 1 ELSE 0 END) AS stress_removed,
        sum(CASE WHEN eligible AND signal<>'member_sale' THEN 1 ELSE 0 END) AS explicit_removed,
        sum(eligible) AS scoped
      FROM focus x LEFT JOIN flagged f USING(event_key) GROUP BY 1,2;
    CREATE UNIQUE INDEX change_key ON wallet_changes(artist_id,wallet_id);
    CREATE TABLE estimates AS
      SELECT artist_id,sum(eligible) AS baseline,sum(eligible>0) AS original_wallets,
        sum(eligible-coalesce(gifts,0)) AS no_gifts,sum(eligible>coalesce(gifts,0)) AS no_gifts_wallets,
        sum(eligible-coalesce(text_removed,0)) AS text_only,sum(eligible>coalesce(text_removed,0)) AS text_wallets,
        sum(eligible-coalesce(stress_removed,0)) AS stress,sum(eligible>coalesce(stress_removed,0)) AS stress_wallets,
        sum(eligible-coalesce(explicit_removed,0)) AS explicit_only,sum(eligible>coalesce(explicit_removed,0)) AS explicit_wallets
      FROM a.artist_wallets w LEFT JOIN wallet_changes d USING(artist_id,wallet_id) GROUP BY 1;
    CREATE TABLE releases(scenario TEXT,slug TEXT,artist_id TEXT,first_day TEXT,mints INTEGER,wallets INTEGER,
      members INTEGER,PRIMARY KEY(scenario,slug)) WITHOUT ROWID;
    CREATE TABLE members(scenario TEXT,slug TEXT,member_id TEXT,mints INTEGER,wallets INTEGER,top_wallet INTEGER,
      PRIMARY KEY(scenario,slug,member_id)) WITHOUT ROWID;
    CREATE TABLE rankings(scenario TEXT,slug TEXT,member_id TEXT,wallet_rank INTEGER,mint_rank INTEGER,
      rolling5 REAL,rolling10 REAL,anomaly INTEGER,details TEXT,PRIMARY KEY(scenario,slug,member_id)) WITHOUT ROWID;
  `);
  reject(
    db,
    `SELECT 1 FROM wallet_changes d LEFT JOIN a.artist_wallets a USING(artist_id,wallet_id)
    WHERE d.scoped>coalesce(a.eligible,0)
    UNION ALL SELECT 1 FROM m.releases r WHERE r.basis IN ('conflict','shop_inferred') AND r.cards<>r.matched
    UNION ALL SELECT 1 FROM focus WHERE eligible AND signal IS NULL
    UNION ALL SELECT 1 FROM estimates e JOIN a.all_time a USING(artist_id)
      WHERE (e.baseline,e.original_wallets) IS NOT (a.eligible,a.wallets) LIMIT 1`,
    "Incomplete coverage or impossible wallet change",
  );
}

function scenario(db, mode) {
  const regroup = mode === "events" || mode === "stress";
  const key = regroup ? "x.event_key" : "x.old_slug";
  const keep =
    mode === "baseline"
      ? "1"
      : mode === "stress"
        ? "x.sale_supported AND NOT EXISTS (SELECT 1 FROM flagged f WHERE f.event_key=x.event_key)"
        : "x.sale_supported";
  const field = {
    baseline: "baseline",
    text: "text_only",
    events: "text_only",
    stress: "stress",
  }[mode];
  // Only replace the provisional shop groups. Every other baseline row
  // keeps its eligible counts, original first day, and paired exclusions.
  db.prepare(
    `INSERT INTO releases SELECT ?,r.slug,r.artist_id,r.first_day,r.eligible,r.wallets,r.members
    FROM a.release_totals r WHERE r.eligible>0 AND NOT EXISTS (
      SELECT 1 FROM m.releases c WHERE c.rid=r.rid AND c.basis='shop_inferred')`,
  ).run(mode);
  db.prepare(
    `INSERT INTO members SELECT ?,r.slug,u.member_id,u.eligible,u.wallets,u.top_wallet
    FROM a.release_members u JOIN a.releases r USING(rid) JOIN releases b ON b.slug=r.slug
    WHERE b.scenario=? AND u.eligible>0`,
  ).run(mode, mode);
  db.exec(`CREATE TEMP TABLE included AS
    SELECT ${key} AS slug,x.artist_id,x.member_id,x.wallet_id,x.eligible,x.day
      FROM focus x WHERE ${keep} AND x.rid IN (SELECT rid FROM m.releases WHERE basis='shop_inferred');`);
  db.prepare(
    `INSERT INTO releases SELECT ?,slug,artist_id,min(day),sum(eligible),
      count(DISTINCT wallet_id) FILTER(WHERE eligible),count(DISTINCT member_id) FILTER(WHERE eligible)
    FROM included GROUP BY slug,artist_id HAVING sum(eligible)>0`,
  ).run(mode);
  db.prepare(
    `INSERT INTO members SELECT ?,slug,member_id,sum(n),count(*),max(n)
    FROM (SELECT slug,member_id,wallet_id,count(*) n FROM included WHERE eligible GROUP BY 1,2,3)
    GROUP BY slug,member_id`,
  ).run(mode);
  db.exec("DROP TABLE included");
  const releases = db
    .prepare("SELECT * FROM releases WHERE scenario=? ORDER BY first_day,slug")
    .all(mode);
  const members = Object.groupBy(
    db
      .prepare("SELECT * FROM members WHERE scenario=? ORDER BY slug,member_id")
      .all(mode),
    (r) => r.slug,
  );
  const put = db.prepare("INSERT INTO rankings VALUES(?,?,?,?,?,?,?,?,?)");
  for (const { artist_id: artistId, expected } of db
    .prepare("SELECT artist_id," + field + " expected FROM estimates")
    .all()) {
    const series = [];
    let n = 0;
    for (const r of releases.filter((r) => r.artist_id === artistId)) {
      const ms = members[r.slug];
      if (
        ms?.length !== r.members ||
        ms.reduce((sum, m) => sum + m.mints, 0) !== r.mints ||
        ms.some((m) => m.wallets > r.wallets)
      )
        throw Error("Inconsistent membership: " + r.slug);
      n += r.mints;
      if (r.members < 2) continue;
      series.push({
        artistId,
        slug: r.slug,
        startAt: r.first_day,
        includeInPopularity: true,
        uniqueBuyers: r.wallets,
        memberMints: ms.map((m) => ({
          memberId: m.member_id,
          mintCount: m.mints,
          uniqueBuyers: m.wallets,
          topBuyerMints: m.top_wallet,
        })),
      });
    }
    if (n !== expected) throw Error("All-time wallet mismatch for " + mode);
    for (const [slug, stats] of computeArtistSeriesStats(series)) {
      for (const m of stats)
        put.run(
          mode,
          slug,
          m.memberId,
          m.uniqueBuyersRank,
          m.rank,
          m.rolling5Rank,
          m.rolling10Rank,
          Number(m.isAnomaly),
          JSON.stringify(m),
        );
    }
  }
  if (mode === "baseline") {
    reject(
      db,
      `SELECT 1 WHERE (SELECT count(*) FROM rankings WHERE scenario='baseline')<>
      (SELECT count(*) FROM a.rankings WHERE scenario='primary') OR EXISTS(
        SELECT 1 FROM a.rankings x JOIN a.releases r USING(rid) LEFT JOIN rankings b
          ON b.slug=r.slug AND b.member_id=x.member_id AND b.scenario='baseline'
        WHERE x.scenario='primary' AND b.details IS NOT x.details)
      OR EXISTS (SELECT 1 FROM a.release_totals r LEFT JOIN releases b ON b.slug=r.slug AND b.scenario='baseline'
        WHERE r.eligible>0 AND (r.eligible,r.wallets,r.members,r.first_day) IS NOT (b.mints,b.wallets,b.members,b.first_day))`,
      "Did not reproduce sealed release and ranking baseline",
    );
  }
}

export async function impact(aggregation, report, out) {
  const files = { a: aggregation, m: report };
  const hashes = {};
  for (const [name, file] of Object.entries(files)) {
    frozenSource(file);
    hashes[name] = await digest(file);
  }
  closeSync(openSync(out, "wx", 0o600));
  const db = new DatabaseSync(out);
  try {
    for (const [name, file] of Object.entries(files))
      db.prepare("ATTACH DATABASE ? AS " + name).run(frozenSource(file));
    db.exec(
      "PRAGMA temp_store=MEMORY; PRAGMA cache_size=-131072; PRAGMA m.mmap_size=1073741824; PRAGMA a.mmap_size=2147418112; BEGIN",
    );
    const review = db.prepare("SELECT * FROM m.review").get();
    if (review?.format !== format || JSON.parse(review.hashes).a !== hashes.a)
      throw Error("Wrong aggregation for member review");
    prepare(db);
    for (const mode of ["baseline", "text", "events", "stress"])
      scenario(db, mode);
    db.exec("CREATE TABLE comparison(hashes TEXT,status TEXT)");
    db.prepare("INSERT INTO comparison VALUES(?,'incomplete')").run(
      JSON.stringify(hashes),
    );
    if (db.prepare("PRAGMA main.quick_check").get().quick_check !== "ok")
      throw Error("Comparison integrity failure");
    db.exec("COMMIT");
    return db.prepare("SELECT * FROM estimates").all();
  } finally {
    db.close();
  }
}
export async function diagnostics(report, file) {
  const db = new DatabaseSync(":memory:");
  try {
    db.prepare("ATTACH DATABASE ? AS m").run(frozenSource(report));
    db.prepare("ATTACH DATABASE ? AS i").run(frozenSource(file));
    db.exec("PRAGMA query_only=ON");
    if (
      db.prepare("SELECT hashes->>'m' h FROM i.comparison").get().h !==
      (await digest(report))
    )
      throw Error("Wrong review digest");
    const [reports, checks] = readFileSync(
      new URL("./member-checks.sql", import.meta.url),
      "utf8",
    ).split("-- Exceptions below");
    const run = (part) =>
      part
        .replace(/^--.*$/gm, "")
        .split(";")
        .filter((s) => s.trim())
        .map((sql) => db.prepare(sql).all());
    const errors = run(checks).flat();
    if (errors.length)
      throw Error("Member review discrepancies: " + JSON.stringify(errors));
    return run(reports);
  } finally {
    db.close();
  }
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  if (process.argv.length !== 5)
    throw Error(
      "Pass AGGREGATION MEMBER_REVIEW NEW or --read MEMBER_REVIEW IMPACT",
    );
  console.log(
    JSON.stringify(
      process.argv[2] === "--read"
        ? await diagnostics(...process.argv.slice(3))
        : await impact(...process.argv.slice(2)),
      null,
      2,
    ),
  );
}
