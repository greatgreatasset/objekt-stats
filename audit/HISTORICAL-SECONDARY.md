# Historical Gravity and trader membership investigation

December 20, 2026 UTC · Local comparison · Sources and outputs are private

## Findings

**The two large Gravity differences are event totals attached to individual polls.** The first poll's 2,371 COMO agrees with all available poll-specific evidence. Poll 59 has a separate problem. The contract processed the same 20 positions twice and never revealed the last 20. Keep those wallet choices unknown.

**The older trade sets can be reconstructed.** All seven membership counts agree with both historical controls at every stored key. The December backup contains a short November Abstract sample. The separate, later November export has much wider coverage. Adding either to an existing database would mix generations. The combined chain comparison below is a third, deliberately incomplete read model.

No production data was queried or written. Direct reads of the public Polygon network and Apollo supplied independent historical evidence. All replays, browser checks and restoration tests ran locally. Original files, release holds, archive settings, rankings and result eligibility rules are unchanged.

## Gravity

[The offline replay](gravity-history.mjs) checked the 177 polls in the 0016 website backup against the frozen Gravity index. Its 176 nonempty polls have 1,249,287 votes and 19,063,703 COMO. Their raw vote counts, distinct wallets, position ranges, revealed counts, amounts and wallet summary counts agree. Ten polls have no recorded official total, including one empty poll. Of 1,766 candidate rows, 1,240 have a recorded result to compare. Only the two candidates in poll 59 differ.

