CREATE TABLE `schedule_checks` (
	`artist_id` text PRIMARY KEY NOT NULL,
	`attempted_at` text NOT NULL,
	`succeeded_at` text,
	`failure` text,
	FOREIGN KEY (`artist_id`) REFERENCES `artists`(`id`) ON UPDATE no action ON DELETE cascade
);
