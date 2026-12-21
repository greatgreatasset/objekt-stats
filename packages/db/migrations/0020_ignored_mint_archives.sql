CREATE TABLE `ignored_mint_archives` (
	`digest` text PRIMARY KEY NOT NULL,
	`event_count` integer NOT NULL,
	`archived_at` text NOT NULL
);
