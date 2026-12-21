# Spin wallets and secondary retries

December 21, 2026 UTC · Local only

## What the count means

The [outcome writer](../apps/web/src/lib/server/live-leaderboards-spins.ts) used to insert zero for distinct wallets and leave that field unchanged on updates. [Migration 0026](../packages/db/migrations/0026_spin_wallets_and_fair_retries.sql) adds address membership and coverage per artist. Each lowercased address counts once for that artist across the sample, including inferred blanks. Open inputs do not count. An address is not proof of one person's identity or of a migration between accounts.

The migration groups retained settled inputs by artist. It checks the total, paired and blank counts against the existing summary and rejects inputs outside the sample, allowing up to 90 seconds before the first recorded reward. A complete set can replace the stale count. For a partial set, the stored distinct count is the greater of the previous count and the known wallet union. The [Spins view](../apps/web/src/routes/spins.tsx) reports a lower bound when membership is incomplete and shows an unavailable count if there is no positive evidence. It describes the outcome sample separately from the season-specific supply tables.

New outcomes deduplicate wallet keys within each call and check the indexed membership table for returning addresses. The count, membership, complete outcomes, exact reward links and input status commit under the same lease fence. The membership survives removal of processed inputs during verified archival. Neither archive switch was enabled in these load tests. Do not discard the membership or coverage table when restoring a generation. The [retained wallet diagnostic](spin-wallets.sql) alone cannot recover older archived addresses.

### Historical evidence

The [follow-up investigation](ARTMS-SPIN.md) verifies ARTMS input membership separately and explains why multiple reward histories fit the saved export.

The 0016 local backup has no Spin outcomes or processed inputs. The separate November Abstract export, `packages/db/generated/sync-spins.sql`, is [hash-pinned](legacy-sources.mjs). Never regenerate it in place. The [offline investigation](spin-history.mjs) reads that export's two summary inserts into memory. It checks the input sender, transaction, block, log position and token against the independent ledger for blocks 89,569,369–89,719,351. It uses the projection's card metadata and the export's 240-second matching rule, with extra tail blocks for rewards.

| Artist | Inputs | Distinct wallets | Export blanks / FCO | Replay blanks / FCO |
| --- | ---: | ---: | ---: | ---: |
| tripleS | 30,705 | 11,033 | 2,915 / 27,663 | 2,915 / 27,663 |
| ARTMS | 830 | 332 | 120 / 704 | 119 / 705 |

Both artists matched the observed date boundaries, outcome totals and wallet counts. All tripleS outcome categories matched. In the isolated in-memory rehearsal, adding a returning address and a new address raised its total to 11,034. Repeating the same checkpoint left it unchanged. ARTMS had one more probable FCO and one fewer inferred blank under the later evidence. Its membership was withheld from the rehearsal. The totals cannot identify the cause or authorize rewriting any existing sample. Neither address set ships with the application.

## Retry policy

The previous ordering favored untouched work on every page. Once a fetch failed, enough continuing arrivals could keep it off every subsequent page. The new selectors reserve part of each existing budget for failed jobs. Remaining capacity is available to other work. Eligibility still depends on the primary queue, complete capture and the existing mint and Spin allocation.

| Work | Existing ceiling | Reserved selection |
| --- | ---: | --- |
| [Trade metadata](../apps/web/src/lib/server/live-sync.ts) | 25 distinct IDs | One fifth of available slots, rounded up. Reserve room for retrying pairs in the 64-pair page first. |
| [Gravity reveal transactions](../apps/web/src/lib/server/live-gravity-sync.ts) | 15 | Up to three failed transactions |
| Gravity poll publications | 4 | One failed poll |

Failure timestamps persist across restarts. Retry order uses the least recent attempt, so a permanently unavailable item rotates behind other retries. Success clears the timestamp. New reveal evidence for a successfully refreshed poll receives normal priority even if an earlier publication failed. Attempt history remains available. The timestamps only schedule work. Captured chain time, the strict 30-minute closing gap, the inclusive one-hour maximum span, complete trade sessions, independent Gravity cursor and verified outcome guards keep their existing meanings.

## Results against the prior replay

The [mixed test](worker-mixed.mjs) replayed the [same generated inputs](MIXED-LOAD.md) across all three schedules. Its restart case covered unavailable metadata and reveal bodies, aborted secondary transactions, an interrupted primary publication, sustained arrivals and a second outage at the final head. Both artists' stored counts matched the input sets, including 1,699 tripleS and 1,524 ARTMS addresses. The prior values were both zero.

