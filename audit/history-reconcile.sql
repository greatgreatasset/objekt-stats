-- Run read-only on a history-shadow database. No wallet addresses are returned.
-- The first two tables contain observations for review, not canonical sales.
SELECT evidence,artist_id,prior_chain,count(*) AS tokens,
       count(DISTINCT tx_hash) AS transactions_for_group,
       sum(CASE WHEN lower(minter)=lower(prior_minter) THEN 1 ELSE 0 END) AS same_recipient
FROM base_lineage GROUP BY 1,2,3 ORDER BY 1,2,3;

SELECT chain,artist_id,unresolved,below_boundary,count(*) AS tokens
FROM legacy_review GROUP BY 1,2,3,4 ORDER BY 1,2,3,4;

-- A transaction with some prior IDs can contain IDs without a prior observation.
-- A transfer count or whole-transaction exclusion cannot resolve that ambiguity.
WITH per_tx AS (
  SELECT tx_hash, count(*) AS tokens, count(prior_chain) AS prior
  FROM base_lineage GROUP BY 1 HAVING count(prior_chain)>0
)
SELECT count(*) AS transactions_with_prior, sum(tokens) AS tokens,
       sum(prior) AS with_prior, sum(tokens>prior) AS mixed_transactions FROM per_tx;

-- A reported endpoint is the local end of evidence only. Independent
-- historical Spin scans, migration anchors and hash checks are still needed.
SELECT value->>'chain' AS chain, value->>'kind' AS stream,
       value->>'n' AS events, value->>'firstAt' AS first_observed, value->>'lastAt' AS last_observed,
       value->>'gaps' AS unclaimed_ranges, value->>'overlapBlocks' AS repeated_blocks
FROM shadow_report, json_each(summary,'$.streams');

-- The following checks should return no rows.
SELECT 'incomplete shadow transaction' AS issue WHERE (SELECT count(*) FROM shadow_report)<>1;
SELECT 'observation count mismatch' AS issue
WHERE (SELECT count(*) FROM base_lineage) IS NOT (
  SELECT value->>'n' FROM shadow_report,json_each(summary,'$.streams')
  WHERE value->>'chain'='base' AND value->>'kind'='mints'
);
SELECT 'contradictory lineage' AS issue,count(*) AS n FROM base_lineage
WHERE (evidence='matching_prior_card' AND
      (prior_chain IS NULL OR prior_artist IS NOT artist_id OR prior_collection IS NOT collection_id))
   OR (evidence IN ('within_prior_id_range','no_observed_prior') AND prior_chain IS NOT NULL)
HAVING count(*)>0;
