-- Run only by pack-review.mjs in a new report. No wallet data is exported.
CREATE TEMP TABLE focus AS SELECT o.*,r.event_key,r.member_id,r.event_slug,r.collection_no,
  a.code,a.pool,a.start_at
  FROM assignments a CROSS JOIN m.observations o USING(card_id)
  CROSS JOIN reviewed r USING(card_id);
CREATE TABLE profile AS
  SELECT event_key,count(*) n,count(DISTINCT wallet_id) recipients,
    min(at) first_at,max(at) last_at,sum(wallet_mints=1) singles,
    sum(at>=start_at AND at<start_at+86400) in_slot,
    sum(at<start_at OR at>=start_at+86400) outside_slot
  FROM focus GROUP BY 1;
CREATE TABLE slots AS SELECT event_key,code,start_at,min(at) first_at,max(at) last_at,
    count(*) n,sum(at<start_at) early,sum(at>=start_at+86400) late
  FROM focus WHERE start_at IS NOT NULL GROUP BY 1,2;
-- Compare within one number, transaction and recipient. A chain batch may
-- combine orders or fulfil only part of one. Include small and unusual sizes.
CREATE TEMP TABLE isolated AS
  SELECT event_key,tx_id,wallet_id,count(*) n,count(DISTINCT member_id) members,
    min(at) at,count(pool) covered,count(DISTINCT pool) pools,min(pool) pool,
    max(start_at IS NOT NULL AND (at<start_at OR at>=start_at+86400)) outside_slot
  FROM focus WHERE role=1 AND NOT paired GROUP BY 1,2,3
  HAVING count(*)=max(wallet_mints) AND count(*)>=2;
CREATE TABLE sizes AS SELECT event_key,n,count(*) batches,sum(members>1) mixed,
    sum(members=n) distinct_all,sum(members=1) same_member,
    sum(covered=n) covered,sum(covered=n AND pools=1) same_pool,
    sum(members>1 AND outside_slot) mixed_outside,min(members) fewest,max(members) most
  FROM isolated GROUP BY 1,2;
-- Separate check that never uses any multi-copy batch. Take one pair of
-- single deliveries per wallet. Contrast observed agreement with reassigning
-- second outcomes independently across these wallets (preserve marginals).
CREATE TABLE repeat_singles AS
  WITH ordered AS (
    SELECT event_key,wallet_id,member_id,
      row_number() OVER(PARTITION BY event_key,wallet_id ORDER BY at,id) seq
    FROM focus WHERE wallet_mints=1 AND role=1 AND NOT paired
  ), matched AS (
    SELECT event_key,wallet_id,max(member_id) FILTER(WHERE seq=1) a,
      max(member_id) FILTER(WHERE seq=2) b FROM ordered
    WHERE seq<=2 GROUP BY 1,2 HAVING count(*)=2
  ), marginals AS (
    SELECT event_key,a,b FROM matched
  ), counts AS (
    SELECT event_key,b,count(*) n FROM matched GROUP BY 1,2
  ) SELECT m.event_key,count(*) wallets,sum(m.a=m.b) repeated,
    1.0*sum(coalesce(c.n,0))/count(*) AS expected
  FROM marginals m LEFT JOIN counts c ON c.event_key=m.event_key AND c.b=m.a GROUP BY 1;
-- Number-only isolation misses packs containing different versions. Use
-- reviewed event cards, skipping any batch with an unaccounted-for mint.
CREATE TABLE across_numbers AS
  WITH batches AS (
    SELECT r.event_slug,o.tx_id,o.wallet_id,count(*) n,count(DISTINCT r.member_id) members,
      count(DISTINCT r.collection_no) numbers
    FROM reviewed r CROSS JOIN m.observations o USING(card_id)
    WHERE r.event_slug IN (SELECT slug FROM findings) AND o.role=1 AND NOT o.paired
      AND r.sale_supported
    GROUP BY 1,2,3 HAVING count(*)=max(o.wallet_mints) AND count(*)>=2
  ) SELECT event_slug,count(*) batches,sum(numbers>1) variants,
    sum(numbers>1 AND members=1) same_member,sum(numbers>1 AND members>1) mixed_member
    FROM batches GROUP BY 1;

