-- input tables are immutable. Count each eligible supply representative once
-- per recipient member. Two resolved Unit members intentionally get two rows.
CREATE TEMP TABLE targets(
  card_id INTEGER,member_id TEXT,season TEXT,is_grid INTEGER,
  PRIMARY KEY(card_id,member_id)
) WITHOUT ROWID;
INSERT INTO targets
  SELECT card_id,member_id,season,credit='grid' FROM broad_cards
  WHERE credit IN ('seasonal','physical','shop','curated','unit','grid')
  UNION ALL SELECT card_id,second_member,season,0 FROM broad_cards WHERE credit='unit';

-- Never count an input as a second deduction. Remove only the output and
-- preserve historical exclusions even when a later shop label is available.
CREATE TEMP TABLE balances AS
 SELECT t.member_id,t.season,x.wallet_id,sum(1-t.is_grid) objects,sum(t.is_grid) grids
 FROM a.supply x CROSS JOIN targets t USING(card_id)
 WHERE x.paired=0 AND x.reason NOT IN ('direct_to_spin','polygon_pair_first','opening_without_prior')
   AND (t.is_grid=0 OR x.reason='reward')
 GROUP BY 1,2,3;
CREATE TEMP TABLE distribution AS
 WITH positions AS (
  SELECT member_id,season,objects,grids,
    row_number() OVER(PARTITION BY member_id,season ORDER BY objects DESC) o,
    row_number() OVER(PARTITION BY member_id,season ORDER BY grids DESC) g
  FROM balances
 )
 SELECT member_id,season,sum(objects) units,sum(grids) completed,
   sum(objects>0) collectors,sum(grids>0) gridders,
   max(objects) o1,max(grids) g1,
   max(iif(o=3,objects,0)) o3,max(iif(g=3,grids,0)) g3,
   max(iif(o=10,objects,0)) o10,max(iif(g=10,grids,0)) g10,
   max(iif(o=25,objects,0)) o25,max(iif(g=25,grids,0)) g25,
   max(iif(o=50,objects,0)) o50,max(iif(g=50,grids,0)) g50,
   sum(iif(o<=10,objects,0)) osum,sum(iif(g<=10,grids,0)) gsum
 FROM positions GROUP BY 1,2;

-- Reuse only the recorded season spans and roster. Rebuild every quantity
-- and competition rank from this generation's wallet distribution.
INSERT INTO main.seasonal_leaderboard_cutoffs(
 artist_id,season,season_order,member_id,season_start_at,season_end_at,
 objekt_top1,objekt_top3,objekt_top10,objekt_top25,objekt_top50,objekt_top10_sum,
 objekt_total_eligible,objekt_unique_collectors,objekt_top10_share_pct,objekt_top10_est_usd,
 objekt_cutoff_rank,objekt_buyers_rank,grid_top1,grid_top3,grid_top10,grid_top25,grid_top50,
 grid_total_completed,grid_unique_gridders,grid_top10_share_pct,grid_cutoff_rank,updated_at)
 WITH spans AS (
  SELECT artist_id,season,season_order,min(season_start_at) started,max(season_end_at) ended
  FROM s.seasonal_leaderboard_cutoffs GROUP BY 1,2,3
 )
 SELECT artist_id,season,season_order,member_id,started,ended,
   o1,o3,o10,o25,o50,osum,units,collectors,coalesce(round(100.0*osum/units,2),0),round(o10*3.29,2),
   rank() OVER(PARTITION BY artist_id,season ORDER BY o10 DESC),
   rank() OVER(PARTITION BY artist_id,season ORDER BY collectors DESC),
   g1,g3,g10,g25,g50,completed,gridders,coalesce(round(100.0*gsum/completed,2),0),
   rank() OVER(PARTITION BY artist_id,season ORDER BY g10 DESC),
   (SELECT snapshot_at FROM s.site_manifest)
 FROM distribution JOIN main.members m ON m.id=member_id JOIN spans USING(artist_id,season);

-- Populate the exact D1 table, including printable normalized addresses.
-- Build the two secondary indexes after loading, within this new file only.
INSERT INTO main.seasonal_wallet_leaderboard
 SELECT m.artist_id,b.season,b.member_id,w.address,b.objects,b.grids,
   (SELECT snapshot_at FROM s.site_manifest)
 FROM balances b JOIN main.members m ON m.id=b.member_id JOIN a.wallets w USING(wallet_id)
 ORDER BY m.artist_id,b.season,b.member_id,w.address;
