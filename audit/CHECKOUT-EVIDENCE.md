# Phase 4 · Historical checkout evidence

**December 18, 2026 UTC.** The filmed ARTMS Divine01 347Z web offer assigned the member at random. That resolves one previously disputed checkout. The other 65 groups still lack decisive, dated member-selection terms. Their 436,096 candidate mints remain provisional. See the [per-key register](CHECKOUT-REGISTER.md) and [offline checks](INTEGRITY.md#historical-checkout-evidence).

## ARTMS Divine01 347Z

[At 01:19 in the November 21 walkthrough](https://www.youtube.com/watch?v=dgfcKTfy0EA&t=79s), pause with captions off and move the pointer away from the video. Below the price panel the COSMO product page identifies **347Z** and names HeeJin, HaSeul, Kim Lip, JinSoul and Choerry. The member line ends in **“(random)”**. The right panel shows one item at **USD 3.29**, payable in ETH on Abstract. The listing dates match the [artist announcement](https://x.com/official_artms/status/1990948135556833365) and [badge flyer](https://pbs.twimg.com/media/G6CH-qVbMAEcKr2.jpg?name=orig). The [original catalog](https://apollo.cafe/events/artms-abstract) supplies the event identity and the ledger supplies the season. The independent recording shows the checkout terms.

The [structured observation](checkout-evidence.json) binds the exact event UUID, artist, season, class, number, roster, route, window and source timestamp. This was a visual reading of the checkout in a public recording. The repeated offline check verifies that transcription against the frozen evidence. It does not rewatch the video. The film does not establish all quantity prices, equal odds, independence between draws, a duplicate cap or a follower giveaway. The Portal badge was a separate incentive.

* All **28,530** observed units went to 17,072 distinct addresses within the advertised window of November 20, 2025 at 10:00 KST through November 23 at 10:00 KST. First and last mints were 01:00:11 UTC on November 20 and 00:57:27 UTC on November 23.
* The ledger has 16,853 single deliveries and 797 isolated multi-copy batches. The latter break down into 306 of size 4, 142 of size 8, 18 of size 12, 109 of size 14, 141 of size 25 and 81 of size 50. These quantities reconcile to the entire supply. They describe deliveries. The product menu was not expanded in the cited frame.
* Keep the product classified as a **random-member sale offer** in this supplement. Preserve v2’s conflict record and zero eligibility in both windows. The checkout evidence explains why the member-demand count should remain zero. It does not tie individual mints to receipts or justify multiplying 28,530 by the displayed price. The [earlier assessment](PACK-EVIDENCE.md#remaining-uncertainty) predates this evidence.

## Search coverage for the 65 open groups

| Artist | Campaigns | Numbers | Member cards | V2 candidates |
| --- | ---: | ---: | ---: | ---: |
| tripleS | 31 | 41 | 248 | 357,015 |
| ARTMS | 13 | 24 | 118 | 79,081 |
| Total | 44 | 65 | 366 | 436,096 |

I checked dated artist notices, their linked destinations, the public shop, public archives, fan guides and purchase recordings. Search terms included campaign names, dates, numbers and member or pack wording. The register includes every requested number, including unsuccessful searches. The following distinctions matter for reproducibility.

* **Artist links.** Of 44 campaigns, 25 led to the COSMO App Store page and 15 routed to general in-app shops. The Aria first anniversary linked the [shop list](https://shop.cosmo.fans/). The older AAA download link failed. The 2023 ARTMS Asian Games and US/LATAM Moonshot posts contained no qualifying shop URL. The four linked forms for [Green Haus](https://forms.gle/6WsMf1gskasnq6w2A), [Five Sisters](https://forms.gle/C8mK2LmyHVtimsbE6), [Hatchi](https://forms.gle/27Vv4yCNbJDcGhPK9) and [NXT & Glow](https://forms.gle/6M3QcNUiVECrUMf17) were closed. Their purposes were attendance and screenings. No original product selector survived in those forms. Redirects are dated observations and can change.
* **Active catalog.** The [ARTMS list](https://shop.cosmo.fans/en/shop/list?artist=artms) and [tripleS list](https://shop.cosmo.fans/en/shop/list?artist=tripleS) returned 11 and 49 products at capture. Two were points. The 58 Objekt listings were for Atom02 ARTMS and Divine02 tripleS. None was a requested historical product. Current listings illustrate the distinction between random card numbers and a named member. A generic mention of random draws cannot resolve a historical member choice.
* **Archive limits.** The [public catalog index](https://web.archive.org/cdx/search/cdx?url=api.cosmo.fans%2Fbff%2Fv3%2Fproducts*&output=json&fl=timestamp,original&filter=statuscode:200&limit=1000) returned an empty result. An [English shop index](https://web.archive.org/cdx/search/cdx?url=shop.cosmo.fans%2Fen%2Fshop%2Fdetail%2F*&output=json&fl=timestamp,original&filter=statuscode:200&limit=1000) returned two dated crypto-detail references. The November-era ID gave an expired product response. No usable terms were recovered from those references. Some archive requests failed with rate limits, service errors or timeouts. The capture keeps failed lookups distinct from empty indexes. The absence of retrieved terms says nothing about the original checkout.
* **Guides.** A [May 2024 buyer’s account](https://note.com/kimsusanna/n/nbbb0690b3c9c) documents 1, 3, 6 and 11 quantities for a SoHyun First Class release. It cannot price a Double Class package. The [ARTMS Birth notice](https://x.com/official_artms/status/1768532612094828932) gives a separate window per member. Keep those controls separate from the unresolved groups and from the new 347Z evidence.

## A pack comparison independent of the original mixing rate

The earlier filter selected groups with many mixed-member batches. Reusing that percentage as proof of random assignment would be circular. The [new comparison](checkout.sql) asks how often a mixed delivery contains **no repeated member**. It still uses the same historical chain data and is a diagnostic only.

For each key and recipient take the earliest isolated three- or four-card delivery. Use the original transaction’s total mint count for that recipient. Exclude unrelated cards, repeat mints and probable Spin rewards. Choose the delivery before examining its member composition. Count the all-same outcomes separately and condition the reference calculation on having more than one member. An address can enter several keys. These are address–key observations.

For a roster of size *R* and a batch of *n*, independent uniform draws with replacement have all-distinct probability equal to the product of `(R − j) / R` for `j = 0 … n − 1`. Divide by `1 − R^(1 − n)` to condition on mixing. Sum these probabilities across the observed mixed sample. The [tests](checkout.test.mjs) check this calculation by enumerating small rosters.

| Comparison | Same member | Mixed | All distinct among mixed | Model expectation |
| --- | ---: | ---: | ---: | ---: |
| 65 open groups | 656 | 26,580 | 9,866 | 9,904.1 |
| Filmed ARTMS 347Z offer | 1 | 273 | 49 | 52.8 |
| 320Z companion | 5 | 42 | 19 | 21.0 |
| Three [duplicate-protected offers](PACK-EVIDENCE.md#what-the-release-terms-establish) | 1 | 1,156 | 1,154 | 154.2 |
| Two Birth numbers with separate member windows | 398 | 0 | 0 | — |

Every open key had both a mixed delivery with a repeated member and one with all members distinct. The overall pattern resembles draws allowing repeats. It differs from the three duplicate-protected offers and the two member-scheduled controls. A checkout may combine several orders, a batch can include gifts, and mechanisms may change across versions or dates. Four Moonshot numbers have fewer than 30 sampled mixed deliveries each. This comparison cannot identify a product menu or establish that every key has the same rules. Preserve the open label for all 65.

## Moonshot · check both numbers together

The product graphics identify pairs for [US/LATAM](https://pbs.twimg.com/media/GYUD_03akAErmsi.jpg?name=orig), [Europe](https://pbs.twimg.com/media/GbIEjsjbAAAgf6f.jpg?name=orig) and [Australia](https://pbs.twimg.com/media/GdS-byEaoAEPjBR.jpg?name=orig). For this comparison include all isolated multi-copy transactions per recipient within one tour offer. Keep the tours separate.

| Tour | Numbers | All multi-copy batches | Both numbers | Both and multiple members |
| --- | --- | ---: | ---: | ---: |
| US/LATAM | 320Z and 321Z | 906 | 804 | 789 |
| Europe | 323Z and 324Z | 520 | 463 | 451 |
| Australia | 325Z and 326Z | 435 | 377 | 374 |

Of 791 three-card batches across those tours, 604 contained both numbers. All 541 batches of size 11, 13 or 24 contained both. Check [the size breakdown](CHECKOUT-REGISTER.md#moonshot--paired-numbers) before interpreting 320Z in isolation. The figures support reviewing the two numbers jointly. They cannot establish which combinations a buyer could request.

**Impact.** V2 stays at 8,614,822 provisional candidates at 90 seconds and 8,529,970 at 240 seconds. The 65-key hold scenario reproduces the earlier 8,178,726 at 90 seconds. Holding US/LATAM 320Z alongside those 65 removes another 3,180 ARTMS units and two more ARTMS addresses. That separate scenario leaves **8,175,546** candidates, with 6,764,262 for tripleS across 556,225 addresses and 1,411,284 for ARTMS across 227,084. No rankings, live rules, prices or source data changed. See the [runbook](INTEGRITY.md#historical-checkout-evidence) for artifact hashes and replay instructions.
