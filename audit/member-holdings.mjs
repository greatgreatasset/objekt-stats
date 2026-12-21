// Compare the named prerequisite cards with the claimed April Fools bonuses.
// This is an observation immediately before the first bonus mint per campaign,
// not a claim about COSMO's off-chain eligibility snapshot.
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { frozenSource } from "../packages/indexer/src/history-cli.ts";
import { digest, reject } from "./custody.mjs";

export const campaigns = [
  ["artms|cream01|354Z", "artms|cream01|355Z", "polygon-artms"],
  ["artms|ever01|331Z", "artms|ever01|330Z", "abstract"],
  ["triples|ever01|356Z", "triples|ever01|357Z", "polygon-triples"],
];

export function compare(db) {
  db.exec(
    `CREATE TEMP TABLE campaigns(gift TEXT PRIMARY KEY,prerequisite TEXT,source TEXT);`,
  );
  const put = db.prepare("INSERT INTO campaigns VALUES(?,?,?)");
  for (const pair of campaigns) put.run(...pair);
  db.exec(`
    CREATE TEMP TABLE positions AS SELECT k.gift,c.drop_key=k.gift AS bonus,c.member_id,e.token_id,
      e.wallet_id,e.block_number,e.log_index,e.at,s.source,k.source AS campaign_source
      FROM campaigns k JOIN m.cards c ON c.drop_key IN (k.gift,k.prerequisite)
      CROSS JOIN m.observations o ON c.card_id=o.card_id
      CROSS JOIN a.events e ON e.id=o.id AND e.card_id=c.card_id
      CROSS JOIN a.sources s ON e.src=s.src;
    CREATE TEMP TABLE boundaries AS
      SELECT * FROM (SELECT *,row_number() OVER (PARTITION BY gift ORDER BY block_number,log_index) rn
        FROM positions WHERE bonus AND source=campaign_source) WHERE rn=1;
    CREATE TEMP TABLE balances AS
      SELECT t.gift,t.member_id,t.token_id,t.wallet_id AS original,
        (SELECT x.recipient FROM logs.events x INDEXED BY events_token
           WHERE x.source=t.source AND x.token_id=t.token_id AND
             (x.block_number,x.log_index)<(b.block_number,b.log_index)
           ORDER BY x.block_number DESC,x.log_index DESC LIMIT 1) AS holder
      FROM positions t JOIN boundaries b USING(gift) WHERE NOT t.bonus AND t.source=t.campaign_source
        AND (t.block_number,t.log_index)<(b.block_number,b.log_index);
    CREATE TEMP TABLE receipts AS
      SELECT gift,member_id,wallet_id,count(*) AS n FROM positions
      WHERE bonus AND source=campaign_source GROUP BY 1,2,3;
    CREATE TEMP TABLE held AS
      SELECT gift,member_id,w.wallet_id,count(*) AS n FROM balances b
        JOIN a.wallets w ON w.address=b.holder GROUP BY 1,2,3;
    CREATE TEMP TABLE minted AS
      SELECT gift,member_id,original AS wallet_id,count(*) AS n FROM balances GROUP BY 1,2,3;
  `);
  reject(
    db,
    `SELECT 1 WHERE (SELECT count(*) FROM boundaries)<>(SELECT count(*) FROM campaigns)
    OR EXISTS(SELECT 1 FROM balances WHERE holder IS NULL)
    OR EXISTS(SELECT 1 FROM positions WHERE bonus GROUP BY gift HAVING count(*)<>
      (SELECT sum(c.supply) FROM m.cards c WHERE c.drop_key=positions.gift))`,
    "Incomplete prerequisite evidence",
  );
  return db
    .prepare(
      `WITH any_member AS (SELECT DISTINCT gift,wallet_id FROM held),
      other AS (SELECT gift,count(*) AS later FROM positions WHERE bonus AND source<>campaign_source GROUP BY 1)
    SELECT r.gift,b.source,b.block_number,b.log_index,datetime(b.at,'unixepoch') AS first_utc,
      sum(r.n) AS gifts,coalesce(o.later,0) AS outside_chain,
      sum(min(r.n,coalesce(m.n,0))) AS original_same_member_units,
      sum(min(r.n,coalesce(h.n,0))) AS held_same_member_units,
      sum(CASE WHEN h.n>0 THEN r.n ELSE 0 END) AS has_same_member,
      sum(CASE WHEN z.wallet_id IS NOT NULL THEN r.n ELSE 0 END) AS has_any_member
    FROM receipts r JOIN boundaries b ON b.gift=r.gift LEFT JOIN other o ON o.gift=r.gift
    LEFT JOIN minted m ON m.gift=r.gift AND m.member_id=r.member_id AND m.wallet_id=r.wallet_id
    LEFT JOIN held h ON h.gift=r.gift AND h.member_id=r.member_id AND h.wallet_id=r.wallet_id
    LEFT JOIN any_member z ON z.gift=r.gift AND z.wallet_id=r.wallet_id
    GROUP BY r.gift ORDER BY 1`,
    )
    .all();
}

