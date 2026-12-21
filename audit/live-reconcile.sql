-- Read-only. Run after migration 0022 on a shadow copy.
-- The first reports explain what is waiting. An empty queue alone
-- cannot prove the historical data or the RPC feed was complete.
SELECT s.chain, s.last_indexed_block, s.last_indexed_timestamp, s.updated_at,
       g.complete AS captured_whole_block, g.published_at,
       g.expires_at > unixepoch() AS lease_active
FROM sync_state s LEFT JOIN live_sync_guard g USING (chain) WHERE s.chain='base';

SELECT status, last_error, count(*) AS events, min(minted_at) AS oldest,
       max(attempts) AS max_retries FROM live_mint_events
WHERE status IN ('pending','applied') GROUP BY status, last_error;
SELECT count(*) AS pending_spins, min(spun_at) AS oldest FROM live_spin_queue;
SELECT count(*) AS archive_objects, coalesce(sum(event_count),0) AS ignored_events_archived,
       max(archived_at) AS latest_archive FROM ignored_mint_archives;
SELECT count(*) AS tracked_objects,sum(bytes) AS object_bytes,sum(mints) AS archived_mints,
       sum(spins) AS archived_spins,sum(buyers) AS buyer_segments,
       (SELECT digest FROM archive_batches ORDER BY id DESC LIMIT 1) AS head
FROM archive_batches;
SELECT * FROM storage_samples ORDER BY day DESC LIMIT 31;

-- Each remaining query should return zero rows after a complete publish.
-- A marker from before the migration need not have a matching live event.
SELECT id,failure_at FROM archive_batches WHERE failure_at IS NOT NULL;
WITH m AS (SELECT batch_id,count(*) n FROM archived_mints GROUP BY 1),
     s AS (SELECT batch_id,count(*) n FROM archived_spins GROUP BY 1),
     b AS (SELECT batch_id,count(*) n FROM archived_buyers GROUP BY 1)
SELECT a.id AS inconsistent_receipt FROM archive_batches a
LEFT JOIN m ON m.batch_id=a.id LEFT JOIN s ON s.batch_id=a.id LEFT JOIN b ON b.batch_id=a.id
WHERE a.mints<>coalesce(m.n,0) OR a.spins<>coalesce(s.n,0) OR a.buyers<>coalesce(b.n,0);
PRAGMA foreign_key_check;
SELECT 'duplicate or missing archived mint reference' AS problem,count(*) n FROM archived_mints a
LEFT JOIN archive_cards k ON k.id=a.card_id LEFT JOIN collections c ON c.slug=k.slug
WHERE c.slug IS NULL OR EXISTS (SELECT 1 FROM live_mint_events e WHERE e.token_id=a.token_id)
OR EXISTS (SELECT 1 FROM processed_live_mints p WHERE p.token_id=a.token_id) HAVING n>0;
SELECT 'duplicate archived Spin' AS problem,count(*) n FROM archived_spins a
WHERE EXISTS (SELECT 1 FROM processed_live_spins s WHERE s.tx_hash='0x'||lower(hex(a.tx_hash)) AND s.log_index=a.log_index)
OR EXISTS (SELECT 1 FROM live_spin_queue q WHERE q.tx_hash='0x'||lower(hex(a.tx_hash)) AND q.log_index=a.log_index) HAVING n>0;
SELECT e.status, count(*) AS inconsistent_events
FROM live_mint_events e
LEFT JOIN processed_live_mints p USING (token_id)
LEFT JOIN collections c ON c.slug = e.collection_slug
WHERE (e.status = 'pending' AND p.token_id IS NOT NULL)
   OR (e.status <> 'pending' AND p.token_id IS NULL)
   OR (e.status IN ('applied', 'published') AND c.slug IS NULL)
   OR (e.status = 'ignored' AND e.collection_slug IS NOT NULL)
GROUP BY e.status;

-- Preexisting collections can have more lifetime mints than recorded events.
-- Only compare wallet counts where event volume accounts for all mints.
WITH receipts AS (
  SELECT collection_slug,minter FROM live_mint_events WHERE status='published'
  UNION ALL SELECT k.slug,w.wallet FROM archived_mints a
  JOIN archive_cards k ON k.id=a.card_id JOIN archive_wallets w ON w.id=a.wallet_id
), ledger AS (
  SELECT collection_slug, count(*) AS n, count(DISTINCT minter) AS wallets
  FROM receipts GROUP BY collection_slug
)
SELECT c.slug, c.total_mints, l.n, c.unique_minters, l.wallets
FROM ledger l JOIN collections c ON c.slug = l.collection_slug
WHERE c.total_mints < l.n OR (c.total_mints = l.n AND c.unique_minters <> l.wallets);

WITH receipts AS (
  SELECT collection_slug,substr(minted_at,1,10) AS mint_date,minter FROM live_mint_events WHERE status='published'
  UNION ALL SELECT k.slug,a.mint_date,w.wallet FROM archived_mints a
  JOIN archive_cards k ON k.id=a.card_id JOIN archive_wallets w ON w.id=a.wallet_id
), days AS (
  SELECT collection_slug, mint_date,
         count(*) AS n, count(DISTINCT minter) AS wallets
  FROM receipts GROUP BY 1, 2
)
SELECT d.collection_slug, d.mint_date, d.n, a.mint_count, a.unique_minters, d.wallets
FROM days d LEFT JOIN collection_daily_mints a USING (collection_slug, mint_date)
WHERE a.mint_count IS NULL OR a.mint_count < d.n
   OR (a.mint_count = d.n AND d.wallets <> a.unique_minters);

WITH receipts AS (
  SELECT collection_slug,minter,spin_reward FROM live_mint_events WHERE status='published'
  UNION ALL SELECT k.slug,w.wallet,a.spin_reward FROM archived_mints a
  JOIN archive_cards k ON k.id=a.card_id JOIN archive_wallets w ON w.id=a.wallet_id
), rounds AS (
  SELECT x.round_slug, count(*) AS n, count(c.member_id) AS mapped,
         count(DISTINCT CASE WHEN c.objekt_class <> 'First' OR e.spin_reward = 0 THEN e.minter END) AS wallets,
         sum(CASE WHEN c.objekt_class = 'First' THEN e.spin_reward ELSE 0 END) AS paired
  FROM sale_round_collections x JOIN receipts e USING (collection_slug)
  JOIN collections c ON c.slug = x.collection_slug
  GROUP BY 1
)
SELECT r.slug, r.total_mints, l.n, r.unique_buyers, l.wallets
FROM rounds l JOIN sale_rounds r ON r.slug = l.round_slug
WHERE r.total_mints < l.n OR (r.total_mints = l.n AND (
  r.unique_buyers <> l.wallets OR l.mapped - l.paired <>
    (SELECT coalesce(sum(mint_count),0) FROM sale_round_member_stats s WHERE s.round_slug = r.slug)
));

SELECT slug FROM sale_rounds
WHERE sale_mechanic IN ('unverified','mixed')
  AND (include_in_popularity <> 0 OR unit_price_usd IS NOT NULL);
