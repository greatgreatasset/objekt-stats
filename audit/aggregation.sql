-- Read-only aggregate diagnostics. No addresses or token IDs are printed.
SELECT stage,status,primary_seconds,alternate_seconds FROM generation;
SELECT source,mints,spins FROM stream_counts ORDER BY source;
SELECT reason,sum(tokens) AS supply,sum(paired) AS paired,sum(before_pairing) AS candidates,
  sum(eligible) AS primary_estimate,sum(eligible240) AS extended_estimate FROM outcomes GROUP BY 1;
SELECT * FROM all_time ORDER BY artist_id;
SELECT s.source,w.* FROM window_comparison w JOIN sources s USING(src);
SELECT c.artist_id,sum(d.inputs) inputs,sum(d.paired) paired,sum(d.inputs-d.paired) unmatched,
  sum(near_end) near_end FROM spin_daily d LEFT JOIN cards c USING(card_id) GROUP BY 1;
SELECT artist_id,output_class,sum(pairs) AS pairs,sum(multiple_inputs) AS multiple_inputs,
  sum(CASE WHEN input_season<>output_season THEN pairs ELSE 0 END) AS across_seasons,
  sum(same_second) AS same_second FROM spin_seasons GROUP BY 1,2;
SELECT * FROM scenarios;
SELECT * FROM polygon_alternatives;
SELECT provenance,known_mechanic,count(*) AS releases,sum(supply) AS supply,
  sum(if_curated) AS extra_candidates FROM conflicts GROUP BY 1,2;
SELECT scenario,count(DISTINCT rid) AS releases,count(*) members,sum(anomaly) AS flags
  FROM rankings GROUP BY 1;
SELECT a.scenario,count(*) AS comparable,sum(a.wallet_rank<>b.wallet_rank) AS changed_wallet_rank,
  sum(a.mint_rank<>b.mint_rank) AS changed_mint_rank,sum(a.anomaly<>b.anomaly) AS changed_flag
  FROM rankings a JOIN rankings b USING(rid,member_id)
  WHERE b.scenario='primary' AND a.scenario<>'primary' GROUP BY 1;

-- Exceptions below
SELECT 'supply' AS issue WHERE (SELECT sum(supply) FROM card_totals)
  IS NOT (SELECT sum(n) FROM role_counts WHERE role IN ('first_observed','opening_without_prior','polygon_pair_first'))
  OR (SELECT sum(supply) FROM card_totals) IS NOT (SELECT sum(supply) FROM card_daily);
SELECT 'eligible totals' AS issue FROM (SELECT coalesce(sum(eligible),0) n FROM card_daily)
WHERE n<>(SELECT coalesce(sum(eligible),0) FROM card_totals)
  OR n<>(SELECT coalesce(sum(eligible),0) FROM release_daily)
  OR n<>(SELECT coalesce(sum(eligible),0) FROM release_totals)
  OR n<>(SELECT coalesce(sum(eligible),0) FROM release_members)
  OR n<>(SELECT coalesce(sum(eligible),0) FROM member_all_time)
  OR n<>(SELECT coalesce(sum(eligible),0) FROM all_time);
WITH d AS (SELECT rid,sum(supply) AS n,sum(eligible) AS paid,sum(paired) AS rewards FROM release_daily GROUP BY rid),
  m AS (SELECT rid,sum(eligible) AS n,sum(eligible>0) AS members,max(wallets) AS largest FROM release_members GROUP BY rid)
SELECT r.slug FROM release_totals r LEFT JOIN d USING(rid) LEFT JOIN m USING(rid)
WHERE d.n IS NOT r.supply OR d.paid IS NOT r.eligible OR d.rewards IS NOT r.paired
  OR coalesce(m.n,0)<>r.eligible OR coalesce(m.members,0)<>r.members OR r.wallets>r.eligible OR r.wallets<m.largest;
SELECT 'pair accounting' AS issue WHERE
  (SELECT coalesce(sum(pairs90),0) FROM window_comparison)<>(SELECT coalesce(sum(paired),0) FROM spin_daily)
  OR (SELECT coalesce(sum(paired),0) FROM outcomes)<>(SELECT coalesce(sum(pairs),0) FROM spin_seasons)
  OR (SELECT coalesce(sum(inputs),0) FROM spin_daily)<>(SELECT sum(spins) FROM stream_counts);
SELECT 'exclusion' AS issue FROM outcomes WHERE reason NOT IN ('curated_select','seasonal','shop_inferred')
  AND eligible<>0 LIMIT 1;
SELECT r.slug FROM release_totals r LEFT JOIN (
  SELECT rid,count(*) AS members,sum(mints) AS n FROM rankings WHERE scenario='primary' GROUP BY 1
) x USING(rid) WHERE (r.members>=2 AND (x.members IS NOT r.members OR x.n IS NOT r.eligible))
  OR (r.members<2 AND x.members IS NOT NULL);
