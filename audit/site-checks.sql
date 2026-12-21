-- Local shadows only. Every query returns no rows on success.
PRAGMA main.foreign_key_check;
SELECT 'incomplete release mapping' issue WHERE
  (SELECT count(*) FROM collections)<>14331
  OR (SELECT count(*) FROM sale_rounds)<>1012
  OR (SELECT sum(total_mints) FROM collections)<>22370976
  OR (SELECT sum(spun_count) FROM collections)<>7661835
  OR EXISTS(SELECT 1 FROM collections c LEFT JOIN sale_round_collections x ON c.slug=x.collection_slug
    GROUP BY c.slug HAVING count(x.round_slug)<>1)
  OR EXISTS(SELECT 1 FROM site_cards h JOIN site_releases a USING(rid)
    LEFT JOIN sale_round_collections x ON x.collection_slug=h.slug
    WHERE a.slug IS NOT x.round_slug)
  OR EXISTS(SELECT 1 FROM sync_state) OR EXISTS(SELECT 1 FROM live_mint_events)
  OR EXISTS(SELECT 1 FROM archive_batches);

WITH card_sum AS (
  SELECT h.rid,sum(c.total_mints) n,sum(h.paired) paired,sum(h.eligible) eligible,sum(h.eligible240) alt
  FROM site_cards h JOIN collections c USING(slug) GROUP BY 1
), days AS (
  SELECT round_slug,sum(supply) n,sum(eligible) eligible,sum(paired) paired FROM site_days GROUP BY 1
), members AS (
  SELECT round_slug,count(*) n,sum(mint_count) eligible,max(unique_buyers) most FROM sale_round_member_stats GROUP BY 1
)
SELECT a.slug FROM site_releases a LEFT JOIN sale_rounds r USING(slug)
  LEFT JOIN card_sum c USING(rid) LEFT JOIN days d ON d.round_slug=r.slug LEFT JOIN members m ON m.round_slug=r.slug
WHERE (r.total_mints,c.n,d.n,c.eligible,d.eligible,c.alt,c.paired,d.paired,r.unique_buyers)
   IS NOT (a.supply,a.supply,a.supply,a.eligible,a.eligible,a.eligible240,a.paired,a.paired,a.wallets)
   OR coalesce(m.n,0)<>r.participating_members OR coalesce(m.eligible,0)<>a.eligible
   OR r.include_in_popularity<>(r.participating_members>=2)
   OR m.most>r.unique_buyers OR r.unique_buyers>a.eligible OR a.wallets>a.recipients
   OR (a.held AND (a.eligible OR a.eligible240 OR r.unit_price_usd IS NOT NULL OR r.sale_mechanic<>'unverified'))
   OR (r.sale_mechanic='solo_select')<>(r.participating_members=1)
LIMIT 1;

WITH daily AS (
  SELECT collection_slug,sum(mint_count) n,sum(spin_count) inputs FROM collection_daily_mints GROUP BY 1
)
SELECT c.slug FROM collections c LEFT JOIN daily d ON d.collection_slug=c.slug
WHERE (d.n,d.inputs) IS NOT (c.total_mints,c.spun_count) LIMIT 1;

WITH by_day AS (
  SELECT x.round_slug,d.mint_date,sum(d.mint_count) n
    FROM sale_round_collections x CROSS JOIN collection_daily_mints d USING(collection_slug)
    WHERE d.mint_count>0 GROUP BY 1,2
)
SELECT 'daily mismatch' WHERE EXISTS (
  SELECT * FROM by_day EXCEPT SELECT round_slug,mint_date,mint_count FROM round_daily_mints)
  OR EXISTS (SELECT round_slug,mint_date,mint_count FROM round_daily_mints EXCEPT SELECT * FROM by_day)
  OR EXISTS (SELECT round_slug,mint_date,supply,wallets FROM site_days
    EXCEPT SELECT round_slug,mint_date,mint_count,unique_buyers FROM round_daily_mints);

SELECT 'member or cutoff mismatch' FROM site_balances b
  LEFT JOIN member_all_time_stats t USING(member_id)
  LEFT JOIN (SELECT member_id,sum(mint_count) n FROM sale_round_member_stats GROUP BY 1) m USING(member_id)
  LEFT JOIN (SELECT member_id,sum(objekt_total_eligible) n FROM seasonal_leaderboard_cutoffs GROUP BY 1) s USING(member_id)
WHERE b.member_id<>'' AND (t.unique_paid_buyers,t.unique_all_minters,m.n,s.n)
  IS NOT (b.wallets,b.recipients,b.eligible,b.eligible) LIMIT 1;

SELECT 'artist mismatch' FROM site_balances b
  LEFT JOIN artist_all_time_stats t USING(artist_id)
  LEFT JOIN (SELECT r.artist_id,sum(h.eligible) n,sum(h.eligible240) n240,sum(h.supply) supply
    FROM sale_rounds r JOIN site_releases h USING(slug) GROUP BY 1) x USING(artist_id)
WHERE b.member_id='' AND (t.unique_paid_buyers,t.unique_all_minters,x.n,x.n240,x.supply)
  IS NOT (b.wallets,b.recipients,b.eligible,b.eligible240,b.supply);

SELECT 'exclusions or Spin' WHERE
 (SELECT sum(deducted) FROM site_cards)<>6623700
 OR (SELECT sum(paired) FROM site_cards)<>6790397
 OR (SELECT sum(pairs) FROM site_spin_seasons)<>6790397
 OR (SELECT sum(pairs) FROM site_spin_seasons WHERE input_season<>output_season)<>23311
 OR EXISTS(SELECT 1 FROM site_cards c JOIN collections t USING(slug) JOIN site_releases r USING(rid)
   WHERE c.eligible>0 AND (c.curated_include=0 OR c.curated_price=0 OR r.held
      OR c.basis NOT IN ('seasonal','curated_select','shop_inferred')
      OR c.eligible+c.deducted+c.opening+c.polygon+c.direct<>t.total_mints))
 OR EXISTS(SELECT 1 FROM site_releases WHERE original='artms-divine01-dco-347z' AND (supply<>28530 OR eligible<>0));
