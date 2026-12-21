-- Read only with the frozen member review attached as m, impact as i.
-- No wallet or token identifiers. Release counts refer to original keys.
SELECT c.basis,e.signal,count(*) AS cards,count(DISTINCT c.rid) AS keys,
  sum(c.supply) AS observations,sum(c.eligible) AS previous_estimate
FROM m.cards c JOIN m.evidence e USING(card_id) GROUP BY 1,2;
SELECT c.old_slug,c.signal_list,c.cards,c.supply,c.eligible,c.event_count,
  p.isolated_multi,p.isolated_mixed
FROM m.releases c JOIN m.patterns p USING(rid)
WHERE c.basis='conflict' OR (c.basis='shop_inferred' AND
  (c.signal_list NOT IN ('member_sale','shop_sale') OR c.event_count>1))
ORDER BY c.basis,c.old_slug;
SELECT basis,count(*) AS keys,sum(isolated_multi>=20) AS tested,
  sum(isolated_multi>=20 AND 10*isolated_mixed>=9*isolated_multi) AS high_mixing
FROM m.releases JOIN m.patterns USING(rid) GROUP BY 1;
SELECT count(*) AS reused_keys,sum(cards) AS affected_cards,sum(eligible) AS affected_mints
FROM m.releases WHERE event_count>1 AND basis='shop_inferred';
SELECT count(*) AS verified,count(DISTINCT collection_key) AS external_ids,
  sum(changed_event) AS different_name,sum(cache_match) AS prior_agreement,
  sum(cache_match=0) AS cache_differences FROM m.evidence WHERE status='matched';
SELECT * FROM i.estimates ORDER BY artist_id;
SELECT scenario,count(DISTINCT slug) AS ranked,count(*) AS member_rows,sum(anomaly) AS flags
FROM i.rankings GROUP BY 1;
SELECT x.scenario,count(*) AS comparable,sum(x.wallet_rank<>b.wallet_rank) AS different_wallet_rank,
  sum(x.rolling5 IS NOT b.rolling5) AS different_rolling5,
  sum(x.rolling10 IS NOT b.rolling10) AS different_rolling10,
  sum(x.anomaly<>b.anomaly) AS changed_flags
FROM i.rankings x JOIN i.rankings b USING(slug,member_id)
WHERE b.scenario='baseline' AND x.scenario<>'baseline' GROUP BY 1;
SELECT d.artist_id,count(DISTINCT d.event_key) AS groups_held,sum(d.eligible) AS held
FROM i.decisions d JOIN i.flagged f USING(event_key) GROUP BY 1;

-- Exceptions below
SELECT 'coverage' AS issue WHERE EXISTS(SELECT 1 FROM m.evidence WHERE status<>'matched')
  OR (SELECT count(*) FROM i.decisions)<>(SELECT count(*) FROM m.evidence)
  OR (SELECT sum(cards) FROM m.releases WHERE basis IN ('conflict','shop_inferred'))<>(SELECT count(*) FROM m.evidence);
SELECT 'member scope' AS issue FROM i.decisions d LEFT JOIN m.evidence e USING(card_id) LEFT JOIN m.cards c USING(card_id)
WHERE e.collection_key IS NULL OR d.signal IS NOT e.signal OR d.rid IS NOT c.rid
  OR d.eligible IS NOT c.eligible OR d.member_id IS NOT c.member_id OR (d.basis='conflict' AND d.sale_supported) LIMIT 1;
SELECT 'wallet changes' AS issue FROM i.estimates
WHERE NOT(baseline>=no_gifts AND no_gifts>=text_only AND text_only>=stress
  AND original_wallets>=no_gifts_wallets AND no_gifts_wallets>=text_wallets AND text_wallets>=stress_wallets) LIMIT 1;
WITH x AS (
  SELECT scenario,artist_id,sum(mints) n FROM i.releases GROUP BY 1,2
)
SELECT 'scenario totals' AS issue FROM x JOIN i.estimates USING(artist_id)
WHERE n<>CASE scenario WHEN 'baseline' THEN baseline WHEN 'stress' THEN stress ELSE text_only END LIMIT 1;
SELECT 'invalid rank' AS issue FROM i.rankings k LEFT JOIN i.releases r USING(scenario,slug)
WHERE r.members IS NULL OR r.members<2 OR wallet_rank NOT BETWEEN 1 AND r.members LIMIT 1;
