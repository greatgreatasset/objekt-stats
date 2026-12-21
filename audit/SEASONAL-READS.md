# Seasonal D1 reads and overload recovery

**December 19, 2026 UTC · Phase 4 local rehearsal.** Across the 15 artist and season combinations in the [reviewed seed](BROAD-SEED.md), one full-roster projection per season read 23,412 wallet rows in local D1. The earlier queries read 3,158,912. That is a **99.26% reduction** in the measured wallet queries. A fourfold burst still exceeded the Spin budget. The restored Worker caught up while new events continued to arrive.

## What changed

The [projection](../apps/web/src/lib/server/seasonal-projection.ts) uses the previous reconciled totals, counts and an indexed lookup for each changed member and wallet. It adds the quantity once. An address contributes to the distinct count only on its first positive balance for that metric. A collector can already hold Objekts and receive a first Grid, or the reverse. The existing Unit mapping credits both members.

For each changed metric, read at most the 50 highest balances and merge the changed wallets by address. An unchanged address outside the top 50 cannot displace a higher balance when all changes are positive. Replacing entries by address avoids counting a returning leader twice. Ties at the boundary give the same quantities regardless of which equal addresses the index returned. Recalculate ranks across all participating members, including members whose own quantities stayed constant.

The [publisher](../apps/web/src/lib/server/live-leaderboards-spins.ts) uses the existing Base lease. It now commits the wallet increments, token credit markers and cutoff rows together in one fenced D1 batch per season. A lost acknowledgment leaves the markers available for retry. A partial marker set stops publication. A season with summaries and no wallet seed stays closed. For a missing summary or a detected legacy split write, the index prefix supplies the full distribution below 50 wallets. Larger groups can require a one-time recount. A visibly truncated positive wallet set stops the update.

**Precondition for using saved totals.** Verify the complete seed, including [the wallet distribution checks](seasonal-checks.sql), before handoff. A top-50 query cannot reveal arbitrary corruption lower in the distribution. Rebuild from a matched checkpoint for negative changes, reclassification or a changed chain history. Preserve all original receipts and backups. These rehearsals do not authorize a live rollout.

## Read measurements

The [read probe](broad-reads.mjs) runs the previous aggregate and top queries, then calls the Worker projection on the same disposable copy. The full-roster case proposes both Objekt and Grid increments for a new address per member and a returning leader wherever one exists. The single-member case proposes one new address with both increments. No test deltas are committed by this probe.

| Artist and season | Previous rows | Full roster | Single member | Full-roster reduction |
| --- | ---: | ---: | ---: | ---: |
| tripleS Atom02 | 552,085 | 2,520 | 102 | 99.54% |
| tripleS Divine02 | 175,756 | 2,520 | 102 | 98.57% |
| ARTMS Atom02 | 100,306 | 525 | 102 | 99.48% |

The comparison uses Miniflare D1 `meta.rows_read` for wallet lookups, top lists and any recount. It excludes the small season summary and presence checks, preparation, writes, reconciliation and unrelated pipelines. The Worker exposes this same scope as `seasonalWalletRowsRead` in the scheduled result. The 80 normal ticks reported 45,447 reads in total, averaging 568 and peaking at 835 per successful tick. These local measurements do not predict cloud billing or network latency.

## Sustained overload

The [full-population test](broad-throughput.mjs) starts each schedule on a fresh copy of the reviewed 3,007,848-row seed. The [arrival driver](worker-throughput.mjs) exposes recorded Base logs in order, retaining original header hashes, transaction sizes, timestamps and Spin intervals. Rates refer to minutes of recorded events admitted per scheduled call. The forced fault occurs inside a disposable database. All Worker traffic is intercepted locally.

1. Admit four source minutes per tick for 14 ticks. Abort the first cutoff insert on tick 11, after the attempted wallet and credit marker writes. Verify unchanged wallet sums and no credited markers on the interrupted applied batch.
2. Close workerd, preserve that isolated state and restore it in a fresh instance. Advance the simulated head. The first recovery call must finish publication without consuming another page of pending mints or Spins.
3. Return to one source minute per tick after source minute 56. Continue admitting traffic through minute 80. Both queues first cleared at minute 78 (call 36 of 38). No idle drain call was needed.

| Reviewed schedule | Peak unfinished mints | Peak unfinished Spins | Oldest work in source seconds | Additional calls after last arrival |
| --- | ---: | ---: | ---: | ---: |
| Normal | 0 | 0 | 0 | 0 |
| Fourfold burst, abort and restart, then normal | 854 | 940 | 1,600 | 0 |
| Delayed input, five missed calls and restart | 252 | 156 | 482 | 0 |
| Double rate | 0 | 3 | 1 | 0 |
| Triple rate throughout | 611 | 687 | 1,152 | 9 |

Peaks are separate maxima. Fifteen opportunities crossed the 15-minute queue threshold in the fourfold test. Triple rate throughout left 605 mints and 684 Spins outstanding at the last arrival. Lower D1 reads leave the existing intake limits intact. A sustained rate above processing capacity can still grow a backlog. Keep monitoring the oldest unpublished mint and queued Spin, even when the capture cursor is current.

The [independent comparison](broad-oracle.mjs) checks all 224 distributions, the full resulting wallet set, credit markers and the original reward links. The reviewed endpoint has 3,008,762 wallet rows, 10,923,332 Objekt credits and 531,689 Grid credits. All 2,442 probable reward links match. As in the prior run, the cross-schedule digest excludes processing clocks, retry fields and the input supply observed when processing each Spin. The latter varies with batching and can affect rare-sacrifice highlights. Full historical scale applies to seasonal wallets only. Other activity comes from 8,630 recorded transfers. The endpoint is stale and historical status remains incomplete.

See [the replay commands and digests](INTEGRITY.md#seasonal-read-optimization-and-overload).
