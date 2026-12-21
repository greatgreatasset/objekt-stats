# Phase 4 · Local website shadows

**December 18, 2026 · The selected local comparison is `exclude65`.** Exclude the 65 unresolved groups from member-choice estimates and rankings, and keep their 436,096 mints in supply. Their checkout rules remain open. [The evidence review](CHECKOUT-EVIDENCE.md) explains the distinction. No release was promoted based on its mixing rate. No production data, deployment, live sync cursor or archive setting changed.

The three databases under `data/raw/shadow-sites-2026-12-18-v1/` are self-contained SQLite website read models using the D1 migrations through 0022. Their source is the [sealed v2 aggregation](INTEGRITY.md#pack-verification). All three have `stage='sealed'` and `status='incomplete'`. They carry no live cursors. The last observed Base event was December 17 at 22:59:34 UTC in the window ending at block 71,790,000. The website health check stays degraded and every release returns `shareVerified=false`.

## Comparison

| Local version | Additional groups held | Candidates at 90 s | Candidates at 240 s | Ranked releases | Ranked member rows | Flags |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `baseline` · v2 rules | 0 | 8,614,822 | 8,529,970 | 221 | 2,252 | 88 |
| `exclude65` · selected | 65 | **8,178,726** | 8,093,874 | **156** | 1,886 | 76 |
| `joint` · also hold Moonshot 320Z | 66 | 8,175,546 | 8,090,694 | 155 | 1,881 | 75 |

The observed supply in all three versions is **22,370,976** for the two tracked artists. Rankings, daily buyers, member histories and seasonal cutoffs use the 90-second result. The 240-second totals and address counts are a separate sensitivity in `site_releases` and `site_balances`. The earlier 25 holds and 18 disputes remain outside demand in every version. ARTMS Divine01 347Z retains 28,530 supply observations. Its recorded web offer has random member assignment. There is no verified per-token price or evidence that every mint went through that offer.

| Selected scope | tripleS | ARTMS |
| --- | ---: | ---: |
| Releases in catalog | 645 | 367 |
| Excluded provisional groups | 41 | 24 |
| Candidate mints removed | 357,015 | 79,081 |
| Supply | 18,914,759 | 3,456,217 |
| Distinct recipients | 854,390 | 462,974 |
| Candidates at 90 s | 6,764,262 | 1,414,464 |
| Distinct candidate addresses | 556,225 | 227,086 |
| Candidates at 240 s | 6,688,725 | 1,405,149 |
| Distinct candidate addresses at 240 s | 550,648 | 225,587 |
| Ranked releases | 78 | 78 |
| Anomaly flags | 70 | 6 |

The 65 exclusions remove 133 tripleS and 106 ARTMS addresses from the respective all-time candidate sets. Most recipients had other eligible mints. The `joint` sensitivity removes 3,180 more ARTMS candidates and two further addresses. Keeping 320Z separate in the selected version preserves the exact 65-key comparison. Read [the paired tour test](CHECKOUT-EVIDENCE.md#moonshot--check-both-numbers-together) before deciding whether to hold both.

The selected result includes 6,990,321 eligible seasonal FCOs, 7,971 other curated selections and **1,180,434 remaining shop inferences**. It is a provisional estimate. The 74 single-member releases account for 156,369 candidates outside cross-member rankings. The other 8,022,357 participate in the ranked series. All-time addresses count positive balances once per scope. No address linking is attempted.

## Data and query checks

1. [Recount](site-facts.mjs) membership at token level before applying a scenario. Reject any extra hold outside the pinned provisional shop list, any overlap with curation or any change to paired rewards. Reconcile both windows with the original address totals and the earlier checkout sensitivity. Build weekly or monthly analyses from the resulting UTC observations without summing distinct-wallet counts.
2. [Prepare](site-template.mjs) a fresh, migrated catalog with the 29-member roster, curated events, exact first and last observations, and all card days. Count Spin inputs on the input day, preserve both seasons and store input and output summaries separately. Of 2,334,513 card days, 368,774 have Spin inputs without new supply. There are 7,661,835 inputs and 6,790,397 probable matches, including 23,311 cross-season matches. The 6,623,700 otherwise eligible rewarded FCOs leave the candidate count once. Unmatched inputs are not confirmed blanks. The zero blank columns mean no confirmed blank records were loaded.
3. [Build](site-build.mjs) each scenario from a separate verified copy of the new template. Use [event-aware slugs](site-releases.mjs) for all 74 solo and three split group keys. Keep `site_releases.original` for lineage, event identity and ranking tie breaks. Use the first and last observed supply days for the comparison timeline. They may differ from a scheduled sale period. Preserve original curation and reasons in `site_cards`. Excluded cards keep inventory and recipient totals while candidate counts, purchasing wallets, prices and popularity participation are suppressed for the new holds.
4. Recompute the member series, including shares, top-wallet concentration, ranks, rolling comparisons and anomalies. Compare every baseline ranked row with v2 and every selected row with the previously frozen stress calculation. The [seasonal comparison](site-seasons.mjs) uses member-choice candidate quantities per recipient. Estimate grid completions from the shared grid codes after excluding paired outputs and held origins. The 220 member-season rows reconcile to 531,643 grid observations. The cutoff price uses the site's existing $3.29 illustration. This scenario does not establish the issuer’s official leaderboard eligibility rules.
5. Run the [SQL checks](site-checks.sql) and [real website queries](site-verify.mjs). Each version passed 12,586 SQL reads across all eight exports from [queries.ts](../apps/web/src/lib/server/queries.ts), including every artist, 1,012 release details, 14,331 card links, 143,444 release days and all 29 member histories. Missing routes return null. The harness uses the real Drizzle queries, with the server-function transport and Worker environment replaced by a [read-only local adapter](site-queries.mjs), an observation-time clock and unavailable outbound enrichment. Query checks cover returned data, not browser rendering, Worker limits or a production switchover.

**Accounting boundary.** Supply subtracting paired rewards alone can overstate demand. For example, tripleS Atom02 Edition 1 has 2,070,860 mints, 1,426,477 probable rewards and one additional origin exclusion, leaving 644,382 candidates. The [historical accounting path](../apps/web/src/lib/server/release-accounting.ts) reads explicit card and release decisions. The adapter is the only provider of the historical marker. Live D1 continues using its retained ledger. Paid fields in the local responses mean candidate demand. The earnings query was checked for consistent candidate inputs, not verified prices, service fees or payouts. The historical grid query qualifies the outer collection slug explicitly to prevent counting the same reward for every card.

**Remaining boundaries.** The original projection still contains 472 unresolved Polygon tokens and the original opening, dual-contract and direct-to-Spin alternatives. There are 940 unmatched opening and 2,397 Polygon positions in the two-artist catalog, outside default demand. Three first-observed direct-to-Spin mints remain in supply. The fourth was an opening repeat and stays in the event evidence. The other artist and unmapped supply stay in the source aggregation. No market images or live schedules were fetched. These files provide primary release and member analytics only. They cannot replace the live database, its replay ledger, trade history or Gravity data.

## Selection and rollback

The [local selector](site-selector.mjs) checks the complete bundle, recorded query checks, scenario, SHA-256 and sealed state before opening a version. It publishes an append-only selection by linking a fully flushed draft under the next sequence number. An interrupted draft is ignored. A competing writer cannot overwrite an existing sequence. Rollback appends the previous selection as a new head. A reader already open on one version remains there. No snapshot is copied back, modified or removed during rollback.

The [drill](site-rollback.mjs) compares the full recorded query digest after switching back to the baseline and again after switching from the Moonshot sensitivity back to the selected exclusion. It also tests an interrupted switch, identical retry, stale sequence, in-flight reader and unchanged database hashes. See the [replay commands and hashes](INTEGRITY.md#versioned-website-shadows).