// Check the scope of Apollo's reported total separately from provenance.
// Equal counts alone cannot identify individual missing tokens.
export function supplyCoverage(db) {
  const rows = db
    .prepare(
      `WITH per_card AS (
      SELECT o.card_id,count(*) AS n,sum(o.src IN (1,2) AND l.abstract=0) AS no_abstract
      FROM m.observations o CROSS JOIN m.evidence d ON d.card_id=o.card_id
        CROSS JOIN a.events e ON e.id=o.id AND e.card_id=o.card_id
        CROSS JOIN p.lineage l ON l.token_id=e.token_id GROUP BY 1
    )
    SELECT c.basis,sign(c.supply-d.reported_supply) AS difference_sign,count(*) AS cards,
      sum(c.supply-d.reported_supply) AS difference,sum(x.no_abstract) AS uncarried,
      sum(c.supply-d.reported_supply=x.no_abstract) AS matching_differences,
      sum(c.supply<>x.n) AS incomplete
    FROM per_card x JOIN m.cards c USING(card_id) JOIN m.evidence d USING(card_id)
    GROUP BY 1,2`,
    )
    .all();
  if (
    rows.some((r) => r.incomplete) ||
    rows.reduce((n, r) => n + r.cards, 0) !==
      db.prepare("SELECT count(*) AS n FROM m.evidence").get().n
  )
    throw Error("Incomplete supply coverage");
  return rows;
}

export async function holdings(aggregation, report, projection, logs) {
  const db = new DatabaseSync(":memory:");
  try {
    for (const [name, file] of Object.entries({
      a: aggregation,
      m: report,
      p: projection,
      logs,
    })) {
      db.prepare("ATTACH DATABASE ? AS " + name).run(frozenSource(file));
    }
    const expected = [
      db.prepare("SELECT hashes->>'a' h FROM m.review").get().h,
      db.prepare("SELECT projection_sha256 h FROM a.generation").get().h,
      db.prepare("SELECT hashes->>'logs' h FROM p.manifest").get().h,
    ];
    for (const [i, f] of [aggregation, projection, logs].entries())
      if ((await digest(f)) !== expected[i])
        throw Error("Mismatched campaign evidence");
    db.exec(
      "PRAGMA a.mmap_size=2147418112; PRAGMA a.cache_size=-262144; PRAGMA p.cache_size=-786432; PRAGMA logs.cache_size=-131072; PRAGMA m.mmap_size=536870912",
    );
    return { bonuses: compare(db), supply: supplyCoverage(db) };
  } finally {
    db.close();
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  if (process.argv.length !== 6)
    throw Error("Pass AGGREGATION MEMBER_REVIEW PROJECTION LOGS");
  console.log(JSON.stringify(await holdings(...process.argv.slice(2))));
}
