// The metadata files have token scope, not event scope. Never let an
// additional copy of a card create a second mint or overwrite a conflict.
import { BASE_ADDRESSES } from "../packages/indexer/src/constants.ts";
import { seasonalFcoEdition } from "../packages/stats/src/fco.ts";
import { reject } from "./custody.mjs";
import { checkQueue } from "./projection-metadata.mjs";

const fields =
  "artist_id,collection_id,member,season,objekt_class,collection_no,on_offline";

export function addCards(db) {
  checkQueue(db);
  db.function(
    "edition",
    { deterministic: true },
    (objektClass, onOffline, collectionNo) =>
      seasonalFcoEdition({ objektClass, onOffline, collectionNo }),
  );
  db.exec(`
    CREATE TABLE lookups AS SELECT token_id,source,status,attempts,checked_at,http_status FROM queue.lookups;
    CREATE UNIQUE INDEX lookup_token ON lookups(token_id);
    CREATE TABLE cards(card_id INTEGER PRIMARY KEY,artist_id TEXT NOT NULL,collection_id TEXT NOT NULL,
      member TEXT NOT NULL,season TEXT NOT NULL,objekt_class TEXT NOT NULL,collection_no TEXT NOT NULL,
      on_offline TEXT NOT NULL CHECK(on_offline IN ('online','offline')),seasonal_edition INTEGER,
      UNIQUE(artist_id,collection_id)) STRICT;
    CREATE TABLE token_cards(token_id INTEGER PRIMARY KEY,card_id INTEGER,
      from_legacy INTEGER NOT NULL DEFAULT 0,from_base INTEGER NOT NULL DEFAULT 0,
      from_opening INTEGER NOT NULL DEFAULT 0,from_lookup INTEGER NOT NULL DEFAULT 0,
      consistent INTEGER NOT NULL DEFAULT 1 CHECK(consistent=1)) STRICT;
    CREATE TEMP TABLE resolved AS SELECT token_id,payload->>'artistId' AS artist_id,
      payload->>'collectionId' AS collection_id,payload->>'rawMember' AS member,payload->>'season' AS season,
      payload->>'objektClass' AS objekt_class,payload->>'collectionNo' AS collection_no,
      payload->>'onOffline' AS on_offline FROM queue.lookups WHERE status='resolved';
    CREATE TEMP TABLE opening_cards AS SELECT c.* FROM review.cards c JOIN review.groups g USING(token_id)
      WHERE g.cohort='opening_without_prior';
  `);
  reject(
    db,
    `SELECT 1 FROM queue.lookups WHERE status='resolved' AND
    ((payload->>'tokenId') IS NOT token_id OR attempts<1 OR checked_at IS NULL) LIMIT 1`,
    "Invalid lookup evidence",
  );
  reject(
    db,
    `SELECT 1 FROM queue.lookups q CROSS JOIN queue.queue_format f WHERE NOT EXISTS (
      SELECT 1 FROM events e INDEXED BY event_token WHERE e.token_id=q.token_id AND e.source=q.source
        AND NOT e.is_spin AND CASE q.source
          WHEN 'abstract' THEN e.block_number>f.abstract_end
          WHEN 'base' THEN e.block_number>f.base_end
          ELSE EXISTS (SELECT 1 FROM review_groups g WHERE g.token_id=q.token_id AND g.cohort='pending_card')
        END
    ) LIMIT 1`,
    "Lookup target outside its source window",
  );
  // UNION compares all seven card attributes. Incompatible labels for
  // the same artist/card fail the unique index instead of picking a winner.
  db.exec(`
    INSERT INTO cards(${fields},seasonal_edition)
    SELECT *,edition(objekt_class,on_offline,collection_no) FROM (
      SELECT artist_id,collection_id,raw_member AS member,season,objekt_class,collection_no,on_offline
        FROM legacy.collection_catalog
      UNION SELECT artist_id,collection_id,raw_member,season,objekt_class,collection_no,on_offline
        FROM base.collection_catalog
      UNION SELECT ${fields} FROM opening_cards
      UNION SELECT ${fields} FROM resolved
    ) ORDER BY artist_id,collection_id;
  `);
  for (const name of ["legacy", "base"]) {
    db.exec(`
      CREATE TEMP TABLE crosswalk(col_id INTEGER PRIMARY KEY,card_id INTEGER NOT NULL);
      INSERT INTO crosswalk SELECT c.col_id,k.card_id FROM ${name}.collection_catalog c
        LEFT JOIN cards k USING(artist_id,collection_id);
      INSERT INTO token_cards(token_id,card_id,from_${name})
        SELECT t.token_id,x.card_id,1 FROM ${name}.token_collections t LEFT JOIN crosswalk x USING(col_id)
        WHERE true ON CONFLICT(token_id) DO UPDATE SET from_${name}=1,consistent=card_id IS excluded.card_id;
      DROP TABLE crosswalk;
    `);
  }
  db.exec(`
    INSERT INTO token_cards(token_id,card_id,from_opening)
      SELECT o.token_id,c.card_id,1 FROM opening_cards o JOIN cards c USING(artist_id,collection_id)
      WHERE true ON CONFLICT(token_id) DO UPDATE SET from_opening=1,consistent=card_id IS excluded.card_id;
    -- The queue is a disjoint complement of the local sources. Keep every
    -- attempted token, including 404s and transport failures, in the join.
    INSERT INTO token_cards(token_id,card_id,from_lookup)
      SELECT l.token_id,c.card_id,1 FROM lookups l LEFT JOIN resolved r USING(token_id)
      LEFT JOIN cards c ON c.artist_id=r.artist_id AND c.collection_id=r.collection_id;
    DROP TABLE resolved;
    DROP TABLE opening_cards;
  `);
  reject(
    db,
    `SELECT 1 WHERE (SELECT count(*) FROM lineage)<>(SELECT count(*) FROM token_cards)
    OR EXISTS(SELECT 1 FROM lineage l LEFT JOIN token_cards t USING(token_id) WHERE t.token_id IS NULL)
    OR EXISTS(SELECT 1 FROM token_cards t LEFT JOIN lookups q USING(token_id)
      WHERE (t.card_id IS NULL)<>(coalesce(q.status,'resolved')<>'resolved'))`,
    "Missing, unexpected or unaccounted token metadata",
  );
  reject(
    db,
    `SELECT 1 FROM review.cards r LEFT JOIN token_cards t USING(token_id)
    LEFT JOIN cards k USING(card_id)
    WHERE (r.artist_id,r.collection_id,r.member,r.season,r.objekt_class,r.collection_no,r.on_offline)
    IS NOT (k.artist_id,k.collection_id,k.member,k.season,k.objekt_class,k.collection_no,k.on_offline)
    LIMIT 1`,
    "Prior reviewed card changed",
  );

  db.exec(`
    CREATE VIEW card_evidence AS SELECT t.token_id,t.card_id,c.artist_id,c.collection_id,c.member,c.season,
      c.objekt_class,c.collection_no,c.on_offline,c.seasonal_edition,
      t.from_legacy,t.from_base,t.from_opening,t.from_lookup,coalesce(q.status,'resolved') AS metadata_status
      FROM token_cards t LEFT JOIN cards c USING(card_id)
        LEFT JOIN lookups q ON t.from_lookup AND t.token_id=q.token_id;
    CREATE VIEW issuance AS SELECT e.*,m.role,k.card_id,k.artist_id,k.collection_id,k.member,k.season,
      k.objekt_class,k.collection_no,k.on_offline,k.seasonal_edition,k.metadata_status,
      CASE WHEN e.recipient='${BASE_ADDRESSES.SPIN}' THEN 1 ELSE 0 END AS direct_to_spin,
      date(e.block_time,'unixepoch') AS utc_day,'unverified' AS payment
      FROM mint_roles m JOIN evidence e USING(source,block_number,log_index,token_id)
      JOIN card_evidence k USING(token_id);
    CREATE VIEW spin_inputs AS SELECT e.*,k.card_id,k.artist_id,k.collection_id,k.season AS input_season,
      k.metadata_status FROM evidence e JOIN card_evidence k USING(token_id) WHERE e.kind='spin';
    CREATE VIEW unresolved AS SELECT l.token_id,l.source,l.status,l.attempts,l.checked_at,l.http_status
      FROM lookups l WHERE l.status<>'resolved';
    CREATE TABLE card_counts AS SELECT from_legacy,from_base,from_opening,from_lookup,
      count(*) AS ids,count(card_id) AS resolved FROM token_cards GROUP BY 1,2,3,4;
    CREATE TABLE lookup_counts AS SELECT source,status,count(*) AS ids FROM lookups GROUP BY 1,2;
    -- Evaluate the complete tail windows. Some IDs were already resolved
    -- in another catalog and never needed a lookup.
    CREATE TABLE tail_counts AS
    WITH tail AS (
      SELECT * FROM mint_roles WHERE source='abstract' AND block_number>(SELECT abstract_end FROM queue.queue_format)
      UNION ALL
      SELECT * FROM mint_roles WHERE source='base' AND block_number>(SELECT base_end FROM queue.queue_format)
    )
    SELECT m.source,m.role,c.artist_id,count(*) AS mints,count(t.card_id) AS resolved,
      sum(t.from_lookup) AS queued,count(c.seasonal_edition) AS seasonal_fcos
    FROM tail m CROSS JOIN token_cards t USING(token_id) LEFT JOIN cards c USING(card_id)
    GROUP BY 1,2,3;
  `);
  for (const table of [
    "lookups",
    "token_cards",
    "cards",
    "card_counts",
    "lookup_counts",
    "tail_counts",
  ])
    if (
      db.prepare("PRAGMA main.quick_check('" + table + "')").get()
        .quick_check !== "ok"
    )
      throw Error("Invalid card table " + table);
}
