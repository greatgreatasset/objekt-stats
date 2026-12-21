# Mixed Worker load and backlog recovery

This is the pre-0026 comparison. See [Spin wallets and secondary retries](SPIN-RETRIES.md) for the current implementation and version 3 results.

December 21, 2026 UTC · Local synthetic evidence

**The Worker cleared all due work while traffic continued at one source minute per call.** Trades recovered last, at call 130 in the clean run and 142 after an interrupted publication and restart. The faster schedule still had 220 eligible transfer legs waiting at the final block. Nine further calls cleared them. All three schedules produced the same 32-table comparison and identical reward links, trade membership and Gravity results.

**The distinct Spin wallet summary was wrong in all three runs.** The retained ledgers contained 1,699 tripleS and 1,524 ARTMS wallets. The summary stored zero for each. See the [wallet check](#distinct-spin-wallets) before interpreting the comparison.

## What ran

The [runner](worker-mixed.mjs) invokes the compiled scheduled Worker with one clock for all four pipelines. Each run starts with an empty local D1 migrated through 0025, a private empty R2 bucket and intercepted requests. The [fixture](mixed-fixture.mjs) generates 180 source minutes across midnight UTC. It uses four members across two artists, disjoint token IDs, ordered logs, fixed synthetic headers and preloaded poll metadata. No generated inputs extend a recorded interval.

* A normal minute contains 44 mints including 12 Spin rewards, 12 corresponding inputs and generally one extra input without a reward. Minutes 51–56 each contain 440 mints and 161 Spin inputs in a single block. These blocks exceed the 400-token capture page.
* A normal minute adds 15 trade legs. Minutes 20–43 add 35 each, plus two 30-for-30 sessions across 16 cards each in minute 20. These first qualify in minute 51. The closing gap must exceed 30 minutes.
* Each normal minute adds one poll and nine reveal transactions. Minutes 51–66 each add five polls and 20 reveal transactions. Each reveal covers several votes at an explicit offset. One poll has 324 voters. Each artist draws from 389 addresses so the all-time results must select the top 250. Votes, reveal logs and finalization arrive together for each poll.

Every schedule reached the existing limits of 415 combined mint, Spin and trade metadata requests, 15 Gravity body reads and four poll publications per call. A partial block retained the 80-input Spin ceiling. Complete blocks could take up to 160 inputs. The 25-lookup trade ceiling and 64-pair page stayed in place. Gravity body reads are separate from the 415 metadata budget. The restart run reached 426 requests across those two categories alone. Other RPC and D1 operations are additional.

## When each queue recovered

The [per-call measurements](mixed-play.mjs) compare published results with everything offered at the source head, including work beyond a lagging cursor. Recovery means the first call after the last outstanding item in that phase. Mint and Spin recovery includes unpublished mints, unresolved inputs, missing reward links and overdue blanks. Gravity recovery includes capture, reveal decoding and poll publication. Trades count only closed sessions. A further outage at the end of the restart trial is measured separately.

| Schedule | Total calls | Calls reading all four workloads | Mint and Spin recovery | Gravity recovery | Trade recovery | Calls at fixed head after arrivals |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Clean | 180 | 141 | 60 | 100 | 130 | 0 |
| Restart | 182 | 140 | 61 | 107 | 142 | 2 |
| Faster arrivals | 139 | 105 | 36 | 130 | 139 | 9 |

The clean and restart runs advance one source minute per call until minute 180. The faster schedule advances two minutes per call for 50 calls, then one minute per call. Its call 36 reaches source minute 72 and call 130 reaches minute 180. The final nine calls see the same header. They settle 25 legs each on eight calls and 20 on the last.

| Peak outstanding work | Clean | Restart | Faster arrivals |
| --- | ---: | ---: | ---: |
| Mints awaiting publication | 630 | 967 | 1,635 |
| Spin inputs awaiting processing | 486 | 567 | 726 |
| Closed trade legs | 560 | 678 | 1,020 |
| Reveal bodies | 200 | 245 | 476 |
| Incomplete polls | 50 | 60 | 94 |
| Gravity capture lag in source minutes | 8 | 10 | 20 |
| Oldest incomplete poll in source minutes | 13 | 60 | 45 |
| Oldest waiting trade past the closing gap in captured minutes | 23 | 96 | 52 |

**A current cursor can coexist with delayed results.** On clean call 59, Gravity capture caught up but 165 reveal bodies and 42 polls were still outstanding. Fresh work gets priority over previously attempted trade and reveal reads. On restart call 141 just eight closed legs remained, but the oldest session was 96 minutes beyond the closing gap. Monitor backlog age alongside counts.

## Interruption and recovery

1. Calls 46–48 returned missing trade metadata and unavailable Gravity transaction bodies. Call 49 aborted the trade ranking update and Gravity member rollups. The runner verified that the late transaction failures left published tables and trade evidence unchanged. Independently committed capture and reveal progress survived.
2. On call 50 one mint and one Spin lookup returned 404. The Worker applied 42 mints before a trigger stopped publication. Two mints were pending, including the possible reward for the queued input. The 75 due trade legs, 30 outstanding reveal bodies and five unfinished polls remained recoverable.
3. A fresh Worker restored the digest-checked snapshot. The state comparison covered both cursors, pending work, retry evidence and results. Call 51 finished the old publication without new metadata or reveal reads. The primary surge then produced six partial calls. Gravity capture reached the head on call 60. All four pipelines had caught up by call 142.
4. The second outage withheld trade metadata and Gravity bodies on calls 179–180 and one mint and Spin input on call 180. The fixed-head test started with two pending mints, one input, 30 closed trade legs, 18 missing reveal bodies and two unfinished polls. After one more call only five closed legs, three bodies and one poll remained. Call 182 cleared them.

## End-state checks

The [independent checks](mixed-check.mjs) compare each run with generated facts, run the live, seasonal and secondary SQL diagnostics, then compare sorted table digests across schedules. Excluded operational fields include update clocks and retry counts.

* All 10,296 mints remained in supply. Exactly 3,048 rewards paired to their designated inputs, leaving 7,248 seasonal credits and 175 blank outcomes. The input season, exact wallet balances and cutoff distributions matched.
* Of 3,300 transfers, 2,835 settled. Those included 2,292 traded legs in 1,088 swaps. The 6,592 scoped trader memberships matched. All 465 remaining legs were still within the closing window and matched the final checkpoint exactly.
* All 5,685 votes, 7,580 COMO, 1,796 reveal bodies and 244 polls reconciled. Checks covered vote identities, both candidate totals, winner guards, wallet histories, timeline totals, top-list sizes, parent totals, the two top-250 voter rankings and member backing. The Worker published polls 293, 310 and 470 times respectively, including provisional updates.
* The common digest was `36e0b8ae2ff9c717469e6f3112e8b7e9f8c096aba1d37ad6f9f5e7b66017b568`. Processing-time input supply is measured separately. Against the clean run, 492 observations changed after restart and 1,121 under faster arrivals. The notable Spin feed uses that supply. It held 540, 540 and 528 rows respectively. Each feed matched its own supply threshold and reward links.

### Distinct Spin wallets

The [read-only diagnostic](spin-wallets.sql) counts retained paired and blank inputs by distinct lowercased wallet per artist. It excludes open inputs. All inputs are available in this synthetic run. The [live outcome upsert](../apps/web/src/lib/server/live-leaderboards-spins.ts) initializes `unique_spinners` to zero and leaves the field unchanged on subsequent updates. The [Spins view](../apps/web/src/routes/spins.tsx) also labels the summary as paired Abstract spins even when the local fixture contains only Base outcomes and includes blanks.

The test records the discrepancy explicitly. Equal replay digests alone cannot establish correct totals. A retained set on a historical database can omit older or archived wallets. Adding a new distinct count to a previous aggregate can double-count returning addresses. Any correction needs matching wallet evidence and an explicit scope. No live summary or application behavior was changed in this investigation.

## Reproduction and limits

Run from the repository root on Node 24.17.0 using fresh paths. The [tests](mixed.test.mjs) check workload overlap, RPC ranges, withheld reveal offsets, recovery measurement and wallet scope. Expect one injected `mixed_publish_stop`, trade and poll deferral warnings, and the distinct-wallet warning.

```powershell
$env:WRANGLER_SEND_METRICS = 'false'
$env:WRANGLER_LOG_PATH = (Resolve-Path -LiteralPath 'data/raw').Path
npm run build
node --import tsx --test audit/*.test.mjs
node --import tsx audit/worker-mixed.mjs "data/raw/mixed-load-$(New-Guid).json"
```

The reviewed version 2 report is `data/raw/mixed-load-01a295fe-0911-7f06-9320-e49fe173791a.json` with SHA-256 `c9c28e1733574d96bdfe2b805574d35f705fcfbf2724463d1782715e6ec378b4`. Its input digest is `f0481493b302f484e65663cd5076c2323db4b08faeb987198fba7b18e86215b1`. The earlier version 1 summary began checking recovery after minute 66 and reported call 67 for two primary recoveries that occurred earlier. Preserve both generations and all pilot files read-only.

Local 95th-percentile call durations were 294, 274 and 298 ms respectively. They exclude measurement queries and use intercepted providers. The test exercises real local rollups on synthetic data with preloaded metadata, two candidates per poll and a bounded wallet population. It cannot establish cloud quotas, production storage or latency, provider completeness, large historical rollup cost or a safe handoff. Both archive switches stayed off.
