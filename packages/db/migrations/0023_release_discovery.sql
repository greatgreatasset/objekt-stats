CREATE TABLE `release_aliases` (
	`slug` text NOT NULL,
	`collection_slug` text NOT NULL,
	PRIMARY KEY(`slug`, `collection_slug`),
	FOREIGN KEY (`collection_slug`) REFERENCES `collections`(`slug`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `release_curation` (
	`artist_id` text PRIMARY KEY NOT NULL,
	`version` integer NOT NULL,
	`revision` text NOT NULL,
	`rules` text NOT NULL,
	FOREIGN KEY (`artist_id`) REFERENCES `artists`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `release_reviews` (
	`collection_slug` text PRIMARY KEY NOT NULL,
	`retry_at` integer DEFAULT 0 NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`last_error` text,
	`checked_at` integer,
	`dirty` integer DEFAULT 0 NOT NULL,
	`credit_pending` integer DEFAULT 0 NOT NULL,
	`credit` text,
	FOREIGN KEY (`collection_slug`) REFERENCES `collections`(`slug`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_release_due` ON `release_reviews` (`retry_at`,`collection_slug`);--> statement-breakpoint
CREATE INDEX `idx_release_publish` ON `release_reviews` (`dirty`,`collection_slug`);--> statement-breakpoint
CREATE INDEX `idx_release_credit` ON `release_reviews` (`credit_pending`,`collection_slug`);--> statement-breakpoint
-- Include existing catalog gaps. Imports and live capture enqueue new cards
-- in the same transaction as supply. Normal increments keep retry order.
INSERT INTO release_reviews(collection_slug,dirty,retry_at)
SELECT slug,1,unixepoch() FROM collections WHERE total_mints>0 AND artist_id IN ('triples','artms');
--> statement-breakpoint
CREATE TRIGGER release_discover_insert AFTER INSERT ON collections
WHEN NEW.total_mints>0 AND NEW.artist_id IN ('triples','artms')
BEGIN
  INSERT OR IGNORE INTO release_reviews(collection_slug,dirty) VALUES(NEW.slug,1);
END;
--> statement-breakpoint
CREATE TRIGGER release_discover_update AFTER UPDATE OF total_mints ON collections
WHEN OLD.total_mints=0 AND NEW.total_mints>0 AND NEW.artist_id IN ('triples','artms')
BEGIN
  INSERT OR IGNORE INTO release_reviews(collection_slug,dirty) VALUES(NEW.slug,1);
END;
--> statement-breakpoint
CREATE TRIGGER release_rules_insert AFTER INSERT ON release_curation
BEGIN
  UPDATE release_reviews SET dirty=1 WHERE collection_slug IN
    (SELECT slug FROM collections WHERE artist_id=NEW.artist_id);
END;
--> statement-breakpoint
CREATE TRIGGER release_rules_update AFTER UPDATE ON release_curation
BEGIN
  UPDATE release_reviews SET dirty=1 WHERE collection_slug IN
    (SELECT slug FROM collections WHERE artist_id=NEW.artist_id);
END;
--> statement-breakpoint
CREATE TABLE release_season_bounds (
  artist_id TEXT NOT NULL,
  season TEXT NOT NULL,
  start_at TEXT NOT NULL,
  end_at TEXT NOT NULL,
  PRIMARY KEY(artist_id,season)
);
--> statement-breakpoint
INSERT INTO release_season_bounds
SELECT artist_id,season,min(season_start_at),max(season_end_at)
FROM seasonal_leaderboard_cutoffs GROUP BY artist_id,season;
