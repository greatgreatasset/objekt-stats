-- Read-only diagnostics for a disposable D1 snapshot through 0025.
-- Capture is distinct from publication. No wallet identifiers are returned.
SELECT chain,last_indexed_block,last_indexed_timestamp,updated_at
FROM sync_state WHERE chain IN ('base','base_gravity','base_gravity_capture','abstract_gravity');

SELECT count(*) AS open_legs,min(p.transferred_at) AS oldest_transfer,
       count(DISTINCT p.pair_key) AS open_pairs,
       count(DISTINCT CASE WHEN e.metadata IS NULL THEN p.token_id END) AS missing_tokens
FROM pending_p2p_transfers p LEFT JOIN trade_token_evidence e USING(token_id)
WHERE p.status='open' AND p.chain='base';

SELECT c.state,c.dirty,count(*) polls,max(c.attempts) max_attempts
FROM gravity_coverage c GROUP BY 1,2;
SELECT count(*) AS missing_bodies,min(block_number) AS oldest_block,max(attempts) AS max_attempts
FROM gravity_reveals WHERE resolved=0;

-- Investigate all mismatches, even on legacy rows marked final.
SELECT cosmo_poll_id,chain,total_como,revealed_como,official_total_como
FROM gravity_polls WHERE official_total_como>0 AND total_como<>official_total_como ORDER BY 1;

-- The following queries should return no rows on a reconciled generation.
-- Check imported wallet shards together with the summary.
SELECT c.poll_id AS invalid_complete_poll FROM gravity_coverage c
LEFT JOIN gravity_polls p ON p.cosmo_poll_id=c.poll_id
WHERE c.state='complete' AND (c.dirty<>0 OR p.chain IS NOT 'base' OR p.finalized IS NOT 1
  OR c.finalized_block IS NULL OR p.total_como<=0 OR p.total_como IS NOT p.official_total_como
  OR p.revealed_como<>p.total_como OR p.total_votes<>p.revealed_votes
  OR EXISTS(SELECT 1 FROM gravity_reveals r WHERE r.poll_id=c.poll_id AND r.resolved=0)
  OR p.total_como IS NOT (SELECT sum(como_amount) FROM gravity_poll_candidates k WHERE k.cosmo_poll_id=c.poll_id)
  OR p.total_como IS NOT (SELECT sum(total_como) FROM gravity_wallet_poll_totals w WHERE w.cosmo_poll_id=c.poll_id)
  OR p.unique_voters<>(SELECT count(*) FROM gravity_wallet_poll_totals w WHERE w.cosmo_poll_id=c.poll_id)
  OR p.total_votes IS NOT (SELECT sum(vote_count) FROM gravity_wallet_poll_totals w WHERE w.cosmo_poll_id=c.poll_id));

SELECT r.poll_id FROM gravity_reveals r LEFT JOIN gravity_coverage c USING(poll_id)
WHERE c.poll_id IS NULL OR (r.resolved=1)<>(r.decoded IS NOT NULL);

SELECT count(*) AS completed_legs_without_metadata
FROM pending_p2p_transfers p LEFT JOIN trade_token_evidence e USING(token_id)
WHERE p.chain='base' AND p.status='traded' AND e.metadata IS NULL HAVING count(*)>0;

WITH counts AS (
  SELECT scope,bucket,count(*) n FROM trade_participants WHERE scope IN ('card','member','day') GROUP BY 1,2
)
SELECT scope,count(*) AS understated_counts FROM counts c WHERE n>coalesce(
  CASE scope
    WHEN 'card' THEN (SELECT unique_traders FROM collection_trade_stats WHERE collection_slug=c.bucket)
    WHEN 'member' THEN (SELECT unique_traders FROM member_trade_stats WHERE member_id=c.bucket)
    WHEN 'day' THEN (SELECT unique_traders FROM daily_trade_stats WHERE artist_id||'|'||trade_date=c.bucket)
  END,0)
GROUP BY scope;
