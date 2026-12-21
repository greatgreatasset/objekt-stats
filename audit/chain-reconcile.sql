-- Read-only diagnostics for the NEW report produced by chain-reconcile.mjs.
-- Do not run against the input databases. These queries return no addresses.
SELECT summary->>'status' AS status,summary->>'baseEnd' AS comparison_end,
       summary->>'abstractEnd' AS legacy_end FROM findings;
SELECT source,kind,first_block,last_block,pages,missing_blocks,json_array_length(gaps) AS holes
FROM coverage ORDER BY 1,2;
SELECT * FROM migration_windows ORDER BY source;
SELECT comparison,issuance,count(*) AS mints,count(DISTINCT token_id) AS tokens
FROM issuance_review GROUP BY 1,2;
SELECT comparison,count(*) AS spins,count(sender) AS senders FROM base_spins GROUP BY 1;
SELECT source,status,count(*) AS tokens FROM unresolved GROUP BY 1,2;

-- A re-mint is a repeated zero-address Transfer. The reports cannot
-- establish the economic purpose of either event or link users across chains.
SELECT cohort,earlier_chain,artist,count(*) AS tokens,sum(exact_base) AS matched_base,
       sum(exact_earlier) AS matched_prior,sum(absent_base) AS absent_at_opening,
       count(abstract_owner) AS on_abstract,sum(absent_abstract) AS absent_on_abstract,
       count(polygon_owner) AS on_polygon,sum(absent_polygon) AS absent_on_polygon
FROM token_review GROUP BY 1,2,3;
SELECT cohort,CASE
  WHEN abstract_owner='0xd3d5f29881ad87bb10c1100e2c709c9596de345f' THEN 'Abstract Spin'
  WHEN absent_abstract AND polygon_owner='0xd3d5f29881ad87bb10c1100e2c709c9596de345f' THEN 'Polygon Spin'
  WHEN abstract_owner IS NOT NULL THEN 'other Abstract owner'
  ELSE 'unresolved' END AS prior_state,count(*) AS tokens
FROM token_review WHERE cohort IN ('prior','late_abstract') GROUP BY 1,2;

-- Compare the original mixed transactions with the expanded review set.
WITH per_tx AS (
  SELECT tx_hash,count(*) AS n,count(*) FILTER(WHERE evidence='matching_prior_card') AS known,
    count(*) FILTER(WHERE issuance='repeated_mint') AS repeated
  FROM issuance_review WHERE comparison='matched' GROUP BY tx_hash
)
SELECT count(*) FILTER(WHERE known>0) AS old_transactions,
       count(*) FILTER(WHERE known>0 AND known<n) AS old_mixed,
       count(*) FILTER(WHERE repeated>0) AS new_transactions,
       count(*) FILTER(WHERE repeated>0 AND repeated<n) AS new_mixed,
       sum(n-repeated) FILTER(WHERE repeated>0) AS other_mints_in_same_transactions
FROM per_tx;

-- This is a scoped daily comparison, never a corrected sales total.
SELECT date(block_time,'unixepoch') AS utc_day,count(*) AS observed,
       count(*) FILTER(WHERE issuance='repeated_mint') AS repeated,
       count(*) FILTER(WHERE issuance='unresolved_origin') AS unresolved_origin
FROM issuance_review GROUP BY 1 ORDER BY 1;

-- Investigate any non-empty results below before using the evidence.
SELECT cohort,count(*) AS unconfirmed FROM token_review
WHERE cohort IN ('prior','late_abstract') AND (NOT exact_base OR NOT exact_earlier
  OR NOT absent_base OR (abstract_owner IS NULL AND polygon_owner IS NULL)) GROUP BY 1;
SELECT chain,count(*) AS missing_senders FROM earlier_spins WHERE sender IS NULL GROUP BY 1;
SELECT 'base comparison' AS problem WHERE EXISTS (SELECT 1 FROM findings
  WHERE (summary->>'$.missing[0].mints')<>0 OR (summary->>'$.missing[0].spins')<>0)
  OR EXISTS (SELECT 1 FROM base_mints WHERE comparison NOT IN ('later','matched'))
  OR EXISTS (SELECT 1 FROM base_spins WHERE comparison NOT IN ('later','matched'));
SELECT 'comparison dropped or duplicated tokens' AS problem WHERE
  (SELECT count(*) FROM issuance_review)<>(SELECT count(*) FROM base_mints);
