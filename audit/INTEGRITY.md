# Data integrity rollout

The [original audit](README.md) describes commit `fa49487`. This change protects future Base ingestion. Previously lost events, inflated totals, historical release assignments and all-time wallet snapshots still need a separate comparison against a complete archive.

## What changed

* The old GitHub publisher was removed. Previously generated SQL is unsafe to run on a live database. New legacy and Base export files are for disposable comparisons only. They reject Base state, incomplete earlier files, repeated parts and mixed runs. Use an importer that stops on SQL errors. Abandon the shadow copy after any failed file.
* Base backfill generation requires a fresh or empty output directory. It no longer removes directories or advances either live cursor. The offline index tracks mint and spin coverage separately and retains Base spin senders. Older checkpoints need a spin-enabled scan of the export interval. Missing metadata becomes eligible for another local lookup after an hour.
* A single Worker holds the Base lease. It releases the lease on exit. A killed run can leave a lease for up to 20 minutes. Primary writes verify ownership inside the D1 transaction.
* Capture commits the mint inputs, queued spins, eligible trade inputs and scan position together. A partial block is read again. Block times come from logs or headers. A changed checkpoint hash stops ingestion for investigation. The Worker cannot automatically reverse a reorganization.
* The next stage resolves the durable pending queue. A failed lookup is eligible again the next tick, then uses exponential backoff capped at 256 minutes. Missing, incomplete and transient responses remain pending. Non-target artists are recorded separately. Mint markers, card totals, daily totals, wallet counts and publication work commit together. The round view is replaced incrementally in a separate atomic batch. Interrupted publication resumes on the next successful scan. Readers can observe stages in progress.
* The cap is still 400 by default. A complete scan does not imply a complete publication. Health reports both. Missing Base state, a stale heartbeat, a stale block or a pending item aged at least 15 minutes yields HTTP 503. A recent partial block or queue yields `catching_up`. This endpoint describes Base intake and publication, not the correctness of every historical statistic or the Gravity and trade pipelines.
* Standard online First Class Objekts (101Z through 120Z) are member-select editions even before Apollo lists them. Curated exceptions take priority. Other unknown digital distributions stay unpriced and ineligible. The Worker now revisits due cards through the [Phase 5 review queue](#phase-5-automatic-release-discovery).
* The Spin matcher pairs one input with at most one eligible single-token mint to the same wallet for the same artist within 90 seconds. Pairs are probable. A simultaneous shop sale can look like a reward, and late gifts can be missed. No mint proves the price paid. The original receipt ledger, daily counts, collection totals and release supply include paired rewards. FCO member statistics and rankings exclude them before counting distinct buyers and top-wallet shares. Historical wallet totals remain estimates when the ledger is incomplete.
* The earnings estimate always excludes paired FCOs from their recipients. The optional probability model distributes only the estimate for remaining Spin inputs. Input season survives archival so a reward in another season does not cause a second deduction. Earlier pairs without an input season use the output season.
* Wallet lookups no longer submit a nickname or supply Apollo associations. The server derives the latter from COSMO token metadata. Public wallet enrichment cannot write either Apollo table. Only scheduled enrichment publishes release metadata. Existing records need separate review before being treated as verified.
* The site labels the all-time buyer snapshot, reconciles historical and incremental daily rows by UTC date, flags conflicting or incomplete activity and suppresses unverified buyer claims in release recaps and social previews. Wallet coverage for older collections is partial. The stored historical estimate is preserved where a complete ledger is unavailable. Unit cards without a single member count once in supply and are excluded from single-member release totals.

## Wallet data

For the current cache keys and controls see [Phase 7](#phase-7-wallet-gravity-trades-and-estimates). The wallet UI posts positive numeric token IDs, up to 15 per Apollo request and 60 per COSMO metadata request, with a 2 KiB JSON limit. Older pages that submit caller-defined Apollo targets must reload. New COSMO misses are not persisted and old negative entries expire after one hour. Positive token metadata, Polygon history in D1 and Base/Abstract history under the old `wallet-history/v1/` or current `wallet-history/v2/` key in R2 have no automatic expiry here. RPC providers receive chain queries, and the browser may query public RPCs for balances. Infrastructure log retention and shared rate enforcement are separate deployment settings.

## Retention and recovery

Archival is off by default. It requires migration 0020 and a private `SNAPSHOTS` bucket. To test on an isolated deployment, set the optional Worker variable `ARCHIVE_IGNORED_DAYS` to a positive whole number of days, for example `30`. Remove the variable to stop new archives. Never use a shared test bucket or publish these files. Like the live ledger they include wallet addresses.

On a caught-up tick the Worker inspects up to 256 ignored events below a complete checkpoint. Both mint time and processing time must be older than the retention window. It uploads a SHA-256-addressed JSON file to `mint-archive/v1/base/ignored/`, reads it back and verifies the content. The D1 transaction checks the lease, every original field and each processing marker before storing a receipt and removing only those ignored events. A failed transaction can leave an unreferenced object. Recovery trusts only the database receipts. Preserve the private objects for the entire lifetime of any backup that references them.

Watch for `ignored_mint_archive_failed` in scheduled logs. Ignored-event archival leaves the original processed token IDs in D1. Its receipt check now drives indexed token lookups from the JSON page to avoid scanning the whole ignored queue once per page.

For a local recovery drill, start with a consistent SQLite snapshot and a directory holding the corresponding R2 JSON files named by digest. Use a new destination path.

```sh
node --import tsx audit/restore-ignored.mjs snapshot.sqlite ignored-objects restored.sqlite
```

The command opens the original read-only, copies it, verifies each digest, checks the original processing markers and compares every restored row before committing. It rolls back all inserts on any error. Discard a failed output copy. A successful restored copy is for offline analysis. It still contains receipts and must stay separate from live ingestion. This procedure requires the D1 snapshot and cannot reconstruct tracked history from ignored events alone.

### Phase 3 — tracked Base history

**No deployment or production changes.** Migrations [0021](../packages/db/migrations/0021_tracked_archives.sql) and [0022](../packages/db/migrations/0022_archive_checks.sql) are additive. Keep both archival variables unset in production pending a rehearsal with a current backup. The former seven-day deletion of settled Spins has been removed. With retention disabled, full rows continue accumulating. Preserve the private objects independently of the primary bucket and exclude both archive prefixes from expiry rules.

On an isolated Worker with its own D1 and private R2, `ARCHIVE_TRACKED_DAYS=30` enables one page per caught-up tick. Remove the variable to stop writes and background checks. Both ledger representations remain readable. The limits per page are 192 published tripleS/ARTMS mints, 192 inactive buyer rows, 48 paired and 48 blank Spin inputs. Mint and Spin event times and processing times must be old enough, with blocks strictly below a complete checkpoint. Older Spin rows without block evidence remain live. Buyer records use last mint time and can include legacy components. New Spin rows record the input block and matched output token ID. Historical gaps remain unknown.

Each page under `mint-archive/v1/base/tracked/` includes the previous digest. The Worker writes conditionally with a SHA-256 checksum, reads the contents back, then rechecks the lease, checkpoint, previous digest and all source fields inside [one D1 batch](https://developers.cloudflare.com/d1/worker-api/d1-database/). A lost acknowledgement is safe to retry. Only committed receipts count. A failed write can leave an unreferenced private object. A background check rereads one previously committed page per eligible tick, oldest verification first, after at least a day. A verification failure blocks further tracked archival until the same object passes. Recover that digest from an independent copy. Never delete a receipt to bypass the failure.

D1 keeps exact token IDs as replay markers, card and wallet IDs, UTC days, reward flags, input seasons, and full binary Spin transaction hashes plus log indexes. Keep `WITHOUT ROWID` on the buyer and Spin tables when regenerating migrations. Buyer rows form additive segments. The live query combines segments for each release, member and wallet before subtracting paired rewards and computing distinct counts and top shares. Card and day wallet queries count the union of addresses. Supply, published member rows and seasonal totals are unchanged by the archival transaction. The Worker still needs a complete historical baseline to claim lifetime coverage.

### Recovery drill

1. Save a consistent database snapshot and the archive head digest returned by [live-reconcile.sql](live-reconcile.sql) on **that snapshot**. Keep the head separately with the backup manifest. Copy the matching private objects into separate local directories by prefix, keeping the digest filenames. Reserve space for an expanded SQLite database and its journal.
2. Run the following with Node 24, substituting the recorded digest and fresh destination names. Omit the second step if ignored objects are outside the drill.

```sh
node --import tsx audit/restore-tracked.mjs snapshot.sqlite tracked-objects expanded.sqlite RECORDED_HEAD_SHA256
node --import tsx audit/restore-ignored.mjs expanded.sqlite ignored-objects analysis.sqlite
```

3. Tracked recovery verifies the receipt sequence, checksum chain, byte and row counts, every compact key and retained field, restored records, merged wallet quantities, latest times and SQLite quick check. Only the new copy is expanded. Its compact facts and tracked receipts are cleared in the same transaction to prevent double counting. On any failure, discard the incomplete output and repeat from the original snapshot. Neither command publishes data. Verify reports and aggregates in isolation. For rollback retain the matching original snapshot, Worker revision and objects.

### Storage and cost

`node --import tsx audit/storage.mjs` used the read-only December 7–15 Base file, 588,580 mints (398,068 tracked), 211,971 Spin inputs and 361,865 grouped buyer rows. The local file lacks mint log indexes, transaction multiplicity in each record, Spin sender evidence and outcome links. The size drill uses placeholder values, including blank Spin outcomes, in memory only. Every row of all four modeled source tables matched its pre-archive fingerprint after recovery from 5,162 objects (262,273,800 bytes). Only the measured tables and indexes are counted. SQLite free pages can be reused and the allocated file may stay large.

| SQLite pages in use, including indexes | Before | After |
| --- | ---: | ---: |
| Full live ledgers and archive tables combined | 503,930,880 B | 74,813,440 B |
| Archived tracked mint facts | 12,288 B | 24,645,632 B |
| Archived Spin keys | 4,096 B | 9,994,240 B |
| Archived buyer segments | 4,096 B | 5,660,672 B |
| Original processing markers | 44,728,320 B | 17,489,920 B |

This sample saved **85%** of the measured space after draining both archives. Annualizing just these eight days gives about 3.4 GB/year in compact D1 data and 11.9 GB/year of JSON. A 30-day live window at this rate could also occupy about 1.9 GB before unrelated tables, fragmentation and peak load. These are scenarios, not production measurements. The older 382.8 MB local D1 backup already devoted about 328.2 MB to Gravity wallet totals and their indexes.

Keep D1 for serving and R2 for replay at this scale. A single [10 GB paid database](https://developers.cloudflare.com/d1/platform/limits/) still has finite runway. Avoid importing decades of raw history or the entire legacy index into D1. Plan a separate historical store or partition by release with a verified wallet-union strategy before reaching the warning threshold. Benchmark request duration and [D1 rows read and written](https://developers.cloudflare.com/d1/platform/pricing/) on the intended plan, including index writes. Even two pages per minute mean at most 86,400 successful archive PUTs in a 30-day month with a single scheduler, before retries. Compare the account's other workloads and retained copies against [R2 Standard pricing](https://developers.cloudflare.com/r2/pricing/).

The scheduler records one D1 size sample per UTC date. `/api/health` reports current bytes, remaining budget, oldest retained work, archive counts, last failures and a growth estimate after seven days (up to 30 days of observations). Set `D1_BUDGET_BYTES` to the actual operator budget, default 10,000,000,000 bytes. Use 500,000,000 or less on Free. Warnings start at 70% or 90 estimated days remaining. Critical starts at 85% or 30 days. Critical pressure, a failed historical object check or an unavailable storage query makes health return 503. Alert on `storage_capacity`, `storage_measurement_failed` and `tracked_archive_failed`. Track the oldest eligible dates against retention settings. Low recent file growth can reflect free-page reuse. A healthy endpoint cannot certify historical coverage.

## Tests

December 17 local checkpoint on Node 24.17.0 — 222 workspace tests passed (102 web, 32 indexer, 88 stats), plus the separate two-generation chain comparison test. Curation validation, workspace type checks, production build and Git whitespace checks passed. The earlier offline replay and raw Base sample checks completed. The replay still reproduces the trade, Gravity and Polygon owner conflicts below. The additive export guard also rejected the overlapping local inputs before opening a writer. See the [continuation prompt](CONTINUE.md).

Use Node 24 with the workspace dependencies installed. The test suite includes SQLite failure injection and an isolated Worker with local D1. All RPC, COSMO and Apollo traffic in the replay is simulated.

```sh
npm run validate:data
npm run typecheck
npm test
npm run build
node --import tsx audit/replay.mjs
node --import tsx audit/stress-fco.mjs
node --import tsx audit/stress-fco.mjs --archive
node --import tsx audit/storage.mjs
node --import tsx audit/test-migration.mjs data/raw/backups/2026-12-16T04-15-34.489Z/local-d1.sqlite
```

With the optional local Base archive, run `node --import tsx audit/sample-base.mjs` from the repository root. An alternative SQLite path can be passed as the first argument. This probe reads the source in read-only mode. It reconstructs Transfer inputs from stored mint rows, uses cached metadata, and compares the busiest UTC minute to a clean in-memory database. It checks distinct wallets, supply, daily totals, round sums and duplicate links. It cannot establish whether the archive itself missed chain events.

| Local verification | Result |
| --- | --- |
| Two concurrent runs over two mints | 2 mints |
| Interrupted 81-mint write | 81 mints after retry |
| Failure after applying supply, before publishing rounds | Recovered without further sales |
| Two temporary 404s | Both recovered |
| One wallet across two members and a repeat mint | 1 round wallet |
| 41 uncached spin inputs | 41 recorded after two ticks |
| FCO edition with 160 buyers and one new wallet receiving a Spin reward | 161 recipients, 161 mints, 160 eligible mints, 160 buyers. Identical rankings with missing, shop and Pass+ metadata |
| Same edition with 149 buyers and a new Spin recipient | Stays below the tripleS 150-buyer threshold |
| Synthetic 394,001-mint FCO edition | 98,501 rewards, 295,500 eligible mints, 18,751 buyers among 25,001 wallets. Independent SQL matched both rankings and top-wallet shares |
| Local D1 and R2 archive, SQLite restore and fault injection | 259 ignored events restored exactly across two batches. Corrupting the second batch rolled back both |
| 34 rewards across three input budgets | 34 raw mints, no buyers |
| Public wallet enrichment and Gravity requests | Existing identities unchanged and no Apollo rows written |
| Local Worker and D1, 1,959 distinct synthetic wallets in one block | 5 ticks, 1,959 mints and wallets, 0 extra on replay |
| Local archive, December 8 at 12:39 UTC, blocks 67,715,827 through 67,716,118 | 1,959 inputs, 64 other artists, 1,881 in member releases, 14 Unit mints, 0 pending. All 1,357 tracked cards matched |
| Migration 0017 through 0022 on a temporary copy of the older local D1 backup | 824 releases and 21,005,719 release mints preserved. 13,794 cards and 21,496,964 collection mints preserved. SQLite quick check passed. The live ledgers in this backup were empty |
| Tracked archival and recovery | Archived all 394,001 synthetic FCO mints including 98,501 paired rewards. Rebuilt identical round and member rows. Failure tests include expired ownership, changed inputs and markers, partial or corrupt objects, lost acknowledgements, interrupted restoration and cursor rewinds |

## Before enabling the new Worker

1. Pause the old scheduler and let in-flight runs finish. Preserve a versioned copy of the current database, the worker revision and the chain checkpoints. Verify the restore in isolation. The local Wrangler snapshot predates Base and cannot serve as a production restore.
2. Run [the historical checks](reconcile.sql) on the restored copy. The historical daily gap query reproduces the old chart's source preference. Inspect both daily sources together before concluding mints are missing. Reconcile the last indexed Base block and its processed IDs, including any partially scanned block. The first run deliberately overlaps the existing cursor.
3. Apply migrations 0017 through 0024 to the shadow in order. Recompute previously misclassified FCO rounds and verify them before cutover. Verify the deployment has enough D1 capacity for the event and wallet ledgers. These retain wallet addresses and grow over time. Verify restore coverage and monitor capacity before sustained production use. Confirm budget and request timing on representative drops.
4. Run overlapping ticks and inspect [the new checks](live-reconcile.sql) after queues drain. Verify a multi-member drop, a solo, a reused number, a Unit, a subscription and a reward against original events. Investigate disagreements before applying historical corrections.
5. For a production cutover, migrate before switching code and run only the new scheduler. Check `/api/health`, the oldest pending event, the scan hash and the last publication. If a checkpoint changes, stop and compare canonical blocks. Do not delete markers or advance the cursor to bypass the stop.
6. On rollback, stop ingestion and preserve the failed state for analysis. Restore a verified matching code and database checkpoint together. The old Worker cannot drain events captured by the new one.

## Phase 4 — historical evidence checkpoint

`npm run indexer -- history-shadow --out data/raw/history-review.sqlite` creates a **new**, private SQLite comparison database. Use `--db` for the legacy source and `--base-db` for Base if needed. Paths are relative to the repository root. Both inputs are attached read-only. The command uses a single transaction and checks the observation count and SQLite structure. A failed run can leave an empty file. Always choose a fresh path. The earlier generation remains untouched for rollback. This is an evidence comparison, with no publishing step.

The December 17 run produced `data/raw/shadow-lineage-2026-12-17.sqlite` (200,892,416 bytes, ignored by Git). Run [history-reconcile.sql](history-reconcile.sql) on it. The final three checks returned zero rows. `base_lineage` keeps both observations where available, including the different original recipients. `legacy_review` identifies below-boundary Abstract candidates and missing metadata. `shadow_report` records the ranges, holes within the comparison interval and source totals. Its status remains `incomplete`. A reported range is a scan claim. It cannot establish a canonical end block, recover collapsed earlier events or prove which tokens were paid.

| Read-only source | Observed mint rows | Claimed mint interval, inclusive | Observed Spin rows |
| --- | ---: | --- | ---: |
| Polygon in `indexer.sqlite` | 7,190,659 | 29,388,703–71,000,000 | 807,050 |
| Abstract in `indexer.sqlite` | 17,325,823 | 6,363,806–89,684,292 | 7,574,019 |
| `base-backfill.sqlite` | 588,580 | 67,373,256–70,837,612 | 211,971 |

* No independent Spin range records were present in these sources. No Base Spin sender table was present. The final Base Spin at block 70,837,599 came after the final mint at 70,837,583. The separate `trades-abstract.sqlite` held 2,962,140 Polygon and 8,619,176 Abstract P2P rows. The trade index filters out mint and Spin transfers.
* The last observed Abstract mint was November 23, 2026 at 19:12:41 UTC. The first observed Base mint was December 7 at 17:37:47 UTC. The end of Abstract, migration interval, and Base after December 15 still need independent coverage. The local 0016 D1 backup has no Base cursor.
* Exactly 2,982 Base rows matched earlier token and collection IDs, all with different recipients. Of these, 2,855 were tripleS, 60 ARTMS and 67 idntt. The earlier rows were 2,756 Abstract and 226 Polygon. These are migration candidates. They do not prove cash payments, wallet identity or duplicates in production. Of the 925 Base transactions containing them, 779 also contained IDs without a prior match. Never remove entire transactions. The old additive exporter now refuses any cross-file token overlap before opening a writable store.
* Another 15,959 Base IDs fell within the earlier observed ID range without an earlier matching record. The review found 371,089 tripleS and 25,991 ARTMS Abstract records below token 9,419,276 and 472 unresolved Polygon records. No cutoff-based exclusion was applied. `raw_mints` stores only one row per token and lacks log indexes and per-event contract identities. A complete rebuild needs independent, chain-specific event evidence before deriving primary issuance, wallet sets, rankings and snapshots.

## Independent chain evidence

This December 17 checkpoint is private and incomplete. No dashboard, Worker, archive switch, export guard or original database changed as part of the scan. A repeated mint here means a second zero-address Transfer of the same token ID. The evidence does not identify a person, a purchase, a replacement entitlement or the reason for a delayed migration. Never drop the entire transaction, link wallets by ID overlap, or count every unmatched token as a new sale.

### Reproducing the comparison

Run from the repository root with Node 24. The new files are in Git-ignored `data/raw/`. Keep them private. To start over choose new filenames for all outputs, use `--out` on the first scan, and use `--resume` on the same event ledger thereafter. Preserve the previous generation before continuing a large scan. Stop all writers before copying a database or running the comparison. Do not use `IndexerStore`, a D1 database or either additive exporter on these files.

```powershell
$events = 'data/raw/shadow-events-2026-12-17.sqlite'
$lineage = 'data/raw/shadow-lineage-2026-12-17.sqlite'
$owners = 'data/raw/shadow-owners-2026-12-17.sqlite'
$report = 'data/raw/shadow-comparison-2026-12-17-v2.sqlite'
$peer = 'data/raw/shadow-polygon-pairs-2026-12-17.sqlite'
$opening = 'data/raw/shadow-opening-2026-12-17.sqlite'

# Examples for a fresh generation with new output paths
npm run indexer -- history-scan --out $events --source base --from 67373256 --to 71790000 --chunk 12000
npm run indexer -- history-scan --resume $events --source abstract --from 89684290 --to 90339000
foreach ($source in 'abstract','polygon-triples','polygon-artms') {
  npm run indexer -- history-scan --resume $events --source $source --review $lineage
}
npm run indexer -- history-probe --ledger $events --review $lineage --out $owners
foreach ($source in 'abstract','base','polygon-triples','polygon-artms','metadata') {
  npm run indexer -- history-probe --resume $owners --source $source
}
foreach ($source in 'abstract','polygon-triples','polygon-artms') {
  npm run indexer -- history-scan --resume $events --source $source --targets $owners
}
# Include all windows in the evidence table below before building the report.
node --import tsx audit/chain-reconcile.mjs $events $lineage $owners $report
node --import tsx audit/polygon-review.mjs $events data/raw/indexer.sqlite --out $peer
node --import tsx audit/opening-review.mjs $events data/raw/indexer.sqlite $opening
npm run indexer -- history-probe --resume $opening --source abstract
npm run indexer -- history-probe --resume $opening --source metadata
node --import tsx --test audit/chain-reconcile.test.mjs
```

* The scan uses `BASE_RPC_URL`, `ABSTRACT_RPC_URL` and `POLYGON_RPC_URL` or the indexer's public defaults. Polygon's default provider throttled some batches. The sparse Polygon checks also used `https://polygon.drpc.org`. Switch back to the default for broad intervals. Providers see the public block ranges, contract and token requests. No wallet list or private database is sent. Use an archive provider with finalized headers, batch RPC, historical logs including timestamps, and historical contract calls.
* Each page commits events, hashes and counts atomically for one contract. `--stream all` (default) partitions one complete Transfer response into mint, Spin and other transfers. `--stream mint` or `--stream spin` claims only the requested stream. Separate receipts include empty intervals. The ledger retains sender, recipient, token, block, time, transaction and log index in `transfers`. Repeated IDs survive. An overlapping replay compares all fields and event multiplicity before writing gaps. Requested and adjacent saved intervals have their endpoint hashes and counts checked on resume. A changed checkpoint requires investigation in a new shadow. Never delete a receipt to force progress.
* Scans check the chain ID, finalized height, batch IDs, log shape, contract, block range and event headers against stored evidence. Interior blocks use the returned log hash and timestamp. A provider silently omitting events can still produce a plausible response. The coverage table describes the intervals scanned, without claiming cryptographic proof of completeness. The report checks receipt counts, block references and ownership anchors against the ledger. It always records `incomplete`.
* `--review` makes sparse requests for the old overlap and unresolved Polygon blocks. `--targets` covers the sample of below-boundary Abstract mints and previously observed Spin transfers for the review tokens. They do not certify intervening blocks. Use a closed, consistent legacy snapshot without a nonempty WAL or journal. The comparison attaches all five inputs as immutable and writes only a new destination. A failed attempt can leave an empty output. Run [the report queries](chain-reconcile.sql) on the new report. Restore a previous comparison by selecting its unchanged file and matching inputs.
* Ownership probes use ERC-721 `ownerOf` at Polygon 71,000,000, Abstract 90,214,289 and Base 67,373,255. Only an explicit nonexistent-token revert is recorded as absent. RPC failures or unexpected returns stop the batch. The Abstract checkpoint was after the last observed transfer and before the Base boundary. The extra samples take up to three IDs per artist and UTC day in the Base range group and up to three per artist, A/Z suffix and month for Abstract. This is deterministic stratification, not a population estimate.

### December 17 scan windows

These are the original ledger's windows. See [completed scan windows](#completed-scan-windows) for the subsequent copy.

| Source | Inclusive ranges checked continuously | Additional evidence |
| --- | --- | --- |
| `polygon-triples` | 29,388,703–44,048,395 and 70,350,000–71,000,000 | Sparse review blocks inside the gap. The separate Polygon pair file covers another 92 candidate blocks. |
| `polygon-artms` | 44,048,396–71,000,000 | All 1,487,882 mint events and 170,305 Spin inputs in the scanned contract. Earlier empty review blocks are outside this interval. |
| `abstract` | 6,363,806–7,010,000 and 89,684,290–90,339,000 | Sparse review blocks and later Base matches checked at 77,855,266–77,856,046, 78,143,791–78,143,884, 78,304,840 and 88,469,166. |
| `base` | 62,393,121–71,790,000 | Contract code first observed at 62,393,121. Final scanned time December 17 at 22:59:35 UTC. |

Use `history-scan --resume $events --source SOURCE --from START --to END` with the ranges above. The scan accepted batches up to 50,000 blocks on Polygon, 500 in the Abstract migration, 5,000 in late Abstract, 40,000 in sparse early Base, 200–250 in dense Base migration blocks 67,120,000–67,370,255 and 12,000 after the boundary. Pass `--chunk` and `--workers` to adjust. Scan the exact owner snapshot blocks as separate single-block pages first if choosing other chunk boundaries. The report requires the corresponding headers even where no events were observed.

The first report correctly stopped on missing endpoint hashes for two Abstract pages after sparse and dense requests overlapped. The unsuffixed comparison file is empty. The scanner now fetches additional endpoint headers whenever splitting a gap inside a page, including empty blocks. Re-reading exactly 6,970,809 and 6,970,916–6,970,919 matched zero and 2,200 events respectively, including every saved field. `--replay` on a single exact receipt checks the complete response in one transaction and can fill an absent header. It refuses changed hashes, differing events, partial receipts and range splitting. Never use it to override a conflict.

The main ledger contains 27,125,803 transfers. All 16,694,779 Base mints had distinct IDs, including 15,955,042 before block 67,373,256. One was as early as November 30, at block 64,161,910. A scan starting at 67,000,000 misses it. The Abstract interval after the original index adds 424,561 mints and 95,360 Spin inputs. Its final observed mint was December 7 at 01:00:43 UTC. There were no subsequent transfers through December 16 at 20:56:10 UTC.

The old Polygon token-only store disagreed with 1,418 ARTMS mint events. [The second contract check](polygon-review.mjs) independently found every earlier transaction, time and recipient on the tripleS contract. 1,407 recipients stayed the same and 11 changed. Legacy metadata associated 1,406 with ARTMS and 12 with tripleS. A contract is evidence of the issuing address, not always the artist. Keep both transfers and investigate the distributions before classifying them. Rerun with `--read $peer` in place of `--out $peer` for the offline comparison. `--resume $peer` revalidates the RPC checkpoints.

### Token-level reconciliation

The v2 comparison passed all four exception queries in [chain-reconcile.sql](chain-reconcile.sql). The original backfill matched all 588,580 mint observations by token, block, transaction, recipient and time. The chain now supplies their log indexes. All 211,971 Spin observations matched by transaction, log index, block, time and token, with senders recovered. The subsequent Base interval added 151,157 mints and 73,647 Spin inputs with senders.

* The original **2,982** records have matching mint logs on both sides. Of 226 Polygon originals in the local index, 207 also have an Abstract migration mint in blocks 6,880,955–6,985,573. The other 19 were held by Polygon Spin and returned the explicit nonexistent-token error on Abstract. The 2,756 retained Abstract records include 263 IDs below the old cutoff. The custody observations do not prove that the oldest recorded mint was a sale.
* The recovered Abstract tail revealed **96 additional repeated IDs** in the comparison, 90 tripleS, two ARTMS and four idntt. Seven had been among the 15,959 within the legacy ID range, all A cards. The other 89 exceeded the prior maximum. This leaves 15,952 in the within-range group without a matched earlier mint. The total of 3,078 spans 937 Base transactions, 788 of which include **2,688 other mints**. Another 11 repeated IDs have independent Abstract and Base logs after the old Base file ends. These 11 are separate from the ownership probe generation.
* All 3,078 had explicit absent-token results on Base at 67,373,255. Of these, 810 had the Spin address as their last checked Abstract owner, 19 were held by Polygon Spin with no Abstract owner, and 2,249 had other Abstract owners. All 829 prior Spin inputs have matching Transfer events with senders, including 12 in the recovered Abstract tail. These are prior Spin inputs, not proof of a later reward. Never pair a delayed re-mint as new demand or deduct it twice.
* Among the 6,379,864 mints through Abstract block 7,010,000, the legacy index retained a Polygon row for 6,376,743 IDs and an Abstract row for 3,121. In the separate 183-token below-boundary sample, all Abstract logs matched. All had an Abstract owner and returned nonexistent on the selected Polygon contract at the review heights. All 81 sampled unmatched Base range IDs returned nonexistent on Abstract. A point-in-time absence does not rule out a burned token, a different contract or an earlier issuance.
* The opening Base interval held 6,093,090 IDs in the Polygon portion of the old index and 9,499,163 in its Abstract portion. Of 362,789 unmatched opening IDs, the recovered Abstract tail accounted for 361,310. The remaining **1,479** IDs span 1,060 transactions and 364 recipients. All returned the explicit nonexistent-token error on Abstract at 90,214,289. Their review file is separate. See [opening checks](opening-reconcile.sql).
* COSMO metadata resolved for all 1,479. The 425 older IDs are A cards. All 1,054 consecutive IDs from 31,619,888 to 31,620,941 are Z cards. These include 387 tripleS and 71 ARTMS seasonal First Class 101Z–120Z cards, alongside other distributions including Welcome cards. Keep these 458 FCOs visible for reconciliation. The token metadata and mint dates do not establish payment, a reward or issuance time off-chain.

The original ledger lacked 26,301,407 blocks on the Polygon tripleS contract and 82,670,700 on Abstract. The v2 report gives the exact intervals per stream. Keep the historical totals provisional until coverage, token classifications, buyer sets, daily and ranking rebuilds and rollback agree. The two-generation test exercises report isolation and failure recovery on a fixture. A website rollback still needs a separate drill.

* COSMO returned no usable metadata on retry for the 472 unresolved Polygon IDs. Their logs are confirmed, 467 on the tripleS contract and five on ARTMS. They remain pending. Neither a contract nor the token range is a substitute for the card ID.

### Completed scan windows

The December 17 follow-up (December 18 UTC) used a fresh file under `data/raw`. The stopped `shadow-events-2026-12-17.sqlite` and its new copy matched before scanning. The original SHA-256 remained `ABBD057810DB9FEB86F875EDD97B76CB86EBCB78B9A5AB01DEF3094E60D06B81`. The completed ledger is `shadow-events-2026-12-17-v2.sqlite`. Keep these generations separate.

| Contract | Inclusive continuous coverage | Previously missing blocks per stream | Mints added | Spin inputs added | Other transfers added |
| --- | --- | ---: | ---: | ---: | ---: |
| Polygon tripleS | 29,388,703–71,000,000 | 26,301,407 | 5,189,984 | 633,949 | 2,534,811 |
| Polygon ARTMS | 44,048,396–71,000,000 | 0 | 0 | 0 | 0 |
| Abstract | 6,363,806–90,339,000 | 82,670,700 | 17,307,283 | 7,572,748 | 8,618,767 |
| Base | 62,393,121–71,790,000 | 0 | 0 | 0 | 0 |

The copy gained 41,857,542 transfers for a total of 68,983,345. Block counts exclude previously reviewed sparse pages. The previously missing intervals were inside Polygon tripleS 44,048,396–70,349,999 and Abstract 7,010,001–89,684,289. The scanner used `history-scan --resume` with `--stream all` in jobs of up to three million blocks. Smaller retries filled timed-out requests. A separate read-only pass using `scanHistory` on completed ranges checked all three counts per page and re-fetched finalized checkpoints. The requested windows contained 2,574 distinct endpoint heights on Polygon and 24,245 on Abstract. The pass also checked adjacent receipts. The same RPC providers can repeat an omission.

[The coverage check](verify-coverage.mjs) compared the stopped copy with the original and the v2 report's gap lists. All 27,125,803 inherited events, 2,807,096 headers and 22,344 scan receipts matched field for field. The Polygon peer file's 92 headers and 2,459 events also matched. Only the gaps received new pages, 1,191 per stream on Polygon tripleS and 10,779 per stream on Abstract. The new ledger passed SQLite `quick_check` and `foreign_key_check`.

The new report is `data/raw/shadow-comparison-2026-12-17-v3.sqlite`. All 12 coverage rows have zero missing blocks and empty gap lists. The four [exception queries](chain-reconcile.sql) returned no rows. Both generations contain the same earlier mint evidence and the same issuance results for all 739,737 compared Base logs. The 2,982 original overlaps plus 96 additional overlaps still give 3,078 repeated IDs, with 11 more in later activity. The full scan found no prior mint for the 1,479 opening records or the 15,952 outstanding IDs within the old range. All 472 Polygon metadata cases remain pending. The report stays `incomplete` pending classification, custody reconstruction, aggregate comparisons and rollback testing.

Use the following offline checks from the repository root. Reserve a new destination for every comparison. To reproduce the legacy checks in SQLite, attach the complete ledger as `logs` and the frozen index as `legacy` to an in-memory connection with `mode=ro&immutable=1`, then run [legacy-coverage.sql](legacy-coverage.sql). Never attach an active writer's file as immutable.

```powershell
$prior = 'data/raw/shadow-events-2026-12-17.sqlite'
$filled = 'data/raw/shadow-events-2026-12-17-v2.sqlite'
$previousReport = 'data/raw/shadow-comparison-2026-12-17-v2.sqlite'
$peer = 'data/raw/shadow-polygon-pairs-2026-12-17.sqlite'
$lineage = 'data/raw/shadow-lineage-2026-12-17.sqlite'
$owners = 'data/raw/shadow-owners-2026-12-17.sqlite'
node --import tsx audit/verify-coverage.mjs $prior $filled $previousReport $peer
node --import tsx audit/polygon-review.mjs $filled data/raw/indexer.sqlite --read $filled
node --import tsx --test audit/chain-reconcile.test.mjs audit/verify-coverage.test.mjs
# For a fresh comparison only
$newReport = "data/raw/shadow-comparison-$(New-Guid).sqlite"
node --import tsx audit/chain-reconcile.mjs $filled $lineage $owners $newReport
```

#### Polygon contract order

Joining both complete Polygon mint streams by token ID revealed both directions of the overlap. The original 92-block review targeted earlier tripleS logs. Looking only for ARTMS mints that disagreed with the legacy row misses earlier ARTMS mints.

| First contract | Later contract | Paired IDs | Same recipient | Changed recipient |
| --- | --- | ---: | ---: | ---: |
| tripleS | ARTMS | 1,418 | 1,407 | 11 |
| ARTMS | tripleS | 979 | 971 | 8 |

The two contracts recorded 7,193,056 mint logs. The old Polygon index retained 7,190,659 rows. Keep the chain, contract and log position for both events. Recipient continuity alone cannot establish the artist, payment or a wallet identity.

#### Legacy observations

All 7,190,659 retained Polygon and 17,325,823 retained Abstract mints matched exactly one log by chain, block, token, transaction, recipient and time. All 8,381,069 legacy Spin rows matched one transfer to the Spin address, including the log index and time. The old destination-only filter included three zero-address mints. Polygon had 807,048 ordinary inputs and two direct mints, one on each contract. Abstract had 7,574,018 inputs and one direct mint within the old range. Keep these three in the mint stream and avoid counting them as user Spin inputs. The ledger partitions transfers into disjoint streams.

### Issuance and custody replay

The [custody replay](custody.mjs) and [issuance review](issuance.mjs) are offline audits for the [completed windows](#completed-scan-windows). Both outputs contain private wallet evidence. Keep all inputs and outputs closed between steps, under ignored `data/raw` paths. Do not open an indexer store. Use Node 24 and a fresh path for each output. Allow several GB for the full replay plus SQLite temporary space. Reading the entire ledger and checking its receipts can take many minutes.

```powershell
$events = 'data/raw/shadow-events-2026-12-17-v2.sqlite'
$comparison = 'data/raw/shadow-comparison-2026-12-17-v3.sqlite'
$owners = 'data/raw/shadow-owners-2026-12-17.sqlite'
$opening = 'data/raw/shadow-opening-2026-12-17.sqlite'
$custody = "data/raw/shadow-custody-$(New-Guid).sqlite"
$issuance = "data/raw/shadow-issuance-$(New-Guid).sqlite"
node --import tsx audit/custody.mjs $events $comparison $custody
if ($LASTEXITCODE) { throw 'Custody replay failed' }
node --import tsx audit/issuance.mjs $events $comparison $custody $owners $opening $issuance
if ($LASTEXITCODE) { throw 'Issuance review failed' }
node --import tsx audit/issuance.mjs --read $opening $issuance
node --import tsx --test audit/chain-reconcile.test.mjs audit/verify-coverage.test.mjs audit/custody.test.mjs
```

The second command defaults to the frozen `data/raw/indexer.sqlite` and `data/raw/base-backfill.sqlite`. Supply both paths after the new output to use another matching pair. A failed transaction may leave an empty file. Start again with a fresh path. To return to a previous report, select that generation and its unchanged inputs. Verify the SHA-256 digests in `findings.summary` before reusing them. The replay's `inputs` pins its ledger and comparison. No step applies data to D1 or tests a live website cutover.

* Check all streams against the expected deployment windows, page counts, finalized bounds, block headers and event counts. Replay by block and log index within each source. A position is keyed by **contract source and token ID**. Follow the first and last log pointers back to the exact ledger via `transfers(source,block_number,log_index)`. A null holder represents a transfer to zero. Sender discontinuities increment `breaks`. A repeated mint after a burn still increments `mints`. A mint directly to Spin stays in the mint stream.
* Derive the observed contract intersections across the full ledger. Keep opening and later Base activity separate. Recheck earlier matches against v3 and reconstruct the entire opening exception list independently of the old index. Compare each field with the opening file, including the block hash. Reconstruct custody at each actual probe height and require agreement with the archived owner or explicit nonexistent-token revert. Absence at a checkpoint alone cannot establish original issuance.
* The second file keeps scoped transfer evidence with chain, contract, block number, hash, UTC time, transaction, log index, sender and recipient. Join `issuance` to `evidence` on source, block and log. A token may be in more than one review group. `cards` keeps one agreed metadata record per resolved ID and `metadata` preserves its sources. Pending cards remain visible in the evidence. A broken path, multiple mints on one contract in the review set, mismatched metadata or conflicting probe stops the review.
* Use [opening-reconcile.sql](opening-reconcile.sql) on the opening file and [issuance.sql](issuance.sql) on the new report, read-only. The final six issuance checks should return no rows. The ledger and review do not establish payment, off-chain issue dates, a common wallet identity or completed reward pairing. Do not sum the mint roles as sales. `first_observed` describes the available evidence only.

#### Scope and limits of the December 18 UTC comparison

The two new files under `data/raw` are `shadow-custody-2026-12-18.sqlite` and `shadow-issuance-2026-12-18-v2.sqlite`. The full replay used the v2 ledger and v3 comparison. The 68,983,345 logs produced 48,014,962 contract-and-token positions. Every position had exactly one mint. All later senders matched the previous recipient within that contract. At the end of the windows, 84 tripleS-contract and 33 ARTMS-contract Polygon positions were burned. No Abstract or Base position ended in a burn. Keep the issuance report **incomplete**. It describes the focused review population. Broader release, supply and purchasing-wallet totals still require reconstruction.

**Polygon.** The legacy index kept the earlier log for all 2,397 dual-contract IDs. The contract name associated with the metadata artist came first for 941 and second for 1,456. Both contracts matter. Of 2,378 same-recipient IDs, 15 had subsequent ordinary Polygon transfers on the second contract and one had a burn on the first. All 25 subsequent Polygon logs were on the artist-associated contract. The full paired population had 2,386 Abstract mints and 2,372 Base opening mints. All 11 without an Abstract mint and all 25 without a Base mint had ARTMS Welcome metadata. For every pair, switching from the earlier log to the artist-associated log would preserve the UTC date. It would change one recipient. The pairs include 48 seasonal FCOs.

For the 19 **different recipients**, the two Polygon mints are distinct positions. Neither position moved again in the Polygon window. Each ID had an early Abstract mint and a Base opening mint. Both Polygon addresses differed from the Abstract recipient. To check which position had independent support, take other IDs held by the two addresses at Polygon block 71,000,000. Exclude all dual-contract IDs, ignore broken paths and compare each other ID's Abstract mint through block 7,010,000 with the disputed ID's Abstract recipient. Preserve each supporting and conflicting event reference in `sibling_paths`. The window is descriptive. It does not establish a migration deadline.

| Polygon order | IDs | Other holdings support first recipient | Support second recipient | Support both or neither |
| --- | ---: | ---: | ---: | ---: |
| tripleS then ARTMS | 11 | 10 | 1 | 0 |
| ARTMS then tripleS | 8 | 8 | 0 | 0 |

The 38 addresses had 6,759 other IDs at the checkpoint, 6,753 with early Abstract mints. In all 19 cases the supported side corresponded to the metadata artist. A total of 322 other IDs reached the same Abstract recipient as their disputed ID. Each supported side had between one and 52 matches with no dissenting early destination. The opposite sides had 6,431 early mints in total, all to other recipients. This is corroboration for reviewing those 19 cases. It cannot prove which event was an original issue, merge accounts or justify a universal first-contract or artist-contract rule.

**Base opening.** The replay independently recovered all 1,479 IDs with no observed older mint. Their only pre-boundary logs were the Base mints. All matched the opening file and all had explicit nonexistent-token reverts at Abstract 90,214,289. Of 1,060 transactions, 1,029 combined 1,442 of the unmatched mints with 90,430 other mints. The remaining 31 contained 37 unmatched mints. None of the 1,185 transaction-recipient combinations with unmatched IDs also contained an older ID for that recipient. Across the entire opening window, 173 of the 364 recipients also received 28,480 IDs with older mints in other transactions. The remaining 191 recipients received only unmatched IDs in that window.

Keep the 425 A cards and 1,054 Z cards visible. Of those A tokens, 412 shared a card with at least one of the later 15,952 within-range mints across 126 artist-card combinations. The 458 seasonal member-select FCOs in 395 transactions went to 133 distinct recipients across both artists. There were 387 tripleS mints to 117 addresses and 71 ARTMS mints to 19 addresses. The replay found 19 later Spin inputs and 18 other transfers of opening exceptions. Only one seasonal FCO was later sent to Spin. These transfers do not identify opening rewards. Neither those inputs nor the release mechanic establish payment.

The unsuffixed issuance output is empty. Its transaction rolled back when the first metadata check required an opening ID to appear in only one metadata file. Seventeen of the opening tokens were later Spin inputs in the Base backfill and had matching metadata there. None had a mint in that backfill. The corrected check requires the expected source, compares all available card fields and emits one agreed card. Tests cover both matching and conflicting secondary evidence.

**Other review groups.**

* The [Polygon to Base check](custody.sql) found 28 IDs with no Abstract mint. Attach the closed replay as `custody` and frozen index as `legacy`, both immutable. Nineteen were the known post-boundary repeats from Polygon Spin. The other nine were **opening mints with Polygon history**, separate from the 1,479. Their metadata describes seven seasonal FCOs and two Welcome cards. One tripleS FCO was transferred to Polygon Spin and then minted directly to Spin on Base. Keep the Polygon input and Base mint separate. The other eight opening addresses differed from their closing Polygon addresses.
* The 15,952 unmatched IDs within the old range all had offline A metadata across 1,109 artist-card combinations. These included 5,985 tripleS, 694 ARTMS and 9,273 idntt tokens. Later Base logs included 815 Spin inputs and 894 other transfers of these IDs. No mint was removed by ID threshold.
* All 3,078 repeated IDs in the older Base comparison had a prior mint and confirmed opening absence. The 829 earlier Spin inputs retain senders and input seasons. The 11 later repeats each had one Abstract and one Base mint with different recipients and no intervening transfers. Legacy metadata described eight idntt Basic and three idntt Welcome cards. The older probes did not cover these 11. Keep them out of the earlier probe denominator.
* The 472 pending Polygon cards had one mint apiece, no other transfers in the windows and no resolved mint peers in their 109 transactions. A single tripleS-contract cluster on November 25, 2022 accounted for 227. They stay pending until independent card evidence is available.

**Verification.** The ledger contains 25,679,170 distinct numeric IDs across contracts. This count alone cannot establish unique supply. The scoped report has 38,389 transfers, 34,194 mint logs and 23,572 distinct IDs. All 8,705 checkpoint observations agreed with the replay. Both output databases passed SQLite `quick_check`. The opening exception query and all six issuance exception queries returned no rows. All six frozen source files matched their initial SHA-256 checksums. The custody SHA-256 is `54574019F63357A1BCAE220B7ABE53883D88826C2B371BF00912519DB049465D`.

The v2 issuance SHA-256 is `0B401D4BF9F3C3E7AEE0B2AD421495C45A3FB45977CD94B139465870B28FF0DB`. Node 24.17.0 passed curation validation, workspace type checks, 222 workspace tests, the five audit tests and the production build. The second build used `WRANGLER_LOG_PATH` under `data/raw` because the sandbox could not write the default debug log. The fixture reproduces both Polygon orders, a mixed opening batch, two independent generations, duplicate metadata sources, burns, subsequent Spin inputs, same-block log order, missing streams and rejection of altered evidence.

### Full issuance projection

[The full projection](full-issuance.mjs) covers the four closed contract windows above. It is a private event-level input to Phase 4. `stage='sealed'` means the files for this build are fixed. **`status='incomplete'`** means the economic interpretation and downstream statistics still need review. This generation does not write to the Worker, D1, R2 or either legacy database.

#### Building another generation

Use Node 24 from the repository root. Reserve fresh output names and leave completed generations closed and read-only. The standalone event build and [public metadata lookups](projection-metadata.mjs) can run independently. Allow space for the new databases, the SQLite journal and temporary sorting. The event build uses an in-memory lookup for one contract at a time. The largest contract has over 24 million positions. Use a machine with several GB of available RAM. All input attaches use `mode=ro&immutable=1`. Never attach an active writer's database this way.

```powershell
$logs = 'data/raw/shadow-events-2026-12-17-v2.sqlite'
$comparison = 'data/raw/shadow-comparison-2026-12-17-v3.sqlite'
$custody = 'data/raw/shadow-custody-2026-12-18.sqlite'
$review = 'data/raw/shadow-issuance-2026-12-18-v2.sqlite'
$projection = "data/raw/shadow-projection-$(New-Guid).sqlite"
$metadata = 'data/raw/shadow-projection-metadata-2026-12-18.sqlite'

node --import tsx audit/full-issuance.mjs build $logs $custody $review $projection
if ($LASTEXITCODE) { throw 'Event projection failed' }
node --import tsx audit/verify-projection.mjs $projection $logs
if ($LASTEXITCODE) { throw 'Event verification failed' }

# For a repeat of the same generation, reuse the frozen lookup file above.
# Only to collect a fresh set, use a NEW queue and the following commands.
# $metadata = "data/raw/shadow-projection-metadata-$(New-Guid).sqlite"
# node --import tsx audit/projection-metadata.mjs prepare $logs $comparison $review $metadata
# node --import tsx audit/projection-metadata.mjs fetch $metadata 568100 160

node --import tsx audit/full-issuance.mjs seal $projection $review $metadata
if ($LASTEXITCODE) { throw 'Metadata join failed' }
node --import tsx audit/full-issuance.mjs read $projection
if ($LASTEXITCODE) { throw 'Projection exceptions' }
node --import tsx --test audit/chain-reconcile.test.mjs audit/verify-coverage.test.mjs audit/custody.test.mjs audit/full-issuance.test.mjs
```

* `build` verifies the SHA-256 links between the event ledger, custody replay and scoped issuance review. It checks coverage, mint and Spin counts, mint positions, recipients and senders, rejects broken custody paths and compares all contract intersections, scoped roles and scoped mint and Spin logs. It uses a new path, a single transaction and SQLite `quick_check`. An interrupted build may leave an empty file. Always choose a new build path.
* [The independent event check](verify-projection.mjs) walks the compact file by contract and block, compares every projected event to the digest-bound ledger by position, and compares counts to the scan receipts. It can be repeated on a sealed file.
* `prepare` collects the remaining Abstract tail, later Base and pending Polygon token IDs. The two local token catalogs and reviewed cards take precedence over fetching again. The default catalog inputs are `data/raw/indexer.sqlite` and `data/raw/base-backfill.sqlite`. Pass both paths after the usual arguments to `prepare` and `seal` to use matching copies. Queue membership must exactly complement the local metadata for the observed IDs.
* `fetch QUEUE [LIMIT [CONCURRENCY]]` is the only network step. It sends public numeric token IDs to COSMO's v3 NFT metadata endpoint through the existing indexer client. It sends no wallet list. The limit bounds attempts per invocation. The client starts at up to 24 concurrent requests and backs off on throttling or repeated errors. Retry only a working queue. Committed batches survive an interruption, resolved IDs are skipped and unusable records become retryable after an hour. An unresolved result can mean a missing response or unusable attributes. A transport error stays in the retry queue. Repeat the fetch command with a smaller limit and concurrency until transient errors are cleared. A successful parse is recorded as 200. The client does not distinguish individual 2xx codes.
* Stop the lookup writer before `seal`. [Card reconciliation](projection-cards.mjs) checks the source hashes, one card identity per artist and collection, one agreeing metadata assignment per token and exact coverage including unresolved IDs. It checks all previously reviewed cards. The operation only accepts a projection in `awaiting_metadata`. Failure rolls back the card transaction. A sealed generation cannot be resealed. To return to an earlier result, select its unchanged file and input hashes. This is an offline rollback only.
* `read` runs [full-issuance.sql](full-issuance.sql) on the closed projection. The last six queries should return no rows. For a later refresh of the same targets, copy a closed queue to a new path, verify the hash before fetching, then build and seal a new projection. For changed windows regenerate coverage, custody, review and the target list together.

#### Using the evidence

| Relation | Meaning |
| --- | --- |
| `events`, `evidence` | One log per source, block number and log index. The view exposes the chain ID, contract, block hash, Unix time, transaction hash, token ID, sender and recipient. The compact table stores the variable address. Mint senders and Spin destinations are checked constants. Mint rows carry the last custody log pointer. Ordinary transfers remain in the digest-bound ledger. |
| `lineage`, `intersections` | Contract presence per numeric ID, earliest observed time and multiplicity, and the population for each combination. These help link observations without identifying wallets or proving original issuance. |
| `mint_roles`, `issuance` | Each zero-address event with its role. The latter adds UTC day, card, metadata status and a direct-to-Spin flag. Payment stays unverified for every event. |
| `spin_inputs` | Non-mint transfers to Spin with sender and input season. Pairing, reward eligibility and the treatment of unmatched inputs are separate work. |
| `cards`, `token_cards`, `card_evidence` | Agreed card attributes, per-token source flags and the readable join. `seasonal_edition` uses the shared online First Class 101Z–120Z rule. Edition eligibility does not establish that a token was purchased. |
| `lookups`, `unresolved`, `review_groups` | Lookup results and the active exception list are separate from historical review membership. A token can belong to multiple review groups. |
| `pair_review`, `recipient_support` | Both Polygon observations remain identifiable. The 19 changed-recipient comparisons are evidence only. Do not merge wallets or infer a second sale. |

For a strict earlier timestamp the later mint is repeated. A time tie across contracts remains ambiguous outside the two explicitly ordered Polygon positions. Opening Base mints with and without earlier evidence are separate. First observation is limited to the available contracts and windows. Never filter by ID threshold or remove a whole transaction to resolve mixed issuances.

#### December 18 UTC full projection results

The private projection is `data/raw/shadow-projection-2026-12-18-v1.sqlite` (10,415,931,392 bytes). It is sealed and still marked incomplete. Its SHA-256 is `8DB269664DA7EE7A1415EE1C8F5D84E09AFBD1B7BD47EABDCB4EF35DC968FA12`. The closed lookup file is `data/raw/shadow-projection-metadata-2026-12-18.sqlite` with SHA-256 `F5AD3CB304ED9609028FE0F0D04289D86ECEB22458FD03C53E3B68EF9C359EDA`. Keep both generations private and read-only.

The independent comparison matched **56,777,006 logs** with zero differences. The rows below cover each contract once. The mint column includes the opening and repeated logs. The last column counts non-mint transfers into Spin. Each contract also minted directly to Spin once. These four events stay in the mint column.

| Source | Mint logs | First observed | Polygon pair logs | Opening with prior | Opening without prior | Repeated outside opening | Spin inputs |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Polygon tripleS | 5,705,174 | 5,702,777 | 2,397 | 0 | 0 | 0 | 636,743 |
| Polygon ARTMS | 1,487,882 | 1,485,485 | 2,397 | 0 | 0 | 0 | 170,305 |
| Abstract | 24,127,127 | 17,750,384 | 0 | 0 | 0 | 6,376,743 | 7,669,378 |
| Base | 16,694,779 | 736,648 | 0 | 15,953,563 | 1,479 | 3,089 | 285,618 |
| All | 48,014,962 | 25,675,294 | 4,794 | 15,953,563 | 1,479 | 6,379,832 | 8,762,044 |

All 2,397 Polygon pairs retain both positions. Of the Base repeats, 3,078 were in the older comparison and 11 followed it. The 1,479 opening exceptions retain all 458 seasonal FCOs. No new wallet associations or Spin pairs were inferred.

**Card coverage.** All 25,679,170 numeric IDs have a metadata row. Of these, 25,678,698 resolved to 17,522 cards and 472 remain visible without a card. Local evidence covered 25,111,070 IDs, including 17,312 shared legacy/Base records and 17 opening IDs also present in the Base catalog. The queue added 567,628 resolved IDs. The first pass returned 1,861 transport failures and 11 HTTP 502s. A second pass with a limit of 1,872 and concurrency 32 resolved all of them. The 17 overlapping entries in the separate local D1 backup agreed on artist, collection ID, season, class, number and format.

| Previously uncovered mint window | Logs | Already had card | Newly resolved | Remaining | Seasonal FCO logs |
| --- | ---: | ---: | ---: | ---: | ---: |
| Abstract 89,684,293–90,339,000 | 424,561 | 8,079 | 416,482 | 0 | 217,196 |
| Base 70,837,613–71,790,000 | 151,157 | 11 | 151,146 | 0 | 96,787 |

The 11 previously known Base cards in that interval were all idntt re-mints. The seasonal counts describe metadata and include unclassified distributions. Use `tail_counts` for the per-artist breakdown.

**Polygon exceptions.** [The targeted check](pending-metadata.mjs) verified all 472 against both original contracts at Polygon 71,000,000, using the contract in each record. All returned the original mint recipient and a legacy COSMO token URI. The current v3 URL returned HTTP 404 for every ID (467 tripleS-contract and five ARTMS-contract). None was in the local D1 backup's token cache. The old COSMO URLs for three samples returned HTTP 503, and a [Polygon explorer](https://polygon.blockscout.com/) sample request returned HTTP 403. Those failures provide no card evidence. Do not infer a collection from an owner, the contract name, token order or adjacent mints.

The first provider throttled the check. Its unsuffixed output is empty. `data/raw/shadow-pending-metadata-2026-12-18-v2.sqlite` is the usable private evidence. To reproduce against the same inputs, use the alternate Polygon endpoint from the earlier scan with `$env:POLYGON_RPC_URL='https://polygon.drpc.org'` for that process. Run `node --import tsx audit/pending-metadata.mjs $projection $review "data/raw/shadow-pending-$(New-Guid).sqlite"`. It verifies the anchor before and after the calls, requests only the fixed COSMO endpoint and never follows arbitrary contract URLs.

All eight previously hashed source files were unchanged. Both the compact event build and metadata tables passed SQLite checks. The prior opening and scoped issuance diagnostics and all six full projection exception checks returned no exceptions. Curation validation, type checking, 222 workspace tests, seven audit tests and the production build passed on Node 24.17.0. The tests cover exact field reconstruction, rejection of a changed Spin transaction, missing targets, wrong source windows, mismatched generations, rollback of failed seals and refusal to overwrite or reseal completed outputs.

### Aggregation shadow

The December 18 UTC build is `data/raw/shadow-aggregate-2026-12-18-v1.sqlite` (5,511,299,072 bytes). SHA-256 `83319C35E20547ECEB823EF66759ED273EB2CC727ED1850ADCA5E5CD2F265453`. Keep it private, closed and read-only. It contains wallet evidence. The source is the [sealed full projection](#full-issuance-projection) with SHA-256 `8DB269664DA7EE7A1415EE1C8F5D84E09AFBD1B7BD47EABDCB4EF35DC968FA12`. No additional RPC calls or production data writes are involved.

**This is an estimate of member-select demand.** A log records a transfer. It cannot establish payment or identify the purchaser. The members and artists below use distinct raw recipient addresses, with the same address counted once per scope. Addresses on different networks are not linked to an account. A person with different addresses can appear more than once. `stage='sealed'` protects this build from further processing. `status='incomplete'` preserves the outstanding interpretation and publication checks.

#### Reproduce locally

Use Node 24. Reserve a fresh output name and enough disk and RAM for the event ledger, wallet sets and temporary sorts. The read and comparison commands inspect an existing generation. The final pairing and sealing steps create a new build.

```powershell
$p = 'data/raw/shadow-projection-2026-12-18-v1.sqlite'
$a = 'data/raw/shadow-aggregate-2026-12-18-v1.sqlite'
node --import tsx audit/aggregate-summary.mjs read $a
node --import tsx audit/aggregate-compare.mjs $a $p
node --import tsx --test audit/chain-reconcile.test.mjs audit/verify-coverage.test.mjs audit/custody.test.mjs audit/full-issuance.test.mjs audit/aggregate.test.mjs

$new = "data/raw/shadow-aggregate-$(New-Guid).sqlite"
node --import tsx audit/aggregate-pairs.mjs $p $new
if ($LASTEXITCODE) { throw 'Pairing failed' }
node --import tsx audit/aggregate-summary.mjs seal $new $p
```

[The pairing stage](aggregate-pairs.mjs) opens the stopped projection as immutable and reserves a new file exclusively. It checks all four contract counts and every mint role. On failure use a fresh destination. [The aggregation stage](aggregate-summary.mjs) accepts only an unsealed paired file with the matching projection digest. A failed seal rolls back to the paired file. After a successful seal, use a new generation to test changes. Roll back the offline comparison by selecting the prior file. The website cutover and restore drill remain separate.

[The card rules](purchase-policy.mjs) use the shared seasonal, Spin, curation, drop key, random pack and auto-grouping logic. The exact YAML-derived roster and release inputs and the local `data/raw/apollo-drop-metadata.json` snapshot are saved in `policy_inputs`. Its input fingerprint was `407b123251bc72b99dd9d4f6537440ac112db888fb0c1b8742aa1f12ecb7aa89`. It covers the data used by the rules. Keep the code version with it. No live enrichment is performed. [The diagnostics](aggregation.sql) end with six exception checks. [The comparison](aggregate-compare.mjs) independently rebuilds address totals from token decisions and tests alternative classifications.

#### Classification and audit path

* `events` preserves all 56,777,006 mint and Spin observations in chain order. Follow `src` through `sources` and use source, block number and log index to join the exact projection's `evidence` for the transaction and block hashes, chain, contract, sender and recipient. `tx_id` is a local grouping key. `roles` decodes the original observation role. The four direct mints to Spin remain mints and cannot pair. Three are first observations. The Base one is an opening balance with a prior mint.
* `mint_decisions` preserves exclusions. `supply` uses one representative per numeric ID for a comparison of observed supply. It includes 25,679,170 IDs, including 472 pending cards and 1,479 unmatched opening mints. Re-mints, opening balances with earlier evidence and second Polygon positions are separate observations. Using the earlier Polygon log as the supply representative does not select a verified original. Both Polygon positions and all unmatched opening mints stay outside default demand.
* All 80 curated releases matched. `policy` retains their mechanics, prices and popularity overrides. Seasonal 101Z–120Z First Class digital cards remain member-select unless explicitly excluded by curation. Other candidates need a mapped member and either uncontested member-select curation or a cached paid shop label consistent with the inferred member-select mechanic. Shop inferences are provisional since the cache is at drop level and its keys can be reused. Physical, random, blind, unit, mixed, Pass+, reward, unresolved, out-of-scope and unverified distributions are kept apart. The two Cream01 S21–S24 Blind DCO labels are treated as random. Individual member codes map to the curated roster, while unit strings remain intact.
* Pair each tracked artist's input with at most one subsequent eligible output on the same chain to the same wallet and artist, earliest available input first. A later block or log is required even in the same second. The primary window is inclusive through 90 seconds. The 240-second comparison changes only the window. Other legacy matcher rules differ. Count every mint for that wallet in the transaction before filtering. Allow one mint per wallet, including different recipients batched together. Only first-observed online seasonal FCO, Special or Premier outputs can pair. Both Polygon contracts share the chain order. The queues reset between chains.
* `spin_pairs` carries both seasons, log references, delay and the number of available inputs. `spin_daily` counts inputs on the input date. `spin_seasons` retains cross-season changes. A paired output remains in its own card and release supply and leaves eligible demand once, only if otherwise eligible. Never subtract the input, apply a second season adjustment or call unmatched inputs confirmed blanks. `near_end` uses the last observed mint or Spin for the contract as a conservative censoring marker.
* `card_daily`, `card_totals`, `release_daily`, `release_totals`, `release_members`, `member_all_time` and `all_time` distinguish UTC supply, eligibility and wallet scopes. Pending cards have no release mapping. The 1,261 provisional release groups include non-target inventory. `purchase_wallets`, `release_wallets`, `member_wallets` and `artist_wallets` store pre-pairing candidates. **Filter on `eligible>0` for the primary purchasing-wallet set**, or `eligible240>0` for the extended set. Never sum distinct member or daily wallet counts.
* `rankings` uses the shared artist-series engine, earliest observed supply day with slug tie-breaking, positive eligible participation and distinct release wallets. Single-member groups stay outside cross-member rankings. `details` includes the computed rolling comparisons and anomaly reasons. These are local baselines. Auto groups still need release identity and solo-drop reconciliation before comparing public pages.

#### December 18 UTC purchase and Spin estimates

These numbers cover the projection's four windows only. **Eligible** means an inferred member-select mint after removing probable Spin rewards. It does not prove cash payment or identify unique people. Each scenario recomputes distinct addresses.

| Artist | Candidates before pairing | Addresses before | Eligible at 90 s | Addresses at 90 s | Eligible at 240 s | Addresses at 240 s |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| tripleS | 13,314,955 | 632,649 | 7,462,472 | 556,580 | 7,386,935 | 551,017 |
| ARTMS | 2,281,825 | 273,088 | 1,510,608 | 227,236 | 1,501,293 | 225,738 |

The 8,973,080 primary candidates comprise 6,990,321 seasonal FCOs, 7,971 other uncontested curated selections and 1,974,788 inferred shop selections. No Spin estimate was applied to the 1,100,209 idntt inputs. The tracked artists had 7,661,835 inputs. Of those, 6,790,397 paired within 90 seconds, 5,998,665 tripleS and 791,732 ARTMS. The remaining 871,438 inputs stayed unmatched. Ten of those were near the observation boundary.

* The adjustment removed 6,623,700 otherwise eligible FCOs. The other 166,697 probable rewards were Special or Premier cards already outside candidate demand. No paired reward left supply.
* There were 23,311 cross-season pairs, 6,483 same-second pairs and 195,709 outputs with multiple available inputs. Delayed rewards can escape the window and coincident purchases can look like rewards. The 240-second replay paired 6,877,754 outputs, including 87,357 additional matches. It assigned 116,005 common outputs to a different input. The longer window lowered the purchase estimate by 84,852.
* Each scenario ranked 268 releases and 2,722 member rows. The 90-second adjustment changed 366 wallet ranks, 123 mint ranks and 28 anomaly flags relative to the unadjusted series. The total flag count stayed at 151. Moving from 90 to 240 seconds changed 121 wallet ranks and 12 mint ranks, with no further flag changes. The 31 groups with one eligible member did not enter the series.

**Classification sensitivity.** Each row below changes just one assumption. The address differences are relative to the primary estimate. Do not add them together.

| Alternative | tripleS change in eligible mints | tripleS change in addresses | ARTMS change in eligible mints | ARTMS change in addresses |
| --- | ---: | ---: | ---: | ---: |
| Remove provisional shop selections | −1,700,633 | −913 | −274,155 | −528 |
| Admit all 18 disputed curated selections | +756,905 | +88,360 | +181,237 | +21,875 |
| Admit otherwise eligible opening exceptions | +387 | +78 | +71 | +12 |
| Admit one otherwise eligible Polygon position per ID | +42 | +1 | +7 | +3 |

The **18 conflicts** cover 938,142 mints. Sixteen cached free-reward labels account for 739,036. The two known mixed distributions are tripleS Atom02 341Z and ARTMS Divine01 347Z, totaling 199,106. The largest free-reward conflicts are tripleS Atom02 323Z (205,105) and Cream02 311Z (137,934). Review these first. Inspect `conflicts` joined to `releases` on `rid`. Positive curated rules are retained for the alternative, while explicit exclusions remain excluded.

For all 19 Polygon recipient disagreements, the log on the opposite artist contract shared its transaction with other known IDs only from that other artist after excluding dual-contract IDs. The artist-associated log had no comparable peer. Among unchanged recipients, 129 artist-associated logs had known single-contract peers, all for the metadata artist. On the opposite contract 1,608 had peers, all for the other artist. These observations describe the transaction context. They do not establish which log was the original sale. The first-contract and artist-associated alternatives produce identical candidate address balances for the 49 potentially eligible positions. Both stay outside the primary estimate.

**Verification.** All counts in the sealed projection matched on replay. Both windows passed the uniqueness, order, time, artist, wallet, batch size and output-class checks. Independent per-token recomputation agreed with every artist-wallet balance before and after both adjustments. SQLite `quick_check`, all six aggregate exception queries, the scoped and full projection diagnostics, formatting and Git whitespace checks passed. Node 24.17.0 passed curation validation, workspace type checks, 222 workspace tests, 11 audit tests and the production build. The fixture compares streaming pairs with an independent input-first search over 25,000 events and exercises interrupted sealing, conflict handling, overlapping wallets, mixed batches and cross-season pairs. The sealed projection's SHA-256 remained unchanged.

### Member-specific evidence

Read the [December 18 member review](MEMBER-EVIDENCE.md) before changing any shop rule. This is a separate offline investigation. No original database, curated exception, ranking baseline or production rule changed. The scenarios remain incomplete. The previous aggregate still reports 8,973,080 candidate mints.

All 214 conflict cards and 2,136 provisional shop cards matched distinct Apollo collection IDs. The 18 disputes split into 15 gift keys, one offline draw, one mixed sale and gift and one shop event with unresolved choice. Hold a further 12 provisional keys (118,791 mints) under the description scenario. That leaves 8,854,289 candidates. Splitting reused events changes rankings and rolling comparisons even without changing this count. The side-by-side results are in the [findings](MEMBER-EVIDENCE.md). Do not silently publish any of the scenarios as paid sales.

#### Reproduce the investigation

These files under `data/raw` are private and closed. Use the frozen copies for reproducibility. Keep every original file read-only, including the local D1 backup. The aggregation, projection and ledger hashes were verified against their previous generations.

| File | SHA-256 |
| --- | --- |
| `shadow-member-evidence-2026-12-18-v1.sqlite` | `30FA485238ABCAD8EE7AE3BC03630936A33B6FC2F7178C5F2259682022809525` |
| `shadow-member-review-2026-12-18-v1.sqlite` | `041024BAFC9E789BCAA3D1C836BA702A2FAAC54B2A9B3408F489C22383BB678C` |
| `shadow-member-impact-2026-12-18-v1.sqlite` | `938F396671CEFD71C641ED01F651C834D6B165E621C87A55717831779C4302BD` |

```powershell
$a = 'data/raw/shadow-aggregate-2026-12-18-v1.sqlite'
$p = 'data/raw/shadow-projection-2026-12-18-v1.sqlite'
$logs = 'data/raw/shadow-events-2026-12-17-v2.sqlite'
$snap = 'data/raw/backups/2026-12-16T04-15-34.489Z/local-d1.sqlite'
$raw = 'data/raw/shadow-member-evidence-2026-12-18-v1.sqlite'
$m = 'data/raw/shadow-member-review-2026-12-18-v1.sqlite'
$i = 'data/raw/shadow-member-impact-2026-12-18-v1.sqlite'
node --import tsx audit/member-impact.mjs --read $m $i
node --import tsx audit/member-holdings.mjs $a $m $p $logs
node --import tsx --test audit/chain-reconcile.test.mjs audit/verify-coverage.test.mjs audit/custody.test.mjs audit/full-issuance.test.mjs audit/aggregate.test.mjs audit/member-review.test.mjs

# Only for a new fetch, start an independent working file.
# $raw = "data/raw/shadow-member-evidence-$(New-Guid).sqlite"
# node --import tsx audit/member-evidence.mjs prepare $a $raw
# node --import tsx audit/member-evidence.mjs fetch $raw

# To rebuild using the original or a fresh, closed evidence file
$newReview = "data/raw/shadow-member-review-$(New-Guid).sqlite"
$newImpact = "data/raw/shadow-member-impact-$(New-Guid).sqlite"
node --import tsx audit/member-review.mjs $a $raw $snap $newReview
if ($LASTEXITCODE) { throw 'Member review failed' }
node --import tsx audit/member-impact.mjs $a $newReview $newImpact
if ($LASTEXITCODE) { throw 'Impact comparison failed' }
node --import tsx audit/member-impact.mjs --read $newReview $newImpact
```

* [Collection evidence](member-evidence.mjs) uses canonical artist, season, member and number records from the sealed aggregation. The public Apollo slug omits artist, so any slug collision stops preparation. Only `fetch` uses the network. It sends public slugs in waves of four with a 140 ms pause. No wallet or private database is sent. It retains attempts and response payloads in the new file. On interruption, resume only the working queue. Change generations to refresh completed evidence. The December 18 UTC capture ran from 05:59:37 to 06:01:53.
* [Member review](member-review.mjs) verifies the aggregation digest, policy fingerprint and exact requested collection ID. `evidence` preserves event IDs, card and event descriptions, announcements, the shared classifier and independent distribution signals. `observations` points back to the original aggregation event IDs for the target cards and control groups. `patterns` records multi-copy and multi-member batch counts. The older cache was used only for comparison. An incomplete queue can yield a partial evidence review but cannot pass the impact stage.
* [Custody](member-holdings.mjs) queries the frozen transfer ledger at the first main-chain bonus log for each named campaign, using the latest prior recipient for each prerequisite token. It compares quantities on the same chain and member, without merging users. It also compares per-card Apollo supply differences against the projection's contract intersections.
* [Impact](member-impact.mjs) rebuilds the original eligible release counts and primary ranking details as a control. It retains v1 token-level eligibility for every unaffected observation, computes address-level changes and recomputes release wallets, member participation, top wallets and chronological baselines. `baseline`, `text`, `events` and `stress` are explicit alternatives. The [read-only report](member-checks.sql) expects no exceptions in its last five statements.
* Curation validation, workspace type checking, 222 workspace tests, the production build, the scoped, full and aggregate checks, the independent wallet comparison and 14 audit tests passed. The new fixtures cover ID mismatch, incomplete evidence, retries, split solo events, overlapping wallets and a holder transfer in the same block before a bonus. Automatic classification and website publication remain deferred.

### Pack verification

Read the [evidence and limits](PACK-EVIDENCE.md) and [per-key register](PACK-REGISTER.md). This is a private Phase 4 comparison through the same four frozen windows. Keep every generation closed and read-only. No Worker, site, D1 data, archive settings, curation or shared classifier changed for this exercise. The new aggregation is sealed with status `incomplete`.

| Private file in `data/raw` | SHA-256 |
| --- | --- |
| `shadow-pack-sources-2026-12-18-v1.sqlite` | `C6EA3D84DF14DDDF888264B4BAC6C44B4EE892C71C8E3A78558627519F8F26F0` |
| `shadow-pack-fill-2026-12-18-v1.sqlite` | `40B3589382ED2D7A12EF4599A3FB569871D1B83793B5F40BBEF95A21374B85D9` |
| `shadow-pack-review-2026-12-18-v1.sqlite` | `6C73C9A422C77312AC84DA857589A74574D0311EF9116F6B18542860A8921582` |
| `shadow-aggregate-2026-12-18-v2.sqlite` | `467C129A0D7BB2E3F39AAAF66255620DB51BB5492B3663765EBF1720BBA3C9C5` |

**Evidence chain.** The [capture](pack-sources.mjs) used only public catalog slugs, card slugs and official post IDs. Captures include source text and retrieval attempts. The mirror resolves the cited post, with ID, canonical URL and account checked. It does not verify that every number on a campaign page is covered by the linked post. Check the exact term and linked graphic in the [review rules](pack-rules.mjs) and register. The frozen responses contain the post text and media references. Images and linked third-party pages are external.

All 183 event pages reconciled by UUID to the earlier member review. The initial pages contained 2,408 entries. For 13 incomplete lists, the union added 168 matching records from the frozen review and 180 supplemental member matches. The [roster check](pack-review.mjs) requires 2,756 distinct cards with the correct artist and season, including 406 outside the old 2,350-card sample. A name is only a lookup hint. Extra cards provide roster context and cannot add eligibility. The 173 distinct validated artist posts cover 178 events. Five other campaigns outside the requested scope lack a matching official reference in this capture. The 91 focus keys, including ARTMS Divine01 347Z, have 61 associated artist posts. The 69 solo catalog events have 64. Store all private evidence outside Git.

**Offline checks.** Use Node 24 at the repository root. The report comparison recomputes the individual single-delivery tests from the immutable baseline in memory. It compares against the saved public register. All checks below leave the frozen generations untouched.

```powershell
$p = 'data/raw/shadow-projection-2026-12-18-v1.sqlite'
$v2 = 'data/raw/shadow-aggregate-2026-12-18-v2.sqlite'
node --import tsx audit/pack-report.mjs --check
node --import tsx audit/aggregate-summary.mjs read $v2
node --import tsx audit/pack-aggregate.mjs compare $v2
node --import tsx audit/aggregate-compare.mjs $v2 $p
node --import tsx --test audit/*.test.mjs
```

**Reproduction.** For a new review with the frozen captures, run the following only with fresh destinations. The comparison uses pinned file hashes, including the original pack review. A new capture or changed rule requires its own reviewed manifest and version. Do not rename a replacement over a pinned source. A replay can differ in file bytes when the toolchain or code fingerprint changes.

```powershell
$check = "data/raw/shadow-pack-review-$(New-Guid).sqlite"
node --import tsx audit/pack-review.mjs $check
if ($LASTEXITCODE) { throw 'Review failed' }
Get-FileHash -LiteralPath $check

# Rebuild the aggregation with the pinned evidence from the table above.
$new = "data/raw/shadow-aggregate-$(New-Guid).sqlite"
node --import tsx audit/aggregate-pairs.mjs $p $new
if ($LASTEXITCODE) { throw 'Pairing failed' }
node --import tsx audit/pack-aggregate.mjs seal $new
if ($LASTEXITCODE) { throw 'Seal failed' }
node --import tsx audit/pack-aggregate.mjs compare $new
node --import tsx audit/aggregate-compare.mjs $new $p
```

Only if independently refreshing public evidence, reserve new paths. These two commands require network access. Results are separate observations and do not automatically replace reviewed references.

```powershell
$a = 'data/raw/shadow-aggregate-2026-12-18-v1.sqlite'
$m = 'data/raw/shadow-member-review-2026-12-18-v1.sqlite'
$z = "data/raw/shadow-pack-sources-$(New-Guid).sqlite"
$f = "data/raw/shadow-pack-fill-$(New-Guid).sqlite"
node --import tsx audit/pack-sources.mjs $m $z
if ($LASTEXITCODE) { throw 'Source capture failed' }
node --import tsx audit/pack-sources.mjs fill $m $a $z $f
```

**Reading the generations.** The report retains `campaigns`, `roster`, `reviewed`, `findings`, `assignments` and the [independent checks](pack-checks.sql) for slots, sizes, cross-number batches, repeated singles, match days and holder cutoffs. The [earlier FCO comparison](pack-affinity.sql) is derived separately. The [aggregation extension](pack-aggregate.mjs) applies only inside the new seal transaction. Follow `pack_version` to the review, baseline and pairing hashes. `pack_policy` preserves the old slug and basis alongside the event ID, new grouping key and hold. Join to `pack_findings` by event key. `policy_inputs` still records the original policy so both fingerprints matter. Only provisional shop cards can change eligibility. Select the previous file to roll back this offline comparison. Website reconciliation and restore testing remain separate.

**Verification.** The new build reproduced all 56,777,006 event pointers and both windows' pair assignments. It preserved 25,679,170 observed supply IDs, 6,790,397 primary pairs, 6,623,700 FCO deductions, all four direct mints to Spin, input seasons and the separate opening and Polygon alternatives. Both artist-wallet comparisons passed. The 90-second estimate holds 358,258 candidates relative to v1 and leaves 8,614,822. The 240-second estimate leaves 8,529,970. All original 18 disputes stay out. The 65 unresolved flagged groups contribute 436,096 to these estimates. Do not publish either scenario as verified demand. Curation validation, type checking, 222 workspace tests, 20 offline audit tests, build, the scoped and full reads, both aggregation reads and independent comparisons passed on Node 24.17.0.

### Historical checkout evidence

**December 18 UTC · Offline supplement to v2.** Read the [checkout findings](CHECKOUT-EVIDENCE.md), [release and Moonshot register](CHECKOUT-REGISTER.md) and [dated observation](checkout-evidence.json). The [recorded product page at 01:19](https://www.youtube.com/watch?v=dgfcKTfy0EA&t=79s) expressly assigns a random member to the ARTMS Divine01 347Z Abstract web offer. This resolves the member-selection question for the filmed route. The evidence does not establish a second distribution channel, the cost of other quantities or per-token payments. Retain the original conflict in sealed v2 and keep all 28,530 units outside member-choice demand. There is no change to the baseline or either Spin window.

All 65 other keys remain provisional. The [checkout comparison](checkout-review.mjs) binds to the sealed v2 aggregate, pack review, artist post capture, member review and earlier impact report. It compares all 366 cards in 44 unresolved campaigns, the five recorded-offer cards, the five-card Moonshot 320Z companion and five control groups. The [SQL](checkout.sql) uses immutable attachments and temporary tables in memory. It reproduces the prior per-size delivery counts and the 65-key hold scenario. The separate joint sensitivity holds 320Z as well, reducing ARTMS by another 3,180 candidates and two addresses. Its combined count is 8,175,546 at 90 seconds. No candidate or ranking changes follow automatically from a statistical fit.

| New private file in `data/raw` | SHA-256 |
| --- | --- |
| `shadow-checkout-sources-2026-12-18-v1.json` | `577372340CFC6CBD5D9CA7E1068F9C7B83F0DB484F967DCD2B6E5C1D68A7379D` |
| `shadow-checkout-routes-2026-12-18-v1.json` | `C909FA1914539840BB54756C5800AF0ABCACAA3EC9416E10AB9675F3E4CCCA69` |
| `shadow-checkout-review-2026-12-18-v1.json` | `A325691F46F59DADAE4C9D0812B81FF4BA3DAC42ABACB00C5584867A22467ED6` |

**Replay without network access.** Keep all generations read-only. Run the [pack checks](#pack-verification) as before, then the commands below. The report has aggregate counts only. It pins input and implementation digests. The public register is reproducible from the pinned report. The video and reference links remain external. Checking the recorded terms against playback is a separate human review.

```powershell
$report = 'data/raw/shadow-checkout-review-2026-12-18-v1.json'
node --import tsx audit/checkout-review.mjs check $report
node --import tsx audit/checkout-register.mjs --check
node --import tsx --test audit/*.test.mjs

# Optional fresh output from the frozen sources
$new = "data/raw/shadow-checkout-review-$(New-Guid).json"
node --import tsx audit/checkout-review.mjs build $new
if ($LASTEXITCODE) { throw 'Checkout comparison failed' }
node --import tsx audit/checkout-review.mjs check $new
```

**Network capture is separate.** The [source collector](checkout-sources.mjs) accepts `capture NEW_JSON` for current public storefront listings, first redirects and archive summaries. The `follow NEW_JSON` command reads the pinned first-hop file, even if a newer capture exists. It inspects only the reviewed redirect destinations. New evidence needs a separately reviewed binding. No sign-in, customer lookup, order or payment request was made. Archive errors and unresolvable links remain gaps. The reported 347Z terms came from the independent recording.

**Checks passed.** Node 24.17.0 passed data validation, type checking, 222 workspace tests, 25 audit tests, build, both frozen aggregation comparisons, scoped and full issuance reads, member impact, the pack register, the new comparison and checkout register. Tests cover incorrect event IDs and rosters, random-number versus random-member labels, URL limits, archive errors, conditional probabilities, first-batch selection and joint offers. Keep the website and Worker on their existing rules pending release verification and rollback tests.

### Versioned website shadows

**December 18 UTC.** The [website comparison](WEBSITE-SHADOWS.md) excludes all 65 unresolved groups from the selected member-choice scenario. It leaves their supply visible and retains the evidence needed for later review. All prior generations remain frozen. This is a local D1-compatible read model. There was no Cloudflare access, production restore, push or deployment.

The private bundle is `data/raw/shadow-sites-2026-12-18-v1/`. The three generation files, manifest and verification reports are immutable. The only switching state is an append-only local selection history. Use the selector for historical reads. A plain D1 binding would use the live accounting queries without the historical marker. Do not import the local files into a live Worker.

| Private SQLite file | SHA-256 |
| --- | --- |
| `data/raw/shadow-site-facts-2026-12-18-v1.sqlite` | `8C282B0BA23AAC6CF57A169573B38CE5E958097497E07072F5D414DE8516B0DB` |
| `data/raw/shadow-site-template-2026-12-18-v1.sqlite` | `7A761938CB6B07499EB2AF598A16E30B57A03AA3C66543D44C81685D87643447` |
| `data/raw/shadow-site-seasons-2026-12-18-v1.sqlite` | `CA7E8008F4CA2B2852520E26A60431E6845FB6DBAB129CDEB3394C8491EB98A7` |
| `baseline.sqlite` in the bundle | `D8401CA3A3957A45BE2CD38FD679FCAE216F545F91CF189BB4E1CE607E70398F` |
| `exclude65.sqlite` in the bundle | `F221E32D5D0BC7A9697832C1980D6A2C2B20C5B0F70F1F1A9CF63E0FF5318BE4` |
| `joint.sqlite` in the bundle | `F09E6B6A05E15914CF3147DD4B0D5FF152A1A2D72A973F342E1D3874C5CED443` |

**Read-only checks.** Run from the repository root under Node 24. The verification command reruns the website queries against the sealed alternatives and checks the recorded results in `checks.json`. The example round retains 3,198 supply observations and has zero eligible mints under the selected scenario. Query arguments are JSON.

```powershell
$sites = 'data/raw/shadow-sites-2026-12-18-v1'
node --import tsx audit/site-selector.mjs status $sites
node --import tsx audit/site-verify.mjs $sites
node --import tsx --test audit/*.test.mjs
$r = node --import tsx audit/site-selector.mjs query $sites getRoundDetail '"artms-binary01-dco-321z"' | ConvertFrom-Json
$r.manifest
$r.value.round
$r.value.eligibleMints
```

**New comparison and repeatable rollback.** For a fresh build with the pinned template and inputs, reserve a new directory. The template is copied exclusively and checked before any seal transaction. No selection can reference a partial build. On Windows this selector uses same-volume hard links for atomic creation of small receipt files. The sandbox denied link creation in the first attempt. Both drills passed with permission for this local operation. Abandoned drafts are ignored. The two reports `rollback-6.json` and `rollback-12.json` show identical query digests on return. The second drill left `exclude65` active at sequence 12.

```powershell
$newSites = "data/raw/shadow-sites-$(New-Guid)"
node --import tsx audit/site-build.mjs $newSites
if ($LASTEXITCODE) { throw 'Build failed' }
node --import tsx audit/site-verify.mjs $newSites --record
if ($LASTEXITCODE) { throw 'Query reconciliation failed' }
node --import tsx audit/site-rollback.mjs $newSites
if ($LASTEXITCODE) { throw 'Rollback drill failed' }
node --import tsx audit/site-selector.mjs status $newSites
```

The [selector](site-selector.mjs) also accepts `select DIR baseline`, `select DIR exclude65`, `select DIR joint` and `rollback DIR`. Each switch appends a receipt. Rollback selects the immediately preceding version. Re-selecting the same head has no effect. The [drill](site-rollback.mjs) tests interruptions before committing a selection, a stale writer, concurrent readers and two returns to prior query results. This tests local switches only.

The [facts](site-facts.mjs), [template](site-template.mjs) and [seasonal comparison](site-seasons.mjs) can each be rebuilt with `node --import tsx audit/site-NAME.mjs NEW.sqlite`. Each takes a new destination. The latter two bind to the frozen facts. The [bundle builder](site-build.mjs) pins the originals by digest. Compare rebuilt hashes before changing any input binding in a later generation. A changed schema, curation or evidence source requires a new comparison.

**Verification.** Both artists passed local queries for overview, round detail, member matrix, member detail, earnings inputs, events, Spin analytics and seasonal cutoffs. Every version retained 1,012 rounds and 22,370,976 supply units. V2 and the 65-key exclusion reproduced the frozen primary and stress rankings. Two drills replayed 12,586 SQL reads per full query pass. Node 24.17.0 passed curation validation, type checking, 222 workspace tests, 31 audit tests and the production build. Historical wallet checks stay unverified for sharing. The sources still have unresolved interpretations. The release comparison is complete for these versions only.

### Isolated Worker handoff

The following records the first rehearsal. For the updated cutoff definitions, queue budgets, drill results and commands see [seasonal reconciliation and sustained queues](#seasonal-reconciliation-and-sustained-queues).

**December 18, 2026 UTC · Local rehearsal only. Hold the live switch.** The built Worker's scheduled handler and health route ran against disposable Miniflare storage. The original 0016 backup, all historical sources and the three [website versions](WEBSITE-SHADOWS.md) stayed read-only. Neither archive variable was set for the rehearsal. The local R2 bucket stayed empty. The Worker had no production bindings, credentials, routes or network passthrough. No deployment, push, remote D1 operation or scheduler change took place.

#### Repeat offline

Use Node 24 from the repository root. Both commands use the current build in `apps/web/dist/server`. The [local harness](worker-local.mjs) holds the modules fixed across restarts, uses the installed Miniflare compatibility date of November 17 (project config November 23), and provisions a fresh local database and bucket for each restore. It identifies the target in its own new directory using a probe table, closes workerd, flushes that disposable database and verifies the source and copy hashes before restarting. It removes only its own scratch directory. This procedure depends on the installed local D1 storage layout. It cannot restore a Cloudflare database.

```powershell
$env:WRANGLER_LOG_PATH = (Resolve-Path -LiteralPath 'data/raw').Path
$env:WRANGLER_SEND_METRICS = 'false'
npm run build
if ($LASTEXITCODE) { throw 'Build failed' }
node --import tsx audit/worker-migration.mjs
if ($LASTEXITCODE) { throw 'Migration or restore failed' }
node --import tsx audit/worker-handoff.mjs
if ($LASTEXITCODE) { throw 'Handoff or recovery failed' }
node --import tsx --test audit/*.test.mjs
```

The two expected scheduled errors in the handoff drill are `drill_publish_stop` and `Base checkpoint changed at 71792096`. Investigate any other error. The exit code and final digest matter. Empty queues alone do not establish success.

* [Migration](worker-migration.mjs) checks `data/raw/backups/2026-12-16T04-15-34.489Z/local-d1.sqlite` against SHA-256 `596a6d7f622ccc401341f910c1a196f8e8e918d78732346a537583cd06c9e6f4`. Each migration and its journal entry share one D1 batch. The drill pauses at 0019, restores to a separate binding, finishes 0020–0022, checks a no-op rerun, restores 0022, then restores 0016 and repeats the full upgrade. All ten [legacy query](reconcile.sql) results retained digest `31118f410a4b07c4b56c16e57dd90b4e062104c3cc98066bb7ceb33b6c5565fb`. The 13,794 cards with 21,496,964 mints and 824 releases with 21,005,719 mints were unchanged. This checks preservation, including old discrepancies. The backup lacks a Base cursor and was never used to start ingestion.
* [Handoff](worker-handoff.mjs) uses a separate, deliberately narrow 0016 fixture. It seeds the selected roster, a simulated checkpoint at 71,790,000 and the 14 still-unmatched Spin inputs within 90 seconds from v2. The boundary block has no transfers. The drill checks the prior timestamp and anchors the guard with its recorded block hash and incomplete flag. An independent overlap case simulates an older publisher partway through block 71,790,006. The new Worker retains a preexisting marker and ingests the remaining two mints and one Spin exactly once across two scans. A backup with the wrong digest is rejected.
* **Recovery** injects a temporary metadata 404 and stops the D1 publication transaction after applying supply. At block 71,792,096 there were 174 applied, 200 pending and 26 ignored mints, with 223 queued Spin inputs. A replacement checkpoint hash halted ingestion without changing the cursor or primary facts. With canonical headers restored, the saved database resumed in a fresh Worker. A second cold restore and two concurrent ticks left the result unchanged. A clean replay starting back at 0016 independently reproduced the result.
* **Convergence** covers 13 primary tables, including event identities, both ledgers, card days, release links, member rows, rankings, Spin outcomes and seasonal wallet rows and cutoffs. The digest excludes processing clocks and retry fields. Both runs produced `e6cd9e9f693e78a97812a7a3f54d53466bba23a9b94dfca777fce52deddda335`. All ten [post-publication checks](live-reconcile.sql) returned zero exceptions. The first rehearsal had four inconsistent accent colors and eight differences in recorded Spin input supply. A publication retry now verifies and finishes the existing checkpoint before scanning or processing another page. A later mint fills a missing collection accent. The live matcher also orders same-second events by block and log position. Legacy inputs lacking a block require a strictly earlier timestamp. Synthetic regressions cover backwards matches within and between blocks.

#### Frozen extension and comparison

Keep `data/raw/phase4-worker-2026-12-18-1797622320554/` private and read-only. The stopped v2 transfer ledger and the new exclusive copy matched SHA-256 `d4cd810f2262f6fb9bc7427c745cf0e9c0ff4055a69da1c322cf4cf80b6ff903` before scanning. The original retained that digest afterwards.

| File | SHA-256 |
| --- | --- |
| `events.sqlite` | `21cbcf7c4ca55ae20136cd7e7b7d4b1e7706da24c1a0fa2fb5c4a99f7341423f` |
| `comparison.sqlite` | `f5f3826bdc865ca03b3f51e3822b45cdb8812947798bc174f5282649760f4692` |
| `metadata.sqlite` | `13abc54c76bd05a25e8089182c70fe3e9ece5987dffae6da4ec9b7358a54b8ca` |
| `fixture.json` and independent rebuild `fixture-check.json` | `a37f7b29df69e9057633cfbba807e8f039770f63457615c8cafc5485afd6bdca` |

Only the new copy was extended. Public Base RPC returned finalized height 72,154,654. A bounded `history-scan --resume` used `--source base --from 71790001 --to 71814000 --stream all --chunk 6000 --workers 2`. A repeat verified ten checkpoints with zero new pages. The last header was December 18 at 00:19:35 UTC, hash `0x4588f2878c6449a2ba79fcd7c5c579db46f201422389957e75240dc4729f9bed`. The extended ledger contains 68,991,975 transfers. [Chain comparison](chain-reconcile.mjs) now reports all Base streams through the furthest receipt. The new comparison has 12 continuous coverage rows, zero [exceptions](chain-reconcile.sql) and status `incomplete`. None of these 4,507 mint IDs had a prior mint in the checked ledger. All remain unresolved as to economic origin. The preceding 3,078 and 11 overlaps and 472 pending Polygon cases are unchanged.

The new [metadata queue](projection-metadata.mjs) used `prepare-tail EVENTS PROJECTION NEW`, then `fetch QUEUE 4507 16`. Two transient failures resolved on retry. Only public token IDs were requested from COSMO. Earlier sacrifices use the frozen card mapping. The [fixture builder](worker-evidence.mjs) verifies SHA-256 bindings, migration history, all streams, counts, finality, the pinned comparison and the selected incomplete website scenario. It refuses repeated mints in this sample. Use `node --import tsx audit/worker-evidence.mjs "data/raw/worker-$(New-Guid).json"` for another offline extraction. New scans require another stopped copy, fresh comparison and metadata paths and a separate review of the exact evidence bindings. Do not resume a frozen file.

| Bounded replay over 24,000 blocks | Result |
| --- | --- |
| 8,630 Transfer logs | 4,507 mints, 2,844 Spin inputs and 1,279 other transfers buffered |
| Supply reconciled by UTC card day and recipient | 4,263 tracked, 244 other-artist mints marked ignored |
| Probable rewards compared with the independent 90-second replay | 2,442 exact input and output links, including three carried across the boundary. Zero cross-season pairs in this sample |
| Seasonal FCO supply | 3,808 mints, 2,437 probable rewards, 1,371 member-choice candidates (817 tripleS, 554 ARTMS). Five other rewards never entered that candidate set |
| Broader live seasonal cutoff | 1,768 entries. The extra 397 reconcile by member, season and wallet to 368 unverified digital and 29 physical Double mints |
| Drain time at the default 400-token cap | 190 clean scheduled calls, or 190 more after the injected failure. A single 80-minute sample loaded all at once cannot establish sustainable throughput |

**Cutover limits.** The replay serves recorded RPC and normalized COSMO responses. Apollo, Gravity and external lookups were unavailable. The 368 unverified entries include 303 tripleS Double and 65 ARTMS Motion mints. Do not merge the live cutoff with the historical candidate series or infer official eligibility. Preserve paired Units in their separate live scope. Reconcile definitions and wallet seeds first. The old snapshot and this bounded fixture do not constitute a complete production backup. The historical website remained sealed, unverified and separate. Health stayed HTTP 503 on the missing or stale checkpoint even after queues drained. Trade settlement, delayed outcomes outside the window, long-term throughput, cloud quotas and private production restore remain untested here.

For a separately authorized future rollout follow [the switch procedure](#before-enabling-the-new-worker) and [the archive restore drill](#recovery-drill). Freeze the exact Worker artifact, D1 journal and snapshot, chain hashes including partial-block evidence, pending work, unapplied outcomes, archive heads and referenced private objects together. Prove continuity to the actual paused head, check wallet unions and held releases and compare original and restored reads before switching. Hold ingestion on any discrepancy. Keep only one publisher. To roll back, stop the new publisher, save the failed generation and restore the matching prior artifact, database and objects in isolation. Reconcile the intervening range before resuming. A code rollback alone leaves the database ahead. Neither production switch nor rollback was exercised here.

Node 24.17.0 passed curation validation, type checks, 225 workspace tests, 34 audit tests, the build and Git whitespace checks. The frozen website query digests, issuance, projection, both aggregate comparisons, member impact, pack and checkout checks also passed.

### Seasonal reconciliation and sustained queues

**December 18 UTC · Local only.** See [the evidence, scope comparison and load tests](SEASONAL-REPLAY.md). Keep the historical website, original backup, previous Worker fixture and all earlier files read-only. Neither archive switch is enabled in the new drills. The live deployment and both production bindings were untouched.

The 397 additional credits represent 52 addresses. They consist of 301 tripleS Winter Hope mints, 65 ARTMS Motion mints, two tripleS Pass+ gifts and 29 physical Double scans. The revised wider cutoff retains the 366 shop-associated mints and 29 scans with the frozen evidence, excluding the two gifts. It totals 1,766. When Apollo is unavailable it holds all 368 unverified digital mints and totals 1,400. In both cases the independent historical member-choice estimate remains 1,371 for this interval. Supply remains 4,263 tracked mints. This is a local rule comparison. Do not infer purchases, checkout terms or official leaderboard standings.

| New private file in `data/raw` | SHA-256 |
| --- | --- |
| `shadow-seasonal-evidence-2026-12-18-v1.json` | `a38dfb9f1c1b75895cf289beae498cb81d849705ca2461e4d3e762e742372b43` |
| `shadow-seasonal-seed-2026-12-18-v1.sqlite` | `b2b52412e97e8a301b79c04d82815b669352da1349b4f373b3040cbfa8a21d14` |

Keep both frozen. The first contains 36 card-level responses and a binding to the original fixture. The second reconstructs 2,526,423 wallet balances and all 220 historical cutoffs under the selected member-choice rules. It references wallet IDs from the sealed v2 aggregation. The selected site itself has no wallet seed. **Do not feed this file to the broader live writer.** Verify coverage per artist, season and member before any future merge. A distinct count cannot be carried forward by adding counts.

Run offline with Node 24 and the original frozen inputs. The local harness never reads remote bindings. Run the build before the Worker scripts and let each command finish successfully before continuing.

```powershell
$env:WRANGLER_LOG_PATH = (Resolve-Path -LiteralPath 'data/raw').Path
$env:WRANGLER_SEND_METRICS = 'false'
npm run build
node --import tsx audit/seasonal-evidence.mjs check data/raw/shadow-seasonal-evidence-2026-12-18-v1.json
node --import tsx audit/seasonal-seed.mjs check data/raw/shadow-seasonal-seed-2026-12-18-v1.sqlite b2b52412e97e8a301b79c04d82815b669352da1349b4f373b3040cbfa8a21d14
node --import tsx audit/seasonal-impact.mjs
node --import tsx audit/worker-migration.mjs
node --import tsx audit/worker-handoff.mjs
node --import tsx audit/worker-throughput.mjs
node --import tsx --test audit/*.test.mjs
```

To rebuild the seed use `node --import tsx audit/seasonal-seed.mjs build "data/raw/seasonal-$(New-Guid).sqlite"`. Only for an independent new public collection review, `node --import tsx audit/seasonal-evidence.mjs collect "data/raw/seasonal-$(New-Guid).json"` requests the specific public slugs. Check the digest and compare the evidence before adopting a new generation. The [impact check](seasonal-impact.mjs) and [throughput comparison](worker-throughput.mjs) use the frozen review.

The default mixed tick now lends up to 65 mint lookup slots to the original 15 Spin slots. It caps combined mint and Spin lookups at 415. It fills reserved, ready mint retries before taking the next Spin supply snapshot. Recovery from a failed publication still runs at the old checkpoint. Seasonal wallet markers now correspond to actual credits, and the first Spin outcome timestamp uses the earliest event across pages. The [seasonal SQL](seasonal-checks.sql) checks active wallet distributions, distinct counts, cutoff quantities, top shares and ranks independently.

Sustained replay clears each of the 80 normal arrivals. After the induced input delay, five missed calls and the expected `drill_catchup_stop` at 36, it catches up by tick 41. Doubling arrivals drains by the end. Tripling them needs nine extra ticks. The normal, interrupted and accelerated tests compare all primary tables after excluding processing fields and the changing Spin input supply observation. The fixed-batch handoff comparison retains that observation. These tests cover the bounded interval only. The network, full historical wallet workload and production capacity are outside the local timing model.

**Current verification.** The fixed-batch handoff without Apollo completed in 36 clean calls, or 36 more after the injected publication failure. It paused at 71,792,096 with 231 applied, 138 pending and 31 ignored mints, and 158 queued Spin inputs. Its clean and restored digest is `6a72b1aa7d1c9c1dbffe52f398378d2980b49a556627604fd27a3211aa2ed724`. The four sustained runs with the frozen review have primary digest `ae37a42899e90142ac81b0ffa8bb8298ddd6271b10d82e6a8a19885bb165cac7`. These digest scopes differ. A local connection reset interrupted one bulk verification during concurrent checks. A fresh complete run passed. Node 24.17.0 passed curation validation, type checks, the build, 236 workspace tests, 35 audit tests and Git whitespace checks. The frozen historical checks and 0016 migration rehearsal passed independently.

### Full seasonal wallet population

**December 19 UTC · Phase 4 local checkpoint.** Read [the seed comparison, timing results and limitations](BROAD-SEED.md). Two independent wallet seeds cover the original historical windows through Base 71,790,000. They are seasonal-only SQLite databases built with migrations through 0022 and have no ingestion cursor. Their manifests are sealed with status `incomplete`. Never deploy or seed a live writer with either database. The original member-choice seed and all earlier sources stayed read-only.

The reviewed seed contains 3,007,848 wallet rows, 603,005 distinct addresses, 10,921,566 Objekt credits and 531,643 grid credits. It covers 224 member-season summaries. The extra four Cream01 members received shop-associated random packs. They remain outside the narrower comparison. The first two v1 builds stopped at the previous 220-summary check and rolled back, leaving empty schemas. Preserve those attempts. Use only v2. The new card evidence has 1,363 exact matches and 13 Unit slugs with no Apollo record. Paired Unit eligibility uses resolved roster codes. All 65 held groups, the earlier 25 holds and the 18 conflicts remain excluded.

| Private file under `data/raw` | SHA-256 |
| --- | --- |
| `shadow-broad-evidence-2026-12-19-v1.sqlite` | `200897c210ba0f42f7c782c645f52d7618d33491d248686b650f02adef09086a` |
| `shadow-broad-2026-12-19-before-v2.sqlite` | `ff44c1252794a0c020e0f44e5627ef8d5434283dde2618c4d3f345469aa42417` |
| `shadow-broad-2026-12-19-reviewed-v2.sqlite` | `913947213b90ca3a270f366408a99493318cf118f049a7bf999e8e0f0fc9f919` |
| `shadow-broad-throughput-before-2026-12-19-v1.json` | `d954208ea7b4ecb81854ba11938bfdfae3fb1cfa6b9c76da26b69fbf8a9564e0` |
| `shadow-broad-throughput-reviewed-2026-12-19-v1.json` | `4991ab2533bc000e90b5006cd01f1385a08c733b3856c9bf8d5ce7f83e45df95` |

**Offline verification.** Use the existing Node 24 dependencies and run each command successfully before proceeding. The [builder](broad-seed.mjs) checks digests and scope. The [comparison](broad-compare.mjs) verifies the complete reviewed wallet set from the control plus independently recounted changes. The [Worker drill](broad-throughput.mjs) verifies a source and copy before each cold start. The scripts write reports only under fresh names. The full-population scripts take longer than the earlier empty-wallet baseline. The restart test expects the error `drill_catchup_stop` on call 36.

```powershell
$env:WRANGLER_LOG_PATH = (Resolve-Path -LiteralPath 'data/raw').Path
$env:WRANGLER_SEND_METRICS = 'false'
npm run build
node --import tsx audit/broad-seed.mjs check before data/raw/shadow-broad-2026-12-19-before-v2.sqlite ff44c1252794a0c020e0f44e5627ef8d5434283dde2618c4d3f345469aa42417
node --import tsx audit/broad-seed.mjs check reviewed data/raw/shadow-broad-2026-12-19-reviewed-v2.sqlite 913947213b90ca3a270f366408a99493318cf118f049a7bf999e8e0f0fc9f919
node --import tsx audit/broad-compare.mjs
node --import tsx audit/broad-reads.mjs
node --import tsx audit/broad-throughput.mjs before "data/raw/broad-control-$(New-Guid).json"
node --import tsx audit/broad-throughput.mjs reviewed "data/raw/broad-reviewed-$(New-Guid).json"
node --import tsx --test audit/*.test.mjs
```

**Fresh builds and changed evidence.** Use `node --import tsx audit/broad-seed.mjs build reviewed "data/raw/broad-$(New-Guid).sqlite"` or substitute `before` to withhold the 36-card supplement. Both use the pinned evidence and require new paths. The earlier generation simulates missing evidence at the same boundary. To investigate new public metadata separately, prepare a new private file with `node --import tsx audit/broad-evidence.mjs NEW.sqlite` and use `node --import tsx audit/member-evidence.mjs fetch NEW.sqlite 1376` only on that new queue. The scripts send only public slugs to Apollo. Review responses, identities, coverage and the change in assumptions before pinning new inputs in another generation. Never resume a frozen queue.

**Results.** The 36-card supplement accounts for 22,692 earlier credits and 366 in the extension. The D1 simulations start from separate checked copies, use the exact old boundary and open Spin inputs, then replay every recorded transfer with the matching evidence. They do not change the selected website or patch a published balance. The control ends with primary digest `9d306c5698208b087ef781ec407b9b5ee402b794967d7f2ec27bd163d5cb4c19`. All four reviewed schedules end with primary digest `80fa87ee70a5cccc6c66e6962d3eb234b2df5f1abf2185d6434cd70fc150b322` and wallet digest `c1756be8ad77cdbb1fe0690bc3409c24c121d45a144717d6ea9e7fc82d15f97a`. The post-replay totals are 3,008,762 wallet rows, 10,923,332 Objekt credits and 531,689 grids. The timestamp-dependent Spin input supply observation is compared separately. All 2,442 reward links matched.

Normal and double-rate arrivals cleared by the last tick. The interrupted run caught up at 41. Triple rate left 605 mints and 684 Spins for nine additional ticks. The [local read probe](broad-reads.mjs) measured 175,756 rows in the wallet queries for a tripleS Divine02 refresh and 552,085 for tripleS Atom02. Measure actual cloud limits and investigate reducing repeated full-season counts before extrapolating. Only seasonal wallets have their historical population in this rehearsal. The live release, trade and event ledgers start with the bounded fixture.

**Safety and checks.** The original and new sealed files remain private. No deployment, push or production access occurred. Both archival switches stayed off in the full-population drills. Node 24.17.0 passed curation validation, type checks, the build, 236 workspace tests and 38 audit tests. The previous checks, including the historical comparisons, migration, handoff and smaller throughput baseline, remain separate.

### Seasonal read optimization and overload

The measurements in this section use the earlier 80-input limit. See [sustained triple-rate queues and recovery](#sustained-triple-rate-queues-and-recovery) for the current allocation and replay checks.

**December 19 UTC · Local only.** Read [the read comparison and overload results](SEASONAL-READS.md). No schema change or new seed is needed for a reconciled wallet population. Both v2 seed hashes and the original Worker fixture hash matched after the run. Every replay used a disposable local D1 and R2 with intercepted outbound traffic and both archive switches unset. No deployment, production operation or push took place.

The [projection](../apps/web/src/lib/server/seasonal-projection.ts) reads changed wallet balances by primary key and merges their positive increments into the affected top-50 lists. Positive Objekt and Grid membership is counted independently. Unchanged members still participate in ranking. One lease-fenced D1 transaction per season now includes wallet increments, per-token markers and all cutoff changes. A failed cutoff write rolls back that season. A committed marker set prevents a second increment if the response is lost. The bounded path requires verified starting totals. A visibly incomplete member seed stops publication. Missing summaries and interrupted writes from the old split path can require a targeted recount.

Before any handoff, verify all wallet-backed summaries on a stopped copy using [seasonal-checks.sql](seasonal-checks.sql), plus the expected scope and complete wallet digest. An empty ledger or a lower-tail discrepancy cannot be validated from a top-50 prefix alone. For a prior correction, partial seed or changed classification, keep the failed state and restore the corresponding verified generation for replay. Keep closed seasons closed and never combine a member-choice seed with a broader cutoff.

**Offline checks.** Run from the repository root under Node 24, using fresh report paths. Build first and stop on any unexpected failure. The [full population commands](#full-seasonal-wallet-population) still verify the seed files. The original four-schedule reports remain frozen. The updated reviewed run also tests sustained overload and a failed cutoff write.

```powershell
$env:WRANGLER_LOG_PATH = (Resolve-Path -LiteralPath 'data/raw').Path
$env:WRANGLER_SEND_METRICS = 'false'
npm run build
node --import tsx --test audit/seasonal-projection.test.mjs audit/seasonal.test.mjs
node --import tsx audit/broad-reads.mjs "data/raw/seasonal-reads-$(New-Guid).json"
node --import tsx audit/broad-throughput.mjs before "data/raw/seasonal-control-$(New-Guid).json"
node --import tsx audit/broad-throughput.mjs reviewed "data/raw/seasonal-reviewed-$(New-Guid).json"
node --import tsx --test audit/*.test.mjs
```

Expected errors in the reviewed run are `drill_overload_cutoff_stop` and `drill_catchup_stop`. The first aborts cutoff publication on call 11 during 14 consecutive fourfold arrivals. The drill checks unchanged wallet sums and no committed credit marker on the interrupted applied batch, restores in a fresh Worker and resumes while the head continues advancing. Source time reaches minute 56 after 14 calls. Normal arrivals continue through minute 80. Peak unfinished counts were 854 mints and 940 Spins. Oldest work reached 1,600 seconds. The queues cleared by minute 78 without any idle drain. Sustained triple-rate arrivals still required nine more ticks after arrivals stopped.

**Verification.** Local D1 counted 23,412 wallet rows read in the combined 15 full-roster projections, down from 3,158,912. No full aggregate fallback ran in that probe. The scheduled result reports `seasonalWalletRowsRead` for wallet lookups, top lists and recounts. The normal 80 calls reported 45,447 reads in that scope. These counters exclude other stages, small summary and presence reads and writes. For the reviewed fixture the primary digest remained `80fa87ee70a5cccc6c66e6962d3eb234b2df5f1abf2185d6434cd70fc150b322` across all five schedules. The control retained `9d306c5698208b087ef781ec407b9b5ee402b794967d7f2ec27bd163d5cb4c19`. The [independent oracle](broad-oracle.mjs) checked the full final wallet set. Processing-time input supply is still schedule dependent and is reported separately. The earlier migration, fixed-batch recovery, small throughput, seed, reclassification and historical checks passed. Node 24.17.0 passed curation validation, type checks, the build, 236 workspace tests and 45 audit tests.

Keep the private reports under `data/raw` read-only. Fresh timing measurements can vary across runs.

| File | SHA-256 |
| --- | --- |
| `seasonal-reads-2026-12-19-v1.json` | `db973752e086f7c8b6eed25c503ac25e69d49066c28dc77f27fb0442a80caa9e` |
| `seasonal-load-before-2026-12-19-v1.json` | `d4689d81b3367319c2b9346fc9f81aee90ca5156845279dbe5face5a37149846` |
| `seasonal-load-reviewed-2026-12-19-v1.json` | `f1c54157d14c55aac0423fdf9dc911f49ff3f740a95a2d19cdd2522dc8e0addf` |
| `seasonal-load-reviewed-2026-12-19-v2.json` (final repeat) | `384a240200cbb4c08a9f2cded2dcf03286ae3ebc542ff8e908915862330073c2` |

### Sustained triple-rate queues and recovery

**December 19, 2026 UTC · Isolated Worker only.** The [previous triple-rate run](SEASONAL-READS.md#sustained-overload) finished the last arrival with 605 unpublished mints and 684 unprocessed Spins. It needed nine more calls. The [arrival driver](worker-throughput.mjs) admits the same 80 recorded minutes in 27 calls, with three source minutes per call and two in the last one. These groups contain 77 to 121 Spin inputs each. The old limit of 80 left unused mint slots while the corresponding rewards waited for their inputs.

**Queue allocation.** At the configured 400-token cap, the [scheduler](../apps/web/src/lib/server/live-sync.ts) keeps the 415 combined mint and Spin metadata slots, the 40-input Spin-only limit and the 80-input share under heavy mint demand. A complete capture can admit up to 160 inputs in a mixed call. The second page borrows only spare slots. A bounded count on the pending index first checks whether everything fits. Under contention, only fresh or due mints that can already proceed reserve space beyond the guaranteed mint allocation. An output waiting for a queued input cannot crowd that input out. With 160 inputs, at least 255 mint slots remain. Unused Spin slots go back to mints up to the 400-token cap.

The Worker still takes reserved ready retries before observing Spin input supply. It records the selected Spin inputs in one lease-fenced batch and checks mint readiness again before fetching fresh metadata. Input lookup waves, mint lookup waves, schema, cron and archive settings are unchanged. An initial trial also lent the extra slots on a partial block. A temporary 404 then changed the supply recorded on the clean and restored paths. Keeping the original allocation on partial captures restored exact agreement in the [bulk drill](worker-handoff.mjs). Clean ingestion took 24 calls, down from 36. Recovery needed 24 calls after the failed publication. Both paths produced `efb1828f4b727dcac649d892c564113a4ed092281cf3dc598d94bc8c0a7513bd` across 13 tables, including input supply. The changed hash at 71,792,096 still halted the Worker without changing its state.

**Restart at triple rate.** Call 6 returns a temporary metadata 404 for an unpaired seasonal mint. On call 7 the reserved retry commits. A trigger aborts the 81st Spin insert. The processed input count must stay unchanged, with the input queue intact and the one applied mint still awaiting its wallet credit. The harness closes workerd, takes a checked backup and restores it on a fresh local binding. Call 8 sees a later head but publishes only that mint at the saved checkpoint. It must make zero token metadata requests, leave the cursor, block completeness and both pending queue sizes unchanged, and commit exactly one credit marker. Triple-rate arrivals continue through the last call.

**Offline verification.** Use Node 24 at the repository root. Repeat the [seed checks](#full-seasonal-wallet-population) for both original v2 files. Use new report names every time. The Worker runs with intercepted outbound requests, fresh local D1 and R2 storage, and both archives disabled. Stop on an unexpected error or nonzero exit.

```powershell
$env:WRANGLER_LOG_PATH = (Resolve-Path -LiteralPath 'data/raw').Path
$env:WRANGLER_SEND_METRICS = 'false'
npm run validate:data
npm run typecheck
npm test
npm run build
node --import tsx --test audit/*.test.mjs
node --import tsx audit/worker-migration.mjs
node --import tsx audit/worker-handoff.mjs
node --import tsx audit/worker-throughput.mjs
node --import tsx audit/broad-reads.mjs "data/raw/queue-reads-$(New-Guid).json"
node --import tsx audit/broad-throughput.mjs before "data/raw/queue-control-$(New-Guid).json"
node --import tsx audit/broad-throughput.mjs reviewed "data/raw/queue-reviewed-$(New-Guid).json"
```

Expect `drill_publish_stop` and the changed checkpoint in the fixed handoff, then `drill_catchup_stop` and `drill_spin_page_stop` in the two sustained suites. The reviewed full-wallet run also forces `drill_overload_cutoff_stop` twice. The earlier fourfold arrival schedule is unchanged. A sixfold burst of nine calls now exercises the 15-minute threshold and a failed cutoff write with both queues occupied on call 7. Each burst returns to one source minute per call while work is still queued. The rollback checks cover wallet sums, per-token credit markers and publication at the saved checkpoint.

**Results with the full seasonal wallet population.** Both queues cleared on **all 27 triple-rate calls**. With the injected failure the restored Worker kept the cursor at 71,796,301 with 201 pending mints and 104 queued Spins during call 8. Both queues cleared by call 12, at source minute 36. Every schedule finished at 71,814,000 with a complete block and zero additional drain calls.

| Reviewed schedule | Clear opportunities / total | Peak unfinished mints / Spins | Oldest work in seconds | Peak token requests | First clear source minute after restart |
| --- | ---: | ---: | ---: | ---: | ---: |
| Normal | 80 / 80 | 0 / 0 | 0 | 190 | — |
| Delayed input, five missed calls and publication stop | 64 / 80 | 249 / 156 | 482 | 403 | 38 |
| Double | 40 / 40 | 0 / 0 | 0 | 287 | — |
| Triple | 27 / 27 | 0 / 0 | 0 | 414 | — |
| Triple, temporary 404 and interrupted Spin batch | 21 / 27 | 371 / 216 | 358 | 415 | 36 |
| Fourfold burst and cutoff stop | 32 / 38 | 200 / 217 | 349 | 415 | 58 |
| Sixfold burst and cutoff stop | 21 / 35 | 749 / 754 | 1,219 | 415 | 60 |

Peaks are separate maxima. Unfinished work includes arrivals beyond the cursor. Only the sixfold burst reached the 15-minute threshold, on four opportunities. The local token request count includes all intercepted COSMO token metadata requests in this fixture. These results measure queue progress with recorded data and stubbed services. Only the seasonal wallet population has full historical scale. The sixfold case shows the remaining overload risk. Provider latency, prolonged outages, cloud quotas and production recovery remain unverified.

**Reconciliation.** The [full-wallet replay](broad-throughput.mjs) now checks the pinned primary digest as well as cross-schedule agreement. All seven reviewed schedules reproduced `80fa87ee70a5cccc6c66e6962d3eb234b2df5f1abf2185d6434cd70fc150b322`. The [independent wallet comparison](broad-oracle.mjs) verified 3,008,762 final rows, 10,923,332 Objekt credits, 531,689 grids, all 224 summaries and per-token markers. All 2,442 probable rewards matched their exact inputs and seasons, including three links across the boundary. Supply retained 4,263 tracked mints. The extension still has 1,371 member-choice candidates and 1,766 broader Objekt credits. The control retained its previous digest and 1,400 additional credits. The wallet read probe again measured 23,412 rows across 15 full-roster projections.

The smaller five-schedule suite reproduced `ae37a42899e90142ac81b0ffa8bb8298ddd6271b10d82e6a8a19885bb165cac7`. Cross-schedule comparisons exclude processing clocks, retry fields and the supply observed when processing an input. Compared with the normal schedule, that observation differed for 834 inputs at triple rate and 915 with the triple-rate restart. This can affect rare-sacrifice highlights. The fixed-batch comparison above retains that field.

Keep these private reports in `data/raw` read-only. Timing values vary between runs.

| Report | SHA-256 |
| --- | --- |
| `queue-reads-2026-12-19-v1.json` | `db973752e086f7c8b6eed25c503ac25e69d49066c28dc77f27fb0442a80caa9e` |
| `queue-control-2026-12-19-v1.json` | `00f29a6559a530fa1352f8e75dd1ddabe73ae69ac1cd66ed29ede5c6dc43e1e2` |
| `queue-reviewed-2026-12-19-v1.json` | `c06e545bb730ce9f59928ba9bccac1eb50627525427fd699daf42d27b10e0b0f` |

Node 24.17.0 passed curation validation, workspace type checks, 239 workspace tests, 45 audit tests, the build and Git whitespace checks. Migration and restore preserved all ten legacy query results. The historical, issuance, projection, aggregation, member, pack, checkout, website and seasonal checks passed against frozen sources. Both v2 wallet seeds, the 0016 backup, the Worker fixture and the prior reviewed load report retained their recorded hashes. No production access, deployment or push occurred.

## Phase 5 automatic release discovery

**December 20 UTC · Local only.** The [new migration](../packages/db/migrations/0023_release_discovery.sql) adds a durable review record per supply-bearing card, historical URL mappings, curation revisions and the existing seasonal date bounds. Applying it queues existing positive tripleS and ARTMS collections without rewriting their totals. The 0016 → 0019 → 0023 [migration and restore drill](worker-migration.mjs) preserved the ten legacy query results, including existing discrepancies. The Phase 4 website and broad wallet seed formats still use the first 23 migration files. The [Worker sandbox](worker-local.mjs) applies 0023 only to fresh copies of the wallet seeds.

### Release decisions

* The [shared resolver](../packages/stats/src/releases.ts) builds releases from component cards, first observed issue dates, member IDs, format and event identities. The offline aggregator accepts the same per-card evidence map. Without evidence it keeps provisional releases. The separate legacy index is still an incomplete source of mint and Spin history.
* `npm run db:seed-sql` now emits version 1 rules per artist with a content digest. Reseeding a changed revision queues the artist for publication, including withdrawn rules. Reapplying identical data leaves the queue unchanged. For an in-memory check use `node --import tsx packages/db/src/seed-sql.ts --stdout`. No seed was applied to an original database. Existing manual overrides by automatic slug remain the fallback until an artist has an explicit rule set. A rule applies to the first mint within its inclusive time window. A date-only end includes the entire UTC day. Overlapping matches fail closed.
* Keep the [25 pack and 65 provisional holds](../packages/stats/src/release-holds.ts) and the 18 member-specific decisions, including ARTMS Divine01 347Z. Review these against the evidence registers before changing them. They take priority over old auto-generated YAML. Preserve curated exceptions and standard online First 101Z–120Z editions. Probable paired rewards leave demand at token level and remain in supply.
* A shop listing alone cannot qualify a new group release. Automatic member selection requires affirmative terms on the matched cards. A named solo shop event can supply a solo classification. Conflicting or incomplete component decisions stay unranked and unpriced. Unknown member, group and Unit supply remains visible without assigning an individual member rank. The broader seasonal cutoff can still credit both Unit members. Neither a mint nor a metadata classification verifies payment.
* Old URLs follow the original card links. A single current destination redirects. A split shows the successor releases. The Worker revisits prior and current event membership even when another number changed. It publishes the affected release rows, links, obsolete-row cleanup, aliases, changed successor statistics and seasonal correction work together under the Base lease. It uses the full relevant popularity history, including comparable rounds earlier than the last 30. Missing card days prevent retiring or shrinking a release with a historical daily curve. Resolve that gap on a matched shadow before retrying.
* Both offline Apollo exporters now schedule a Worker review on a disposable 0023 shadow. The old sample-based comparison remains a preview. Its SQL cannot overwrite release classifications or rolling statistics. Do not reuse old generated SQL. Wallet requests cannot author evidence. Round pages can warm supply counts only.

### Review and correction queues

[Scheduled review](../apps/web/src/lib/server/release-review.ts) takes up to five due cards on a caught-up tick or two under load. Recovery of an applied mint page keeps the original checkpoint and skips new reviews. Missing, malformed and wrong-ID responses retain previous evidence. The first retry is due immediately, followed by exponential backoff up to 256 minutes. A successful observation is eligible again after one day with an event slug or one hour without one. These are retry deadlines. An overloaded queue can run late. The exact Apollo collection ID and drop key must agree. Another member's sample cannot authorize the card. The cache write and request to republish share a fenced transaction. An aborted publication leaves durable work.

`/api/health` includes `releaseReviews` with due and retrying counts, publication and seasonal queues, and closed seasons needing a seed. Inspect these separately from the Base cursor. Count the rows still needing work on an isolated copy.

```sql
SELECT dirty, credit_pending, last_error, count(*) AS cards,
       min(retry_at) AS next_attempt, max(attempts) AS attempts
FROM release_reviews GROUP BY 1,2,3;
SELECT c.slug, count(x.round_slug) AS links
FROM collections c LEFT JOIN sale_round_collections x ON c.slug=x.collection_slug
WHERE c.total_mints>0 AND c.artist_id IN ('triples','artms')
GROUP BY c.slug HAVING count(x.round_slug)<>1;
```

Each correction tick revisits up to five cards and 200 live token changes. Only published tokens with an inconsistent credit marker qualify. Spin outputs and mints to the Spin address are skipped. Positive increments keep the indexed projection. Reversals verify balances, recount affected large distributions and extend the top-50 lookup by one position per decreasing wallet. Zero balances drop out. Wallets, per-token markers, ranks, cutoffs and corrected dates commit together for the affected season. Lost acknowledgments retry from actual marker state. The release and seasonal publications are separate stages. A closed historical season without wallets is held with `credit_pending=2`. Reconcile and restore a matching seed before requeuing it. Previously archived or untracked historical tokens need a separate evidence rebuild. Keep both archive switches off.

### Local replay and rollback

Use Node 24 from the repository root. All Worker commands below use the built bundle, fresh Miniflare bindings, intercepted services and private temporary directories. The two full-population commands require new report paths. Never use a normal Wrangler persistence directory for a drill.

```powershell
npm run validate:data
npm run typecheck
npm test
npm run build
node --import tsx --test audit/*.test.mjs
node --import tsx audit/worker-migration.mjs
node --import tsx audit/worker-releases.mjs
node --import tsx audit/worker-release-history.mjs
node --import tsx audit/worker-handoff.mjs
node --import tsx audit/worker-throughput.mjs
node --import tsx audit/broad-reads.mjs "data/raw/phase5-queue-reads-$(New-Guid).json"
node --import tsx audit/broad-throughput.mjs before "data/raw/phase5-queue-before-$(New-Guid).json"
node --import tsx audit/broad-throughput.mjs reviewed "data/raw/phase5-queue-reviewed-$(New-Guid).json"
```

* The [309-mint synthetic drill](worker-releases.mjs) covers late and invalid evidence, group and Unit catalog entries, a three-card solo, reused numbers, redirects and split pages, two 150-wallet rounds, and a late Pass+ correction. Expect `drill_release_stop` and `drill_reversal_stop`. A restart, clean replay and restored snapshots agree. The [audit tests](release.test.mjs) also cover 252 credits across multiple pages, a lost acknowledgment, curation withdrawal, historical day gaps and cutoff contraction.
* The [recorded drill](worker-release-history.mjs) ends at Base 71,814,000. It withheld 36 exact card observations through all 8,630 transfers, made only their deadlines due, then delivered the frozen evidence over eight idle calls. It reproduced all 13 primary table digests from an early-evidence replay, including input supply. The combined digest moved from `efb1828f4b727dcac649d892c564113a4ed092281cf3dc598d94bc8c0a7513bd` to `7edacb8a787abadc1928771a579d4f4860c94719a01343ada368cd1161eba760`. Both snapshots restored into new bindings. Supply stayed at 4,263, member-choice candidates at 1,371 and probable reward matches at 2,442. Broader credits went from 1,400 to 1,766. The two Pass+ gifts stayed out.
* The reviewed release hashes changed from Phase 4. The three Winter Hope numbers and ARTMS 503Z keep 366 shop-associated receipts without an assumed member-selection rule or price. A second ARTMS tour member retires a provisional solo URL on another number. All five small schedules matched `4700735fc07d2a7cd59b16dbbfdcca5675215155817dbe52e7d6f45d6b8d530e`. All seven reviewed full-wallet schedules matched `b43cf343bfbb09a0fe00015d00bc469cb2c6dd864a405014f1c2c6fbcdb4f817`. The no-evidence control retained its Phase 4 digest. As before, compare input supply separately across arrival schedules. Preserve all private `data/raw/phase5-queue-*.json` reports. The final reviewed report ends in `0619c2b75714.json` and has SHA-256 `4e305f3fb97065731a30aaa3b0c9552f56b238c1052be2ae53bbc4c14b795367`.
* Curation validation, type checks, 239 workspace tests, 54 audit tests, build and the frozen historical, website and seasonal checks passed. Local tests establish consistency for these fixtures only. Provider latency, production capacity, full legacy catalog regrouping and production restore remain unverified. No deployment, push or production write occurred.

## Phase 6 community usability

**December 20 UTC · Local only.** The [catalog](../apps/web/src/routes/rounds/index.tsx) has a dedicated [paged D1 query](../apps/web/src/lib/server/catalog-query.ts). A page contains up to 30 releases, including tied leaders. Search spans the full history and matches member names, codes, card numbers, class abbreviations, seasons, release names and event metadata. Code and number must occur on the same component card. `q`, `artist`, `season`, `filter`, `sort` and `page` travel with the URL. The overview sends a shorter recent list to the browser and links to the full catalog. The sealed Phase 4 adapter retains its complete original overview and historical event association contract.

The overview puts the current schedule, search and recent releases before specialist analysis. Mobile member cards link to the full comparison matrix. [Trend charts](../apps/web/src/components/TrendChart.tsx) support arrows, Home, End and Escape, adjustable range endpoints and an equivalent table. The plot still supports member selection, smoothing, event markers, roster scopes, pointer inspection and drag zoom. The member page initially renders the latest 30 history rows with a control for every row. The [compact chart transport](../apps/web/src/lib/trend-history.ts) retains the exact underlying values. On release detail, more than 62 active days default to monthly sums with all daily observations available. Reconciliation still uses the original UTC days. Unverified recaps omit buyer claims and include the Base timestamp or a missing-time notice. Unknown member and release URLs return 404. Phase 5 redirects and split pages remain available.

### Schedule and freshness

Apply [0024](../packages/db/migrations/0024_schedule_checks.sql) on a fresh local shadow after 0023. The [scheduled reader](../apps/web/src/lib/server/drop-schedule-service.ts) tracks attempts, failures and successful checks per artist. Valid responses replace that artist's current listing in a fenced batch. Missing current entries become unlisted, explicit cancellations are separate, ended history is retained and manual entries are protected. A missing, malformed, oversized or empty response leaves the last usable listing visible with a warning. A success is due again after 30 minutes, a failure after five minutes. The existing Apollo events URL accepts a preference for JSON, with fixture-tested parsing for serialized HTML. Upstream markup, availability and real cancellations remain external dependencies.

Only one matching Apollo event slug can link a scheduled item to a release. Multiple or missing matches show “Awaiting indexed release”. Date proximity alone never creates this link. Curated milestones use a separate 14-day-before to 7-day-after window around the first mint in UTC, using the nearest day of a multi-day event. Member-specific links require a matching participant. Timing does not establish causation.

The displayed Base time and Apollo schedule time are separate. Tap the time to switch between local time and UTC. Overview and release detail refresh on focus, visibility return and a scheduled boundary, every minute during an active release and at a five-minute interval otherwise. Hidden tabs suspend updates. Release detail uses cached Apollo supply. Scheduled reviews refresh the evidence independently. No visitor request can publish a new schedule.

### Verification and repeat commands

Use Node 24 from the repository root. The [browser runner](community-browser.mjs) requires Playwright and an installed Chrome or compatible Chromium channel. The run used the local runtime's Playwright via `NODE_PATH` and Chrome in headless mode. Browser requests are intercepted and served from built client files or the isolated Miniflare Worker. The test copies the digest-checked 0016 backup to disposable D1, applies all migrations, adds synthetic test rows, blocks real outbound requests and substitutes an in-page clipboard. It writes screenshots to a new ignored `data/raw/community-*` directory. Neither test uses normal Wrangler storage.

```powershell
npm run validate:data
npm run typecheck
npm test
npm run build
node --import tsx --test audit/*.test.mjs
node --import tsx audit/worker-schedule.mjs
node --import tsx audit/community-browser.mjs
node --import tsx audit/site-verify.mjs data/raw/shadow-sites-2026-12-18-v1
```

* The [schedule drill](worker-schedule.mjs) preserved the last usable response during a service outage, deliberately aborted a replacement with `drill_schedule_stop`, then restarted, recovered, checked cancellation and restored the older snapshot. [Community tests](community.test.mjs) also exercised 1,234 releases, malformed feeds, wrong-member searches, timing boundaries and exact chart transport.
* Headless Chrome passed at **320, 375, 430, 640, 768, 1024 and 1280 CSS pixels**, including touch emulation at the three smallest widths. The 640-pixel run checks the reflow width of a 1280-pixel page at 200% zoom. An additional 200% root text size test on the catalog checked the compact layout. The tests cover page overflow, navigation and Escape, keyboard chart inspection, the full matrix, history expansion, filtering and sorting, URLs after reload and Back, pagination, artist switching, recaps, 404s, monthly and daily views and simulated countdown, focus and visibility transitions. No physical handset, screen reader or live upstream service was tested.
* Local HTML sizes on the final fixture were 181,593 bytes for the overview, 110,574 for the catalog, 511,699 for members and 456,562 for the SeoYeon profile. The corresponding [original audit](README.md) sizes were 512,340, 1,065,612, 1,241,539 and 827,874. These are illustrative payload comparisons. The new fixture adds a synthetic release, schedule and stale cursor. It does not measure production latency.
* Data validation, type checks, 239 workspace tests, 60 audit tests, the build, Git whitespace checks and the frozen website checks passed. The 0016 to 0024 migration and restore preserved all ten legacy query results. The Phase 5 synthetic and recorded rollback tests, fixed handoff, five arrival schedules, no-evidence control and seven full-wallet schedules retained their respective digests. Both archive switches stayed off. No original database was modified. No push or deployment occurred.

Keep the new private reports in `data/raw` read-only. Repeat the [Phase 5 checks](#local-replay-and-rollback) with new paths for any new reports.

| Report | SHA-256 |
| --- | --- |
| `phase6-queue-reads-01a29293-441e-7178-875f-8575b8f11513.json` | `db973752e086f7c8b6eed25c503ac25e69d49066c28dc77f27fb0442a80caa9e` |
| `phase6-queue-before-01a2928a-8fd9-7912-9957-11a384ec48e9.json` | `66faceaa7a44fab933459fef32ec9b057b5e2ac51a6b528aab3c671e4caedb7d` |
| `phase6-queue-reviewed-01a2928a-8fd9-7524-8388-89271fa86285.json` | `e86812540790283ab7796d1bda9f338572721ead6359fb89d9cb7c9b60c19904` |

## Phase 7 wallet, Gravity, trades and estimates

**December 20 UTC · Local only.** Apply [0025](../packages/db/migrations/0025_secondary_recovery.sql) after 0024 on a disposable Worker copy. It adds four tables for trade token evidence, participant membership, reveal transactions and poll coverage. Existing rows are left intact. The sealed website/1 adapter and historical wallets still use their pinned formats. Neither archive switch was enabled. No original database, remote service, deployment or branch was changed by these drills.

### Wallet identity and lookup privacy

* A nickname uses its COSMO address. Pasting an address checks Base even on a cold cache. For an isolated address search use the selector on `/wallet` or `?chain=base`, `?chain=abstract` or `?chain=polygon` with the address in `q`. Chain-specific ownership also applies to transfer direction and personal Gravity history. Addresses are evidence for their own chain only.
* An owner sample identifies a possible prior address. Automatic links require the complete held set after ordered transfers to match the expected migration IDs. The Polygon sample checks both contracts at 71,000,000. A second contract position, conflicting owners, missing or malformed replies, sender discontinuities and incomplete coverage prevent a merge. Explicit nonexistent-token responses from the other contract are allowed. The six Polygon intervals start at 29,388,703 and now cover the earlier ARTMS window. All six are staged before displaying an automatic link, including in the Gravity panel. Direct Polygon searches can show a partial history with a warning. This conservative policy can miss legitimate accounts. A token number alone cannot prove migration or payment.
* Missing Abstract times use checked headers, with a bounded fallback of 32 distinct blocks. A failed read leaves the history unavailable. Polygon still interpolates some dates. Activity periods describe the first and last observed transfer. They do not certify uninterrupted provider coverage. Missing metadata, mixed receipts and explicitly unpriced cards stay out of central spend. The browser deduplicates requests, retries only missing IDs up to three attempts, keeps failed IDs available for manual retry and ignores stale search results. Unresolved IDs are requested again on a fresh lookup.
* The old caches remain preserved. The Worker uses `wallet-history/v2/` in R2 for Base and linked Abstract activity and `v2:` Polygon keys in D1. Positive metadata and histories have no automatic expiry here. Wallet APIs cannot set the shared nickname or Apollo classification. The query may appear in URL history, shared links and access logs. COSMO receives nickname searches and RPC providers see address and token lookups. The browser may fall back to public RPCs for Base history and balances. Client results stay in the tab. App diagnostics report deferred reads and poll IDs. Infrastructure logs and retention require separate review.
* JSON bodies are limited to 2 KiB including streamed input. [Wallet request controls](../apps/web/src/lib/server/wallet-requests.ts) limit bursts per connecting IP and endpoint within one Worker isolate. The 60-second windows allow 12 lookups, 240 token batches and 60 calls per other wallet endpoint. Up to 4,096 counters are held in memory. Absent connection headers, evictions and multiple isolates limit this control. Shared production rate enforcement was not tested.

### Exchanges and Gravity

* [Trade settlement](../apps/web/src/lib/server/live-sync.ts) selects up to 64 closed Base pairs at a time. The cutoff uses the captured block time and requires a gap strictly greater than 30 minutes. Existing 60-minute session limits, bounce filters, exchange ratios and specialist views remain. The 25-lookup ceiling applies across pairs. Positive metadata and retry counts survive ticks. Unavailable tokens leave the entire pair open. One fenced transaction publishes statuses, direct legs, swaps, memberships, ranks and recent sessions. A direct leg uses the transfer day. A swap uses the completion day. The health response exposes open legs and the oldest transfer across artists. The collection search and rankings cover the top 400 by traded volume.
* New member, card and day trader counts use distinct wallets. The same approach covers overpayers. Where imported snapshots lack membership, take the greater of the stored count and the newly observed count. This lower bound cannot repair historical overcounts. Correcting a prior snapshot requires a full, independently verified rebuild. `turbo-sync-trades --chain base` now uses the Base contract and separate transfer ranges. Supply `--db` pointing at a fresh private path for any future recovery. The original indexer databases are never test targets.
* [Base Gravity capture](../apps/web/src/lib/server/live-gravity-sync.ts) has a separate `base_gravity_capture` cursor starting at 67,373,256 even with an older `base_gravity` row. Each page holds at most 15,000 blocks. A cursor describes captured logs only. Each page stores vote inputs, reveal jobs, finalization evidence and pending polls together under the sync lease. Up to 15 queued transactions are attempted per eligible call, with earlier attempts rotated behind untouched work. Up to four due polls are processed. Missing bodies, incomplete metadata and failed publications remain recoverable. No 48-hour vote pruning runs. Decoded offsets are replayed in block and log order. Damaged or conflicting evidence can require a new shadow replay.
* A Base result needs a finalization event, complete vote and reveal counts, matching COMO and recorded official totals, and consistent candidate evidence. The poll, wallet rows, timeline, top lists, parent totals, all-time voters and member statistics publish together. Member backing uses reconciled polls. Historic rows are checked on read before presenting a leader. The mismatches for tripleS poll 1 (2,371 vs 10,758) and 59 (6,793 vs 57,340) remain open evidence questions. Do not use the legacy finalized flag alone. The supporters comparison counts one wallet per supported candidate. A tie shares the top rank and has no sole leader. A difference from the COMO leader cannot establish voter intent or causation.
* The independent `sync-gravity-base` indexer reads from the Base boundary to the chosen `--to` or RPC head less 100. It requires a separate `--gravity-db` working copy with poll metadata. Missing metadata, reveal gaps, earlier observed vote loss or inconsistent finalized totals reject the replay. The Base replacements and checkpoint commit together. For `aggregate-gravity`, choose a fresh private `--out-dir`. Only test its replacement SQL on an empty, migrated, curated shadow without a writer. Import the summary followed by **all** wallet shards from the same manifest, compare expected wallet and poll counts, then run [secondary reconciliation](secondary-reconcile.sql). Never mix export files across generations. Discard a failed import copy. A summary alone cannot restore wallet history or the raw live queues. No public RPC backfill was run here.

### Prices and earnings

* Release and member price summaries use [card medians](../apps/web/src/lib/server/apollo-service.ts), one weight per priced card, averaging both central values for an even sample. A $1 card with 100 listings and a $9 card with one listing yield $5. Listing counts describe coverage only. Oldest price and fetch dates are separately reported when known. The individual listing median is unavailable.
* [Earnings inputs](../apps/web/src/lib/server/release-accounting.ts) keep disjoint counts of unassigned mints and assigned mixed or unverified mints for the selected seasons. Unassigned cards still contribute Spin inputs. Preserve explicit release holds and seasonal FCO exceptions. Paired FCOs leave their recipients' totals once. Optional unmatched Spin estimates retain the existing capped whole-token allocation. The digital list-price equivalent uses only recorded positive release prices after paired rewards. Modeled spending uses the chosen rates, channel mix, Pass+ and physical settings. Speculative payouts further depend on fees and the chosen split. The CSV includes the scope, model switches, exclusions and distinct monetary columns. The group unassigned figure repeats on each member row and must be read once.

### Local Phase 7 checks

On Node 24.17.0, curation validation, workspace type checks, all 241 workspace tests (115 web, 32 indexer, 94 stats), 73 audit tests, the build and Git whitespace checks passed.

Use Node 24.17.0 at the repository root. Run the [Phase 5 Worker checks](#local-replay-and-rollback) with fresh `phase7-queue-*` paths and the [Phase 6 checks](#verification-and-repeat-commands) with Playwright available. The extended browser runner uses only intercepted local requests. Add these offline checks.

```powershell
npm run validate:data
npm run typecheck
npm test
npm run build
node --import tsx --test audit/*.test.mjs
node --import tsx audit/replay.mjs
node --import tsx audit/worker-secondary.mjs
node --import tsx audit/community-browser.mjs
node --import tsx audit/site-verify.mjs data/raw/shadow-sites-2026-12-18-v1
git diff --check
```

* The [secondary tests](secondary.test.mjs) cover missing and conflicting owners, dates, burst limits, equal-weight prices, excluded supply, 2,002 legs on a single pair, the closed-window boundary, recovery of a 13-for-13 exchange, one-way transfers, Base transfer range reuse, supporter ties, withheld reveals, metadata, failed rollups, a total mismatch and a full synthetic export and import. The offline replay reports zero open legs for the aged exchange and 16 queued reveals after 30 unavailable body reads. It refuses conflicting ownership and classifies 341Z as unverified.
* The [isolated restart drill](worker-secondary.mjs) saved 26 open legs and 16 missing reveals. In a new Miniflare binding the restored Worker drained both queues at a stationary head. The uninterrupted and restored runs matched 16 votes, wallet histories and all-time voters, 20 COMO backing for the first member, two traders, 26 traded cards and one exchange. The independent diagnostics returned no inconsistencies. This test uses synthetic data only.
* The browser suite passed seven widths from 320 through 1280 CSS pixels, including the four secondary pages and Gravity detail at 375 and 1280. It displayed the legacy poll 1 discrepancy. The simulated wallet outage and partial replies requested [1,2], [1,2], [2] and finally [2] on manual retry. The original Phase 6 interactions still pass. The 0016 to 0025 migration and restore retained all ten legacy query checks. Historical issuance, both aggregations, member evidence, pack and checkout checks, website reads, seasonal evidence and both broad seeds passed offline. The Phase 5 synthetic and recorded release replays, scheduled feed recovery, fixed handoff, five small schedules, no-evidence control and seven reviewed full-wallet schedules retained their reference digests.
* Two rounds of private reports are retained under `data/raw`. The second follows the direct-transfer correction. Keep all six files read-only. Both read probes have SHA-256 `db973752e086f7c8b6eed25c503ac25e69d49066c28dc77f27fb0442a80caa9e`. The final control ends in `dca9c5b2b64a.json` with SHA-256 `db35a0a8b71bdcbe21797af8603f40cfe018e69ab6068eee4005d9d83b74ddc0`. The final reviewed report ends in `d653b4d2e0b3.json` with SHA-256 `dd4f6ea7a10988284851b67814aefb6fb6bc891fc9fc37b2629635258c043652`.

## Historical Gravity and trader membership

**December 20 UTC · Local investigation.** See the [evidence, per-poll tables and repeat commands](HISTORICAL-SECONDARY.md). The two historical discrepancies in the Phase 7 notes now have a scope explanation. The Gravity pages repeat an event-wide total inside one poll. All four polls in event 2 sum to 10,758. All seven in event 3 sum to 57,340. Day 1's 2,371 COMO agrees with both candidate counts. Two distinct successful reveal transactions in Polygon block 36,327,544 covered positions 2,721–2,740 of poll 59. The last 20 positions, worth 29 COMO, were never covered in the captured window. The on-chain tally counted the repeated batch twice. Apollo's candidate sum of 6,822 exceeds the 6,793 voted. Leave the 20 choices unassigned. On Day 3 of event 2, the first incomplete reveal pass was followed by a reset and a complete second pass. Keep both records.

[Independent replay](gravity-history.mjs) matched 25,093 individual votes and 23,804 wallet summaries in 11 polls. Public Polygon reads and two Apollo result pages were the only outside evidence collection. The archived detail pages now explain these event totals when the source fields match. Both polls keep the provisional result guard. The UI does not load private evidence. The historic comparison does not authenticate any voter or infer intent.

[Trade source comparison](trade-source.mjs) matched the 191,124 short-sample transfers and all 11,581,316 older archive rows against the independent log ledger. [Membership reconstruction](trade-membership.mjs) reproduced all seven trader and overpayer count scopes for both snapshots. The short sample still has a 6,957-leg direct-transfer discrepancy. The separate full export matched volumes and counts. [In-memory restoration](trade-restore.mjs) checked 133,657 sample memberships and 7,203,315 archive memberships in separate 0025 tables. Neither control was imported into the Worker. The chronological reconstruction with the wider window has 147,635 distinct trading addresses and 7,435,218 scoped memberships. Taking the larger historical or Base count per key misses 97,503 memberships on this fixture. Keep the fallback until matching sets can travel with their aggregate and open transfers. Do not infer that the zero pre-Base/Base address intersection will continue.

All data files are private and ignored by Git. Preserve both Gravity state captures, the public log capture, the transfer comparison, the membership replay, the hash-pinned generated trade SQL and the [source hashes](legacy-sources.mjs). All original SQLite files were read through immutable connections or verified copies. The four new offline checks are documented in the [reproduction section](HISTORICAL-SECONDARY.md#reproduction). The browser runner now checks both disputed details on small and large screens. Both archive switches remained off.

Node 24.17.0 passed validation, type checks, the build, 241 workspace tests and 78 audit tests. The seven-width browser checks, secondary restart, migration and restore, release and schedule recovery, historical and seasonal comparisons, fixed handoff, five arrival schedules and both full-wallet replays passed. Keep the three new `data/raw/history-check-queue-*.json` reports read-only. The read probe retained the Phase 7 digest. The control report ends in `173e59aefd1f.json` with SHA-256 `9f74694689d65496ff1b2561df701d4132a8e1a6489ee4335f7203be1c456630`. The reviewed report ends in `f1409adab86a.json` with SHA-256 `1f19a2740b34ca5ef26f50fbb9651e0fe16ffd47109c3cc0f6d3c17a0f8af3f2`.

## Direct transfers and matched trader handoff

**December 20 UTC · Local only.** Read the [investigation and repeat commands](TRADE-HANDOFF.md) for the model, controls and test limits. All 191,124 short-sample transfers are present in the independent ledger. The [mapping replay](direct-gap.mjs) reproduced the 6,957 missing direct legs and every stored field across all four trade tables by withholding 5,775 token mappings. A second selection exchanged 414 of those omissions with other tokens and reproduced the same tables. Under the stated whole-token assumptions, card and day constraints force at least 5,682 omitted legs. The descending resolver, swap priority, earlier Abstract mint window and catalog timing explain the pattern. Do not treat the fitted ID interval as a classification rule or apply a correction to another generation.

The [isolated seed](trade-seed.mjs) binds the independent aggregates, 7,435,218 scoped memberships, 798 open Base transfers and the complete block 71,790,000 checkpoint. It uses migrations through 0025 and the existing bounded primary fixture. Neither November control is a starting state for this test. The [original whole-pair rule](HISTORICAL-SECONDARY.md) left 784 closed legs pending. The Worker now uses the oldest complete session per pair, keeps the strict event-time cutoff and preserves the metadata ceiling, lease and atomic batch. Exchange-rate averages retain storage precision until display. A direct-only update preserves the neutral rate.

[The three-schedule handoff](worker-trades.mjs) passed through 71,814,000 on the recorded 8,630-log extension. A bulk run, interrupted restart and 80 one-minute arrivals all matched the full control for 14,188 cards, 29 members, 2,848 artist-days and 279 selected recent rows. The 23 extra cached entries were unchanged from the seed. The exact 7,435,330 membership rows had digest `ce4dda6e7e9b25df10337711c59f3855925f5127b8313dddc93472c8d207aac0`. The same 881 transfers stayed open with digest `6bb324781bb64e26fb65618eded88fe5e79919f29ba4d99b34a618ac118f41bf`. The bulk and restored primary digest remained `efb1828f4b727dcac649d892c564113a4ed092281cf3dc598d94bc8c0a7513bd`. As before, compare processing-time input supply separately across schedules. The minute replay needed seven further settlement calls. Keep the fallback where a matching seed cannot be proved.

Preserve all previous private files plus every direct-gap, trade-stage, trade-aggregate, trade-control, trade-seed, trade-drill and trade-check-queue generation in `data/raw`. See the [pinned paths and hashes](legacy-sources.mjs). The reviewed report is `trade-drill-2026-12-20-matched-v3.json`. The three queue reports end in `64ef85e9fe58.json`, `b79260d8e592.json` and `5585a10f.json`. The read digest remained unchanged. Control and reviewed reports have SHA-256 `072e8e2e047f4c480fda059b3e5c2ae8bf56f1a43a23ce0713b3ccbfacf56e1a` and `29092c1ccfd5ed9f72142e139220d082616243fca2a7b61f06b86e0c02617b9d`.

Curation validation, workspace type checks, build, 241 workspace tests, 86 audit tests, browser widths, migration recovery, Gravity history, historical trade checks, independent website, release, seasonal, throughput and full-wallet comparisons passed locally on Node 24.17.0. All pinned source hashes matched. No original database was opened for writing, both archive switches stayed off and no remote action occurred.

## Trade throughput and backlog recovery

**December 21 UTC · Local only.** See the [per-call evidence, limits, report hashes and repeat commands](TRADE-THROUGHPUT.md). The [matched Worker replay](worker-trade-load.mjs) explains all seven additional calls. At source minute 76 the closed queue was clear. Six sessions closed together at minute 77. Minutes 77–80 required 255 new IDs and supplied 100 lookups. At the final header 167 closed legs in 12 sessions were waiting on 155 lookups. Six calls at 25 each and a final five cleared those sessions. The other 881 legs remained open under the strict chain-time rule.

The one-, two- and three-minute schedules needed 7, 16 and 26 additional calls. A separate one-minute restart preserved a blocked 101-leg session across a 404 and caught up on call 55, before the later burst. All four matched the historical control, exact address sets, open inputs and comparable primary facts. The full minute digests agreed. Compare Spin input supply separately at faster speeds. The original three-schedule rehearsal also reproduced the pinned v3 report byte for byte.

The [synthetic runs](worker-trade-sustained.mjs) used fresh databases. Both processed 7,350 distinct tokens across 361 calls. After 60 calls with 35 IDs newly due per call, 600 were waiting. Another 30 calls at 25 held that backlog steady. At 15 it cleared in 60 further calls while new logs continued. A six-call metadata outage followed by an aborted rank update and restart left 140 closed legs waiting. The Worker cleared them in 28 calls with 20 more IDs due per call. Both final digests agreed. Preserve all `trade-load-*`, `trade-sustained-*`, `trade-throughput-*`, `trade-drill-*` and `settlement-queue-*` generations in `data/raw`. Use the version 2 load reports.

**Full-wallet test correction.** The [disposable upgrade](worker-local.mjs) previously stopped at 0024. The old full-wallet runs checked primary results while the Worker deferred trade settlement. Only the temporary copies now receive migrations 0023–0025. The original seeds remain pinned through 0022. The [primary load test](worker-throughput.mjs) now requires evidence of trade lookup attempts. Its incomplete trade metadata still limits that fixture to primary comparisons. Keep using the matched seed for trade accuracy. The updated control and seven reviewed schedules retained their primary digests with no settlement deferral warnings. The `settlement-queue-0025-` read probe retained the existing digest. The before report ending in `31df111bb636.json` has SHA-256 `a35d2ddbec0564fb3ab206c4e1deb8da50964751d251ff7af00a4dc93c918880`. The reviewed report ending in `3852ccdc5be7.json` has SHA-256 `6094662b18782a65d8111649652283e9563b3edf165c9d2177f8039351c06bc6`.

Node 24.17.0 passed data validation, type checks, 241 workspace tests, 90 audit tests, the build, seven browser widths, migration and restore, release and schedule recovery, secondary restart, historical, seasonal and full-wallet checks. All 23 pinned source hashes matched. No application, schema, live binding or original database changed. Both archive switches stayed off.

## Mixed Worker load and recovery

**December 21 UTC · Local synthetic workloads.** Read the [results, measurements and repeat commands](MIXED-LOAD.md). The [built Worker](worker-mixed.mjs) processed 180 source minutes of simultaneous mint, Spin, trade and Gravity traffic in fresh, isolated stores. The clean schedule cleared primary work at call 60, Gravity at 100 and trades at 130. The restart recovered at 61, 107 and 142. A separate final outage required two calls at the same head. With two source minutes per call for 50 calls and one thereafter, 220 closed legs still needed nine further calls. All schedules retained the same 465 active legs. The oldest waiting session reached 96 minutes past closure in the interrupted run.

The [independent comparison](mixed-check.mjs) checked 10,296 mints, 3,048 reward links, 175 blanks, 7,248 eligible credits, 1,088 exchanges, 6,592 scoped trader memberships, 5,685 votes, 1,796 reveal transactions and 244 complete polls. The 32-table comparison matched across all schedules. Input supply and the resulting notable feed were measured separately. The [Spin wallet diagnostic](spin-wallets.sql) found that both live outcome summaries still held zero distinct wallets despite 1,699 tripleS and 1,524 ARTMS addresses. The Spins page labels combined outcomes as paired Abstract spins. These issues remain open. A matching digest alone cannot validate these fields. Keep the historical and retained wallet scopes separate.

Preserve every `mixed-checks-*`, `mixed-load-*` and `mixed-queue-*` generation in `data/raw`. Use the [version 2 report](MIXED-LOAD.md#reproduction-and-limits). The new full-wallet reports end in `71eabe84a063.json`, `7da8e3b6b5e9.json` and `850ae16e6886.json`. The read probe retained its digest. The before and reviewed reports have SHA-256 `472617ff704a6e94cac1c6dc45d5f42b7a45a5d877dcbc90fd33e7b0f8fb0987` and `9165e695b010cbefef07510bc66dffd14b12b351c07b4c128d8bb5e0cb5d018e`. The original matched drill reproduced its v3 hash. The recorded and sustained trade checks still passed.

Data validation, type checks, 241 workspace tests, 94 audit tests, build, Git whitespace, seven browser widths, migration and restore, schedule, release, secondary, historical, seasonal and full-wallet checks passed on Node 24.17.0. All 23 pinned source hashes matched. The mixed tests used intercepted services and generated records only. No application code, migration, original database or production binding changed. Both archive switches stayed off.

## Spin membership and fair retries

**December 21 UTC · Local implementation and checks.** See the [historical evidence, measurements, report hashes and repeat commands](SPIN-RETRIES.md). [0026](../packages/db/migrations/0026_spin_wallets_and_fair_retries.sql) stores per-artist address membership, outcome coverage and retry timestamps. Preserve the complete membership and coverage with each summary. Partial history uses the greater known count and shows a lower bound. The Spins page covers settled outcomes, including inferred blanks. It distinguishes the Base matching window from older samples. The separate November export reproduced 11,033 tripleS and 332 ARTMS addresses. One ARTMS outcome differed, so its set was withheld. No historical corrections were applied to source files or remote data.

The new retry reservations fit inside the existing budgets. The mixed restart reached 28 minutes past closure for the oldest waiting trade and 18 minutes for the oldest incomplete poll, down from 96 and 60. The peak incomplete poll count rose from 60 to 63. All queues caught up by call 142 as before. The three schedules agreed on 34 tables. Both synthetic Spin wallet counts matched their ledgers. The original recorded trade handoff still matched its controls after independently verifying the new wallet counts and comparing the old digest representation. The 0016 migration and rollback retained ten query checks. Only disposable copies of pinned 0025 trade seeds and 0022 wallet seeds receive later migrations.

Preserve all private `retry-checks-*` and `retry-queue-*` files and every prior report. The read probe retained its digest. The before report ending in `b131ad912691.json` has SHA-256 `273bc29343f18ea7e043636f7fba7fff6f32d192c287fa0027e49c09d68a16bd`. The reviewed report ending in `bbe75d7a7b06.json` has SHA-256 `21c64ed354ebd49fa0f6cfd5906455fa9a474926be24a01c718db808b6070c02`. Use the [version 3 load reports](SPIN-RETRIES.md#results-against-the-prior-replay) for retry behavior. Keep `packages/db/generated/sync-spins.sql` pinned alongside the earlier controls.

Node 24.17.0 passed validation, type checks, build, 241 workspace tests, 101 audit tests, browser checks at seven widths, migration, restore, scheduled feed and release recovery, historical, seasonal and secondary checks. The phone and desktop tests covered both exact and incomplete wallet counts. All earlier source pins and the newly pinned Spin export matched. No original database was opened for writes. Neither archive switch was enabled.

## Historical ARTMS Spin discrepancy and membership

**December 21 UTC · Offline investigation.** The [ARTMS comparison](ARTMS-SPIN.md) verifies 830 input assignments and 332 distinct sender addresses against the raw Abstract ledger, frozen mapping sources and sealed projection. The 751 inputs in the November catalog involve 320 addresses. Another 79 inputs identified through later lookups involve 51, with 39 in common. The exact sorted set matches the earlier digest. The SQL export itself lacks a full membership list.

The later 240-second replay yields 119 inferred blanks, 705 First Class and six Special Class outcomes. The export lists 120, 704 and six. The member differences are one fewer HeeJin blank and one additional Choerry pull. Two different single-token lookup failures each reproduce both artist summaries, all 29 member rows and the 80 ranked notable rows. Neither changes the verified ARTMS addresses. Fifteen hypothetical single-log omissions also fit. All those mints exist in the frozen ledger. No whole-second window from zero through 240 reproduces the complete ARTMS result. Preserve the withheld import and the original classifications. Only contemporaneous evidence could distinguish these explanations.

Two runs of [the new audit](artms-spin.mjs) produced identical private reports ending in `54c3d7be8cd0.json` and `37350ffcdba2.json`, SHA-256 `86df1fbde94f547c4d678540a356195bdc3e22c3763edf993828841cd2e07792`. The read probe retained its digest. The before and reviewed `artms-check-queue-*` results have SHA-256 `440803f8c3d98f5431faaf1a3c0ce490a23c25a4488874fc1028245e8864a899` and `de448d77b995b7fb6b431fd70b5d52d8f07af0a1daf0b02860fbae74729447b5`. Keep all original generations, the new private files and the pinned November SQL read-only.

All 26 source pins matched, including the Base backfill and the projection metadata queue. Node 24.17.0 passed validation, type checks, build, 241 workspace tests and 106 audit tests. Migration and restore, browser checks, historical, seasonal, release, schedule, secondary, trade and mixed replays passed. No original data, application logic, schema, archive setting or remote binding changed. The ARTMS membership remains outside the historical and live summaries.

## Recovered November Spin terminal output

**December 21 UTC · Local search.** The [original terminal output and comparison](ARTMS-SPIN.md#original-terminal-log) narrow the preceding investigation. All seven logged checkpoints agree with the ledger from Abstract block 89,569,356 through the Spin cutoff at 89,719,356 and the mint tail at 89,719,656. Each of the fifteen single-mint omissions that fit the SQL alone contradicts at least one checkpoint. Offsetting errors remain possible. The 240-second replay exactly matched the logged 49,024 distinct metadata targets, 44,083 local hits and 4,941 planned lookups. Neither the terminal output nor its copies identify individual responses. No complete pairing list was found. The two uncached output scenarios still fit and the ARTMS membership import remains withheld.

Keep the [pinned log and previous report](legacy-sources.mjs), all `artms-log-*` reports and `spin-log-checks-*` files private and read-only. Two [log comparisons](spin-log.mjs) produced SHA-256 `da42a1eea99c69f3db6cfb17ac21bc3a9fd2f25423460b6249ccd752d9f221db`. The original six-source review reproduced its earlier hash. Both artists' address sets, individual input assignments and frequency digests were unchanged. The [new tests](spin-log.test.mjs) cover incomplete output, mismatched page counts, the separate mint tail and deduplication before lookup.

Node 24.17.0 passed data validation, workspace type checks, build, 241 workspace tests and 109 audit tests. All 26 prior source pins and the recovered output matched. There were no changes to production code, original databases or archive settings, and no deployment or push.

## Independent ARTMS candidate checks

**December 21 UTC · Local only.** See [the evidence and limitations](SPIN-CANDIDATES.md). A dated Apollo snapshot and the legacy index establish that both editions existed before the candidate mints. The backup's Abstract cursor precedes both mints. The December lookup records show two later successes. No checked source establishes either November response.

The Divine01 sequence permits one complete assignment at both 90 and 240 seconds if all three mints were rewards. Choerry 111Z follows the HeeJin 119Z input by 17 seconds. The Atom02 sequence permits three ordered assignments at 240 seconds. The export's final recorded blank is consistent with the oldest-first assignment, which pairs Choerry 112Z with HeeJin 352Z after 107 seconds. The shorter rule pairs it with JinSoul 308Z after 19 seconds. Of 2,415 comparison mints outside the export and the two wallets, 53 changed inputs between windows. Later custody and the sealed aggregation use the same underlying transfer evidence. Neither authenticates a lookup.

The [candidate audit](spin-candidates.mjs) screened all 4,941 planned lookups without assuming a member pair. Only the same two of 128 ARTMS output-only scenarios matched both artists, all members and ranked feeds. Both preserve the 830 ARTMS inputs and 332 reconstructed addresses. Keep the historical import withheld. Preserve all `spin-candidates-*`, `spin-candidate-checks-*` and `candidate-queue-*` generations privately. The two version 2 reports ending in `4989cc166936.json` and `7a3194394c6d.json` share SHA-256 `065f59fa68b4fdad25b826cb05f925cd63b9842ca8bc73a8b6600c8dd30b4a72`.

All 31 source pins matched. Node 24.17.0 passed validation, type checks, build, 241 workspace tests and 115 audit tests. The seven browser widths, original Spin, historical, seasonal, migration, release, secondary, mixed and trade drills passed. The prior ARTMS and terminal-log reports reproduced their original hashes. The new full-wallet control and reviewed reports have SHA-256 `d8625a364ba22490f060ae3cfb83a5a10e4ec10906920057790faede03505632` and `72e309d435caef506bf2a91cbe7800a1b257c5d35d3eefb910971a6f0e3af8e7`. No original database, application code or production binding changed. Both archive switches remained off.

## Local ARTMS Spin wallet test

**December 21 UTC · Passed in disposable Workers only.** The November Abstract sample has 830 ARTMS inputs from 332 distinct addresses. The [membership check](spin-membership.mjs) uses the input senders and artist mappings independently of the reward choice. It checks the original request boundaries, all seven log checkpoints, the ledger and projection assignments, per-address frequencies and the sorted address set against the [pinned evidence](legacy-sources.mjs). The saved SQL contains a count and a short feed. It cannot independently authenticate a complete address list.

The [Worker test](worker-spin-membership.mjs) loads only the reviewed inserts into empty local tables, applies 0026 and makes two copies of the same snapshot. One keeps the fallback. The other receives only ARTMS membership and coverage in one batch. Both artist summaries, 29 member rows and 80 notable rows matched exactly before and after that batch. The test checks the actual addresses, coverage and the server-rendered Spins page, including the absence of full sample addresses.

| Checkpoint | Settled ARTMS inputs | Without the historical set | With the verified set |
| --- | ---: | ---: | ---: |
| November sample | 830 | At least 332 | 332 |
| One returning address paired, two inputs still open | 831 | At least 332 | 332 |
| Both open inputs settle as blanks for the same new address | 833 | At least 332 | 333 |

The three additional Spins are synthetic. The returning address received a single HaSeul FCO with its input season preserved. The deliberate `drill_wallet_stop` failure rolled back settlement of the two blanks. The restored Worker retained the open inputs, settled both and counted the new address once. Repeating the checkpoint had no further effect. The [regression tests](spin-membership.test.mjs) reject changed addresses, dates, outcome totals by class, partial coverage and a second import. They also cover a failed batch and a lost acknowledgement.

**The disputed reward remains on hold.** The November record stays at 120 inferred blanks, 704 First Class and six Special Class outcomes. The later 119/705/6 reconstruction remains a comparison. Neither [candidate](SPIN-CANDIDATES.md) was selected. The HeeJin and Choerry rows, tripleS control and both notable feeds remained unchanged throughout. No historical inputs were added to the Base queues. No address list was shipped, no prior database was updated and both archive switches stayed off.

To repeat this test offline on Node 24 from the repository root, keep the private sources frozen and run the following commands. The original `spin-history.mjs` check continues to withhold ARTMS as a control.

```powershell
$env:WRANGLER_SEND_METRICS = 'false'
$env:WRANGLER_LOG_PATH = (Resolve-Path -LiteralPath 'data/raw').Path
npm run build
node --import tsx --test audit/*.test.mjs
node --import tsx audit/worker-spin-membership.mjs
```

Both runs produced identical private logs in `data/raw/spin-membership-checks-01a296c2-d81f-7201-aa65-205742235f7e/` with SHA-256 `0f65d14a3ab273b51ca4478cf141acd08008399599c54f6ff61f1bfbd16b7318`. All 32 source hashes matched twice, including the newly pinned version 2 candidate report. The ARTMS, terminal-log and candidate checks reproduced their previous report hashes. Node 24.17.0 passed curation validation, workspace type checks, build, 241 workspace tests, 117 audit tests and browser checks at seven widths.

The offline historical, website, migration, recovery, release, schedule, secondary, seasonal, mixed and trade checks passed. All seven reviewed full-wallet schedules matched the reference results with processing-time input supply compared separately. Keep the private `membership-queue-*` reports. The control and reviewed reports have SHA-256 `1ef5f3352ae15ca28c0c1811be10c3209e257b550e9949febd9fd3d88cd90d3a` and `3ba58e1127754b3621551ba5c4b51cafdb05c60115eb2fa35413c56bdb8e4fed`.

## Remaining work

Historical snapshots still need independent evidence for the poll 59 off-chain split, the actual November token mapping times, the ARTMS outcome difference, late Spin outcomes and migration exceptions. The trader handoff covers the recorded interval only. Local throughput and recovery do not establish sustained production capacity. Preserve all release holds and separate seasonal scopes. Measure sustained provider failures, larger Gravity populations, migration cost, storage and recovery on a matched generation before considering rollout. A current production-equivalent backup, object restore, matched revision and continuous coverage to the handoff head still need separate authorization. Keep both archive switches off. Keep the legacy additive export out of production. No deployment or push occurred.
