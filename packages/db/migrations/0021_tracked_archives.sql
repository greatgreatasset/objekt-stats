CREATE TABLE `archive_batches` (
	`id` integer PRIMARY KEY NOT NULL,
	`digest` text NOT NULL,
	`archived_at` text NOT NULL,
	`bytes` integer NOT NULL,
	`mints` integer NOT NULL,
	`spins` integer NOT NULL,
	`buyers` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `archive_batches_digest_unique` ON `archive_batches` (`digest`);--> statement-breakpoint
CREATE TABLE `archive_cards` (
	`id` integer PRIMARY KEY NOT NULL,
	`slug` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `archive_cards_slug_unique` ON `archive_cards` (`slug`);--> statement-breakpoint
CREATE TABLE `archive_groups` (
	`id` integer PRIMARY KEY NOT NULL,
	`round_slug` text NOT NULL,
	`member_id` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `idx_archive_group` ON `archive_groups` (`round_slug`,`member_id`);--> statement-breakpoint
CREATE TABLE `archive_wallets` (
	`id` integer PRIMARY KEY NOT NULL,
	`wallet` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `archive_wallets_wallet_unique` ON `archive_wallets` (`wallet`);--> statement-breakpoint
-- Keep each composite primary key in one B-tree. Drizzle does not
-- generate WITHOUT ROWID, so preserve it on future table rebuilds.
CREATE TABLE `archived_buyers` (
	`group_id` integer NOT NULL,
	`wallet_id` integer NOT NULL,
	`batch_id` integer NOT NULL,
	`mint_count` integer NOT NULL,
	PRIMARY KEY(`group_id`, `wallet_id`, `batch_id`),
	FOREIGN KEY (`group_id`) REFERENCES `archive_groups`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`wallet_id`) REFERENCES `archive_wallets`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`batch_id`) REFERENCES `archive_batches`(`id`) ON UPDATE no action ON DELETE no action
) WITHOUT ROWID;
--> statement-breakpoint
CREATE TABLE `archived_mints` (
	`token_id` integer PRIMARY KEY NOT NULL,
	`batch_id` integer NOT NULL,
	`wallet_id` integer NOT NULL,
	`card_id` integer NOT NULL,
	`mint_date` text NOT NULL,
	`spin_reward` integer NOT NULL,
	`spin_input_season` text,
	FOREIGN KEY (`batch_id`) REFERENCES `archive_batches`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`wallet_id`) REFERENCES `archive_wallets`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`card_id`) REFERENCES `archive_cards`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `idx_archived_wallets` ON `archived_mints` (`card_id`,`wallet_id`,`mint_date`);--> statement-breakpoint
CREATE INDEX `idx_archived_rewards` ON `archived_mints` (`card_id`,`wallet_id`) WHERE spin_reward = 1;--> statement-breakpoint
CREATE TABLE `archived_spins` (
	`tx_hash` blob NOT NULL,
	`log_index` integer NOT NULL,
	`batch_id` integer NOT NULL,
	PRIMARY KEY(`tx_hash`, `log_index`),
	FOREIGN KEY (`batch_id`) REFERENCES `archive_batches`(`id`) ON UPDATE no action ON DELETE no action
) WITHOUT ROWID;
--> statement-breakpoint
CREATE TABLE `storage_samples` (
	`day` text PRIMARY KEY NOT NULL,
	`bytes` integer NOT NULL
);
--> statement-breakpoint
ALTER TABLE `processed_live_spins` ADD `block_number` integer;--> statement-breakpoint
ALTER TABLE `processed_live_spins` ADD `reward_token_id` integer;
