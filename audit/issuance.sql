-- Read only on the private report built by issuance.mjs. No wallet addresses.
-- Cohorts can overlap. A repeated Transfer does not establish a second sale.
SELECT summary->>'status' AS status FROM findings;
SELECT * FROM intersections ORDER BY 1,2,3,4;
SELECT cohort,count(*) AS ids FROM groups GROUP BY 1;
SELECT source,role,count(*) AS logs FROM issuance GROUP BY 1,2;
SELECT origin,source,count(*) AS probes,count(owner) AS holders,count(revert) AS absent
FROM observations GROUP BY 1,2;
SELECT source,count(*) AS transactions,sum(pending) AS pending,sum(mints-pending) AS known_peers
FROM pending_transactions GROUP BY 1;
SELECT cohort,prior_custody,count(*) AS tokens,sum(earlier_spins) AS spin_inputs,
  sum(probed_absent) AS absent_at_opening,count(seasonal_edition) AS seasonal_fcos
FROM repeated_base GROUP BY 1,2;

-- Polygon, in both orders. The old catalog has one card per ID.
SELECT first_source,same_recipient,count(*) AS pairs,sum(artist_first) AS artist_matches_first,
  sum(retained_first) AS earlier_retained,count(abstract_recipient) AS on_abstract,
  count(base_recipient) AS on_base,sum(still_with_recipients) AS unchanged_positions
FROM pairs GROUP BY 1,2;
SELECT artist_id,objekt_class,count(*) AS ids,
  sum(abstract_recipient IS NULL) AS without_abstract,sum(base_recipient IS NULL) AS without_base
FROM pairs JOIN cards USING(token_id) GROUP BY 1,2;
-- Sensitivity to choosing the earlier vs artist-associated contract.
-- These differences are review counts only. Neither choice defines a purchase.
SELECT c.artist_id,count(*) AS ids,count(c.seasonal_edition) AS seasonal_fco,
  sum(NOT p.artist_first) AS artist_second,
  sum(NOT p.artist_first AND a.utc_day<>b.utc_day) AS different_day,
  sum(NOT p.artist_first AND NOT p.same_recipient) AS different_recipient
FROM pairs p JOIN cards c USING(token_id)
JOIN issuance a ON a.token_id=p.token_id AND a.source=p.first_source
JOIN issuance b ON b.token_id=p.token_id AND b.source=p.second_source
GROUP BY 1;
SELECT e.source,e.kind,e.recipient='0x0000000000000000000000000000000000000000' AS burn,
  count(*) AS logs,count(DISTINCT e.token_id) AS ids,
  sum(e.source='polygon-'||c.artist_id) AS artist_contract
FROM evidence e JOIN pairs p USING(token_id) JOIN cards c USING(token_id)
WHERE e.chain='polygon' AND e.kind<>'mint' GROUP BY 1,2,3;

-- A corroborating sibling is another ID held at Polygon close with an early
-- Abstract mint to the address receiving the disputed ID. Inspect divergent
-- siblings too. This comparison does not establish a common wallet identity.
SELECT p.first_source,s.alignment,p.artist_first,count(*) AS ids,
  sum(first_support) AS to_first,sum(second_support) AS to_second,
  sum(first_divergent) AS elsewhere_first,sum(second_divergent) AS elsewhere_second
FROM recipient_support s JOIN pairs p USING(token_id) GROUP BY 1,2,3;
SELECT count(*) AS sibling_ids,count(DISTINCT holder) AS polygon_holders,
  count(abstract_recipient) AS early_mints,count(DISTINCT abstract_recipient) AS destinations
FROM sibling_paths;
SELECT artist_matches,count(*) AS sides,sum(aligned>0) AS aligned_ids,
  min(aligned) AS fewest_aligned,max(aligned) AS most_aligned,
  sum(divergent>0) AS with_divergence,sum(carried=0) AS without_sibling_mints
FROM recipient_review GROUP BY 1;

-- Recipient-level and transaction-level context are different denominators.
WITH batches AS (
  SELECT tx_hash,sum(mints) AS n,sum(unmatched) AS u FROM opening_transactions GROUP BY 1
)
SELECT n>u AS mixed,count(*) AS transactions,sum(u) AS unmatched,sum(n-u) AS other_mints
FROM batches GROUP BY 1;
SELECT count(*) AS recipient_batches,sum(unmatched) AS unmatched,
  sum(mints>unmatched) AS mixed_recipient_batches
FROM opening_transactions WHERE unmatched>0;
SELECT with_prior>0 AS also_received_older_ids,count(*) AS recipients,
  sum(unmatched) AS unmatched,sum(with_prior) AS others
