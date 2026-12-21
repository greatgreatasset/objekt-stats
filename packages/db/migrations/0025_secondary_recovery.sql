CREATE TABLE `gravity_coverage` (
	`poll_id` integer PRIMARY KEY NOT NULL,
	`finalized_block` integer,
	`state` text DEFAULT 'pending' NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`dirty` integer DEFAULT 1 NOT NULL
);
--> statement-breakpoint
CREATE TABLE `gravity_reveals` (
	`tx_hash` text PRIMARY KEY NOT NULL,
	`poll_id` integer NOT NULL,
	`token_id` integer NOT NULL,
	`block_number` integer NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`decoded` text,
	`resolved` integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE INDEX `gravity_reveal_retry` ON `gravity_reveals` (`resolved`,`attempts`,`block_number`);--> statement-breakpoint
CREATE INDEX `gravity_reveal_poll` ON `gravity_reveals` (`poll_id`);--> statement-breakpoint
CREATE TABLE `trade_participants` (
	`scope` text NOT NULL,
	`bucket` text NOT NULL,
	`wallet` text NOT NULL,
	PRIMARY KEY(`scope`, `bucket`, `wallet`)
);
--> statement-breakpoint
CREATE TABLE `trade_token_evidence` (
	`token_id` integer PRIMARY KEY NOT NULL,
	`metadata` text,
	`attempts` integer DEFAULT 0 NOT NULL
);
