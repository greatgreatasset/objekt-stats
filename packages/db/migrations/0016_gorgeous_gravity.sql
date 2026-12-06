CREATE TABLE `gravities` (
	`cosmo_id` integer PRIMARY KEY NOT NULL,
	`artist_id` text NOT NULL,
	`title` text NOT NULL,
	`description` text,
	`banner_image_url` text,
	`gravity_type` text DEFAULT 'event-gravity' NOT NULL,
	`poll_type` text DEFAULT 'single-poll' NOT NULL,
	`chain` text NOT NULL,
	`start_at` text NOT NULL,
	`end_at` text NOT NULL,
	`poll_count` integer DEFAULT 0 NOT NULL,
	`total_como` integer DEFAULT 0 NOT NULL,
	`total_votes` integer DEFAULT 0 NOT NULL,
	`unique_voters` integer DEFAULT 0 NOT NULL,
	`top10_share_pct` real DEFAULT 0 NOT NULL,
	`flipped_polls_count` integer DEFAULT 0 NOT NULL,
	`winner_summary` text,
	`metadata_source` text DEFAULT 'apollo' NOT NULL,
	`fetched_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`artist_id`) REFERENCES `artists`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_gravities_artist_start` ON `gravities` (`artist_id`,`start_at`);--> statement-breakpoint
CREATE INDEX `idx_gravities_artist_end` ON `gravities` (`artist_id`,`end_at`);--> statement-breakpoint
CREATE TABLE `gravity_all_time_voters` (
	`artist_id` text NOT NULL,
	`wallet` text NOT NULL,
	`nickname` text,
	`rank` integer NOT NULL,
	`total_como` integer DEFAULT 0 NOT NULL,
	`total_votes` integer DEFAULT 0 NOT NULL,
	`polls_participated` integer DEFAULT 0 NOT NULL,
	`gravities_participated` integer DEFAULT 0 NOT NULL,
	`winning_poll_count` integer DEFAULT 0 NOT NULL,
	`revealed_poll_count` integer DEFAULT 0 NOT NULL,
	`max_single_poll_como` integer DEFAULT 0 NOT NULL,
	`max_single_poll_id` integer,
	`chains` text DEFAULT 'abstract' NOT NULL,
	`first_vote_at` text NOT NULL,
	`last_vote_at` text NOT NULL,
	`updated_at` text NOT NULL,
	PRIMARY KEY(`artist_id`, `wallet`),
	FOREIGN KEY (`artist_id`) REFERENCES `artists`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_gatv_artist_rank` ON `gravity_all_time_voters` (`artist_id`,`rank`);--> statement-breakpoint
CREATE TABLE `gravity_live_votes` (
	`tx_hash` text NOT NULL,
	`log_index` integer NOT NULL,
	`chain` text DEFAULT 'abstract' NOT NULL,
	`como_token_id` integer NOT NULL,
	`on_chain_poll_id` integer NOT NULL,
	`cosmo_poll_id` integer NOT NULL,
	`block_number` integer NOT NULL,
	`voted_at` text NOT NULL,
	`voter` text NOT NULL,
	`como_amount` integer NOT NULL,
	`candidate_id` integer,
	PRIMARY KEY(`tx_hash`, `log_index`)
);
--> statement-breakpoint
CREATE INDEX `idx_glv_poll_order` ON `gravity_live_votes` (`como_token_id`,`on_chain_poll_id`,`block_number`,`log_index`);--> statement-breakpoint
CREATE INDEX `idx_glv_cosmo_poll` ON `gravity_live_votes` (`cosmo_poll_id`);--> statement-breakpoint
CREATE TABLE `gravity_member_stats` (
	`member_id` text PRIMARY KEY NOT NULL,
	`artist_id` text NOT NULL,
	`solo_polls_appeared` integer DEFAULT 0 NOT NULL,
	`solo_polls_won` integer DEFAULT 0 NOT NULL,
	`solo_total_como` integer DEFAULT 0 NOT NULL,
	`solo_avg_share_pct` real DEFAULT 0 NOT NULL,
	`solo_avg_relative_index` real DEFAULT 0 NOT NULL,
	`solo_unique_voters` integer DEFAULT 0 NOT NULL,
	`all_polls_appeared` integer DEFAULT 0 NOT NULL,
	`all_total_como` integer DEFAULT 0 NOT NULL,
	`como_rank` integer DEFAULT 1 NOT NULL,
	`relative_rank` integer DEFAULT 1 NOT NULL,
	`top_poll_id` integer,
	`top_poll_title` text,
	`top_poll_como` integer DEFAULT 0 NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`member_id`) REFERENCES `members`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`artist_id`) REFERENCES `artists`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_gms_artist_rank` ON `gravity_member_stats` (`artist_id`,`como_rank`);--> statement-breakpoint
CREATE TABLE `gravity_poll_candidates` (
	`cosmo_poll_id` integer NOT NULL,
	`candidate_id` integer NOT NULL,
	`cosmo_choice_id` text,
	`title` text NOT NULL,
	`description` text,
	`image_url` text,
	`member_id` text,
	`member_ids_json` text,
	`como_amount` integer DEFAULT 0 NOT NULL,
	`vote_count` integer DEFAULT 0 NOT NULL,
	`unique_voters` integer DEFAULT 0 NOT NULL,
	`como_share_pct` real DEFAULT 0 NOT NULL,
	`voter_share_pct` real DEFAULT 0 NOT NULL,
	`como_rank` integer DEFAULT 0 NOT NULL,
	`voter_rank` integer DEFAULT 0 NOT NULL,
	`avg_como_per_voter` real DEFAULT 0 NOT NULL,
	`official_como_used` integer,
	`official_rank` integer,
	PRIMARY KEY(`cosmo_poll_id`, `candidate_id`),
	FOREIGN KEY (`cosmo_poll_id`) REFERENCES `gravity_polls`(`cosmo_poll_id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`member_id`) REFERENCES `members`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `idx_gpc_poll_rank` ON `gravity_poll_candidates` (`cosmo_poll_id`,`como_rank`);--> statement-breakpoint
CREATE INDEX `idx_gpc_member` ON `gravity_poll_candidates` (`member_id`);--> statement-breakpoint
CREATE TABLE `gravity_poll_timeline` (
	`cosmo_poll_id` integer NOT NULL,
	`bucket_start_at` text NOT NULL,
	`bucket_minutes` integer DEFAULT 30 NOT NULL,
	`vote_count` integer DEFAULT 0 NOT NULL,
	`como_amount` integer DEFAULT 0 NOT NULL,
	`unique_voters` integer DEFAULT 0 NOT NULL,
	`candidate_como_json` text,
	PRIMARY KEY(`cosmo_poll_id`, `bucket_start_at`),
	FOREIGN KEY (`cosmo_poll_id`) REFERENCES `gravity_polls`(`cosmo_poll_id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_gpt_poll_time` ON `gravity_poll_timeline` (`cosmo_poll_id`,`bucket_start_at`);--> statement-breakpoint
CREATE TABLE `gravity_poll_top_voters` (
	`cosmo_poll_id` integer NOT NULL,
	`rank` integer NOT NULL,
	`wallet` text NOT NULL,
	`nickname` text,
	`total_como` integer DEFAULT 0 NOT NULL,
	`vote_count` integer DEFAULT 0 NOT NULL,
	`share_pct` real DEFAULT 0 NOT NULL,
	`primary_candidate_id` integer,
	`candidates_json` text,
	`first_vote_at` text NOT NULL,
	`last_vote_at` text NOT NULL,
	PRIMARY KEY(`cosmo_poll_id`, `rank`),
	FOREIGN KEY (`cosmo_poll_id`) REFERENCES `gravity_polls`(`cosmo_poll_id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_gptv_wallet` ON `gravity_poll_top_voters` (`wallet`);--> statement-breakpoint
CREATE TABLE `gravity_poll_top_votes` (
	`cosmo_poll_id` integer NOT NULL,
	`rank` integer NOT NULL,
	`tx_hash` text NOT NULL,
	`log_index` integer NOT NULL,
	`wallet` text NOT NULL,
	`nickname` text,
	`como_amount` integer DEFAULT 0 NOT NULL,
	`candidate_id` integer,
	`voted_at` text NOT NULL,
	`block_number` integer NOT NULL,
	PRIMARY KEY(`cosmo_poll_id`, `rank`),
	FOREIGN KEY (`cosmo_poll_id`) REFERENCES `gravity_polls`(`cosmo_poll_id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_gptvo_wallet` ON `gravity_poll_top_votes` (`wallet`);--> statement-breakpoint
CREATE TABLE `gravity_polls` (
	`cosmo_poll_id` integer PRIMARY KEY NOT NULL,
	`gravity_id` integer NOT NULL,
	`artist_id` text NOT NULL,
	`chain` text NOT NULL,
	`como_token_id` integer DEFAULT 1 NOT NULL,
	`on_chain_poll_id` integer NOT NULL,
	`index_in_gravity` integer DEFAULT 1 NOT NULL,
	`title` text NOT NULL,
	`poll_type` text DEFAULT 'single-poll' NOT NULL,
	`image_url` text,
	`start_at` text NOT NULL,
	`end_at` text NOT NULL,
	`reveal_at` text,
	`finalized` integer DEFAULT false NOT NULL,
	`official_total_como` integer,
	`total_como` integer DEFAULT 0 NOT NULL,
	`revealed_como` integer DEFAULT 0 NOT NULL,
	`total_votes` integer DEFAULT 0 NOT NULL,
	`revealed_votes` integer DEFAULT 0 NOT NULL,
	`unique_voters` integer DEFAULT 0 NOT NULL,
	`avg_como_per_voter` real DEFAULT 0 NOT NULL,
	`median_como_per_voter` real DEFAULT 0 NOT NULL,
	`max_single_vote_como` integer DEFAULT 0 NOT NULL,
	`max_wallet_como` integer DEFAULT 0 NOT NULL,
	`top1_voter_share_pct` real DEFAULT 0 NOT NULL,
	`top10_voter_share_pct` real DEFAULT 0 NOT NULL,
	`top25_voter_share_pct` real DEFAULT 0 NOT NULL,
	`one_como_voter_count` integer DEFAULT 0 NOT NULL,
	`one_como_voter_pct` real DEFAULT 0 NOT NULL,
	`whale_wallet_count` integer DEFAULT 0 NOT NULL,
	`whale_como_share_pct` real DEFAULT 0 NOT NULL,
	`gini_coefficient` real DEFAULT 0 NOT NULL,
	`last_hour_como` integer DEFAULT 0 NOT NULL,
	`last_hour_como_pct` real DEFAULT 0 NOT NULL,
	`last_hour_window_minutes` integer DEFAULT 60 NOT NULL,
	`como_winner_candidate_id` integer,
	`voter_winner_candidate_id` integer,
	`flipped_by_whales` integer DEFAULT false NOT NULL,
	`winning_margin_como` integer DEFAULT 0 NOT NULL,
	`winning_margin_pct` real DEFAULT 0 NOT NULL,
	`decisive_top_voters` integer,
	`first_vote_block` integer,
	`last_vote_block` integer,
	`finalized_block` integer,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`gravity_id`) REFERENCES `gravities`(`cosmo_id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`artist_id`) REFERENCES `artists`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_gp_gravity_idx` ON `gravity_polls` (`gravity_id`,`index_in_gravity`);--> statement-breakpoint
CREATE INDEX `idx_gp_artist_start` ON `gravity_polls` (`artist_id`,`start_at`);--> statement-breakpoint
CREATE INDEX `idx_gp_chain_poll` ON `gravity_polls` (`chain`,`como_token_id`,`on_chain_poll_id`);--> statement-breakpoint
CREATE TABLE `gravity_wallet_nicknames` (
	`wallet` text PRIMARY KEY NOT NULL,
	`nickname` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `gravity_wallet_poll_totals` (
	`wallet` text NOT NULL,
	`cosmo_poll_id` integer NOT NULL,
	`gravity_id` integer NOT NULL,
	`artist_id` text NOT NULL,
	`chain` text NOT NULL,
	`total_como` integer DEFAULT 0 NOT NULL,
	`vote_count` integer DEFAULT 0 NOT NULL,
	`primary_candidate_id` integer,
	`candidates_json` text,
	`voted_for_winner` integer,
	`first_vote_at` text NOT NULL,
	`last_vote_at` text NOT NULL,
	PRIMARY KEY(`wallet`, `cosmo_poll_id`)
);
--> statement-breakpoint
CREATE INDEX `idx_gwpt_wallet_time` ON `gravity_wallet_poll_totals` (`wallet`,`first_vote_at`);--> statement-breakpoint
CREATE INDEX `idx_gwpt_poll` ON `gravity_wallet_poll_totals` (`cosmo_poll_id`);