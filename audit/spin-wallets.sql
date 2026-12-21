-- Read-only check for a disposable copy. A retained input can establish
-- membership only for its own artist. Older or archived wallets may be
-- absent here. Never add these counts to an imported distinct count.
SELECT p.input_artist_id AS artist,
       count(*) AS retained_outcomes,
       count(DISTINCT lower(p.wallet)) AS retained_wallets,
       s.total_paired_spins AS reported_outcomes,
       s.unique_spinners AS reported_wallets
FROM processed_live_spins p
LEFT JOIN spin_outcome_stats s ON s.artist_id=p.input_artist_id
WHERE p.status IN ('paired','blank') AND p.input_artist_id IN ('triples','artms')
GROUP BY p.input_artist_id
ORDER BY p.input_artist_id;
