# Objekt Stats audit

This report preserves the original findings. See [the integrity rollout notes](INTEGRITY.md) for changes and remaining work. The replay runs against the current checkout. See the [Phase 7 results](INTEGRITY.md#phase-7-wallet-gravity-trades-and-estimates) for the current behavior of A2–A8.

**Reviewed commit `fa49487` on December 15, 2026, Chicago time.** The review prioritizes tripleS and the shared pipeline. The central question is whether a fan can find a new drop and trust the numbers without someone maintaining the site by hand.

**Verdict** — Keep the catalog and the per-card views. Treat live buyer rankings and purchase totals as provisional until the ingestion and classification issues below are fixed. The site is successfully discovering releases. Its biggest risk is that a page can look complete even when it contains events from different time periods, inflated counts or missing updates.

| Priority | Decision | Evidence |
| --- | --- | --- |
| Critical | Protect the index before running any historical imports. Make retries safe. | Two concurrent jobs turned 2 mints into 4. A failed 81-mint batch left 1 counted after retry. The optional legacy job can clear the newer catalog. |
| High | Repair buyer counts, split free rewards from demand and reconcile the charts. | One wallet became two buyers. One paired spin counted toward popularity. A public chart fell 5,104 mints short. |
| High | Put a date and a coverage indicator next to each headline. | The public homepage showed a current Base badge beside a November 28 buyer snapshot. |
| Medium | Make the release catalog easier to search, share and read on a phone. | The public catalog sent 612 releases in an eight-column table. Filters live only in component state. |

[Sync and recovery](#sync-and-recovery) · [Statistics](#statistics-and-coverage) · [Community experience](#community-experience) · [Other features](#other-features) · [Fix order](#recommended-fix-order) · [Reproduce](#verification-and-limits)

## What fans could see

I sampled public pages around **04:02–04:03 UTC on December 16**. These are observations at that time. The site is live and the numbers will change.

| Page | Observation | Interpretation |
| --- | --- | --- |
| [Health](https://objektstats.com/api/health) and [overview](https://objektstats.com/) | The endpoint reported one minute of Base lag. The homepage showed 18,823,574 tripleS mints and 481,392 paid wallets. The [catalog](https://objektstats.com/rounds) returned the shared overview data with buyer snapshot block 89,854,355 dated November 28 at 03:22 UTC. | The badge describes only one part of the page. The wallet figure was about 18 days older. |
| [Release catalog](https://objektstats.com/rounds) | 612 distinct tripleS release links, 58 solo drops and 151 ranked releases. | The live deployment has substantial enrichment beyond the older local database. |
| [SeoAh, My Destiny Sonyo](https://objektstats.com/rounds/triples-divine02-solo-seoah-my-destiny-sonyo) | 784 + 751 + 713 = 2,248 mints. The daily chart also totaled 2,248. The round was excluded from cross-member rankings. | A useful working example. The page's 543 wallets cannot be independently verified from those subtotals. |
| [Divine02 Edition 1](https://objektstats.com/rounds/triples-divine02-fco-ed1-digital) | The daily rows summed to the 394,083 headline. The page also showed 374,996 Apollo copies, a difference of 19,087. | The chart reconciled. Label the source, scope and time of the supply figure. The gap alone cannot establish which figure is correct. |
| [Atom02 Edition 1](https://objektstats.com/rounds/triples-atom02-fco-ed1-digital) | The headline was 2,070,600 through December 16. The 572 daily rows stopped November 23 and summed to 2,065,496. | **Confirmed public mismatch of 5,104 mints** within a single response. See S4. |
| [November Pass+](https://objektstats.com/rounds/triples-divine02-dco-321z) | The app correctly excluded the subscription from demand. The page still called recipients purchasing wallets. | Use recipient language for gifts, subscriptions and mixed drops. |
| [Cutoffs](https://objektstats.com/leaderboards) and [Gravity](https://objektstats.com/gravity) | Current cutoffs were labeled Polygon + Abstract. Gravity described block 71,016,857 as Abstract while the query prefers Base. | The Base migration is incomplete in visible labels and some calculations. |

## Sync and recovery

### C1 · Critical — retries can both lose and multiply mints

**Reproduced offline.** The Worker reads existing IDs, calculates deltas in memory, enqueues all token markers first, then collection and daily increments, then cursor writes. It commits these in groups of 80. [D1 commits each batch separately](https://developers.cloudflare.com/d1/worker-api/d1-database/). An ignored duplicate marker does not cancel the later increments.

- With 81 mints, the first batch committed 80 markers. A failure on the first collection write rolled back the second batch. The next run skipped 80 tokens and counted just one. All 81 were marked processed.
- With two concurrent runs reading the same two mints, the database ended with two markers, four collection mints and four round mints. An ordinary sequential retry correctly counted two.
- A separate injected failure on the round write left two collection mints and no round after retry. The cursor and dedupe markers had already committed. A future mint might repair that round, but the last mint of a closed drop may never get that opportunity.

**Repair** — Persist uniquely keyed chain events and durable pending work together before advancing coverage. Let downstream jobs recompute absolute totals from those events. Serialize overlapping writers or enforce ownership with a database condition. A lease alone cannot repair a crash between batches. Preserve a replay source beyond the 14-day marker window. Confirm retries at every write boundary yield the same database as a clean run.

[Read before write](../apps/web/src/lib/server/live-sync.ts#L2253) · [markers and increments](../apps/web/src/lib/server/live-sync.ts#L2552) · [cursor and batch commits](../apps/web/src/lib/server/live-sync.ts#L2636) · [later buyer and round writes](../apps/web/src/lib/server/live-sync.ts#L2666)

### C2 · Critical if run — legacy sync can replace good data with a partial snapshot

The [optional workflow](../.github/workflows/live-sync.yml#L18) permits manual dispatch even when the schedule is off. An R2 restore failure is tolerated. It then fetches recent **Abstract** blocks, builds a full export and sends it to the production database. The [generated SQL](../packages/indexer/src/aggregate.ts#L541) deletes both daily tables, all round stats, links and rounds. It replaces matching collections, retains other collections, and [only publishes Polygon and Abstract cursors](../packages/indexer/src/aggregate.ts#L632). The existing Base cursor can remain current while the data it represents has disappeared. The job also overwrites the checkpoint. No evidence was collected that this workflow is enabled or caused a production incident.

**Repair** — Keep both schedule and manual production writes off until the workflow can prove checkpoint integrity, contiguous coverage through all chain cutovers and completeness of enrichment. Write into staging, compare totals and read models, then publish a version atomically. Retain the prior generation and a tested rollback. Separate snapshot creation from publication. The [README's import sequence](../README.md#L38) also needs an explicit scope and recovery warning.

### C3 · High — the Base backfill cannot safely be reapplied

[The exporter](../packages/indexer/src/base-d1-backfill.ts#L306) advances to the maximum observed block even if earlier ranges are missing or metadata is unresolved. The collection query uses inner joins that exclude unresolved mints. [Core](../packages/indexer/src/base-d1-backfill.ts#L753), [daily](../packages/indexer/src/base-d1-backfill.ts#L780), [buyer](../packages/indexer/src/base-d1-backfill.ts#L833) and [seasonal](../packages/indexer/src/base-d1-backfill.ts#L857) files add deltas again on replay. The first file advances both mint and Gravity cursors before the remaining files. It assumes zero Gravity votes, records just the last 10,000 mint markers, and emits no round rebuild. Old rounds may never be touched again.

The backfill [discards the spin pairing calculation](../packages/indexer/src/base-d1-backfill.ts#L513), hardcodes two [active seasons](../packages/indexer/src/base-d1-backfill.ts#L648) and lacks a Base trade recovery path. The [trade CLI](../packages/indexer/src/cli.ts#L845) maps any non-Polygon argument to Abstract. Tracking [mints and optional spins under one range key](../packages/indexer/src/chains/base.ts#L168) also means a later spin-enabled run can skip blocks previously scanned without spins.

**Repair** — Replace by verified chain and range, record import IDs and exact boundaries, keep a cursor for each independent stream, retain spin senders and rebuild every affected release. Test applying an import twice and importing a range with a hole. Neither should silently change totals or skip work.

**Local file safety** — [The CLI accepts a custom output directory](../packages/indexer/src/cli.ts#L469) and [the exporter recursively removes it](../packages/indexer/src/base-d1-backfill.ts#L748). Restrict cleanup to owned files inside a dedicated generated directory. No backfill or deletion was run during this audit.

### C4 · High — missing metadata can make a mint disappear permanently

[HTTP 404 and incomplete attributes](../apps/web/src/lib/server/live-sync.ts#L266) both become `not_found`. [The Worker](../apps/web/src/lib/server/live-sync.ts#L2476) increments the processed count, skips aggregation and marks the ID complete. Two temporary 404s followed by an immediate retry with available metadata produced **two processed IDs and zero mints**. The [offline store](../packages/indexer/src/store.ts#L681) also excludes known missing IDs from normal resolution. Conversely a persistent error can hold the mint cursor at an old block and defer Gravity indefinitely.

**Repair** — Distinguish pending metadata, invalid data, out-of-scope artists and confirmed exclusions. Save the source event immediately. Retry incomplete records with backoff, expose queue size and oldest age, and replay affected releases when metadata arrives. Validate every RPC response before it advances coverage. The [16-attempt range loop](../apps/web/src/lib/server/live-sync.ts#L2149) needs an explicit success check if it repeatedly receives smaller suggested ranges.

### C5 · High — freshness can be green during a backlog

[Live sync](../apps/web/src/lib/server/live-sync.ts#L2196) starts its latest timestamp at wall-clock time. Missing timestamps become processing time, which the offline replay confirmed. A [no-new-mints tick](../apps/web/src/lib/server/live-sync.ts#L2384) then writes that time even when scanning old blocks. Mint-bearing ticks use the last processed mint time instead of the timestamp of the scanned block. The Worker reads through the RPC head without persisting block hashes or checking replacements. A log that disappears after a short reorganization has no reversal path.

[Health](../apps/web/src/routes/api/health.ts#L48) returns HTTP 200 and `status: "ok"` even on a stall. It can substitute Abstract when Base is absent. It requires both a stale heartbeat and stale data. The local snapshot returned “ok” with `syncStalled=true`. [The scheduled handler](../apps/web/src/server.ts#L11) logs and consumes top-level errors. Multiple subsystems also turn failures into apparent zero work.

**Repair** — Track heartbeat, safe chain head, contiguous scanned block and its timestamp, unresolved records, and last successful publication separately for each stream. Fetch block times when absent. Verify an overlap by hash. Expose degraded status and alert on growing lag, repeated errors or a failed reconciliation. Preserve the last known-good publication with its date.

### C6 · High — bursts can exceed the one-minute workload

The [400-token limit](../apps/web/wrangler.jsonc#L20) applies to all artists before filtering. A local Base sample from December 7–15 contained 588,580 resolved mints, including 305,420 tripleS, 92,648 ARTMS and 190,512 idntt. **40 UTC minutes exceeded 400 mints**, peaking at 1,959. That peak alone needs at least five successful runs at the current cap if handled by this Worker. The actual publication delay depends on timing, backlog and retries.

Each run [fetches metadata in waves of 25](../apps/web/src/lib/server/live-sync.ts#L2423). Recomputing a single release [loads all rounds, Apollo drops and collections in touched seasons](../apps/web/src/lib/server/live-sync.ts#L365), then reads Apollo rows in groups of 80. A stale schedule, trade settlement and Gravity add more work. No independent catch-up worker is visible.

**Repair** — Keep log intake fast and durable. Resolve metadata and recompute changed releases in bounded jobs, with separate budgets for other streams. Measure worst-case time to publish on a recorded drop, including timeouts and concurrent reads. Check actual plan headroom against [Cloudflare's D1 limits](https://developers.cloudflare.com/d1/platform/limits/) before increasing concurrency.

## Statistics and coverage

### S1 · High — “unique buyers” can overcount or undercount

[Collection and daily upserts](../apps/web/src/lib/server/live-sync.ts#L2563) add the size of each batch's wallet set. A returning wallet counts again. The [member](../apps/web/src/lib/server/live-sync.ts#L1026) and [round](../apps/web/src/lib/server/live-sync.ts#L1130) calculations take the maximum of previous counts, the deduplicated ledger and a collection estimate. That estimate can exceed the ledger. The upserts preserve the larger value, so a later accurate result cannot bring it down.

**Reproduced** — One wallet minted for S1 and S2 and later repeated S1. The ledger contained one wallet. S1 and the round both reported two buyers. In the local Base sample there were 295,119 distinct tripleS collection-wallet pairs. Counting separately by UTC minute yields 299,762, a difference of 4,643. Minute boundaries approximate sync batches. This does not quantify the error in production.

The [45-day ledger](../apps/web/src/lib/server/live-sync.ts#L2689) has the opposite problem. Taking the maximum of an old wallet count and a recent wallet count cannot compute their union. Ten historical and two new distinct wallets can still display as ten. [A lower-bound guess](../apps/web/src/lib/server/queries.ts#L547) cannot catch both cases. The [catalog](../apps/web/src/routes/rounds/index.tsx#L317) and [shareable recaps](../apps/web/src/routes/rounds/$slug.tsx#L173) print unqualified figures.

**Repair** — Maintain unique wallet membership by collection, release, member and date from an authoritative ledger. Store long-lived history outside D1 if needed. Publish exact counts only for complete coverage. Rebuild affected periods from raw events to remove inflated maxima. Define these as **wallets**, since one person can use several addresses and migrations change addresses.

### S2 · High — a mint is insufficient evidence of payment or member choice

[New online drops](../apps/web/src/lib/server/live-sync.ts#L143) often default to a paid selectable release. Two synthetic members with no Apollo classification yielded a $3.29 member-select round included in popularity. [Live enrichment](../apps/web/src/lib/server/live-leaderboards-spins.ts#L198) only considers touched collections, fetches a small subset and does not durably queue the remainder. Delayed provenance may leave a short-lived giveaway ranked indefinitely. [First-class cards bypass the provenance override](../packages/stats/src/apollo.ts#L747).

The [mint path](../apps/web/src/lib/server/live-sync.ts#L2483) increments totals and buyer counts before spin pairing. The [seasonal leaderboard](../apps/web/src/lib/server/live-leaderboards-spins.ts#L916) excludes paired rewards from eligible purchases. Round statistics and [overview paid totals](../apps/web/src/lib/server/queries.ts#L443) still include them. The replay produced three popularity-round mints, including a paired reward, versus two eligible seasonal purchases. Even a perfect transfer index cannot determine cash spent on every token.

**Repair** — Preserve total mints as a supply metric. Separately track recipient wallets, confirmed selectable distributions, inferred purchases, known rewards, mixed distributions and unknowns. Apply the same rules to every view. Keep unknowns visible in the catalog but outside demand averages until classified. Recompute affected history after reclassification.

### S3 · High — historical rebuilds and live discovery produce different catalogs

[The batch builder](../packages/indexer/src/aggregate.ts#L324) uses YAML matchers and [drops every round with fewer than two members](../packages/indexer/src/aggregate.ts#L489). [Live discovery](../apps/web/src/lib/server/live-sync.ts#L620) handles solos and reused numbers but ignores untagged single-member collections below ten mints. Nine synthetic mints remained invisible in the catalog. Both paths require a mapped single member for ordinary round construction. Real unit and group cards can be left out even when they should have a release page.

The local D1 snapshot held **18,168,923 tripleS mints**. Its releases contained 17,941,106. Of the 227,817 outside the catalog, 189,359 lacked a single member, including 138,540 Unit mints. Another 38,458 were spread across 24 mapped cards, including 20,152 for SeoYeon Binary01 334Z. The collections table still contained all these records. Some are intentional exclusions from member comparisons. The same local snapshot had zero solo rounds. Production had 58.

[The YAML schema](../packages/db/src/curation/schemas.ts#L32) cannot represent `solo_select`, `subscription` or `dual_distribution`. [Seeding](../packages/db/src/seed-sql.ts#L25) writes artists, members and events only. Live curation looks up the inferred slug, while the offline builder matches season, number and optional member IDs. YAML start and end dates do not constrain that match. [The separate enrichment command](../packages/indexer/src/enrich-apollo.ts#L415) can repair some classifications, but the README and heavy workflow omit it. In local data 78 otherwise qualifying rounds had a cached free, Pass+ or mixed classification. Drop-level metadata can be ambiguous. These 78 cases need review on a current snapshot.

**Repair** — Share one release resolver and one versioned curation model. Model the release, participating members and component cards separately. Allow unranked unit, group, solo and provisional releases in the catalog. Keep aliases when a provisional slug changes. Require a fresh rebuild and an incremental replay to produce identical releases and classifications.

### S4 · High — a historical daily chart can stop updating forever

[Round detail](../apps/web/src/lib/server/queries.ts#L699) chooses historical `round_daily_mints` whenever any rows exist. The [Worker](../apps/web/src/lib/server/live-sync.ts#L2606) and [Base backfill](../packages/indexer/src/base-d1-backfill.ts#L780) write `collection_daily_mints` instead. The newer series is ignored for a previously imported round. This explains the public Atom02 mismatch and why newly discovered rounds can still reconcile.

**Repair** — Rebuild a single canonical release-day table or combine sources using a recorded chain and block boundary. Do not add overlapping UTC days blindly. Enforce a daily sum equal to the headline, card sum and member sum when the metrics have the same scope. Reconcile cross-boundary days from token data.

### S5 · High — the all-time buyer figures have no reproducible refresh path

[Migration 0015](../packages/db/migrations/0015_cynical_ink.sql) creates the artist and member snapshots. [Queries](../apps/web/src/lib/server/queries.ts#L517) read them. I found no writer in tracked code. Both local tables were empty. Public data included a November 28 snapshot. The [overview](../apps/web/src/components/OverviewView.tsx#L485) places the date in secondary explanatory content. Its primary sync badge describes Base.

**Repair** — Put “wallets through Nov 28” directly beside this card and the member column. Check in the builder, document how wallet migrations are treated, schedule it and alert when it falls behind. Use an unavailable state when no snapshot exists.

### S6 · High — ranking rules disagree across surfaces

- The [anomaly gate](../packages/stats/src/metrics.ts#L255) sums per-member wallets. The [member page](../apps/web/src/lib/server/queries.ts#L931) uses distinct round wallets. One fan collecting all members contributes up to 24 toward the first gate. In local data 30 sub-150 rounds passed the aggregate buyer and roster gates and carried 224 flags. Binary02 330Z had 134 wallets, 2,269 member-wallets and 18 flags. The [public catalog](https://objektstats.com/rounds) currently treats that example as a reward. The example shows why a rebuild needs to apply the same qualification logic as the live site.
- [Live recalculation](../apps/web/src/lib/server/live-sync.ts#L961) uses the newest 30 other popularity rounds, even when updating a much older round. Chronological calculation then has few or no earlier baselines. [Only the touched rows are written](../apps/web/src/lib/server/live-sync.ts#L1057). Late mints can erase prior deltas or flags and leave dependent later rounds stale. The [chart](../apps/web/src/components/TrendChart.tsx#L416) independently smooths all appearances, including dissimilar roster sizes.
- The [engine](../packages/stats/src/metrics.ts#L277) starts comparing after two prior observations but describes a five-round baseline. The z-score [changes from wallets to mints](../packages/stats/src/metrics.ts#L160) when buyer counts tie. The [README](../README.md#L14) calls threshold-based changes statistically significant without implementing a significance test. Buyer share uses the sum of member-level wallet counts as its denominator. A wallet that collects three members contributes three times to this denominator.
- [Overview leader selection](../apps/web/src/lib/server/queries.ts#L145) keeps a single winner on ties. The metrics library gives ties the same rank. The local snapshot contained 45 tripleS rounds tied for first by mints.

**Repair** — Pass actual round-level wallets into the stats engine and centralize qualification. Query comparable predecessors relative to the changed round, then recompute affected successors. Keep buyer and mint metrics separate. Show sample size, joint winners and a plain-language denominator. Describe anomalies as unusual changes. Compare equal time windows when a release is still selling.

### S7 · High — migration coverage needs reconciliation

The [wallet model](../packages/stats/src/wallet-cost.ts#L979) treats Abstract zero-address mints below token 9,419,276 as Polygon bridge activity. The [historical store](../packages/indexer/src/store.ts#L369) keeps the earliest observed mint per token. This works when the original exists. If it does not, the [aggregate](../packages/indexer/src/aggregate.ts#L249) still attributes the Abstract timestamp and recipient to the release.

The local index had **371,089 tripleS rows** still attributed to Abstract below this cutoff, spanning April 16, 2025 to November 23, 2026. This is a conflict between the repository's own models. It is not evidence that all those tokens are duplicates. The sample cannot establish whether originals are missing, token ranges have exceptions or the migration rule is incomplete.

**Repair** — Reconcile a stratified sample against original events and migration records. Keep chain, contract, token ID, event identity and migration lineage. Distinguish original issuance from the first observed transfer. Never discard these rows solely by token threshold.

## Community experience

The default newest-first catalog, separate solo breakdowns, member colors, copyable recaps and visible methodology are worth keeping. The main usability problem is answering a simple question quickly, especially on a phone.

| Priority | Finding and evidence | Change |
| --- | --- | --- |
| High | [The schedule clock](../apps/web/src/components/DropSchedulePanel.tsx#L52) ticks every second, but the active, upcoming and past arrays are server snapshots. The overview and round routes have no periodic data refresh. A fan who leaves the tab open across launch can see an expired countdown and unchanged counts. | Refresh on a status boundary, focus and a modest interval while a drop is active. Stop in background tabs. Show “updated at” in local time with UTC available. |
| High | [The schedule parser](../packages/stats/src/drop-schedule.ts#L61) depends on the exact order and syntax of Apollo's serialized HTML. [Failures](../apps/web/src/lib/server/drop-schedule-service.ts#L42) look like an empty feed. Upserts leave removed events behind. With no rows the panel disappears. A [nearby paid release within 18 hours](../apps/web/src/lib/server/drop-schedule-service.ts#L224) can be linked even if unrelated, including when a random pack fails the paid-shop predicate. | Prefer a stable feed. Keep fixture tests for markup changes. Record source freshness and cancellation state. Use explicit event IDs or a reviewed match. Show “awaiting indexed release” for ambiguous matches. |
| High | [Search](../apps/web/src/routes/rounds/index.tsx#L66) promises class and collection lookup but only tests text fields. It never queries the actual card number, class or participating member. A range title like 101–108Z cannot reliably match 105Z. The same applies to 309Z inside 308–310Z. | Build a search index over member names, S numbers, card numbers, class aliases, season and event title. Add real examples such as “S23 309Z”. Store season, filters, sort and query in the URL so links and Back preserve context. |
| Medium | [Rounds](../apps/web/src/routes/rounds/index.tsx#L216) renders an eight-column horizontally scrolling table, exposes code labels such as `solo_select`, and puts counts at the far right. [Navigation](../apps/web/src/components/Layout.tsx#L70) has ten horizontally scrolling destinations including cost and earnings before members. | Lead with current drop, recent releases and member search. On small screens place title, release type, date, wallets and mints together. Move specialized analysis under a secondary menu. Replace internal enums with familiar names. |
| Medium | [The catalog loader](../apps/web/src/routes/rounds/index.tsx#L17) calls the full overview including anomaly, schedule and all-time queries. [The list](../apps/web/src/lib/server/queries.ts#L108) stops at 1,200 rows with no pagination. Older releases will silently fall out of search. [Round detail](../apps/web/src/lib/server/queries.ts#L760) waits for up to 12 Apollo lookups. [Daily rows](../apps/web/src/routes/rounds/$slug.tsx#L795) recalculate the maximum inside every iteration. | Use a slim paged catalog endpoint with full-history search. Return cached counts immediately. Refresh enrichment independently. Summarize daily activity by week or month for long releases and offer the full data on demand. |
| Medium | [The trend chart](../apps/web/src/components/TrendChart.tsx#L1370) offers pointer interactions and a generic image label. Exact points and brush controls lack equivalent keyboard interaction. The [search field](../apps/web/src/routes/rounds/index.tsx#L128) relies on a placeholder. | Add persistent labels, keyboard point navigation, focusable range controls and a compact equivalent data table. Test narrow screens, zoom and keyboard-only use. |
| Medium | [Events](../apps/web/src/lib/server/queries.ts#L1807) shows the four newest releases −10 to +18 days from the event start. [Round detail](../apps/web/src/lib/server/queries.ts#L744) uses −14 to +7 from the release and passes no member. The links need not be reciprocal and a closer match can be omitted. The curated file's [last tripleS event](../data/events/triples.yaml#L211) starts November 25. | Use one documented proximity rule including durations and member scope. Prefer the closest events. Keep editorial context separate from the automated drop schedule and avoid attributing causes to timing alone. |
| Low | A nonexistent release returned HTTP 200 locally. [Missing release data](../apps/web/src/routes/rounds/$slug.tsx#L7) renders an ordinary page. Several catalog pages inherit a [generic two-chain description](../apps/web/src/routes/__root.tsx#L14). | Return a real 404 for unknown slugs and redirect renamed drops. Give catalog and member pages meaningful share previews. Include data time and uncertainty in copied recaps. |

**Measured local rendering.** With a copy of the older D1 snapshot, the built Worker returned the following HTML. These sizes include serialized route data. They exclude JavaScript, CSS and image requests. I computed gzip sizes locally.

| Route | HTML bytes | Gzip bytes | Observation |
| --- | ---: | ---: | --- |
| / | 512,340 | 52,883 | Includes full release data |
| /rounds | 1,065,612 | 67,929 | 553 release rows before hydration |
| /members | 1,241,539 | 171,534 | Entire matrix supplied upfront |
| /members/triples-seoyeon | 827,874 | 71,532 | 416 table rows including headers |
| /trades | 907,433 | 101,722 | Multiple analyses on one page |

## Other features

### A1 · High — spin outcomes and cutoff estimates can diverge

The [spin resolver](../apps/web/src/lib/server/live-leaderboards-spins.ts#L394) caps uncached metadata at 15–40 per run and [skips unresolved inputs](../apps/web/src/lib/server/live-leaderboards-spins.ts#L444). The shared cursor advances anyway. The replay recorded only 40 of 41 uncached spin events even after another tick. In the local Base sample, 671 UTC minutes contained more than 40 spins across all artists. Cache hits and actual batch boundaries are unknown. The number of missing production spins is unknown.

[Open spins expire as blanks](../apps/web/src/lib/server/live-leaderboards-spins.ts#L731) against a wall-clock reference, potentially before a backlogged reward is processed. The [historical leaderboard](../packages/indexer/src/leaderboard-cutoffs.ts#L455) reconstructs spin timing for top-80 candidates, the Base export omits pairing, and [live updates](../apps/web/src/lib/server/live-leaderboards-spins.ts#L989) skip an existing season without wallet seed rows. These paths can yield different cutoffs. The [live outcome upsert](../apps/web/src/lib/server/live-leaderboards-spins.ts#L773) also initializes unique spinners to zero and never updates that field on conflict.

**Repair** — Queue every spin before advancing the cursor. Resolve against event time after the reward window is fully indexed. Distinguish blank, unresolved and inferred. Use the same eligibility rules for historical and live leaderboards and publish seed coverage.

### A2 · Medium — the trade queue can stall and distort counts

[Settlement](../apps/web/src/lib/server/live-sync.ts#L1266) takes 2,000 unordered rows, which can split a wallet pair. It [requires every new ID in a pair to fit](../apps/web/src/lib/server/live-sync.ts#L1421) in a maximum budget of 25. Its cache is local to the call. A synthetic 13-for-13 swap left 26 rows open across two ticks. A metadata fetch failure can still lead to legs being [marked traded](../apps/web/src/lib/server/live-sync.ts#L1790). The five-minute inactivity rule can close a swap before the [30-minute gap](../packages/stats/src/trades.ts#L43) used historically. [Collection uniques](../apps/web/src/lib/server/live-sync.ts#L1815) add per-run sizes, while member and daily unique trader fields are not maintained on conflict.

**Repair** — Page by complete pairs, resolve IDs incrementally into persistent storage, and only settle through a complete event-time window. Store unique trader membership or label snapshots. Expose oldest unprocessed trade. Make the [top-400 collection limit](../apps/web/src/lib/server/trade-queries.ts#L336) explicit in search and rankings.

### A3 · High — some wallet histories can be attributed incorrectly

[Base-to-Abstract linking](../apps/web/src/lib/server/base-wallet.ts#L18) verifies the full migrated set, a good control. The [Polygon linker](../apps/web/src/lib/server/wallet-service.ts#L349) promises unanimity but picks the most frequent non-null owner, even in a tie. It linked a wallet in the replay when **all three sampled owners disagreed**. The [lookup route](../apps/web/src/routes/api/wallet/lookup.ts#L60) can then include that address's history. A [direct address with Abstract activity](../apps/web/src/lib/server/base-wallet.ts#L43) can also return before checking Base, depending on cache state.

[Metadata progress](../apps/web/src/routes/wallet.tsx#L417) advances by the entire requested batch even after HTTP errors. Failed IDs have no durable retry in that queue. Abstract logs [without timestamps](../apps/web/src/lib/server/wallet-service.ts#L309) get today's date, affecting month and price calculations.

**Repair** — Fail closed on conflicting or incomplete ownership evidence. Keep chains separately selectable and show the coverage period, missing records and estimated spend per chain. Retry failed IDs. Apply the same evidence standard for all migrations. Do not assign historical transfers to the present.

### A4 · High — public lookups and shared source data need separation

[Gravity lookup](../apps/web/src/routes/api/wallet/gravity.ts#L60) accepts the supplied nickname and Abstract address and stores the association. [Wallet Apollo enrichment](../apps/web/src/routes/api/wallet/apollo-enrich.ts#L26) accepts caller-provided drop keys and classification context that the [shared cache service](../apps/web/src/lib/server/apollo-service.ts#L255) uses. The upstream payload alone does not establish the caller's mapping. This is a data-integrity concern based on code review. No live writes were tested.

**Repair** — Keep lookups read-only with respect to authoritative identity and release metadata. Derive mappings server-side from verified records. Validate request shapes and bound per-client workload. Document lookup retention in [R2](../apps/web/src/lib/server/base-wallet.ts#L36), nickname association, public RPC fallback and what gets logged. The repository alone cannot establish infrastructure-level limits or retention.

### A5 · High — Gravity can skip votes or publish incomplete results

[The live reader](../apps/web/src/lib/server/live-gravity-sync.ts#L652) starts only 15,000 blocks behind head on a fresh database. [Reveal processing](../apps/web/src/lib/server/live-gravity-sync.ts#L736) takes 15 transactions, skips unavailable bodies and advances through the entire range. In a 16-event replay with unavailable transaction bodies the Worker made 15 lookups, then advanced beyond every event. [Missing poll metadata](../apps/web/src/lib/server/live-gravity-sync.ts#L325) or recomputation failure can also leave no retry. Finalized buffers are pruned after 48 hours. [The offline CLI](../packages/indexer/src/cli.ts#L572) has no Base vote backfill. The summary export and [wallet files](../packages/indexer/src/gravity-indexer.ts#L1980) are separate. The README imports only the summary.

The local snapshot had two finalized tripleS polls with different indexed and stored official totals. Poll 1 had 2,371 versus 10,758 COMO. Poll 59 had 6,793 versus 57,340. Both sources need independent verification. The Worker refreshes distinct voter counts but does not rebuild the all-time voter and member tables that the [overview](../apps/web/src/lib/server/gravity-queries.ts#L178) reads.

**Repair** — Keep a retryable reveal queue and per-poll completeness state. Reconcile expected totals before marking results final or pruning raw data. Backfill Base independently, then rebuild all derived tables. Show coverage for partial polls.

### A6 · Medium — the one-vote comparison counts supporters of multiple candidates

[The engine](../packages/stats/src/gravity.ts#L1428) counts each wallet once **per candidate** and [compares candidate supporter counts](../packages/stats/src/gravity.ts#L1583) with COMO totals. One wallet may support several candidates. In the local snapshot 146 tripleS polls had more summed candidate supporters than distinct poll voters, including all 53 tagged flips. This is a useful breadth metric. It does not establish how a single-choice vote would have ended or who caused an outcome.

**Repair** — Label this “unique supporters per candidate” and “different leaders by COMO and supporters”. Provide explicit tie handling. If a single-choice simulation is retained, declare the allocation assumption. Fix Base grouping in [aggregate totals](../apps/web/src/lib/server/gravity-queries.ts#L386), [wallet summaries](../apps/web/src/routes/api/wallet/gravity.ts#L253), [badges](../apps/web/src/components/WalletGravityPanel.tsx#L273) and [explorer links](../apps/web/src/routes/gravity/$gravityId.tsx#L94). Base is variously counted as Abstract or displayed as Polygon.

### A7 · Medium — earnings can price mixed gifts as purchases

[The earnings classifier](../packages/stats/src/earnings.ts#L319) puts an online Double marked `dual_distribution` into paid DCO. The replay confirmed this for 341Z. [The loader](../apps/web/src/lib/server/queries.ts#L1647) sends the whole mint count to one bucket and skips unassigned member cards after adding their spins. [The model](../packages/stats/src/earnings.ts#L717) distributes inferred same-season spin rewards evenly. The resulting member estimates are sensitive to both missing spin inputs and distribution assumptions. List price multiplied by all mints is also not observed revenue.

**Repair** — Exclude mixed and unknown mints from the central paid estimate or report ranges with explicit assumptions. Show the excluded volume. Distinguish list-price equivalents, modeled fan spending and speculative payouts in exports as well as on screen.

### A8 · Medium — the displayed market median is a median of medians

[Round supply](../apps/web/src/lib/server/apollo-service.ts#L469) and [member summaries](../apps/web/src/lib/server/queries.ts#L824) sort one median per collection, choose the upper middle value for even samples, and show the sum of listing counts. Two cards with medians of $1 and $9 display $9. A card with one listing has the same influence as one with 100. The listing-level median cannot be recovered from these inputs.

**Repair** — Label the statistic “median of card medians”, average the two central values for even samples, show coverage and age, or obtain individual listing data. Keep enrichment age separate from chain freshness.

## Recommended fix order

1. **Protect today's data.** Keep the legacy publisher off, guard generated-directory cleanup, take versioned backups and run the read-only reconciliation on a copy. Put the buyer snapshot date in the main UI. Flag charts with missing days and stop calling unresolved distributions paid. Hide uncertain values from share text.
2. **Make a drop replayable.** Start with one Base range and a small shadow database. Persist a raw event log and processing status. Split log capture from metadata resolution and publication. Every cursor must mean contiguous coverage. Require clean, interrupted and concurrent runs to converge before switching.
3. **Rebuild the trusted numbers.** Share release identity and classification code between live and offline paths. Recompute wallet sets, daily counts and baselines from events. Compare both pipelines on a group release, a three-card solo, a reused number, a unit card, a subscription and a Spin reward. Publish only reconciled results. Historical totals cannot be repaired by changing future increments alone.
4. **Make the common fan journey fast.** Show the current offer, update time and counts first. Put a single member or card search beside recent releases. Use linkable filters, phone-friendly rows and a short explanation of what qualifies. Keep advanced breakdowns one click away.
5. **Restore secondary features independently.** Prioritize wallet attribution, then trade and spin completeness, then Gravity reconciliation and earnings assumptions. Each page should declare which chains and dates it covers.

### Release checks to automate

| Scenario | Required outcome |
| --- | --- |
| Replay the same blocks, overlap two jobs, fail before and after every commit | Same event IDs and counts as one clean run. No orphaned processed IDs. |
| Temporary 404, malformed metadata, late Apollo match, disabled upstream | Mint stays recoverable. Classification and downstream numbers update without a later sale. |
| One wallet, repeated cards, multiple members, more than 45 days | One distinct wallet per applicable scope. Member total never exceeds round wallets. |
| Historical release receives another mint | Headline, linked cards, members and daily activity reconcile after publication. |
| Late classification or earlier-round correction | Eligibility and each affected rolling statistic match a fresh rebuild. |
| R2 restore fails, range is missing or backfill is repeated | No incomplete publication, no duplicate totals and a restorable prior snapshot. |
| A tab stays open through launch or expiry | Schedule moves to the correct section and counts refresh or show a stale-data notice. |
| Conflicting identity or incomplete poll | No automatic wallet merge or definitive vote result. |

## Verification and limits

- **Repository checks passed.** Node 24.17.0, npm 11.13.0. Curation validated 2 artists, 29 members, 48 events and 80 rounds. All 82 existing tests passed (7 web, 9 indexer, 66 stats). Workspace typechecks and the production build passed. [CI](../.github/workflows/ci.yml) covers those checks. The web tests focus on wallet history and round recomputation with a hand-written schema. They do not run a full scheduled sync with interruptions.
- **Environment drift.** The [root package](../package.json) permits Node 22.0.0, while the installed Wrangler and TanStack React Start packages require at least 22.12.0. Use the CI version, Node 24, for reproducibility. The README's sample block ranges are partial. There is no end-to-end, verified bootstrap for the current public dataset.
- **Local runtime.** I exercised the built Worker in Miniflare using a temporary copy of the existing local D1 database, with outbound requests stubbed unavailable. I checked the main routes, health, member and round detail and a missing release. These are server-rendering checks. I did not measure real phone performance or perform a full interactive accessibility test.
- **Source boundaries.** The local web snapshot's Abstract Objekt cursor ended November 23, with no Base cursor. The separate local Base backfill covered blocks 67,373,256–70,837,612 and contained 588,580 mints, all mapped to metadata. The older local D1 totals reconciled across the stored headline, membership and daily tables. It lacked the newer live data and some enrichments. Local anomalies and simulated failures do not prove an incident in production.
- **Public checks.** Ordinary read-only page requests only. No private production D1, R2, Worker logs, billing, GitHub settings or deployment history were inspected. No live wallet searches, load tests, production writes, backfills or deployments were performed. Public counts were spot-checked against other figures on the same site.

### Reproduce offline

From the repository root with Node 24 and workspace dependencies installed, run the [offline replay](replay.mjs).

```sh
node --import tsx audit/replay.mjs
```

It applies all available migrations to fresh in-memory SQLite databases, supplies synthetic transfers and metadata, intercepts network calls and invokes the repository's actual Worker functions. Each simulated D1 batch is atomic. The program prints observations, including a successful sequential retry as a control. Read the printed totals to assess correctness. The exit code indicates whether the probe ran. It does not model provider quotas, real concurrency timing or chain finality.

[Reconciliation SQL](reconcile.sql) contains independent read-only queries for a local D1 snapshot after migration 0016. An empty result can also mean a required table is unpopulated. Check coverage first. The file does not print individual wallets.

For the separate raw SQLite files, these checks reproduce the sample counts. The earlier token boundary is the one used by this project's wallet code.

```sql
-- On the local Base backfill
SELECT COUNT(*) AS minutes_over_cap, MAX(n) AS peak
FROM (SELECT COUNT(*) AS n FROM raw_mints
      GROUP BY substr(minted_at, 1, 16) HAVING COUNT(*) > 400);

SELECT COUNT(*) AS minutes_over_budget, MAX(n) AS peak
FROM (SELECT COUNT(*) AS n FROM raw_spins
      GROUP BY substr(spun_at, 1, 16) HAVING COUNT(*) > 40);

SELECT COUNT(*) AS distinct_pairs, SUM(ticks) AS minute_pairs
FROM (
  SELECT col_id, minter, COUNT(DISTINCT substr(minted_at, 1, 16)) AS ticks
  FROM raw_mints JOIN token_collections USING(token_id)
  JOIN collection_catalog USING(col_id)
  WHERE artist_id = 'triples' GROUP BY col_id, minter
);

-- On the separate historical index
SELECT COUNT(*) AS migration_review
FROM raw_mints JOIN token_collections USING(token_id)
JOIN collection_catalog USING(col_id)
WHERE chain = 'abstract' AND token_id < 9419276 AND artist_id = 'triples';
```
