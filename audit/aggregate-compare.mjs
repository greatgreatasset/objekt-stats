// Read-only sensitivity comparisons. Keep the tests of each assumption
// separate. Adding their wallet deltas would double-count overlaps.
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { frozenSource } from "../packages/indexer/src/history-cli.ts";
import { digest, reject } from "./custody.mjs";
import { format } from "./aggregate-pairs.mjs";
import { BASE_ADDRESSES } from "../packages/indexer/src/constants.ts";

export async function compare(file, projection) {
  const db = new DatabaseSync(":memory:");
  try {
    for (const [name, path] of Object.entries({ a: file, p: projection }))
      db.prepare("ATTACH DATABASE ? AS " + name).run(frozenSource(path));
    const g = db.prepare("SELECT * FROM a.generation").get();
    if (
      g?.format !== format ||
      g.stage !== "sealed" ||
      g.projection_sha256 !== (await digest(projection))
    )
      throw Error("Matching sealed aggregation and projection required");
    db.exec(`PRAGMA a.cache_size=-786432; PRAGMA a.mmap_size=2147418112;
      PRAGMA p.cache_size=-131072; PRAGMA temp_store=MEMORY`);
    const rows = (sql) => db.prepare(sql).all();
    // A second-contract copy is never an extra unit of supply. Compare
    // only other, unambiguous IDs in the same source transaction as context.
    db.exec(`
      CREATE TEMP TABLE pair_logs AS SELECT x.token_id,x.first_source,x.same_recipient,e.source,
        e.block_number,e.tx_hash,c.artist_id
        FROM a.pair_review x CROSS JOIN p.events e INDEXED BY event_token USING(token_id)
        CROSS JOIN p.token_cards t ON t.token_id=e.token_id CROSS JOIN a.cards c ON c.card_id=t.card_id
        WHERE e.source IN ('polygon-artms','polygon-triples') AND NOT e.is_spin;
      CREATE TEMP TABLE peer_counts AS SELECT l.token_id,l.first_source=l.source AS earlier,l.same_recipient,
        l.source='polygon-'||l.artist_id AS artist_contract,
        count(c.card_id) AS known,sum(coalesce(c.artist_id=l.artist_id,0)) AS supporting
        FROM pair_logs l CROSS JOIN p.events e ON e.source=l.source AND e.block_number=l.block_number
          AND e.tx_hash=l.tx_hash AND NOT e.is_spin
        LEFT JOIN a.pair_review x ON x.token_id=e.token_id
        LEFT JOIN p.token_cards t ON t.token_id=e.token_id AND x.token_id IS NULL
        LEFT JOIN a.cards c ON c.card_id=t.card_id GROUP BY l.token_id,l.source;
    `);
    reject(
      db,
      `SELECT 1 WHERE (SELECT count(*) FROM peer_counts)<>2*(SELECT count(*) FROM a.pair_review)`,
      "Incomplete Polygon transaction context",
    );
    const peers = rows(`SELECT same_recipient,artist_contract,count(*) AS logs,
        sum(known=0) AS no_known_peers,sum(known>0 AND known=supporting) AS all_same_artist,
        sum(known>0 AND supporting=0) AS all_other_artist,
        sum(known>supporting AND supporting>0) AS mixed
      FROM peer_counts GROUP BY 1,2`);

    // Rebuild candidate wallet sets from per-token decisions, independently
    // of the release/member rollups. Re-key the alternative Polygon selection
    // to the appropriate address before taking a distinct count.
    const spin = db
      .prepare("SELECT wallet_id FROM a.wallets WHERE address=?")
      .get(BASE_ADDRESSES.SPIN).wallet_id;
    db.exec(`
      CREATE TEMP TABLE sensitivity AS
      SELECT r.artist_id,s.wallet_id,
        sum(s.eligible) AS primary_count,sum(s.eligible240) AS extended,
        sum(s.candidate) AS unadjusted,
        sum(s.eligible AND b.basis<>'shop_inferred') AS strict_count,
        sum(s.reason='conflict') AS conflict_count,
        sum(s.reason='opening_without_prior' AND b.eligible) AS opening_count,
        sum(s.reason='polygon_pair_first' AND b.eligible) AS polygon_first
      FROM a.supply s CROSS JOIN a.policy b USING(card_id) CROSS JOIN a.releases r USING(rid)
      WHERE s.candidate OR s.reason IN ('opening_without_prior','conflict','polygon_pair_first')
      GROUP BY 1,2;
      CREATE UNIQUE INDEX sensitivity_id ON sensitivity(artist_id,wallet_id);
      CREATE TEMP TABLE aligned AS
      SELECT c.artist_id,w.wallet_id,count(*) AS n FROM a.pair_review x
      CROSS JOIN a.supply s ON s.token_id=x.token_id
      CROSS JOIN a.policy b ON b.card_id=s.card_id
      CROSS JOIN a.cards c ON c.card_id=s.card_id
      CROSS JOIN a.wallets w ON w.address=CASE WHEN x.artist_first THEN x.first_recipient ELSE x.second_recipient END
      WHERE b.eligible AND w.wallet_id<>${spin} GROUP BY 1,2;
    `);
    reject(
      db,
      `SELECT 1 FROM sensitivity s LEFT JOIN a.artist_wallets w USING(artist_id,wallet_id)
        WHERE s.unadjusted<>coalesce(w.before_pairing,0) OR s.primary_count<>coalesce(w.eligible,0)
          OR s.extended<>coalesce(w.eligible240,0)
      UNION ALL SELECT 1 FROM a.artist_wallets w LEFT JOIN sensitivity s USING(artist_id,wallet_id)
        WHERE s.wallet_id IS NULL LIMIT 1`,
      "Purchasing wallet sets disagree",
    );
    const alternatives = rows(`WITH cases AS (
        SELECT s.*,coalesce(a.n,0) AS polygon_artist FROM sensitivity s LEFT JOIN aligned a USING(artist_id,wallet_id)
        UNION ALL SELECT a.artist_id,a.wallet_id,0,0,0,0,0,0,0,a.n FROM aligned a
          LEFT JOIN sensitivity s USING(artist_id,wallet_id) WHERE s.wallet_id IS NULL
      ) SELECT artist_id,sum(primary_count) AS eligible,sum(primary_count>0) AS wallets,
        sum(strict_count) AS without_shop_inference,sum(strict_count>0) AS wallets_without_shop,
        sum(conflict_count) AS extra_curated,sum(primary_count=0 AND conflict_count>0) AS new_curated_wallets,
        sum(opening_count) AS extra_opening,sum(primary_count=0 AND opening_count>0) AS new_opening_wallets,
        sum(polygon_first) AS extra_first,sum(primary_count=0 AND polygon_first>0) AS new_first_wallets,
        sum(polygon_artist) AS extra_artist,sum(primary_count=0 AND polygon_artist>0) AS new_artist_wallets,
        sum(polygon_first<>polygon_artist) AS affected_address_balances
        FROM cases GROUP BY 1`);
    const views =
      rows(`SELECT scenario,count(*) AS ranked_rows,sum(rolling5 IS NOT NULL) rolling5,
      sum(rolling10 IS NOT NULL) rolling10,sum(anomaly) AS anomalies FROM a.rankings GROUP BY 1`);
    const direct =
      rows(`SELECT s.source,r.role,count(*) AS direct_mints,sum(e.input90 IS NOT NULL) AS paired
      FROM a.events e CROSS JOIN a.sources s USING(src) CROSS JOIN a.roles r ON r.code=e.role
      WHERE e.wallet_id=${spin} AND e.role<>0 GROUP BY 1,2`);
    return { peers, alternatives, views, direct };
  } finally {
    db.close();
  }
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  if (process.argv.length !== 4)
    throw Error("Pass SEALED_AGGREGATION PROJECTION");
  console.log(JSON.stringify(await compare(...process.argv.slice(2)), null, 2));
}