For the two disputed events we also captured public Polygon logs from creation through finalization, all 1,312 reveal transaction inputs and the corresponding Apollo summaries. The [historical Governor reads](gravity-state.mjs) used `votesPerCandidates(uint256)` at each finalization block. Block hashes and the two relevant receipts were cross-checked through a second provider. The [Governor proxy](https://polygonscan.com/address/0xc3e5ad11ae2f00c740e74b81f134426a3331d950#readProxyContract) and [published interface](https://polygonscan.com/address/0x438a3b3fe99e56c6250B561C4cD968215dE4F3bF#code) identify the view. Historical state was read through the proxy at fixed blocks. This check does not assume that the current implementation was active throughout 2022.

The 11 polls contain 25,093 votes and 23,804 wallet–poll rows. The transaction hashes, log indices, vote positions, voters, block numbers, dates and amounts all matched the local index. The distinct-position replay also matched every stored candidate amount and wallet breakdown. This means the poll 59 gap is present in the public execution history as well as the local data.

### Our First Grand Gravity

[Apollo event 2](https://apollo.cafe/gravity/tripleS/2) repeats 10,758 in the event result and the result embedded in Day 1. The [parser](../packages/stats/src/gravity.ts) reads that nested field as a poll total. The other days lack a separate total. COSMO poll 1 maps to on-chain poll 0.

| COSMO poll | Polygon ID | Votes | COMO | Candidate 0 / 1 at last finalization |
| --- | --- | ---: | ---: | ---: |
| 1 | 0 | 1,271 | 2,371 | 972 / 1,399 |
| 2 | 1 | 966 | 1,992 | 1,251 / 741 |
| 3 | 2 | 984 | 2,351 | 1,099 / 1,252 |
| 4 | 3 | 1,188 | 4,044 | 2,247 / 1,797 |

The four days add to 10,758 exactly. Day 1's two Apollo candidate amounts agree with the distinct vote positions and the final Governor view. There is no 8,387-COMO shortfall to backfill. The missing standalone poll-level declaration remains a limit for the site's existing comparison rule.

Day 3 has two finalizations. The first reveal pass repeated positions 420–439 and missed 960–979. At block 33,533,340 the candidate totals were 1,145 and 1,204. At 33,535,039 both were zero. A later complete pass produced 1,099 and 1,252 at 33,535,256. All 964 positions common to both passes agree. Retain the two passes separately. Combining them would double-count votes. The block reads establish a reset, without establishing why it happened.

### Choose the Main Song

[Apollo event 3](https://apollo.cafe/gravity/tripleS/3) similarly reports 57,340. The seven poll amounts are 6,793, 5,128, 5,151, 8,920, 6,057, 7,264 and 18,027. They sum to 57,340 exactly. The event and poll totals therefore answer different questions.

| Evidence for COSMO and Polygon poll 59 | Song A | Song B | Sum |
| --- | ---: | ---: | ---: |
| Unique positions with recorded choices | 3,213 | 3,551 | 6,764 |
| Governor at block 36,328,042 | 3,219 | 3,574 | 6,793 |
| Apollo candidate results, both frozen and fetched | 3,230 | 3,592 | 6,822 |

The 3,833 original votes total 6,793 COMO. In [block 36,327,544](https://polygonscan.com/block/36327544), [transaction 63](https://polygonscan.com/tx/0xd7ef73b2afa54ee364ebfb536f50589cff3c5d77b480207d671979eb374dff23) and [transaction 64](https://polygonscan.com/tx/0x0be8947440c39db9f464353f08da61e436cc01d0195999ec0fe43acb8118530b) both succeeded. Their calldata is identical. Both cover zero-based positions 2,721–2,740. The 20 votes carried 6 COMO for A and 23 for B. The contract moved from 2,572 / 2,483 just before this block to 2,584 / 2,529 at its end. That increase of 12 / 46 is precisely twice the batch.

The event countdown reached zero, yet only 3,813 distinct positions were covered. Positions 3,813–3,832 belong to 20 wallets and carry 29 COMO. The repeated batch also weighs 29 COMO, masking the gap in the total. Adding those 29 to the distinct positions cannot explain Apollo's extra 58. Even assigning all 29 to B would give 3,580, below 3,592. No additional vote or choice has been imputed. A separate original result export or dated correction would be needed to explain Apollo's numbers. A later full replay like Day 3 was not observed in the checked event window.

The [display guard](../apps/web/src/lib/gravity-history.ts) only explains the event total when the event, chain, artist, poll IDs, sibling set, total and reveal counts match this evidence. It never sets a winner or changes a wallet's win rate. If the data changes, the special explanation drops out. Both historical controls remain provisional under the existing finality rules.

## Trade reconstruction

The [subsequent metadata investigation and matched Worker rehearsal](TRADE-HANDOFF.md) extend these findings. Both original trade controls remain frozen.

### Two controls

[Source comparison](trade-source.mjs) checks chain, block and log positions against the independent Transfer ledger, then compares transaction hash, token ID, sender, recipient and timestamp. All 11,581,316 rows in the historical transfer index matched, including 2,962,140 Polygon and 8,619,176 Abstract transfers. Within the old scan ranges the independent ledger had no extra eligible legs. The separate 191,124-row Abstract sample also matched exactly.

[Membership replay](trade-replay.mjs) uses the existing reciprocal swap detector, bounce removal, 30-minute gap and 60-minute maximum span. Sessions stay inside one chain and wallet pair. The two historical controls reproduce their original clipped ends and catalog. One-way legs enter direct counts only. Membership counts distinct addresses within one card, member or artist and UTC completion day. Premium-side recipients are also tracked in the existing clean and same-edition overpayer categories. A session spanning two artists can appear in both artist totals.

| Frozen control | Coverage | Distinct trading addresses | Membership rows | Traded Objekts | Stored direct transfers |
| --- | --- | ---: | ---: | ---: | ---: |
| Backup after migration 0016 | Abstract, November 13 at 06:51:53 to November 23 at 12:55:40 UTC, 2026 | 8,510 | 133,657 | 66,016 | 170,716 |
| Generated November 23 SQL | Polygon through 71,000,000 and Abstract through 89,683,602 | 138,342 | 7,203,315 | 4,007,946 | 10,235,314 |

The website sample has 7,616 card keys, 29 member keys and 22 artist-days. The later export has 13,652 card keys, 29 member keys and 2,800 artist-days. Every saved trader and overpayer cardinality, traded count and session count reproduced for both controls. No membership from the small sample fell outside the larger set. The full export also matched every direct-transfer total. These are reconstructed address sets. The old aggregates only saved counts, so address-by-address identity cannot be independently certified against those aggregates.

With later token mappings, the short sample has **177,673** direct transfers for the two artists, 6,957 above the backup. The difference comprises 6,753 tripleS and 204 ARTMS legs. Another 13,451 input rows belong to other artists. Of the 6,957 difference, 3,137 are on 1,694 absent card keys and 3,820 are on 1,569 existing keys. No card count decreased. Four additional tripleS legs lack a single member. The deficit spans all 11 UTC dates. Catalog rows for 1,953 of these transfers were fetched later than the stored summary timestamp. The [old CLI](../packages/indexer/src/cli.ts) prioritized confirmed swap metadata and made wider resolution optional. This supports a metadata coverage explanation. The original token mapping times and the exact historical command are unavailable. Do not apply a blanket 6,957 increment.

### Independent window and the fallback

The independent replay retains the Polygon contracts separately, uses the sealed card lookup and extends Abstract through 90,339,000 and Base through 71,790,000. It does not use the later Worker extension. It withheld sessions containing 24 transfers of ambiguous Polygon IDs, covering 660 legs in total, and left 798 recent Base legs open at the 30-minute cutoff. The independent ledger retains all of these logs. The old export remains a separate reproduction. The hold and longer window change some memberships in both directions.

Across both artists, the independent pre-Base window has 139,232 distinct trading addresses. Base has 8,403. The observed intersection is zero, giving 147,635 distinct address strings in this window. The corresponding per-artist totals are 140,023 for tripleS and 30,206 for ARTMS. Some addresses trade both. Address changes during migration can make one person appear more than once. No identity links are inferred.

| Membership scope | Pre-Base | Base | Union | Missing if taking the greater count per key |
| --- | ---: | ---: | ---: | ---: |
| Card traders | 4,916,280 | 89,847 | 5,006,127 | 55,510 |
| Member traders | 1,051,197 | 39,904 | 1,091,101 | 39,904 |
| Artist-day traders | 1,215,831 | 15,525 | 1,231,356 | 0 |
| Card overpayers | 43,578 | 1,116 | 44,694 | 292 |
| Member overpayers | 31,175 | 1,053 | 32,228 | 1,053 |
| Same-edition card overpayers | 15,640 | 736 | 16,376 | 61 |
| Same-edition member overpayers | 12,653 | 683 | 13,336 | 683 |

The shortfall is **97,503 memberships** across these seven scopes, including 35,941 tripleS and 3,963 ARTMS member–address pairs. It is a comparison of the current fallback formula against the reconstructed sets in a bounded window. It cannot establish a production discrepancy or a number of missing people. Future intersections can be nonzero. Adding old and new counts would then overstate the result.

[Restoration drill](trade-restore.mjs) rebuilt each control in a separate empty in-memory copy of the actual 0025 participant table, checked every nonempty key and rejected a second load. The full control needed 1,253,363,712 SQLite bytes in that test. The compact private five-pass evidence file occupies 124,289,024 bytes. Those figures do not establish cloud capacity. Keep the current fallback until a matching aggregate, complete membership set, transfer cutoff and open-session buffer can be restored together. Do not layer either historical control onto a newer writer.

## Reproduction

Use Node 24 from the repository root. The [pinned files and SHA-256 values](legacy-sources.mjs) are local evidence. Keep every generation under `data/raw` private, including the original Gravity state v1 capture and the expanded v2 capture. Public reads are unnecessary for all four checks below.

```powershell
node --import tsx audit/gravity-history.mjs
node --import tsx audit/trade-check.mjs
node --import tsx audit/trade-restore.mjs
node --import tsx --test audit/*.test.mjs
```

The [membership database](trade-membership.mjs) uses bits 1 and 2 for the sample and export controls, then 4, 8 and 16 for the separately reconstructed Polygon, Abstract and Base sets. `trade-check.mjs` prints only aggregates. The generated replacement SQL is hash-checked and only the three aggregate tables' insert statements are read into detached memory. No replacement statements run against a source. The test suite uses synthetic inputs and does not require the large private files.

For a fresh offline trade generation, preserve the originals and use new files. The second command checks the new source file against the pinned digest before use. If a digest changes, investigate the generation and toolchain before updating any pins.

```powershell
$source = "data/raw/trade-source-$(New-Guid).sqlite"
$output = "data/raw/trade-membership-$(New-Guid).sqlite"
node --import tsx audit/trade-source.mjs $source
node --max-old-space-size=4800 --import tsx audit/trade-membership.mjs $output $source
node --import tsx audit/trade-check.mjs $output $source
```

The optional [public log collector](gravity-fetch.mjs) accepts a new `data/raw/gravity-public-NAME.json.gz` path. The [historical state collector](gravity-state.mjs) accepts a new `data/raw/gravity-state-NAME.json` path. They query public Polygon and Apollo data, save new evidence exclusively, and have no database inputs. A new collection can have different page hashes and timestamps. Review separately before comparing with the frozen generation.
