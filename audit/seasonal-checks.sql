-- Require a drained, wallet-backed season. A historical summary without its
-- wallets cannot establish continuity. Never initialize from that summary.
WITH ranked AS (
 SELECT artist_id,season,member_id,objekt_count o,grid_count g,
    row_number() OVER(PARTITION BY artist_id,season,member_id ORDER BY objekt_count DESC) op,
    row_number() OVER(PARTITION BY artist_id,season,member_id ORDER BY grid_count DESC) gp
 FROM seasonal_wallet_leaderboard
), quantities AS (
 SELECT artist_id,season,member_id,
   sum(o) objects,sum(g) grids,sum(o>0) buyers,sum(g>0) gridders,
   max(o) o1,max(g) g1,
   coalesce(max(o) FILTER(WHERE op=3),0) o3,coalesce(max(g) FILTER(WHERE gp=3),0) g3,
   coalesce(max(o) FILTER(WHERE op=10),0) o10,coalesce(max(g) FILTER(WHERE gp=10),0) g10,
   coalesce(max(o) FILTER(WHERE op=25),0) o25,coalesce(max(g) FILTER(WHERE gp=25),0) g25,
   coalesce(max(o) FILTER(WHERE op=50),0) o50,coalesce(max(g) FILTER(WHERE gp=50),0) g50,
   sum(o) FILTER(WHERE op<=10) top_sum,sum(g) FILTER(WHERE gp<=10) grid_sum,
   min(o) lo,min(g) lg,min(o+g) smallest
 FROM ranked GROUP BY 1,2,3
), expected AS (
 SELECT *,
   rank() OVER(PARTITION BY artist_id,season ORDER BY o10 DESC) orank,
   rank() OVER(PARTITION BY artist_id,season ORDER BY g10 DESC) grank,
   rank() OVER(PARTITION BY artist_id,season ORDER BY buyers DESC) brank
 FROM quantities
)
SELECT artist_id,season,member_id,
  CASE WHEN objects IS NULL THEN 'missing seed' WHEN c.updated_at IS NULL THEN 'missing cutoff'
       ELSE 'wallet distribution mismatch' END issue
FROM expected FULL JOIN seasonal_leaderboard_cutoffs c USING(artist_id,season,member_id)
WHERE objects IS NULL OR c.updated_at IS NULL OR lo<0 OR lg<0 OR smallest=0
  OR (objects,grids,buyers,gridders,o1,o3,o10,o25,o50,top_sum,g1,g3,g10,g25,g50,orank,grank,brank)
   IS NOT (objekt_total_eligible,grid_total_completed,objekt_unique_collectors,grid_unique_gridders,
           objekt_top1,objekt_top3,objekt_top10,objekt_top25,objekt_top50,objekt_top10_sum,
           grid_top1,grid_top3,grid_top10,grid_top25,grid_top50,objekt_cutoff_rank,grid_cutoff_rank,objekt_buyers_rank)
  OR abs(objekt_top10_share_pct-coalesce(100.0*top_sum/objects,0))>0.0050001
  OR abs(grid_top10_share_pct-coalesce(100.0*grid_sum/grids,0))>0.0050001;
