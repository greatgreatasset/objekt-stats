# Two ARTMS Spin candidates

December 21, 2026 UTC · Offline comparison

The [follow-up wallet test](INTEGRITY.md#local-artms-spin-wallet-test) used the verified input addresses in a disposable Worker. Both reward explanations remain open. The original import is still withheld.

**Divine01 Choerry 111Z has a stable pairing. Atom02 Choerry 112Z changes inputs when the time window changes. Either unavailable token mapping still reproduces the entire November export.** The transaction evidence can distinguish the timing of the two sequences. It cannot identify which response the exporter received. Keep the ARTMS membership import withheld.

## Evidence and its limits

* The [November task log](ARTMS-SPIN.md#original-terminal-log) and saved SQL describe the original run. They preserve the planned lookup count, summaries and a ranked sample of outcomes. They contain no per-token success list.
* The locally cached Apollo catalog predates **both** candidate mints. Its card-level supply counts equal the legacy index and the website backup. The catalog describes both editions as seasonal and mentions both shop and gift distribution. It supplies no token-level outcome evidence.
* The independent transfer ledger preserves later activity outside the export. The custody replay and sealed aggregation use that ledger. They provide separate checks of ownership continuity and pairing logic, not independent observations of a network response.
* The [new comparison](spin-candidates.mjs) verifies the recovered request range, source digests and membership before comparing candidates. It does not write to the source databases or load either wallet set into the writer.

| Evidence | Divine01 Choerry 111Z | Atom02 Choerry 112Z |
| --- | --- | --- |
| Apollo snapshot on November 23 UTC | 17:31:46, 2,375 copies | 17:31:34, 1,578 copies |
| Abstract mint UTC | November 23 at 19:21:38 | November 24 at 05:20:31 |
| Blocks after the legacy mint cursor | 285 | 19,941 |
| Planned fallback position, starting at 1 | 49 | 2,215 |
| Frozen successful lookup on December 18 UTC | 02:59:58 | 03:00:58 |
| Subsequent custody evidence | Sent to Spin on November 26 | Opening mint on Base on December 7 |

The legacy mint cursor and backup both stop at Abstract block 89,684,290 at 19:12:41 UTC on November 23. The website rows were written at 19:45:55, after the first candidate mint, but the underlying coverage ends before it. The trade snapshot stops at 89,683,602. Neither output token appeared in the checked legacy mappings, negative cache, trade mappings or backup token cache. The later metadata queue records a successful first attempt for each in December. A later success cannot establish availability on November 24.

## Transfer order

The [sequence check](spin-candidate-model.mjs) uses the complete ARTMS activity for each wallet around the candidate, cutting only at gaps over 240 seconds. It counts all mints to each recipient in a transaction before filtering for eligible cards. It requires the input to precede the output by block and log position. The following assignments assume that every eligible mint in the sequence was a reward and each input could be used only once. The timing alone cannot establish that assumption.

### Divine01

| Time relative to HeeJin 119Z input | Recorded event |
| ---: | --- |
| −86 s | HeeJin 101Z sent to Spin |
| −60 s | HeeJin 119Z minted |
| −42 s | Choerry 107Z sent to Spin |
| −20 s | Choerry 116Z minted |
| 0 s | The same HeeJin 119Z sent to Spin |
| +17 s | Choerry 111Z minted |

There is one complete assignment at both 90 and 240 seconds, even allowing rewards to arrive out of order. The three delays are 26, 22 and 17 seconds. The final relay transaction also minted a tripleS card for another recipient. Each recipient received one mint. The subsequent Abstract transfer at block 89,771,100 sent the candidate to Spin from its original recipient, with no intervening transfer. It falls after the export's input cutoff. It cannot require the earlier exporter to have resolved the card as a new input.

### Atom02

| Time relative to HeeJin 352Z input | Recorded event |
| ---: | --- |
| 0 s | HeeJin 352Z sent to Spin |
| +88 s | JinSoul 308Z sent to Spin |
| +107 s | Choerry 112Z minted |
| +133 s | HeeJin 357Z sent to Spin |
| +146 s | Choerry 105Z minted |

At 90 seconds the only complete assignment links JinSoul 308Z to 112Z and HeeJin 357Z to 105Z, with delays of 19 and 13 seconds. At 240 seconds there are three order-preserving assignments, or four if rewards can cross. The November notable feed explicitly records HeeJin 357Z as blank. Leaving it unpaired selects one of the three ordered assignments. It links HeeJin 352Z to 112Z after 107 seconds and JinSoul 308Z to 105Z after 58 seconds. This agrees with the exporter's oldest-first rule. The saved blank reflects that exporter's decision and cannot prove the actual reward.

Both mints remained with their original Abstract recipient through the captured history. The two IDs then appeared in adjacent logs, 78 and 79, to one recipient in the same Base opening transaction at block 67,341,552. These are separate chain positions. Their shared migration history does not identify a specific Spin input, prove an account link or create two additional rewards.

## Checks outside the export

Two 48-hour comparison periods exclude the candidate wallets and leave a 240-second buffer outside the full request range. The sample includes first-observed, single-mint-per-recipient, online seasonal ARTMS First Class cards in the sealed aggregation. The counts below compare which input the two historical matching windows selected.

| UTC interval, end exclusive | Mints | Same input | Different input | 240 s only | Neither |
| --- | ---: | ---: | ---: | ---: | ---: |
| November 20–22 at 11:49:04 | 1,490 | 1,153 | 42 | 7 | 288 |
| November 24–26 at 12:48:21 | 925 | 610 | 11 | 6 | 298 |

No mint matched only at 90 seconds. Across the two periods 53 of 2,415 mints switched inputs. All three other Divine01 Choerry 111Z mints matched the same input under both windows. Of 18 Atom02 Choerry 112Z mints, 15 agreed, one switched and two lacked a match in either window. These small edition samples illustrate that competing inputs occur elsewhere. They are insufficient to estimate a missing-lookup probability.

## Independent check of the lookup candidates

The [earlier comparison](ARTMS-SPIN.md) started from the member differences. This check starts with the full 4,941-ID fallback list and **does not filter by member name**. Of those IDs, 2,063 occurred as tracked inputs, 2,090 were tracked same-artist outputs without a tracked input role, and 788 had no effect on those reported categories under the fixed pairing. Removing an input mapping reduces a recorded input total. The test therefore withholds each of the 128 ARTMS output-only mappings in turn. Only the same two candidates match. Each also preserves the tripleS control, all member and notable rows, and the reconstructed address sets.

Each candidate lies between two required input IDs in the planned list. Under the fixed ledger and mappings, dropping either adjacent input as well would change the totals. The [exporter](../packages/indexer/src/sync-spin-outcomes.ts) used 40 concurrent workers. Queue positions cannot establish completion order or exclude a transient provider failure.

Both explanations leave 830 inputs and 332 distinct ARTMS addresses. The original export cannot authenticate the complete address list. The missing evidence is a contemporaneous per-ID result, original response body or pre-summary record linking the lookup to its outcome. Keep both hypotheses, the existing eligibility rules and the ARTMS hold.

## Reproduction

Use Node 24 from the repository root with the frozen [source pins](legacy-sources.mjs). The script writes one fresh, private JSON report with token positions and no wallet addresses. Do not refresh the Apollo cache or regenerate the historical SQL.

```powershell
node --import tsx --test audit/*.test.mjs
node --import tsx audit/spin-candidates.mjs "data/raw/spin-candidates-$(New-Guid).json"
git diff --check
```

The reviewed version 2 report is `data/raw/spin-candidates-01a296ad-56af-7e4f-be93-4989cc166936.json`, SHA-256 `065f59fa68b4fdad25b826cb05f925cd63b9842ca8bc73a8b6600c8dd30b4a72`. Version 1 preceded the independent fallback enumeration and snapshot coverage check. Keep all generations private and read-only.