-- Six match days from the official flyer and a separate knockout test.
-- Compare per-recipient quantities, not totals or whole transactions.
CREATE TABLE cup AS
  WITH games(day,number,region) AS (VALUES
    ('2022-11-23','317Z','Japan'),('2022-11-24','317Z','Korea'),
    ('2022-11-27','318Z','Japan'),('2022-11-28','318Z','Korea'),
    ('2022-12-02','319Z','Japan'),('2022-12-03','319Z','Korea'),
    ('2022-12-06','329Z','knockout')),
  fco AS (
    SELECT g.day,s.wallet_id,count(*)/2 AS expected
    FROM a.events e JOIN a.supply s USING(id) JOIN a.policy p ON p.card_id=e.card_id
      JOIN a.cards c ON c.card_id=e.card_id JOIN games g ON date(e.at,'unixepoch','+9 hours')=g.day
    WHERE e.src=1 AND s.eligible AND p.basis='seasonal' AND c.artist_id='triples'
      AND s.day BETWEEN '2022-11-22' AND '2022-12-06'
    GROUP BY 1,2 HAVING count(*)>=2),
  bonus AS (
    SELECT g.day,x.wallet_id,count(*) n FROM focus x JOIN games g ON g.number=x.collection_no
    WHERE event_slug='triples-qatar-world-cup-2022' AND (g.region='knockout'
      OR (g.region='Japan' AND code=9) OR (g.region='Korea' AND code BETWEEN 1 AND 8))
      AND date(x.at,'unixepoch','+9 hours')=date(g.day,'+1 day')
    GROUP BY 1,2)
  SELECT day,number,region,sum(coalesce(expected,0)) expected,sum(coalesce(n,0)) delivered,
    sum(min(coalesce(n,0),coalesce(expected,0))) matched
    FROM (fco FULL OUTER JOIN bonus USING(day,wallet_id)) JOIN games USING(day) GROUP BY 1;

-- Use exact announced 2025 snapshot clock times (KST converted to UTC).
-- No transfer grace period is assumed. Compare against the independent
-- main-contract log stream. Later-chain units remain outside this comparison.
CREATE TABLE custody AS
  WITH terms(slug,source,gift,required,cutoff) AS (VALUES
    ('artms-april-fools-2025','polygon-artms','354Z','355Z',unixepoch('2025-04-03 08:00')),
    ('triples-april-fools-2025','polygon-triples','356Z','357Z',unixepoch('2025-04-03 07:00'))),
  items AS MATERIALIZED (
    SELECT t.*,c.member_id,o.at,c.collection_no=t.gift AS bonus,e.token_id,o.wallet_id
    FROM terms t JOIN reviewed c ON t.slug=c.event_slug AND c.collection_no IN (t.gift,t.required)
    CROSS JOIN m.observations o USING(card_id) CROSS JOIN a.events e ON e.id=o.id
    CROSS JOIN a.sources s ON s.src=o.src AND s.source=t.source),
  positions AS MATERIALIZED (
    SELECT i.*,(SELECT l.recipient FROM logs.events l INDEXED BY events_token
      CROSS JOIN logs.blocks b ON b.chain='polygon' AND b.height=l.block_number
      WHERE l.source=i.source AND l.token_id=i.token_id AND b.time<=i.cutoff
      ORDER BY l.block_number DESC,l.log_index DESC LIMIT 1) holder
    FROM items i WHERE NOT bonus AND i.at<=i.cutoff),
  owners AS (SELECT slug,member_id,w.wallet_id,count(*) n FROM positions p
    JOIN a.wallets w ON p.holder=w.address GROUP BY 1,2,3),
  gifts AS (SELECT slug,member_id,wallet_id,count(*) n FROM items WHERE bonus GROUP BY 1,2,3)
  SELECT slug,sum(coalesce(g.n,0)) delivered,sum(coalesce(h.n,0)) prerequisite,
    sum(min(coalesce(g.n,0),coalesce(h.n,0))) matched,
    (SELECT count(*) FROM positions p WHERE p.slug=coalesce(g.slug,h.slug) AND holder IS NULL) missing
    FROM gifts g FULL OUTER JOIN owners h USING(slug,member_id,wallet_id) GROUP BY 1;
