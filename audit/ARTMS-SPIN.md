# November ARTMS Spin discrepancy

December 21, 2026 UTC · Offline investigation

The [candidate comparison](SPIN-CANDIDATES.md) adds dated catalog evidence, later custody, complete sequences, two periods outside the sample and a member-independent review of the full lookup list. Both missing-mapping explanations survive.

**Update from the [original terminal log](#original-terminal-log).** All seven cumulative transfer counts match. That rules out the 15 single-log omissions below as standalone explanations. The two missing-mapping scenarios still fit. The terminal output does not identify the failed lookup, if any.

**The frozen inputs verify 332 distinct ARTMS sender addresses across 830 Spins. The surviving export cannot identify which reward differed.** Two separate missing token mappings each reproduce the saved results, as do multiple hypothetical changes to the mint stream. The original ARTMS sample remains withheld from the membership import.

## What differs

The [original export](../packages/indexer/src/sync-spin-outcomes.ts) first pairs an input with an unused mint to the same wallet on the same chain within 240 seconds. It counts mints per recipient within a transaction, so a relayer can serve multiple wallets. It then resolves token metadata. An input without a mapping disappears from the sample. A paired output without a mapping is counted as a blank. That distinction matters when an output becomes another Spin input.

| ARTMS outcome | November export | Replay with later metadata |
| --- | ---: | ---: |
| Inferred blank | 120 | 119 |
| First Class | 704 | 705 |
| Special Class | 6 | 6 |
| Premier or other | 0 | 0 |
| All inputs | 830 | 830 |
| Distinct sender addresses | 332 | 332 |

The replay showed **one fewer blank for HeeJin and one more pull for Choerry**. All five member input totals, all rare-pull totals, the other member fields and all 40 ARTMS notable rows matched. The tripleS control matched 30,705 inputs, 11,033 addresses, 24 member rows and 40 notable rows. The [comparison](artms-spin-model.mjs) reranks the feed before checking its order and every stored column. The summaries compare their statistical fields and sample dates. Generation clocks are excluded.

## Testing a single missing metadata lookup

Using the ledger as recorded, the November cache as the exporter's starting point and one unavailable fallback mapping, 22 candidate pairs have a HeeJin input and a Choerry First Class output. Six output IDs were absent from the cache. Four of those six were themselves Spin inputs in the sample. Withholding one of those four also reduces the input count, contradicting the export.

The other two possibilities each reproduce both artist summaries, all 29 member rows and both ranked feeds, including the shortened wallet displays. Neither proposed pair appears in the saved feed.

| Hypothetical missing output | Paired input | Delay | Other evidence |
| --- | --- | ---: | --- |
| Divine01 Choerry 111Z | Divine01 HeeJin 119Z | 17 seconds | Two mints in the relay transaction, one for this recipient. No intervening input from this wallet. |
| Atom02 Choerry 112Z | Atom02 HeeJin 352Z | 107 seconds | One mint in the transaction. Another input from this wallet preceded that mint. |

Both output mints exist in the frozen ledger and both later mappings resolve. Neither fact establishes what the November resolver returned. There is no basis here to choose between them, relabel either input or infer that an on-chain mint was a confirmed Spin reward.

## Other explanations tested

* **Pairing window.** The replay tested every whole-second window from 0 through 240 with all competing inputs for the affected wallets. Windows of 206–236 seconds reproduce the artist totals alone. None reproduce the complete member and feed results. The 90-second control gives 101 blanks, 723 First Class and six Special Class outcomes. The Base rule stays unchanged.
* **Missing mint log.** Removing a log before pairing can change which input consumes a later mint. The replay recalculated per-wallet transaction sizes and pairings for each of 1,810 potentially relevant single-log omissions. Of these, 983 changed at least one ARTMS pairing. Fifteen reproduced the full saved comparison for both artists. All 15 logs are present in the independent ledger. This test measures ambiguity in the saved summaries. It does not establish that the original provider omitted a log.

To resolve the original cause, a contemporaneous RPC response, token lookup journal or unsummarized pairing export would be needed. A later metadata refresh cannot recreate that evidence.

## Original terminal log

The successful November 24 run was recovered from the original local Antigravity task output, `.gemini/antigravity/brain/*/.system_generated/tasks/task-341.log`. The log was created at 12:44:36 UTC and finished at 12:46:00 UTC. The step record reports exit code zero. The generated SQL was written in that same second. The exporter file matches Git commit `a47fdc3`. The original, IDE and backup copies of the task output have identical bytes and represent one execution. The private copy is `data/raw/original-spin-2026-11-24-v1.log`, SHA-256 `7e1de117261dd756f606ad4a4c564da1b451a679906ecb8281a05091c96f92b0`.

The [log comparison](spin-log.mjs) uses the actual requested interval of 89,569,356 through 89,719,356 for Spin inputs, with mints through 89,719,656. The earlier review used the first and last observed tracked inputs. The exact request boundaries reproduced the same input assignments, per-address frequencies and membership digests for both artists.

| Through block | Logged and replayed Spins | Logged and replayed mints | Prior omission scenarios first contradicted here |
| ---: | ---: | ---: | ---: |
| 89,574,355 | 1,271 | 2,557 | 0 |
| 89,599,355 | 8,217 | 19,190 | 1 |
| 89,624,355 | 13,880 | 33,821 | 3 |
| 89,649,355 | 20,252 | 52,841 | 0 |
| 89,674,355 | 27,118 | 85,550 | 4 |
| 89,699,355 | 30,972 | 130,219 | 2 |
| 89,719,656 | 34,640 | 142,256 | 5 |

Each single-log removal leaves the original mint count short by one at a recorded checkpoint. Counts alone cannot exclude a substitution or offsetting errors within an interval.

The [exporter](../packages/indexer/src/sync-spin-outcomes.ts) deduplicated input and proposed reward IDs before asking COSMO for missing metadata. The original run and the 240-second replay both needed 49,024 IDs, with 44,083 cache hits and 4,941 scheduled lookups. A 90-second replay needs 48,842 IDs, with 43,934 hits and 4,908 lookups. Both candidate outputs were in the reconstructed uncached set. The exporter printed the planned request count before fetching. It kept successful mappings in memory without logging per-ID results. Both missing-mapping simulations still reproduce the artist, member and ranked feed records.

**Search scope.** Checks covered the task and step outputs, related local session records and backups, scratch scripts, CLI logs, the project's VS Code state, shell history, local Wrangler logs, local D1 and a hash-checked disposable copy of the Worker trace store, project files and Git history including unreachable blobs. Search markers included the relevant token IDs in decimal and encoded forms, transaction hashes, command names and run totals. No matching per-token response, raw RPC page or complete pairing list was located. The earlier task 333 failed at DNS resolution. A separate 1,900-Spin probe saved aggregate statistics only. The local D1 Spin tables were empty and the retained Worker traces began December 6. These findings apply to the local records examined.

Keep the ARTMS import withheld. The original terminal output strengthens the evidence about the request counts without proving an individual reward or a specific lookup failure.

## Membership verification and limits

The [evidence reader](artms-spin-evidence.mjs) starts from the independent Abstract transfer ledger. The observed two-artist input interval spans blocks 89,569,369–89,719,351. The ARTMS inputs run from November 22 at 12:16:33 UTC through November 24 at 12:04:05 UTC. The reader includes another 500 blocks of mints to cover the final reward window. It reconciles the log positions, transaction and block hashes, times, tokens, senders or recipients and card identities against the sealed projection. The reconstruction uses the frozen legacy catalog and later lookup sources independently of the projection's assigned card fields.

| Source of ARTMS input mapping | Inputs | Addresses |
| --- | ---: | ---: |
| November catalog | 751 | 320 |
| Later lookup | 79 | 51 |
| Union | 830 | 332 |

The two groups share 39 addresses. The later lookups add 12 distinct addresses. The sorted address digest is `8b3f90bd2f1c711c2eeb7473da91ff5ea5f2a0bc72487070d260709a39873169`, matching the previous [Spin investigation](SPIN-RETRIES.md#historical-evidence). The per-wallet input-count digest is `a7d1fb974dfed7e5a97d34ec34e3b00a7cd088fa9890a00087863623be29e9d8`. The transfer-key and sender digest is `81d4e0e459367d10c5795b29ddc9fcf4b4278c957a68b21e057dcdd620bb5609`.

The proof checks individual input-to-address assignments as well as counts. The two missing-mapping scenarios retain the same address set. The historical SQL stores a distinct count and selected abbreviated addresses. It cannot independently authenticate the full original list. Keep the address reconstruction separate from that aggregate, the live writer and all other generations. Never add the two address counts or treat addresses as people.

## Reproduction

Use Node 24 from the repository root. The [runner](artms-spin.mjs) verifies six [pinned inputs](legacy-sources.mjs), uses immutable database connections and loads only the reviewed inserts into memory. It writes one new private JSON report with fingerprints and candidate IDs. It does not rerun the network exporter or import any membership. Preserve all prior outputs. The [tests](artms-spin.test.mjs) reject sender substitution and swapped assignments, and exercise repeated tokens, competing inputs, relay batches and feed selection.

```powershell
node --import tsx audit/spin-history.mjs
node --import tsx audit/artms-spin.mjs "data/raw/artms-spin-$(New-Guid).json"
node --import tsx audit/spin-log.mjs "data/raw/artms-log-$(New-Guid).json"
node --import tsx --test audit/*.test.mjs
git diff --check
```

The private version 1 report is `data/raw/artms-spin-01a29685-fd93-795c-a8b7-54c3d7be8cd0.json`, SHA-256 `86df1fbde94f547c4d678540a356195bdc3e22c3763edf993828841cd2e07792`. Keep the original export and every `artms-spin-*`, `artms-checks-*` and `artms-check-queue-*` generation under `data/raw` read-only.

The private log comparison is `data/raw/artms-log-01a2969b-f26a-7e88-a3c6-322bdecda906.json`, SHA-256 `da42a1eea99c69f3db6cfb17ac21bc3a9fd2f25423460b6249ccd752d9f221db`. A second run reproduced it byte for byte. Preserve the [pinned inputs](legacy-sources.mjs), both `artms-log-*` reports and the `spin-log-checks-*` directory locally. The terminal log includes a local file path. Keep it out of Git.
