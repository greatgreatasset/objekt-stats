CREATE TABLE `live_mint_events` (
	`token_id` integer PRIMARY KEY NOT NULL,
	`tx_hash` text NOT NULL,
	`log_index` integer NOT NULL,
	`block_number` integer NOT NULL,
	`minted_at` text NOT NULL,
	`minter` text NOT NULL,
	`tx_wallet_mints` integer NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`retry_at` integer DEFAULT 0 NOT NULL,
	`last_error` text,
	`collection_slug` text,
	`spin_reward` integer DEFAULT false NOT NULL,
	`wallet_applied` integer DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE INDEX `idx_live_mint_queue` ON `live_mint_events` (`status`,`retry_at`,`block_number`,`log_index`);--> statement-breakpoint
CREATE INDEX `idx_live_mint_wallets` ON `live_mint_events` (`collection_slug`,`minter`,`minted_at`);--> statement-breakpoint
CREATE TABLE `live_spin_queue` (
	`tx_hash` text NOT NULL,
	`log_index` integer NOT NULL,
	`token_id` integer NOT NULL,
	`block_number` integer NOT NULL,
	`spun_at` text NOT NULL,
	`wallet` text NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	PRIMARY KEY(`tx_hash`, `log_index`)
);
--> statement-breakpoint
CREATE TABLE `live_sync_guard` (
	`chain` text PRIMARY KEY NOT NULL,
	`owner` text NOT NULL,
	`expires_at` integer NOT NULL,
	`block_number` integer,
	`block_hash` text,
	`complete` integer DEFAULT false NOT NULL,
	`published_at` text
);
