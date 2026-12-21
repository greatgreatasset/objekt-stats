-- Independent of multi-copy mixing. No wallet identifiers in the output.
-- For each number compare one single delivery per recipient with their
-- first eligible seasonal FCO for this artist, strictly before the launch
-- date. The recipient must have that member available in the number.
CREATE TEMP TABLE targets AS
  SELECT d.card_id,d.artist_id,d.member_id,d.event_key,d.event_slug,d.notice,
    coalesce(f.basis,'control') AS reason
  FROM k.reviewed d LEFT JOIN k.findings f USING(event_key)
  WHERE f.event_key IS NOT NULL OR d.signal='member_sale';
CREATE UNIQUE INDEX one_target ON targets(card_id);
CREATE INDEX available ON targets(event_key,member_id);
CREATE TEMP TABLE prior AS
  SELECT c.artist_id,s.wallet_id,min(s.id) AS id
  FROM a.supply s CROSS JOIN a.policy p USING(card_id)
    CROSS JOIN a.cards c USING(card_id)
  WHERE s.eligible AND p.basis='seasonal'
  GROUP BY 1,2;
CREATE UNIQUE INDEX recipient ON prior(artist_id,wallet_id);
CREATE TEMP TABLE observed AS
  WITH single AS (
    SELECT t.artist_id,t.event_key,x.wallet_id,min(x.id) AS id
    FROM targets t CROSS JOIN m.observations x USING(card_id)
    WHERE x.wallet_mints=1 AND x.role=1 AND NOT x.paired GROUP BY 1,2,3
  ), launch AS (
    SELECT event_key,min(day) AS day FROM targets CROSS JOIN m.daily USING(card_id) GROUP BY 1
  )
  SELECT s.event_key,s.wallet_id,b.member_id AS earlier,t.member_id AS later
  FROM single s JOIN launch l USING(event_key) CROSS JOIN prior p USING(artist_id,wallet_id)
    CROSS JOIN a.supply x ON x.id=p.id AND x.day<l.day
    CROSS JOIN a.policy b ON b.card_id=x.card_id
    CROSS JOIN m.observations o ON o.id=s.id
    CROSS JOIN targets t ON t.card_id=o.card_id
  WHERE EXISTS(SELECT 1 FROM targets r WHERE r.event_key=s.event_key AND r.member_id=b.member_id);
CREATE TEMP TABLE affinity AS
  WITH outcomes AS (SELECT event_key,later,count(*) n FROM observed GROUP BY 1,2)
  SELECT x.event_key,count(*) AS recipients,sum(x.earlier=x.later) AS matched,
    1.0*sum(coalesce(o.n,0))/count(*) AS expected
  FROM observed x LEFT JOIN outcomes o ON o.event_key=x.event_key AND o.later=x.earlier
  GROUP BY 1;
