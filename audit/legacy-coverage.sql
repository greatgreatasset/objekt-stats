-- Attach the stopped, complete event ledger as logs and the old index as
-- legacy, both immutable. Run after checking receipts in chain-reconcile.mjs.
-- The index stored one mint per token. Cross-contract matches and migration
-- mints can legitimately raise the event count above the legacy row count.
SELECT CASE WHEN (t.block_number,t.log_index)<(a.block_number,a.log_index)
            THEN 'polygon-triples' ELSE 'polygon-artms' END AS first_contract,
       count(*) AS pairs, count(DISTINCT a.token_id) AS ids,
       sum(t.recipient=a.recipient) AS same_recipient,
       min(min(t.block_number,a.block_number)) AS first_block,
       max(max(t.block_number,a.block_number)) AS last_block
FROM logs.events a CROSS JOIN logs.events t INDEXED BY events_token ON t.token_id=a.token_id
WHERE a.source='polygon-artms' AND a.kind='mint'
  AND t.source='polygon-triples' AND t.kind='mint'
GROUP BY 1;

-- Require one exact log per retained observation. Use the block and chain
-- even for a token with only one known mint. Legacy mints lack log indexes.
SELECT m.chain, count(*) AS retained_mints, count(*) FILTER (WHERE 1<>(
  SELECT count(*) FROM logs.events e INDEXED BY events_token
  JOIN logs.contracts c USING(source)
  JOIN logs.blocks b ON b.chain=c.chain AND b.height=e.block_number
  WHERE e.token_id=m.token_id AND e.block_number=m.block_number
    AND c.chain=m.chain AND e.kind='mint' AND e.tx_hash=m.tx_hash
    AND e.recipient=lower(m.minter) AND b.time=unixepoch(m.minted_at)
)) AS exceptions
FROM legacy.raw_mints m GROUP BY m.chain;

-- The old Spin filter matched the destination alone. A mint directly to
-- that address belongs to the mint stream and must not be deducted twice.
WITH reviewed AS (
  SELECT s.chain, (
    SELECT CASE WHEN count(*)=1 THEN min(e.kind) END
    FROM logs.contracts c CROSS JOIN logs.events e
    JOIN logs.blocks b ON b.chain=c.chain AND b.height=e.block_number
    WHERE c.chain=s.chain AND e.source=c.source AND e.kind IN ('mint','spin')
      AND e.recipient='0xd3d5f29881ad87bb10c1100e2c709c9596de345f'
      AND e.block_number=s.block_number AND e.log_index=s.log_index
      AND e.tx_hash=s.tx_hash AND e.token_id=s.token_id AND b.time=unixepoch(s.spun_at)
  ) AS matched_kind
  FROM legacy.raw_spins s
)
SELECT chain, coalesce(matched_kind,'exception') AS stream, count(*) AS retained_spin_rows
FROM reviewed GROUP BY 1,2;