FROM opening_wallets GROUP BY 1;
SELECT count(*) AS additional_base_cards,
  count(*) FILTER(WHERE EXISTS(SELECT 1 FROM spin_inputs s
    WHERE s.token_id=m.token_id AND s.source='base')) AS subsequently_spun
FROM metadata m JOIN groups USING(token_id)
WHERE cohort='opening_without_prior' AND origin='base';
SELECT c.artist_id,c.on_offline,count(*) AS opening_mints,count(DISTINCT e.recipient) AS recipients,
  count(c.seasonal_edition) AS seasonal_fco,
  count(DISTINCT e.recipient) FILTER(WHERE c.seasonal_edition IS NOT NULL) AS fco_recipients,
  datetime(min(e.block_time),'unixepoch') AS first_utc,datetime(max(e.block_time),'unixepoch') AS last_utc
FROM issuance i JOIN cards c USING(token_id) JOIN evidence e USING(source,block_number,log_index,token_id)
WHERE i.role='opening_without_prior' GROUP BY 1,2;
-- Match cards across the boundary without using their numbers as cutoffs.
WITH later AS (
  SELECT DISTINCT artist_id,collection_id FROM cards JOIN groups USING(token_id) WHERE cohort='within_range'
)
SELECT c.artist_id,c.on_offline,count(*) AS opening_mints,
  count(l.collection_id) AS same_card_later,count(DISTINCT l.collection_id) AS shared_cards
FROM groups g JOIN cards c USING(token_id) LEFT JOIN later l USING(artist_id,collection_id)
WHERE g.cohort='opening_without_prior' GROUP BY 1,2;
SELECT c.artist_id,count(DISTINCT i.token_id) AS seasonal_fco,count(DISTINCT e.recipient) AS recipients,
  count(DISTINCT e.tx_hash) AS transactions,count(s.token_id) AS later_spin_inputs
FROM issuance i JOIN cards c USING(token_id) JOIN evidence e USING(source,token_id,block_number,log_index)
LEFT JOIN spin_inputs s ON s.token_id=i.token_id AND s.source=i.source
WHERE i.role='opening_without_prior' AND c.seasonal_edition IS NOT NULL GROUP BY 1;
SELECT cohort,source,kind,count(*) AS logs,count(DISTINCT token_id) AS ids
FROM groups JOIN evidence USING(token_id)
WHERE cohort IN ('opening_without_prior','pending_card','later_repeat','within_range')
GROUP BY 1,2,3;
SELECT g.cohort,c.artist_id,c.on_offline,c.objekt_class,count(*) AS ids,
  count(DISTINCT e.tx_hash) AS transactions,count(DISTINCT e.recipient) AS recipients
FROM groups g LEFT JOIN cards c USING(token_id) JOIN evidence e USING(token_id)
WHERE g.cohort IN ('later_repeat','within_range','pending_card')
  AND e.kind='mint' AND (e.chain='base' OR g.cohort='pending_card')
GROUP BY 1,2,3,4;

-- The following checks should return no rows.
SELECT 'evidence count' AS issue WHERE
  (SELECT count(*) FROM evidence)<>(SELECT sum(events) FROM paths) OR
  (SELECT count(*) FROM issuance)<>(SELECT count(*) FROM evidence WHERE kind='mint') OR
  (SELECT count(*) FROM spin_inputs)<>(SELECT count(*) FROM evidence WHERE kind='spin');
SELECT 'unreconciled paths' AS issue,count(*) AS n FROM paths
WHERE breaks<>0 OR mints<>1 GROUP BY 1;
SELECT 'opening count' AS issue WHERE
  (SELECT count(*) FROM groups WHERE cohort='opening_without_prior') IS NOT
  (SELECT sum(unmatched) FROM opening_transactions) OR
  (SELECT count(*) FROM groups WHERE cohort='opening_without_prior') IS NOT
  (SELECT sum(unmatched) FROM opening_wallets);
SELECT cohort,count(*) AS unexpected FROM groups g JOIN paths p USING(token_id)
WHERE (cohort IN ('within_range','opening_without_prior') AND source<>'base')
  OR (cohort='pending_card' AND source NOT IN ('polygon-artms','polygon-triples'))
GROUP BY 1;
SELECT 'changed recipients' AS issue WHERE
  (SELECT count(*) FROM pairs WHERE NOT same_recipient)<>(SELECT count(*) FROM recipient_support);
SELECT 'spin stream' AS issue FROM spin_inputs s LEFT JOIN evidence e USING(source,block_number,log_index,token_id)
WHERE e.kind IS NOT 'spin' OR e.sender IS NOT s.sender OR e.sender='0x0000000000000000000000000000000000000000' LIMIT 1;
