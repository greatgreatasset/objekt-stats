CREATE TABLE `spin_wallet_coverage` (
	`artist_id` text PRIMARY KEY NOT NULL,
	`outcomes` integer NOT NULL,
	`wallets` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `spin_wallets` (
	`artist_id` text NOT NULL,
	`wallet` text NOT NULL,
	PRIMARY KEY(`artist_id`, `wallet`)
);
--> statement-breakpoint
ALTER TABLE `gravity_coverage` ADD `last_attempt` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `gravity_reveals` ADD `last_attempt` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `trade_token_evidence` ADD `last_attempt` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
UPDATE gravity_coverage SET last_attempt=1 WHERE dirty=1 AND attempts>0;
--> statement-breakpoint
-- Only settled, attributable inputs contribute. A prior export or an
-- archived batch can have outcomes without retained address evidence.
INSERT INTO spin_wallet_coverage(artist_id,outcomes,wallets)
SELECT o.artist_id,count(s.wallet),count(DISTINCT lower(s.wallet))
FROM spin_outcome_stats o LEFT JOIN processed_live_spins s
  ON s.input_artist_id=o.artist_id AND s.status IN ('paired','blank')
GROUP BY o.artist_id
HAVING count(s.wallet)<=o.total_paired_spins
  AND count(*) FILTER (WHERE s.status='blank')<=o.blank_count
  AND count(*) FILTER (WHERE s.status='paired')<=o.total_paired_spins-o.blank_count
  AND count(*) FILTER (WHERE s.wallet IS NOT NULL AND
    (unixepoch(s.spun_at)<unixepoch(o.sample_start_at)-90
     OR unixepoch(s.spun_at)>unixepoch(o.sample_end_at)))=0;
--> statement-breakpoint
INSERT INTO spin_wallets(artist_id,wallet)
SELECT DISTINCT s.input_artist_id,lower(s.wallet)
FROM processed_live_spins s JOIN spin_wallet_coverage c ON c.artist_id=s.input_artist_id
WHERE s.status IN ('paired','blank');
--> statement-breakpoint
UPDATE spin_outcome_stats AS o SET unique_spinners=
  CASE WHEN c.outcomes=o.total_paired_spins THEN c.wallets
       ELSE max(o.unique_spinners,c.wallets) END
FROM spin_wallet_coverage c WHERE c.artist_id=o.artist_id;
