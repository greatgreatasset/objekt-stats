// Publish these in the poll transaction. Derive from all wallet rows, never
// from the previous top 250. Only reconciled polls contribute to outcomes.
export function gravityRollups(db: D1Database, artist: string, now: string) {
  return [
    db
      .prepare("DELETE FROM gravity_all_time_voters WHERE artist_id=?")
      .bind(artist),
    db
      .prepare(
        `INSERT INTO gravity_all_time_voters
      (artist_id,wallet,nickname,rank,total_como,total_votes,polls_participated,gravities_participated,
       winning_poll_count,revealed_poll_count,max_single_poll_como,max_single_poll_id,chains,first_vote_at,last_vote_at,updated_at)
      WITH verified AS (
        SELECT p.cosmo_poll_id FROM gravity_polls p LEFT JOIN gravity_coverage c ON c.poll_id=p.cosmo_poll_id
        WHERE p.finalized=1 AND p.total_como=p.official_total_como AND p.revealed_como=p.total_como
        AND p.total_votes=p.revealed_votes AND (p.chain!='base' OR c.state='complete')
        AND (SELECT count(*) FROM gravity_poll_candidates a WHERE a.cosmo_poll_id=p.cosmo_poll_id AND a.como_rank=1)=1
      ), leaders AS (
        SELECT w.wallet,sum(w.total_como) amount,sum(w.vote_count) votes,count(*) polls,
          count(DISTINCT w.gravity_id) sessions,sum(CASE WHEN p.cosmo_poll_id IS NOT NULL AND w.voted_for_winner=1 THEN 1 ELSE 0 END) won,
          count(CASE WHEN p.cosmo_poll_id IS NOT NULL THEN w.voted_for_winner END) revealed,max(w.total_como) peak,
          group_concat(DISTINCT w.chain) chains,min(w.first_vote_at) first_at,max(w.last_vote_at) last_at
        FROM gravity_wallet_poll_totals w LEFT JOIN verified p USING(cosmo_poll_id)
        WHERE w.artist_id=? GROUP BY w.wallet ORDER BY amount DESC,w.wallet LIMIT 250
      ) SELECT ?,l.wallet,n.nickname,row_number() OVER (ORDER BY amount DESC,l.wallet),amount,votes,polls,sessions,
        won,revealed,peak,(SELECT min(cosmo_poll_id) FROM gravity_wallet_poll_totals w WHERE w.wallet=l.wallet
        AND w.artist_id=? AND w.total_como=l.peak),chains,first_at,last_at,?
        FROM leaders l LEFT JOIN gravity_wallet_nicknames n ON n.wallet=l.wallet`,
      )
      .bind(artist, artist, artist, now),
    db
      .prepare(
        `INSERT INTO sync_state(chain,last_indexed_block,last_indexed_timestamp,total_tokens_indexed,updated_at)
      SELECT ?,0,?,count(DISTINCT wallet),? FROM gravity_wallet_poll_totals WHERE artist_id=?
      ON CONFLICT(chain) DO UPDATE SET total_tokens_indexed=excluded.total_tokens_indexed,updated_at=excluded.updated_at`,
      )
      .bind("gravity_voters_" + artist, now, now, artist),
    db
      .prepare("DELETE FROM gravity_member_stats WHERE artist_id=?")
      .bind(artist),
    db
      .prepare(
        `INSERT INTO gravity_member_stats
      (member_id,artist_id,solo_polls_appeared,solo_polls_won,solo_total_como,solo_avg_share_pct,solo_avg_relative_index,
       solo_unique_voters,all_polls_appeared,all_total_como,como_rank,relative_rank,top_poll_id,top_poll_title,top_poll_como,updated_at)
      WITH c AS (
        SELECT c.*,p.poll_type,g.title AS event_title FROM gravity_poll_candidates c
        JOIN gravity_polls p USING(cosmo_poll_id) JOIN gravities g ON g.cosmo_id=p.gravity_id
        WHERE p.artist_id=? AND p.finalized=1 AND p.total_como=p.revealed_como
          AND p.total_como=p.official_total_como AND p.total_como>0
          AND (p.chain!='base' OR EXISTS (SELECT 1 FROM gravity_coverage WHERE poll_id=p.cosmo_poll_id AND state='complete'))
      ), solo AS (
        SELECT cosmo_poll_id,avg(como_amount) FILTER(WHERE member_id IS NOT NULL AND como_amount>0) mean
        FROM c WHERE poll_type NOT IN ('combination-poll','unit-poll') GROUP BY cosmo_poll_id
        HAVING count(DISTINCT member_id) FILTER(WHERE como_amount>0)>=max(2,0.6*count(*))
        AND count(DISTINCT member_id) FILTER(WHERE como_amount>0)=count(member_id) FILTER(WHERE como_amount>0)
      ), entries AS (
        SELECT j.value mid,c.*,CASE WHEN j.value=c.member_id THEN s.mean END avg_amount,
          row_number() OVER (PARTITION BY j.value ORDER BY c.como_amount DESC,c.cosmo_poll_id,c.candidate_id) pos
        FROM c LEFT JOIN solo s USING(cosmo_poll_id),json_each(coalesce(c.member_ids_json,json_array(c.member_id))) j
        WHERE c.como_amount>0
      ), summary AS (
        SELECT m.id mid,count(e.avg_amount) appearances,count(e.avg_amount) FILTER(WHERE como_rank=1) wins,
          coalesce(sum(como_amount) FILTER(WHERE avg_amount IS NOT NULL),0) amount,
          coalesce(avg(como_share_pct) FILTER(WHERE avg_amount IS NOT NULL),0) share,
          coalesce(avg(como_amount/avg_amount),0) rel,coalesce(sum(unique_voters) FILTER(WHERE avg_amount IS NOT NULL),0) supporters,
          count(DISTINCT cosmo_poll_id) polls,coalesce(sum(como_amount),0) total,
          max(cosmo_poll_id) FILTER(WHERE pos=1) peak_id,max(event_title) FILTER(WHERE pos=1) title,coalesce(max(como_amount),0) peak
        FROM members m LEFT JOIN entries e ON e.mid=m.id WHERE m.artist_id=? GROUP BY m.id
      ) SELECT mid,?,appearances,wins,amount,round(share,2),round(rel,4),supporters,polls,total,
        rank() OVER(ORDER BY amount DESC),rank() OVER(ORDER BY rel DESC),peak_id,title,peak,? FROM summary`,
      )
      .bind(artist, artist, artist, now),
  ];
}
