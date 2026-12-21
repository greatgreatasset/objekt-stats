// Push the filter into both branches. Joining an unfiltered UNION view can
// materialize years of history in SQLite for a single card or release.
export const cardWallets = `SELECT COUNT(DISTINCT minter) FROM (
  SELECT minter FROM live_mint_events WHERE collection_slug=?
  UNION ALL
  SELECT w.wallet FROM archive_cards c CROSS JOIN archived_mints a CROSS JOIN archive_wallets w
  WHERE c.slug=? AND a.card_id=c.id AND w.id=a.wallet_id
)`;

export const dayWallets = `SELECT COUNT(DISTINCT minter) FROM (
  SELECT minter FROM live_mint_events WHERE collection_slug=? AND substr(minted_at,1,10)=?
  UNION ALL
  SELECT w.wallet FROM archive_cards c CROSS JOIN archived_mints a CROSS JOIN archive_wallets w
  WHERE c.slug=? AND a.card_id=c.id AND w.id=a.wallet_id AND a.mint_date=?
)`;

// Correlated to a collections row aliased c. Both arms use partial indexes.
export const rewardCount = `(
  (SELECT COUNT(*) FROM live_mint_events e WHERE e.collection_slug=c.slug AND e.spin_reward=1)
  + (SELECT COUNT(*) FROM archived_mints a WHERE a.card_id=(SELECT id FROM archive_cards WHERE slug=c.slug)
       AND a.spin_reward=1)
)`;

// 'targets' contains a collection and its freshly resolved release/member.
// Persisted links can still point at a previous grouping during publication.
export const rewardWallets = `
  SELECT t.slug,t.member,e.minter AS wallet FROM targets t CROSS JOIN live_mint_events e
  WHERE e.collection_slug=t.card AND e.spin_reward=1
  UNION ALL
  SELECT t.slug,t.member,w.wallet FROM targets t CROSS JOIN archive_cards c
    CROSS JOIN archived_mints a CROSS JOIN archive_wallets w
  WHERE c.slug=t.card AND a.card_id=c.id AND a.spin_reward=1 AND w.id=a.wallet_id
`;

export const receiptLedger = `
  SELECT round_slug,member_id,wallet,SUM(mint_count) AS mint_count FROM (
    SELECT round_slug,member_id,wallet,mint_count FROM live_round_buyers
    WHERE round_slug IN (SELECT value FROM requested)
    UNION ALL
    SELECT g.round_slug,g.member_id,w.wallet,b.mint_count
    FROM requested r CROSS JOIN archive_groups g CROSS JOIN archived_buyers b CROSS JOIN archive_wallets w
    WHERE g.round_slug=r.value AND b.group_id=g.id AND w.id=b.wallet_id
  ) GROUP BY round_slug,member_id,wallet
`;

// With no archived buyers, the primary key already identifies one receipt
// per (round, member, wallet). Count its quantity using the covering index.
// Only reward recipients need a keyed lookup or a change to a quantity bin.
export const liveBuyerSummary = `
  WITH requested AS (SELECT DISTINCT value FROM json_each(?)),
  targets AS (
    SELECT value->>0 AS card, value->>1 AS slug, value->>2 AS member FROM json_each(?)
  ), rewards AS (
    SELECT slug, member, wallet, COUNT(*) AS n FROM (${rewardWallets})
    GROUP BY slug, member, wallet
  ), adjusted AS MATERIALIZED (
    SELECT r.slug, r.member, r.wallet, b.mint_count AS original, b.mint_count-r.n AS qty
    FROM rewards r CROSS JOIN live_round_buyers b
    WHERE b.round_slug=r.slug AND b.member_id=r.member AND b.wallet=r.wallet
  ), bins AS (
    SELECT round_slug AS slug, member_id AS member, mint_count AS qty, COUNT(*) AS n
    FROM live_round_buyers WHERE round_slug IN (SELECT value FROM requested)
    GROUP BY round_slug, member_id, mint_count
    UNION ALL SELECT slug, member, original, -1 FROM adjusted
    UNION ALL SELECT slug, member, qty, 1 FROM adjusted WHERE qty>0
  ), remaining AS (
    SELECT slug, member, qty, SUM(n) AS n FROM bins
    GROUP BY slug, member, qty HAVING SUM(n)>0
  ), members AS MATERIALIZED (
    SELECT slug, member, SUM(n) AS cnt, SUM(n*qty) AS volume, MAX(qty) AS top_mints
    FROM remaining WHERE qty>0 GROUP BY slug, member
  ), removed AS (
    -- A wallet that still has a positive quantity for any other member
    -- remains in the distinct round count.
    SELECT a.slug, a.wallet FROM adjusted a WHERE a.qty<=0
    GROUP BY a.slug, a.wallet HAVING COUNT(*)=(
      SELECT COUNT(*) FROM live_round_buyers b WHERE b.round_slug=a.slug AND b.wallet=a.wallet
    )
  )
  SELECT slug, member, cnt, volume, top_mints FROM members
  UNION ALL
  SELECT r.value, NULL,
    (SELECT COUNT(DISTINCT wallet) FROM live_round_buyers WHERE round_slug=r.value)
      - (SELECT COUNT(*) FROM removed WHERE slug=r.value),
    (SELECT COALESCE(SUM(volume),0) FROM members WHERE slug=r.value), 0
  FROM requested r
  UNION ALL
  SELECT DISTINCT slug, NULL, -1, 0, 0 FROM bins WHERE qty<=0
`;

export const roundCoverage = `
  WITH cards AS (SELECT collection_slug FROM sale_round_collections WHERE round_slug=?),
  receipts AS (
    SELECT e.minter,e.spin_reward FROM cards c CROSS JOIN live_mint_events e
    WHERE e.collection_slug=c.collection_slug AND e.status='published'
    UNION ALL
    SELECT w.wallet,a.spin_reward FROM cards c CROSS JOIN archive_cards k
      CROSS JOIN archived_mints a CROSS JOIN archive_wallets w
    WHERE k.slug=c.collection_slug AND a.card_id=k.id AND w.id=a.wallet_id
  )
  SELECT COUNT(*) AS n, COUNT(DISTINCT minter) AS recipients,
    COUNT(DISTINCT CASE WHEN spin_reward=0 THEN minter END) AS buyers,
    COALESCE(SUM(spin_reward),0) AS rewards FROM receipts
`;
