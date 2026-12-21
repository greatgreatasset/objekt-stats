# Direct-transfer gap and matched trader handoff

December 20, 2026 UTC · Local evidence only

**The short backup is reproducible with incomplete token metadata.** The chain ledger contains every transfer. Hiding 5,775 token mappings in an isolated replay removes exactly 6,957 transfer legs and reproduces all four saved trade tables. A second, different selection produces the same rows. Neither selection identifies the historical omissions with certainty.

**The matched handoff passed through Base block 71,814,000.** Three runs of the built Worker reproduced 7,435,330 scoped memberships and the same 881 open transfers. The test used the independent reconstruction, separate from both November controls. It did not modify the website backup, activate archives or change a production binding.

## Why the November sample is short

The [source comparison](HISTORICAL-SECONDARY.md#two-controls) matched the short backup's underlying 191,124 Abstract transfers to independent logs by transaction, block, log position, token, sender, recipient and time. They cover November 13–23, 2026. Later mappings identify 177,673 tripleS and ARTMS transfers. The 0016 backup counts 170,716. Other artists account for the remaining 13,451 source transfers.

The deficit spans all 11 UTC dates. It includes 6,753 tripleS and 204 ARTMS legs. Of these, 3,137 are on cards absent from the backup and 3,820 on cards that already had some transfers. Four lack a single member. Including all mapped transfers leaves the 66,016 traded Objekts and the original membership counts unchanged. Reapplying 6,957 increments to another generation would have no evidentiary basis.

### Testing the lookup order

The [original transfer command](../packages/indexer/src/cli.ts) prioritizes tokens seen in reciprocal exchanges. Wider transfer resolution is optional. The mint resolver supports [descending token ID order](../packages/indexer/src/store.ts). The saved Abstract backfill cursor starts at 89,109,880, also the start of the short sample. The catalog stores a fetch time per card. The token mapping table lacks a time per token.

[The investigation](direct-gap.mjs) held the transfer events and swap logic fixed and varied only which mappings were available. Each token moves as a unit, including repeat transfers. The comparison below fits an unresolved low-ID prefix using only collection totals. The error is the sum of absolute differences across cards. The day and member totals were reserved for checking the result.

| Mappings presumed available before the descending pass | Best candidate legs omitted | Absolute card error |
| --- | ---: | ---: |
| None | 10,787 | 3,904 |
| Recent Abstract mint tokens | 10,315 | 3,432 |
| Tokens participating in swaps | 7,207 | 250 |
| Both groups | 6,961 | 4 |

The best combined fit leaves out IDs through 16,142,323 among the remaining candidates. The next candidate is 16,153,370. As a separate check, the first catalog row fetched after the 16:44:21.747 UTC snapshot was fetched at 16:44:25.284. Its highest mapped ID is 16,145,208, inside that interval. This supports a descending metadata pass in progress. Neither the exact command nor the token lookup order was logged. This interval has no role in issuance, migration, pricing or live trade eligibility.

The last four excess legs occur on four different cards. Each has only one single-transfer token that can be retained within the fitted prefix to fix its card difference. All four have Polygon mint history. The independent artist-day check then matches. This does not establish how those four mappings became available.

### What the aggregates can and cannot identify

The fitted omission set has 5,775 tokens and 1,182 additional repeat legs. The [constraint check](direct-model.mjs) separately assumes that each token was either mapped throughout the export or absent, that confirmed swap token mappings were present, and that the later card identities apply. With no ID ordering assumption, card margins force at least 5,666 missing legs. Adding artist-day margins raises that lower bound to 5,682 legs on 4,703 tokens. This procedure does not prove the identity of the remaining 1,275 legs.

A second feasible set replaces 414 proposed omissions using 266 disjoint exchanges that preserve each card and artist-day total. Both selections went through the [actual short-window aggregator](../packages/indexer/src/aggregate.ts) with the original generation timestamp. Each reproduced every field in 7,616 collection rows, 29 member rows, 22 daily rows and 232 recent-trade rows. The two selections demonstrate that the old counts alone cannot identify the lost mappings. Keep them private. Only a contemporaneous token mapping export or lookup journal could independently establish the original selection.

## Handoff construction

1. [Stage the closed sessions](trade-stage.mjs) from the pinned independent Transfer comparison. Keep Polygon contracts distinct, with lossless local numeric keys for the streaming adapter. Exclude the same 660 legs in held Polygon sessions and 798 open Base legs as the earlier reconstruction. The underlying log ledger is unchanged.
2. [Rebuild the full trade aggregates](trade-aggregate.mjs) from 12,193,667 closed eligible legs across the source artists. Preserve the original exchange ratios, premium and bulk measures, grid tiers, same-edition comparisons, ranks and recent activity. The historical Polygon and Abstract endpoints remain 71,000,000 and 90,339,000.
3. [Build one private seed](trade-seed.mjs) with the 0025 schema, the full trade tables and the seven membership scopes. Match the independent counts and 7,435,218 exact membership rows. The checkpoint is the empty Base block 71,790,000 at 2026-12-17 22:59:35 UTC, hash `0x07a82f4df215647b618d6ca360f9144b4d99b81b4a934a480d4ae0926e5bfda7`. Carry all 798 open legs with their full keys, addresses and times. Other pipelines use the bounded Phase 4 fixture. This is a dedicated trade test seed.
4. [Build an independent end control](trade-control.mjs) from a hash-checked copy of the closed staging file. Add only sessions that can close by the last recorded header. Recalculate the entire history with the streaming aggregator. [The address check](trade-compare.mjs) independently unions reconstructed transfer memberships with the frozen starting sets and compares every bucket by count and digest of its sorted wallet addresses.
5. [Run the built Worker](worker-trades.mjs) in new Miniflare bindings. Intercept all requests and supply recorded headers, logs and frozen metadata. Compare the final captured hash and timestamp, every open leg, membership addresses, advanced metrics, recent summaries and primary digests. Test rejected backups, a changed block hash, an aborted settlement transaction, a temporary metadata failure, restart and simultaneous retries.

### What changed in settlement

The extension spans 24,000 Base blocks and 80 minutes, with 8,630 Transfer logs. Of the 1,279 new eligible direct legs, 607 use a pair that also appears in the starting queue. The old whole-pair inactivity rule left 1,665 rows open at a stationary head. All 784 excess legs belonged to closed sessions whose pair had newer activity.

[Settlement](../apps/web/src/lib/server/live-sync.ts) now considers the oldest complete session for each pair. A gap greater than 30 minutes or a span greater than one hour starts a new session. The last transfer in the session must be strictly more than 30 minutes behind captured block time. The 64-pair page, 25-lookup budget, retry order, lease fence and atomic publication remain in place. Later activity cannot supply a missing reciprocal leg to an earlier closed session.

The first corrected replay matched the memberships but differed on 16 card averages and seven same-class averages. Direct-only increments could reduce the neutral rate to zero. Rounding partial averages could shift a later combined rate. The matched seed now opts into unrounded averages and the Worker combines rates at storage precision. The query still returns four decimal places. Already-rounded imports cannot supply their original precision.

### Final results

| Run | Primary calls | Additional settlement calls | Final memberships | Open legs |
| --- | ---: | ---: | ---: | ---: |
| Bulk extension | 24 | 35 | 7,435,330 | 881 |
| Restored from interrupted copy | 1 after restart | 34 after restart | 7,435,330 | 881 |
| One recorded minute per call | 80 | 7 | 7,435,330 | 881 |

The restored run first completed primary work while the injected transaction fault kept all 2,077 transfers open. It then stopped with 1,774 still open after a temporary lookup miss. The reported call counts exclude the overlapping retry checks. A mismatched snapshot digest and a changed checkpoint header both stopped before handoff.

Of the 2,077 carried and new legs, 1,196 settled, including 96 reciprocal legs and 1,100 other transfers. The two tracked artists account for 325 direct legs, including 67 traded Objekts across 21 sessions. Of 208 distinct scoped address entries in these sessions, 96 were already present and 112 were new. Memberships count addresses within a scope, not individuals. The remaining 881 legs match the independent queue exactly.

All 14,188 collection rows, 29 member rows and 2,848 artist-days matched the end control on statistical fields, including displayed rates and all seven unique-count scopes. All 279 reference recent entries matched. The Worker also retained 23 unchanged entries from the starting feed beyond the export's selection. The comparison ignores processing clocks and image styling. The bulk and restored primary digests matched the original Phase 4 result. The minute schedule matched after separating processing-time Spin input supply, as in the earlier load tests.

The closure test reached 71,814,000 at 2026-12-18 00:19:35 UTC. Seven additional calls under paced arrivals show that capture can outrun settlement. The test establishes local consistency in this interval. It cannot establish long-term throughput, cloud quota, a safe live cutoff or the identities of people behind addresses. The 1,302,515,712-byte trade seed is a local SQLite measurement. No existing database received a historical increment or membership import.

## Local checks and repeat commands

Use Node 24 from the repository root. [Pinned file paths and SHA-256 values](legacy-sources.mjs) bind the controls to the reviewed generation. Keep all files in `data/raw/direct-gap-*`, `trade-stage-*`, `trade-aggregate-*`, `trade-control-*`, `trade-seed-*`, `trade-drill-*` and `trade-check-queue-*` private and read-only. The latest direct-gap report is v4. It supersedes earlier diagnostics, including the first two that compared token objects with numeric IDs when counting alternative mappings. Use the v2 seed and v3 matched drill. Use a fresh report name for each rerun.

```powershell
npm run validate:data
npm run typecheck
npm test
npm run build
node --import tsx --test audit/*.test.mjs
node --max-old-space-size=3072 --import tsx audit/direct-gap.mjs
node --import tsx audit/worker-trades.mjs "data/raw/trade-drill-$(New-Guid).json"
git diff --check
```

Rebuilding the comparison requires several GB of free space. Run these only to create new private generations. Each step uses the pinned inputs by default. The optional second argument of the aggregator must match the stage digest. Check each new digest before considering any replacement of a pin. Worker templates include creation times and can have different file hashes. Never load these exports into an existing writer or the sealed historical website.

```powershell
$stage = "data/raw/trade-stage-$(New-Guid).sqlite"
node --import tsx audit/trade-stage.mjs $stage
node --max-old-space-size=4608 --import tsx audit/trade-aggregate.mjs "data/raw/trade-aggregate-$(New-Guid)" $stage
node --max-old-space-size=4608 --import tsx audit/trade-control.mjs "data/raw/trade-control-$(New-Guid)"
node --import tsx audit/trade-seed.mjs "data/raw/trade-seed-$(New-Guid).sqlite"
```
