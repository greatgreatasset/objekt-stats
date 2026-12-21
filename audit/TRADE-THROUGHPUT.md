# Trade settlement and backlog recovery

This is the pre-0026 comparison. See [Spin wallets and secondary retries](SPIN-RETRIES.md) for the updated failure and recovery measurements.

December 21, 2026 UTC · Offline Worker tests

**The seven extra calls used the minimum possible number of calls under the current rules.** At the final recorded header, 167 closed transfer legs in 12 sessions still needed 155 token lookups. Six calls supplied 25 each and the seventh supplied five. Another 881 legs were still inside their session windows. All 881 stayed open.

## Reconstructing the last four minutes

The [recorded replay](worker-trade-load.mjs) starts from the [matched v2 seed](TRADE-HANDOFF.md) with 798 open transfers at Base block 71,790,000. The recorded 8,630 logs add 1,279 eligible transfers through 71,814,000. The [independent queue check](trade-backlog.mjs) groups ordered transfers by unordered pair. It allows gaps through 30 minutes and a span through one hour. A session qualifies only when the captured header is **strictly more than 30 minutes** after the last leg. Each call checks the transfer keys, settlement status of the entire session and positive metadata for completed legs.

At minute 24, six 101-leg sessions and one four-leg session qualified together. The Worker cleared that backlog by minute 53 while arrivals continued. At minute 76 all 941 closed legs had settled. There were still 1,087 open legs, all within their windows. Using the raw open count as backlog would misdiagnose this point.

At minute 77, six sessions of 88, 87, 57, 7, 1 and 1 legs closed together. They required 241 new lookups. Another 14 became due over the next three minutes. The Worker used all 100 available trade lookups during those four calls, without retries. It published the 88-leg session and retained 12 positive results for the remaining sessions.

| Call | Newly required IDs | Trade lookups | Legs published | Closed legs waiting | IDs still needed |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 76 | 9 | 9 | 9 | 0 | 0 |
| 77 | 241 | 25 | 0 | 241 | 216 |
| 78 | 7 | 25 | 0 | 248 | 198 |
| 79 | 1 | 25 | 0 | 249 | 174 |
| 80 | 6 | 25 | 88 | 167 | 155 |
| 81 | 0 | 25 | 0 | 167 | 130 |
| 82 | 0 | 25 | 0 | 167 | 105 |
| 83 | 0 | 25 | 87 | 80 | 80 |
| 84 | 0 | 25 | 0 | 80 | 55 |
| 85 | 0 | 25 | 0 | 80 | 30 |
| 86 | 0 | 25 | 75 | 5 | 5 |
| 87 | 0 | 5 | 5 | 0 | 0 |

Calls 81–87 replay the same header. The [Worker](../apps/web/src/lib/server/live-sync.ts) resolves up to 25 token IDs per eligible call and considers the oldest complete session on up to 64 pairs. It can store partial metadata progress while withholding the entire session from publication. Increasing the pair page alone would save no calls here. The [small tests](trade-backlog.test.mjs) isolate both limits. One token moving across 65 pairs needs two pages with one lookup. One pair carrying 101 distinct tokens needs five calls even with an otherwise empty queue. Replaying a lost acknowledgement preserves all 101 legs exactly once.

## Recorded schedules and restart

The following counts are measured after the call completing primary work at the last header. The last column counts further scheduled calls at that header. Every recorded arrival reached its requested header on that call.

| Source minutes per call | Primary calls | Peak closed legs waiting | Closed legs waiting at end | Missing IDs at end | Extra calls |
| --- | ---: | ---: | ---: | ---: | ---: |
| 1 | 80 | 629 | 167 | 155 | 7 |
| 1 with temporary 404 and restart | 80 | 656 | 167 | 155 | 7 |
| 2 | 40 | 654 | 432 | 376 | 16 |
| 3 | 27 | 708 | 708 | 626 | 26 |

The best possible missing-ID count after each call is the previous minimum plus newly due distinct IDs, less 25, floored at zero. This assumes a cold start, successful reads and every trade slot available after closure. The clean one- and two-minute runs matched this bound after every call. At triple speed, call 24 used 300 mint and 114 Spin reads. The primary allocation and reserve left zero trade lookups. That missed page accounts for the difference between 601 ideal and 626 actual outstanding IDs. All combined metadata counts stayed within 415.

The restart run withheld one token in a 101-leg session from calls 24 through 54. Four requests returned 404. After call 27, the sandbox saved the partially resolved queue and restored it in another Worker. The cursor, open rows, metadata and attempts matched on restart. By call 54 only that session was waiting, with one ID missing. Call 55 published all 101 legs together and two more legs. The later seven-call drain remained the same.

