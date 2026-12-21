# Full seasonal wallet replay

**December 19, 2026 UTC · Phase 4 · Local, incomplete.** The reviewed cutoff seed contains **3,007,848 wallet rows across 603,005 addresses** through Base 71,790,000. The built Worker used the entire population on disposable D1 copies. Normal and double-rate arrivals drained during the window. Triple-rate arrivals accumulated a backlog even with a current capture cursor.

## What the seed counts

A row is one artist, season, member and recipient address. Each row contains separate Objekt and Grid quantities. The [seed builder](broad-seed.mjs) uses the pinned v2 aggregation, selected catalog and roster, exact member evidence and the [Worker cutoff rules](../packages/stats/src/seasonal-credit.ts). The [SQL](broad-wallets.sql) starts with one supply representative per token. It excludes ambiguous opening and dual-contract positions, direct mints to Spin and probable reward outputs from cutoff credits. Inputs are never deducted a second time. The 90-second result is the only pairing window used here.

| Reviewed historical scope | Objekt credits |
| --- | ---: |
| Seasonal digital FCOs | 6,990,321 |
| Curated selections | 7,971 |
| Shop-associated cards already in the member-choice estimate | 1,180,434 |
| Additional shop-associated cards | 902,416 |
| Physical scans credited to a single member | 1,553,798 |
| 143,313 eligible paired Units with two credits apiece | 286,626 |
| **Total** | **10,921,566** |

The first three lines reproduce the 8,178,726 selected member-choice candidates. The additional 2,742,840 credits have a different meaning. In particular, a shop-associated random pack can contribute to a collector threshold without establishing member choice or the price paid. A Unit contributes to both resolved members and remains one token in supply. The separate grid count stayed at 531,643. No wallet addresses were linked.

The 65 unresolved groups, earlier 25 holds, 18 conflicts, subscription distributions and other ineligible positions stay outside the new seed. The [additional collection review](broad-evidence.mjs) used public Apollo slugs only. It checked 886 random-pack, 144 unit-random and 346 previously unverified cards beyond the earlier frozen reviews. Of 1,376 responses, 1,363 returned matching collection IDs. Thirteen digital 601Z Unit slugs returned no card data. The existing Unit rule uses the two roster codes for those cards. It does not imply purchase. The 602Z reward Units were excluded.

The 902,416 extra shop-associated credits include 681,475 from random packs, 63,312 from unit-random Double cards and 157,629 from previously unverified distributions. Another 142 cards with 137,615 otherwise available observations lack an eligible event channel. Ten unmapped cards have 80,793 observations. Keep them outside these totals. The review preserves earlier exclusions and does not revisit every historical gift label.

**224 member-season summaries.** Four Cream01 members have eligible shop-associated random packs without any prior member-choice or grid participation. Their coverage is Chaewon (4,968), JiYeon (4,745), SeoAh (4,306) and Sullin (4,323). These observations include Blind DCOs and Children's Day. Their presence does not settle the separate 325Z giveaway or its allocation. The first build assumed the older count of 220 and rolled back. Both v2 builds require all 220 old keys and exactly these four new keys. The [distribution checks](seasonal-checks.sql) compare wallet totals, distinct counts, top 1/3/10/25/50 quantities, shares and competition ranks.

## Late card evidence

Both versions were built independently through the same boundary. The `before` control withholds the previous 36-card supplement while retaining the other evidence. It is a counterfactual, not an earlier production snapshot. The `reviewed` run applies the supplement to the entire historical interval and starts the subsequent Worker replay with the matching cache. Never patch an old cutoff by adding the difference in aggregate counts.

| Measure at Base 71,790,000 | Before supplement | Reviewed |
| --- | ---: | ---: |
| Wallet rows | 3,004,744 | 3,007,848 |
| Distinct addresses | 602,963 | 603,005 |
| Objekt credits | 10,898,874 | 10,921,566 |
| Positive Objekt rows | 2,987,187 | 2,990,359 |
| Grid credits | 531,643 | 531,643 |
| Positive Grid rows | 145,815 | 145,815 |

