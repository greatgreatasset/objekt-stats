-- All inputs use immutable attachments. Only temporary tables are built.
-- Keep 320Z in the joint Moonshot test without making it a 66th flagged key.
CREATE TEMP TABLE target AS
  SELECT d.event_id,d.event_key,d.event_slug,d.card_id,d.artist_id,d.collection_no,
    d.notice,d.member_id,r.member,r.cls,r.season,d.supply,t.eligible,t.eligible240,
    CASE WHEN f.basis='unresolved' THEN 'open'
      WHEN f.basis='badge_offer' THEN 'recorded'
      WHEN f.basis='duplicate_cap' THEN 'cap'
      WHEN d.event_slug='artms-birth' THEN 'scheduled'
      ELSE 'companion' END cohort
  FROM k.reviewed d JOIN k.roster r USING(card_id,event_id)
    JOIN v.card_totals t USING(card_id) LEFT JOIN k.findings f USING(event_key)
  WHERE f.basis IN ('unresolved','badge_offer','duplicate_cap')
    OR (d.event_slug='artms-birth' AND d.signal='member_sale')
    OR (d.event_slug='artms-moonshot-usa-latam' AND d.collection_no='320Z');
CREATE UNIQUE INDEX temp.target_card ON target(card_id);

CREATE TEMP TABLE obs AS
  SELECT t.event_key,t.event_slug,t.artist_id,t.member_id,t.collection_no,t.cohort,
    o.id,o.at,o.wallet_id,o.card_id,o.tx_id,o.wallet_mints,o.role,o.paired,o.eligible AS old_eligible
  FROM target t CROSS JOIN m.observations o USING(card_id);

-- Independent first-order checks against the frozen card ledger. The previous
-- observation eligibility is used for deductions only for unchanged open keys.
CREATE TEMP TABLE coverage AS
  SELECT card_id,count(*) n,sum(old_eligible) old_eligible,sum(paired) pairs,
    min(at) first_at,max(at) last_at FROM obs GROUP BY 1;
CREATE UNIQUE INDEX temp.coverage_card ON coverage(card_id);

-- Isolate one number per recipient. Use the same per-wallet mint count as
-- the original event stream so that unrelated items cannot disappear.
CREATE TEMP TABLE bundles AS
  SELECT event_key,wallet_id,tx_id,min(id) first_id,count(*) n,
    count(DISTINCT member_id) members
  FROM obs WHERE role=1 AND NOT paired
  GROUP BY 1,2,3 HAVING count(*)=max(wallet_mints) AND count(*)>=2;
CREATE TEMP TABLE sizes AS
  SELECT event_key,n,count(*) batches,sum(members=1) same,
    sum(members>1) mixed,sum(members=n) all_distinct
  FROM bundles GROUP BY 1,2;

-- Take one observation per wallet and key before conditioning on mixing.
-- Sample size is independent of repeat purchases beyond that first batch.
CREATE TEMP TABLE sample AS
  WITH choices AS (SELECT *,row_number() OVER (
    PARTITION BY event_key,wallet_id ORDER BY first_id) AS seq
    FROM bundles WHERE n IN (3,4))
  SELECT event_key,n,count(*) n_wallets,sum(members=1) same,
    sum(members>1) mixed,sum(members=n) all_distinct
  FROM choices WHERE seq=1 GROUP BY 1,2;

-- All six Moonshot numbers, paired by the three distinct tour events.
-- A shared drop number or date cannot merge two unrelated offers.
CREATE TEMP TABLE tour AS
  WITH grouped AS (
    SELECT event_slug,tx_id,wallet_id,count(*) n,count(DISTINCT collection_no) variants,
       count(DISTINCT member_id) members,count(DISTINCT card_id) designs
    FROM obs WHERE event_slug IN ('artms-moonshot-usa-latam','artms-moonshot-europe','artms-moonshot-australia')
      AND role=1 AND NOT paired GROUP BY 1,2,3
      HAVING count(*)=max(wallet_mints) AND count(*)>=2
  )
  SELECT event_slug,n,count(*) batches,sum(variants>1) both,
    sum(variants>1 AND members>1) both_mixed,sum(members=n) unique_members,
    sum(designs=n) unique_cards FROM grouped GROUP BY 1,2;

-- Compare exact wallet sets for the separately labelled sensitivity including
-- the companion. Do not promote any control or change the 347Z dispute.
CREATE TEMP TABLE deductions AS
  SELECT artist_id,wallet_id,sum(cohort='open') flagged,sum(cohort='companion') companion
  FROM obs WHERE old_eligible AND cohort IN ('open','companion') GROUP BY 1,2;
CREATE UNIQUE INDEX temp.deduction_key ON deductions(artist_id,wallet_id);
CREATE TEMP TABLE alternatives AS
  SELECT artist_id,sum(w.eligible) baseline,sum(w.eligible>0) wallets,
    sum(w.eligible-coalesce(d.flagged,0)) hold65,
    sum(w.eligible>coalesce(d.flagged,0)) wallets65,
    sum(w.eligible-coalesce(d.flagged+d.companion,0)) hold_joint,
    sum(w.eligible>coalesce(d.flagged+d.companion,0)) wallets_joint
  FROM v.artist_wallets w LEFT JOIN deductions d USING(artist_id,wallet_id) GROUP BY 1;
