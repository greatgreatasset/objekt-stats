-- Attach the immutable replay as custody and the original index as legacy.
-- The pointers in custody.positions refer to the original ledger by SHA-256.
-- The global intersections include Polygon -> Base IDs without an Abstract
-- mint. Separate the opening positions from the later re-mint review.
WITH direct AS MATERIALIZED (
  SELECT p.source,p.token_id,p.holder,p.spins,p.events,b.first_block,
         b.first_recipient,b.events AS base_events
  FROM custody.positions p CROSS JOIN custody.positions b
    ON b.source='base' AND b.token_id=p.token_id
  WHERE p.source IN ('polygon-triples','polygon-artms')
    AND p.mints=1 AND b.mints=1 AND NOT p.breaks AND NOT b.breaks
    AND NOT EXISTS (SELECT 1 FROM custody.positions a
                    WHERE a.token_id=p.token_id AND a.source='abstract')
)
SELECT d.source,d.first_block<67373256 AS opening,m.artist_id,m.objekt_class,m.on_offline,
  count(*) AS pairs,sum(d.events) AS polygon_events,sum(d.spins) AS polygon_spins,
  sum(d.base_events) AS base_events,sum(d.holder=d.first_recipient) AS same_address,
  sum(d.holder='0xd3d5f29881ad87bb10c1100e2c709c9596de345f') AS polygon_spin_holders,
  sum(d.first_recipient='0xd3d5f29881ad87bb10c1100e2c709c9596de345f') AS base_mints_to_spin,
  sum(m.objekt_class='First' AND m.on_offline='online' AND
    (m.collection_no GLOB '10[1-9]Z' OR m.collection_no GLOB '11[0-9]Z' OR m.collection_no='120Z')) AS seasonal_fco
FROM direct d LEFT JOIN legacy.token_metadata m USING(token_id) GROUP BY 1,2,3,4,5;