The [independent comparison](broad-compare.mjs) looked up the affected supply records again by card and wallet. Winter Hope adds 22,110 credits and the third ARTMS Motion edition adds 582. The Pass+ card changes from unresolved to excluded. The physical scans were already eligible. The 22,692 credits create 3,104 new wallet rows, with further credits going to existing keys. The whole resulting wallet table matched the independently rebuilt reviewed version. Nine member-season totals, five top-ten quantities, 15 cutoff ranks and 16 collector ranks changed. No grid outcome or unrelated card decision changed.

After the 24,000-block extension, the control has 10,900,274 credits and the reviewed replay has 10,923,332. The difference of 23,058 comprises 22,692 earlier credits and 366 later ones. Both runs still have 1,371 FCO member-choice candidates in the extension. The reviewed result has 3,008,762 wallet rows and 531,689 grid credits. It added 914 wallet rows. Thirty-four of the later positive Objekt keys already had a positive balance. Distinct counts must be recomputed from the union.

## Full-population throughput

The [test](broad-throughput.mjs) copies a checked seed to a new isolated Miniflare D1 for every scenario. It installs the simulated cursor, hash and 14 open prior inputs only on the copy. R2 stays empty, archives stay disabled and all Worker outbound requests are intercepted. The [80-minute window](SEASONAL-REPLAY.md#sustained-queue-test) contains 4,507 mints, 2,844 Spin inputs and 1,279 other transfers. The accelerated tests expose more of the original chain history per scheduled call. They keep the original timestamps, transaction multiplicity and ordering.

| Reviewed scenario | Scheduled opportunities | Peak unfinished mints / Spins | Last arrival | Extra drain calls | Local p95 / max |
| --- | ---: | ---: | ---: | ---: | ---: |
| Normal | 80 | 0 / 0 | 0 / 0 | 0 | 307 / 346 ms |
| Delayed metadata, missed calls and restart | 80 | 252 / 156 | 0 / 0 | 0 | 270 / 362 ms |
| Double rate | 40 | 0 / 3 | 0 / 0 | 0 | 311 / 340 ms |
| Triple rate | 27 | 611 / 687 | 605 / 684 | 9 | 402 / 419 ms |

Peaks are separate maxima. At double rate, 37 of 40 calls ended with both queues empty. At triple rate the oldest outstanding work reached 1,152 seconds of source time. Seven observations crossed 15 minutes. No blocks were skipped to drain the backlog. The restart test held a Spin lookup until tick 15, missed ticks 31–35 and aborted publication at tick 36. A cold restore caught up by 41. A stale source checkpoint kept health degraded after draining.

The [independent wallet check](broad-oracle.mjs) recomputes the expected changes by token and address, checks the per-token markers, then streams all 224 wallet groups from the stopped Worker database. Every reviewed schedule ended with the same wallet digest and primary results. All 2,442 probable reward links matched. The primary comparison excludes processing clocks, retry fields and the supply observation taken when each Spin was processed. The latter differed for 124 inputs on restart, 566 at double rate and 1,320 at triple rate. These values can affect rare-sacrifice highlights. They remain processing-time observations.

**Read cost matters.** The [read-only D1 probe](broad-reads.mjs) repeated the four indexed wallet queries per roster member on the reviewed seed. Refreshing tripleS Divine02 read 175,756 rows, including 173,356 for counts and sums. ARTMS Atom02 read 100,306. The largest measurement was tripleS Atom02 at 552,085. These are separate measurements of the wallet queries alone. They exclude all other Worker work and do not predict cloud billing.

**Limits.** This tests full historical seasonal wallets and cutoff indexes. Release, trade and activity ledgers in the Worker start at the fixture boundary. The simulation does not reproduce a full production database, live provider latency, service quotas or changing deployment conditions. Local timings include dispatch and local scheduling overhead and can vary with other processes. No cloud switch, external publication or production restore occurred. Keep the broader and member-choice seeds separate. See [the runbook](INTEGRITY.md#full-seasonal-wallet-population) for verification and rollback.
