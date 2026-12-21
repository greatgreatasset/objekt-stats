ALTER TABLE `archive_batches` ADD `verified_at` text;--> statement-breakpoint
ALTER TABLE `archive_batches` ADD `failure_at` text;--> statement-breakpoint
CREATE INDEX `idx_archive_check` ON `archive_batches` (`verified_at`);