All four runs checked the complete checkpoint, 1,100 expired and 96 traded legs, the exact 881 open rows, all 7,435,330 scoped memberships and the [independent aggregate control](trade-compare.mjs). Every statistical field matched across 14,188 collections, 29 members, 2,848 artist-days and 279 selected recent rows. The other 23 recent entries were unchanged from the seed. The minute runs matched the complete primary digest. Processing-time Spin input supply differed from the minute run on 561 inputs at double speed and 834 at triple speed. All other compared primary facts matched.

## Sustained arrivals

The [synthetic test](worker-trade-sustained.mjs) uses a separate empty, migrated D1 with one card and one member. It generates two reciprocal exchanges and one one-way transfer per five new token IDs, with different wallets per pair. Each simulated minute brings one scheduled call. The first 31 calls capture transfers before any qualify. New logs continue through call 330. The last 31 calls advance synthetic chain time so the remaining sessions can close. No generated block or transfer enters the recorded replay.

| Calls | New IDs due per call | Clean backlog at end | Observed behavior |
| --- | ---: | ---: | --- |
| 32–91 | 20 | 0 | Five spare lookups per call |
| 92–151 | 25 | 0 | All trade slots used |
| 152–211 | 35 | 600 | Ten more IDs waiting each call |
| 212–241 | 25 | 600 | Backlog stayed flat for 30 calls |
| 242–301 | 15 | 0 | Ten fewer waiting each call |
| 302–361 | 15 | 0 | Kept up through final closure |

**Recovery needs spare capacity.** At the peak, 600 closed legs in 360 sessions were waiting. Processing exactly 25 new IDs per call sustained throughput without reducing that backlog. With 15 due each call it cleared in 60 calls, while new logs were still arriving. At call 301 another 465 legs were within their windows.

The interrupted run returned 404 on all 145 metadata requests in calls 37–42. A trigger aborted the ranking update late in the settlement batch on call 43. All 25 requests from that call had to be repeated. The published rows, memberships and durable evidence retained the pre-failure digest. The restored Worker started with 140 closed legs waiting in 84 sessions and 620 still within their windows. With 20 new IDs due per call, the backlog fell to five at call 70 and cleared on call 71, 28 calls after restart. The oldest waiting session reached 33 minutes past its closure threshold during recovery.

Both runs verified all 7,350 transfers, 5,880 traded legs, 2,940 exchanges, 1,470 one-way legs and the same 5,880 trader addresses in each of the card, member and day scopes. The interrupted run made 7,520 requests and retained 7,495 attempts. Excluding update clocks and retry counts, both final digests were `a577d865fdd61083d337d6da78d5497c82073456f02f7f7b1655786f6e92db76`.

## Reproduction and limits

Use Node 24 from the repository root. Run the [matched handoff checks](TRADE-HANDOFF.md#local-checks-and-repeat-commands) first. Both programs use the built Worker, intercepted requests and disposable local bindings. Keep all previous outputs private and read-only. The reports contain aggregate timelines and digests. Use new paths every time.

```powershell
node --import tsx audit/worker-trade-load.mjs "data/raw/trade-load-$(New-Guid).json"
node --import tsx audit/worker-trade-sustained.mjs "data/raw/trade-sustained-$(New-Guid).json"
```

In each timeline, `active` counts captured legs within the window, `waiting` counts closed legs still open, `groups` counts their sessions, and `age` is the maximum seconds past the 30-minute threshold among those sessions. Age uses the captured header and stops advancing at a stationary head. `incoming` counts first appearances of distinct IDs in closed sessions. `lookups` measures the change in committed attempts. `requests` includes outbound metadata requests even if the transaction rolled back, including primary reads in the recorded run.

The reviewed reports under `data/raw` use format version 2. Timings can vary on repeat runs.

| Private report | SHA-256 |
| --- | --- |
| `trade-load-01a295ec-9596-722b-bfc0-ecb16b08cc6d.json` | `4910bbdf34a0913f6f3751ecffafce2a00549bb862aeec964c15be61b9d93349` |
| `trade-sustained-01a295ee-97c1-71ad-abbe-07de8616b077.json` | `f296d4e5f1942ae09dc6954706fa4257a61a7fcc10b1749d7128f13bae23b5c7` |

The synthetic workload isolates settlement with no concurrent mint, Spin or Gravity workload. Actual traffic can reuse IDs across pairs or depend on unavailable evidence. The recorded run covers 80 source minutes with bounded primary data and no live provider traffic. The tests establish local behavior under those inputs. They do not establish production capacity, D1 cost, a live catch-up time or a safe cutover. Keep the closure rules, atomic publication, primary priority, lease and existing budgets unchanged.
