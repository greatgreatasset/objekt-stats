-- Run on the separate opening review file, after the Abstract and metadata probes.
-- No address or per-token activity is printed.
SELECT source,height,hash,datetime(time,'unixepoch') AS observed_utc FROM snapshots;
SELECT count(*) AS opening_events,count(DISTINCT o.token_id) AS tokens,
  count(DISTINCT o.recipient) AS recipients,count(DISTINCT o.tx_hash) AS transactions,
  count(a.owner) AS prior_owner,count(a.revert) AS absent_on_abstract,
  count(m.checked_at) AS attempted,count(m.payload) AS resolved
FROM opening o LEFT JOIN ownership a ON a.source='abstract' AND a.token_id=o.token_id
LEFT JOIN metadata m ON m.token_id=o.token_id;

-- The consecutive run is a description of this sample only.
WITH sorted AS (
  SELECT token_id,token_id-row_number() OVER (ORDER BY token_id) AS cluster FROM targets
)
SELECT min(token_id) AS first_id,max(token_id) AS last_id,count(*) AS run_length
FROM sorted GROUP BY cluster ORDER BY run_length DESC,first_id LIMIT 5;

SELECT payload->>'artistId' AS artist,payload->>'onOffline' AS format,
  payload->>'objektClass' AS class,count(*) AS tokens,
  count(*) FILTER (WHERE payload->>'objektClass'='First'
    AND (payload->>'collectionNo' GLOB '10[1-9]Z' OR payload->>'collectionNo' GLOB '11[0-9]Z'
      OR payload->>'collectionNo'='120Z')) AS seasonal_fco
FROM metadata GROUP BY 1,2,3 ORDER BY 1,2,3;

-- Investigate missing probes, invalid token metadata and ownership conflicts.
SELECT count(*) AS incomplete FROM targets t
LEFT JOIN metadata m ON m.token_id=t.token_id
LEFT JOIN ownership a ON a.token_id=t.token_id AND a.source='abstract'
WHERE a.token_id IS NULL OR m.status IS NOT 'resolved' OR (m.payload->>'tokenId') IS NOT t.token_id
HAVING count(*)>0;
