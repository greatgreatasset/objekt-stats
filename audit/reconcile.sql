-- Read-only SQLite diagnostics for a D1 snapshot after migration 0016.
-- Run on a local backup. Each query is independent. No wallet IDs are printed.
-- Counts are indicators to investigate. Gift, unit and old unassigned cards can be legitimate.

-- 1. Different snapshot dates behind the same UI.
SELECT chain, last_indexed_block, last_indexed_timestamp, updated_at
FROM sync_state ORDER BY chain;

SELECT a.id, t.snapshot_block, t.snapshot_at, t.unique_paid_buyers,
       (SELECT COUNT(*) FROM member_all_time_stats m WHERE m.artist_id = a.id) AS member_snapshots
FROM artists a LEFT JOIN artist_all_time_stats t ON t.artist_id = a.id;

-- 2. Inventory outside the catalog. Count each collection once.
SELECT CASE WHEN c.member_id IS NULL THEN 'no single member' ELSE 'mapped member' END AS grouping_reason,
       c.objekt_class, COUNT(*) AS cards, SUM(c.total_mints) AS mints
FROM collections c
WHERE c.artist_id = 'triples' AND c.total_mints > 0
  AND NOT EXISTS (SELECT 1 FROM sale_round_collections x WHERE x.collection_slug = c.slug)
GROUP BY 1, 2 ORDER BY mints DESC;

-- 3. A collection linked to multiple releases can inflate joins.
SELECT x.collection_slug, COUNT(*) AS links
FROM sale_round_collections x JOIN collections c ON c.slug = x.collection_slug
WHERE c.artist_id = 'triples'
GROUP BY x.collection_slug HAVING COUNT(*) > 1 ORDER BY links DESC LIMIT 30;

-- 4. Headline vs cards, member rows and the same daily source preferred by the app.
WITH cards AS (
  SELECT x.round_slug, SUM(c.total_mints) AS n
  FROM sale_round_collections x JOIN collections c ON c.slug = x.collection_slug GROUP BY 1
), member_counts AS (
  SELECT round_slug, COUNT(*) AS participants, SUM(mint_count) AS n, MAX(unique_buyers) AS most
  FROM sale_round_member_stats GROUP BY 1
), historical AS (
  SELECT round_slug, SUM(mint_count) AS n, MAX(mint_date) AS last_day FROM round_daily_mints GROUP BY 1
), incremental AS (
  SELECT x.round_slug, SUM(d.mint_count) AS n, MAX(CASE WHEN d.mint_count > 0 THEN d.mint_date END) AS last_day
  FROM sale_round_collections x JOIN collection_daily_mints d ON d.collection_slug = x.collection_slug GROUP BY 1
)
SELECT r.slug, r.total_mints, c.n AS card_sum, m.n AS member_sum, r.participating_members, m.participants,
       r.unique_buyers, m.most AS highest_member_buyers, h.n AS history_sum, i.n AS incremental_sum,
       r.total_mints - COALESCE(h.n, i.n, 0) AS daily_gap, h.last_day AS history_end, i.last_day AS incremental_end
FROM sale_rounds r
LEFT JOIN cards c ON c.round_slug = r.slug
LEFT JOIN member_counts m ON m.round_slug = r.slug
LEFT JOIN historical h ON h.round_slug = r.slug
LEFT JOIN incremental i ON i.round_slug = r.slug
WHERE r.artist_id = 'triples' AND (
  r.total_mints <> COALESCE(c.n, 0) OR r.total_mints <> COALESCE(m.n, 0)
  OR r.total_mints <> COALESCE(h.n, i.n, 0) OR r.participating_members <> COALESCE(m.participants, 0)
  OR r.unique_buyers > r.total_mints OR r.unique_buyers < m.most)
ORDER BY ABS(daily_gap) DESC LIMIT 50;

-- 5. Check wallet counts only where the retained ledger accounts for the entire group round.
-- Solo drops may combine several different component keys. Reconcile them separately.
WITH coverage AS (
  SELECT round_slug, SUM(mint_count) AS n, COUNT(DISTINCT wallet) AS wallets
  FROM live_round_buyers GROUP BY 1
)
SELECT r.slug, r.total_mints, r.unique_buyers, c.wallets
FROM sale_rounds r JOIN coverage c ON c.round_slug = r.slug
WHERE r.artist_id = 'triples' AND r.participating_members > 1 AND r.total_mints = c.n
  AND r.unique_buyers <> c.wallets ORDER BY ABS(r.unique_buyers - c.wallets) DESC LIMIT 50;

-- 6. Disagreements between the anomaly volume gate and the 150-wallet rule.
WITH flagged AS (
  SELECT r.slug, r.unique_buyers, SUM(m.unique_buyers) AS member_wallets, SUM(m.is_anomaly) AS flags
  FROM sale_rounds r JOIN sale_round_member_stats m ON m.round_slug = r.slug
  WHERE r.artist_id = 'triples' AND r.include_in_popularity = 1
    AND r.participating_members >= 6 AND r.unique_buyers < 150
  GROUP BY r.slug HAVING SUM(m.unique_buyers) >= 150
)
SELECT COUNT(*) AS affected_rounds, SUM(flags) AS flags FROM flagged;

-- 7. Inspect conflicts manually. A drop key can be reused by different members.
WITH conflicts AS (
  SELECT DISTINCT r.slug, r.total_mints
  FROM sale_rounds r JOIN sale_round_collections x ON x.round_slug = r.slug
  JOIN collections c ON c.slug = x.collection_slug
  JOIN apollo_drop_metadata a ON a.drop_key = lower(c.artist_id) || '|' || lower(c.season) || '|' || upper(c.collection_no)
  WHERE r.artist_id = 'triples' AND r.include_in_popularity = 1 AND r.unique_buyers >= 150
    AND a.provenance_class IN ('free_reward','pass_plus','dual_distribution')
)
SELECT COUNT(*) AS review_rounds, SUM(total_mints) AS mints_in_review_rounds FROM conflicts;

-- 8. Gravity reconciliation and the difference between unique supporters and unique voters.
SELECT cosmo_poll_id, chain, total_como, revealed_como, official_total_como
FROM gravity_polls WHERE artist_id = 'triples' AND finalized = 1
  AND official_total_como > 0 AND total_como <> official_total_como ORDER BY 1;

WITH support AS (
  SELECT p.cosmo_poll_id, p.flipped_by_whales
  FROM gravity_polls p JOIN gravity_poll_candidates c USING (cosmo_poll_id)
  WHERE p.artist_id = 'triples' GROUP BY p.cosmo_poll_id HAVING SUM(c.unique_voters) > p.unique_voters
)
SELECT COUNT(*) AS multi_choice_polls, SUM(flipped_by_whales) AS displayed_flips FROM support;