| Restart measurement | Before | With 0026 |
| --- | ---: | ---: |
| Oldest closed trade, minutes past the closing gap | 96 | 28 |
| Oldest incomplete poll, minutes since finalization | 60 | 18 |
| Peak incomplete polls | 60 | 63 |
| Peak closed transfer legs waiting | 678 | 678 |
| Primary recovery call | 61 | 61 |
| Gravity recovery call | 107 | 107 |
| Trade recovery call | 142 | 142 |
| Additional calls for the second outage | 2 | 2 |

The change reduced the wait for older work. It did not increase total capacity. Peak unresolved reveal bodies remained 245. The clean schedule still cleared all queues on call 130. Faster arrivals still needed nine extra calls after the final header. The final implementation clears retry priority after a successful poll refresh. An intermediate test exposed a second delay when old failures demoted later evidence for a successfully refreshed poll. The regression suite now covers that case.

All three runs matched on 34 tables with digest `5352dc5bf10fd3d3254ac1c22e44d6a38d2a6e9969b670908debccf651c48c38`. Of the 32 previously compared tables only `spin_outcome_stats` changed after excluding the new operational timestamps. The two new tables hold membership and coverage. Each schedule retained its earlier input supply digest and notable feed size. The final runs retained 10,296 mints, 3,048 exact links, 175 inferred blanks, 7,248 credits, 6,592 trade memberships, 465 active legs and 244 reconciled polls.

The [recorded replay](worker-trade-load.mjs) retained the 7, 16 and 26 additional settlement calls. Its deliberately unavailable token was tried on each of calls 24–54, up from four attempts to 31. This uses a lookup each eligible call during an extended outage. At call 54, 105 closed legs in four sessions needed five IDs. The queue cleared on call 55 as before. The [sustained trade replay](worker-trade-sustained.mjs) reduced the interrupted peak age from 33 to 30 minutes. Both schedules retained the original final digest, including the 600-leg backlog clearing in 60 calls at 15 newly due IDs per call.

The reviewed reports are private, ignored files under `data/raw`. Use version 3 for the current behavior. Keep the version 2 reports as before-change evidence. The additional v2-format pilots from this investigation are intermediate results.

| Report | SHA-256 |
| --- | --- |
| `mixed-load-01a2965e-dd81-71f0-a83c-e5e82b54cc0b.json` | `bc5d3fcb37b7b98658a8c7249458036c9c6e3f0097c90ee3aa5aabe5fb0adc35` |
| `trade-load-01a2965c-6a84-78d5-82c1-9945e3400c78.json` | `cb9b4cfe491b9d3260100049907da24ee71cdbf83c60755675d4c7f49c4ae71d` |
| `trade-sustained-01a2965f-0493-73c2-b526-4c85def5dfe4.json` | `f64414244be5cb896bc5f69c01add2b9105bc50355bed76f854599e1f8f1851c` |

These are simulated source minutes and bounded workloads. They give no production latency guarantee. Continued provider failures, an unavailable primary queue, or more failures than retry capacity can still delay results. No changes were made to production, the original databases or the archive switches.

## Reproduction

Run from the repository root on Node 24.17.0. Start with the [continuation checks](CONTINUE.md). The local programs intercept requests and use freshly migrated databases or verified copies. The original v2 trade seed stays on 0025. Only its disposable copies receive 0026. The sealed historical website and earlier wallet formats stay pinned. Use fresh private output names.

```powershell
$env:WRANGLER_SEND_METRICS = 'false'
$env:WRANGLER_LOG_PATH = (Resolve-Path -LiteralPath 'data/raw').Path
npm run validate:data
npm run typecheck
npm test
npm run build
node --import tsx --test audit/*.test.mjs
node --import tsx audit/spin-history.mjs
node --import tsx audit/worker-migration.mjs
node --import tsx audit/worker-secondary.mjs
node --import tsx audit/worker-mixed.mjs "data/raw/mixed-load-$(New-Guid).json"
node --import tsx audit/worker-trades.mjs "data/raw/trade-drill-$(New-Guid).json"
node --import tsx audit/worker-trade-load.mjs "data/raw/trade-load-$(New-Guid).json"
node --import tsx audit/worker-trade-sustained.mjs "data/raw/trade-sustained-$(New-Guid).json"
node --import tsx audit/community-browser.mjs
git diff --check
```

The browser command uses the local Playwright and Chrome installation as in [Phase 6](INTEGRITY.md#verification-and-repeat-commands). The [regression tests](spin-retries.test.mjs) cover migration, returns, duplicates, blank outcomes, interrupted commits, lost acknowledgements, retry rotation across and within sessions, and poll updates after a failed publication. The [original primary digest check](worker-handoff.mjs) now verifies membership, coverage and wallet counts directly before reconstructing the old zero-valued column for historical hash comparison only. The mixed comparison checks actual current values across all 34 tables. No Worker data is normalized for storage.
