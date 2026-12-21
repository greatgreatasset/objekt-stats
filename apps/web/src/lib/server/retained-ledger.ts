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
