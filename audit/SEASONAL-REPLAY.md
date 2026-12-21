# Seasonal cutoffs and sustained Base arrivals

**December 18, 2026 UTC · Phase 4 local rehearsal. Keep production on hold.** The 397 additional credits cover 52 addresses and 78 member, season and wallet combinations. Two Pass+ gifts were incorrectly credited. The other 395 belong to a broader cutoff estimate. None entered the frozen historical member-choice series.

## Where the 397 came from

[The original replay](INTEGRITY.md#isolated-worker-handoff) had no Apollo responses. The live cutoff treated missing evidence as eligible by default. This added 368 digital mints to the 29 physical Double scans that already counted under the broader definition. The [new review](seasonal-evidence.mjs) matched all 36 requested member and card slugs to distinct Apollo IDs. The public calls sent collection slugs only. A second check against event identity drives the [Worker assertions](worker-handoff.mjs).

| Observed distribution | Member cards | Mint credits | Treatment in the reviewed cutoff |
| --- | ---: | ---: | --- |
| tripleS Divine02 [Winter Hope](https://apollo.cafe/events/triples-winter-hope) 311Z, 312Z and 313Z | 18 | 301 | Shop-associated, split 95, 106 and 100 by number |
| ARTMS Atom02 [third Motion edition](https://apollo.cafe/events/artms-atom02-motion-3rd-edition) 503Z | 3 | 65 | Seasonal event with shop descriptions |
| tripleS Divine02 HaYeon 321Z [November Pass+](https://apollo.cafe/events/triples-pass-november-2026) | 1 | 2 | Exclude both subscription distributions |
| ARTMS [Hyper-Ego](https://apollo.cafe/events/hyper-ego-album) and [Art of BLUE BLOOD](https://apollo.cafe/events/art-of-blue-blood-world-tour) | 9 | 24 | 22 album and two tour scans |
| tripleS [Beyond Beauty](https://apollo.cafe/events/triples-beyond-beauty-album), [Lotte](https://apollo.cafe/events/triples-lotte-home-shopping), [LOVE&POP](https://apollo.cafe/events/triples-lovenpop-pt1-album) and [WAV Japan](https://apollo.cafe/events/wav-japan-3rd) | 5 | 5 | One, one, two and one physical scans respectively |

The events support distribution categories. The [Winter Hope schedule](https://weibo.com/2/detail/5376714737975931) and [mirrored ARTMS notice](https://teapawt.net/official_artms) offer timing context. They do not establish the checkout selection rules or payment for a particular token. One tour card was described as a VIP gift and another as sold. Both count as scans. Preserve the historical holds and do not use these credits as verified sales or official COSMO standings.

| Scope in this 80-minute sample | Quantity | Distinct addresses | Member-season wallet rows |
| --- | ---: | ---: | ---: |
| Selected member-choice candidates | 1,371 | 830 | 872 |
| Original broad cutoff with Apollo unavailable | 1,768 | 876 | 948 |
| Revised cutoff with Apollo unavailable | 1,400 | 834 | 880 |
| Revised cutoff with frozen card evidence | 1,766 | 875 | 947 |

The 1,371 candidates consist of 817 tripleS and 554 ARTMS FCOs. Supply retained all 3,808 FCOs, including 2,437 probable rewards. Five other pairs were already outside those candidates. No input was deducted again. The [impact check](seasonal-impact.mjs) counts positive quantities independently by address and member. The two Pass+ receipts involve different addresses. Removing them reduces the broad address count by only one.

[The cutoff rule](../packages/stats/src/seasonal-credit.ts) preserves curated exceptions, standard digital 101Z–120Z eligibility, physical scans and both members of paired Units. It uses the shared grid code list, excludes probable Spin outputs and requires card-level shop evidence for ordinary uncurated digital distributions. A sibling's listing cannot authorize a credit. A missing classification leaves the mint in supply and is reported in the scheduled result as `seasonalUnresolved`. The marker now identifies tokens contributing to a seasonal wallet balance, including grid credits. A late change to card evidence requires a verified replay from before the affected mints. This is a forward rule. It neither corrects prior credits in place nor guarantees automatic reclassification.

## Historical wallet coverage

The closed 0016 backup has neither cutoff summaries nor wallet seeds. The selected `exclude65` site has 220 summaries and zero wallet rows. Treat those summaries as closed. The separate [seed reconstruction](seasonal-seed.mjs) groups eligible supply and grid observations by member, season and the address ID in the sealed v2 aggregation. It matches the selected 90-second scope through Base 71,790,000, with 8,178,726 candidates and 531,643 grids. Top 1, 3, 10, 25 and 50 quantities, top shares, distinct counts and competition ranks matched all 220 summaries.

There are 2,526,423 wallet rows across 599,422 distinct addresses. Of those rows, 2,500,375 have candidate quantities, 145,815 have grids and 119,767 have both. Among the 872 member-season wallet rows in the later candidate sample, ten already have a positive historical quantity. Nine are ARTMS Atom02 and one is tripleS Divine02. Adding distinct counts would duplicate them. No historical totals were updated.

The reconstruction uses numeric references into a specific private file. The broader cutoff requires a separate full-history rebuild under its own eligibility rules. Never load the member-choice file into a live cutoff writer. [The wallet checks](seasonal-checks.sql) compare an active seed with its own published distribution and flag missing or inconsistent rows in either direction. A database with both tables empty still needs an independent coverage check.

## Sustained queue test

[The harness](worker-throughput.mjs) moves the Base head forward through 80 recorded minutes, ending at 71,814,000. Each tick exposes only logs at or below its head. The last recorded header at each minute boundary was within three seconds of the target. The other two rates expose two or three minutes of the same ordered history per scheduled call. Heights, transaction multiplicity, timestamps and the 90-second pairing window are unchanged. These are accelerated simulations. The built Worker runs in workerd with disposable D1 and R2, 36 frozen card responses in its local cache, simulated RPC and COSMO responses, no external traffic and both archives disabled.

The original Worker served at most 15 Spins while any mint was pending. Every minute had more than 15 inputs. A current capture cursor hid a growing publication backlog. After 80 calls, 1,485 mints and 1,644 Spins were unfinished. The oldest was 2,715 seconds old and 110 additional calls were needed. A 40-input trial kept up normally, but needed one extra call after the outage. The revised scheduler allows up to 80 queued inputs during a mixed tick at the 400-token setting, keeping the existing combined 415 mint and Spin metadata slots. With 80 queued inputs, 335 mint slots remain. A publication retry spends neither budget. Spin-only ticks retain the 40-input cap.

| Arrival pattern | Arrival ticks | Peak unfinished mints / Spins | At last arrival | Oldest unfinished work | Extra drain ticks |
| --- | ---: | ---: | ---: | ---: | ---: |
| One minute per tick | 80 | 0 / 0 | 0 / 0 | 0 s | 0 |
| Delayed input, five missed calls and failed publication | 80 opportunities | 252 / 156 | 0 / 0 | 482 s | 0 |
| Two minutes per tick | 40 | 0 / 3 | 0 / 0 | 1 s | 0 |
| Three minutes per tick | 27 | 611 / 687 | 605 / 684 | 1,152 s | 9 |

Peaks are separate maxima after each scheduled opportunity. Ages use source time. The interrupted case withheld metadata for a known Spin input until tick 15. Its possible reward stayed pending past the normal expiry interval. Calls 31–35 were skipped. A D1 trigger interrupted publication at 36. Another isolated Worker restored the interrupted state and both queues cleared at 41 with arrivals continuing. At triple rate, seven observations exceeded the 15-minute threshold even with a current scan cursor.

All four runs converged on the same primary result after draining. Every one of the 2,442 reward links matched the independent replay, including three across the handoff. The comparison includes cutoff wallets, ranks, collection days and event identity. It excludes processing clocks, retry fields and the supply snapshot taken when a Spin was processed. Compared with the normal run, 124, 566 and 1,320 input supply snapshots differed under interruption, double and triple rates. This timing-sensitive value can affect rare-sacrifice highlights. It is not an event-time supply reconstruction. The earlier fixed-batch recovery check still compares those fields.

These tests do not establish cloud throughput, remote request latency, sustained provider availability or D1 limits on a full wallet population. The fixture starts with a roster, a boundary cursor and 14 unmatched prior inputs. The historical 2.5 million wallet rows were checked separately. The frozen endpoint remains stale and health remains degraded. Any future live decision needs matching historical coverage, late metadata replay, backlog headroom and a separately authorized production-equivalent restore.
