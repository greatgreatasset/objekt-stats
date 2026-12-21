-- Run on a sealed full projection, not on the earlier scoped review.
-- These are overlapping evidence and metadata breakdowns, not sales totals.
SELECT stage,status,datetime(built_at,'unixepoch') AS built_utc,datetime(sealed_at,'unixepoch') AS sealed_utc
FROM manifest;
SELECT * FROM stream_counts ORDER BY source;
SELECT * FROM role_counts ORDER BY source,role;
SELECT * FROM intersections ORDER BY triples,artms,abstract,base;
SELECT * FROM card_counts ORDER BY 1,2,3,4;
SELECT * FROM lookup_counts ORDER BY source,status;
SELECT * FROM tail_counts ORDER BY source,role,artist_id;
SELECT source,status,attempts,http_status,count(*) AS ids FROM unresolved GROUP BY 1,2,3,4;
SELECT count(*) AS cards,count(seasonal_edition) AS seasonal_edition_cards FROM cards;

-- The queue was an exact complement of local metadata. Count a fetched
-- token once even if it was carried to another contract or later spun.
SELECT q.source,k.artist_id,count(*) AS ids,count(k.seasonal_edition) AS seasonal_fcos,
  sum(k.on_offline='offline') AS physical
FROM lookups q JOIN token_cards t USING(token_id) LEFT JOIN cards k USING(card_id)
GROUP BY 1,2 ORDER BY 1,2;
SELECT g.cohort,count(*) AS ids,count(t.card_id) AS resolved,count(k.seasonal_edition) AS seasonal_fcos
FROM review_groups g JOIN token_cards t USING(token_id) LEFT JOIN cards k USING(card_id)
GROUP BY 1 ORDER BY 1;
SELECT q.source,count(*) AS unresolved_mints FROM unresolved q
CROSS JOIN events e INDEXED BY event_token ON e.token_id=q.token_id AND e.is_spin=0 GROUP BY 1;

-- Exceptions: stop if any of these return a row.
SELECT 'incomplete generation' AS issue WHERE (SELECT count(*) FROM manifest WHERE stage='sealed')<>1;
SELECT source AS mint_mismatch FROM stream_counts s
WHERE mints<>(SELECT coalesce(sum(n),0) FROM role_counts r WHERE r.source=s.source) OR mints<>positions;
SELECT 'metadata population' AS issue WHERE
  (SELECT sum(ids) FROM intersections) IS NOT (SELECT sum(ids) FROM card_counts)
  OR (SELECT sum(ids-resolved) FROM card_counts) IS NOT (SELECT count(*) FROM unresolved)
  OR (SELECT coalesce(sum(ids),0) FROM lookup_counts) IS NOT
    (SELECT coalesce(sum(ids),0) FROM card_counts WHERE from_lookup);
SELECT 'lost Polygon pair' AS issue WHERE
  (SELECT count(*) FROM pair_review)*2 IS NOT
  (SELECT coalesce(sum(n),0) FROM role_counts WHERE role IN ('polygon_pair_first','polygon_pair_second'));
SELECT 'lost opening record' AS issue WHERE
  (SELECT count(*) FROM review_groups WHERE cohort='opening_without_prior') IS NOT
  (SELECT coalesce(sum(n),0) FROM role_counts WHERE role='opening_without_prior');
SELECT 'lost Base repeat' AS issue WHERE
  (SELECT count(*) FROM review_groups WHERE cohort IN ('compared_repeat','later_repeat')) IS NOT
  (SELECT coalesce(sum(n),0) FROM role_counts WHERE source='base' AND role='repeated_mint');
