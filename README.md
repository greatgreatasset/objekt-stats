# Objekt Stats (`objektstats.com`)

Blockchain-backed COSMO Objekt sale round tracker and member popularity analytics for **tripleS** (S1–S24), with secondary support for **ARTMS** (HeeJin, HaSeul, Kim Lip, JinSoul, Choerry).

Live site: **[https://objektstats.com](https://objektstats.com)**

## Features

- **Every Sale Round (`/rounds`, `/rounds/$slug`):** Filterable catalog of COSMO drops grouped into FCO editions (`101–108`, `109–116`, `117–120`), DCO (`3xx`), PCO (`4xx`), MCO (`5xx`), Solo Drops (`solo_select` with per-card breakdown), Physical (`A`), and Rewards. Each round includes official-color member leaderboards (or per-card breakdowns for solo drops), exact mints, `% share`, roster-normalized Relative Share Index (`1.00×` = average), daily mint velocity, COSMO card previews, correlated real-world events, and a one-click X/Twitter recap copy button.
- **User Cost & Transaction Estimator (`/wallet`):** Search any COSMO nickname or EVM wallet to inspect Base activity and verified Abstract and Polygon history. December 2026 Base re-mints set opening balances, with native activity starting at block `67373256`. The estimator checks the complete migration set before attaching earlier history. Search an address on one chain using the selector. Missing metadata is retryable and unpriced activity stays visible. Wallet features include COSMO Talk `Pass+` monthly subscription deduction (1/2/4/8/24-member tiers), COSMO Spin replacement pairing (`$0` cash), reciprocal trade detection, date-aware App Store vs. `shop.cosmo.fans` bulk pack pricing, customizable unit rates, monthly spend charts, member breakdowns, and CSV export.
- **Most Traded Objekts (`/trades`):** Isolated secondary-market analytics detecting reciprocal user-to-user swaps (`≥2` Objekts within 30 minutes) separate from primary sales. The collection search covers the top 400 by traded volume. The oldest complete session for each pair settles after a gap of more than 30 minutes in captured block time. A session spans at most one hour. See the [matched local replay and historical transfer gaps](audit/TRADE-HANDOFF.md).
- **Gravity & COMO Voting Analytics (`/gravity`, `/gravity/$gravityId`):** Historical Polygon (2022–Apr 2025) + Abstract (Apr 2025–Dec 2026) + live Base (Dec 2026–present) on-chain Gravity vote ledger for tripleS & ARTMS — active countdowns, candidate standings by COMO and unique supporters per candidate, wallet concentration (Top-10 share, Gini, margin sensitivity, final-hour activity), all-time top voter leaderboards, member Gravity backing vs. Objekt sales correlation, and personal Gravity voting history + live Base COMO balance on `/wallet`.
- **Interactive Rank Bump Chart & Member Trends (`/members`, `/members/$memberId`):** Compare any subset or all 24 members side-by-side by ordinal Rank (`#1–#24`) or Relative Share Index (`×`) with toggleable vertical real-world event overlays, rolling-5 averages, rank volatility (`σ`), and FCO vs. DCO splits.
- **Automated Anomaly & Event Correlation (`/events`, `/`):** Automatically flags statistically significant surges and drops against each member's trailing 5-round baseline and links them to curated tripleS / ARTMS milestones within a −14d / +7d window.
- **Background sync:** The Cloudflare Worker polls **Base** (`0xfff1b07ea8439d571c35dd36e942c66e3f63f56c`, native activity from block `67373256`) every minute for live primary mints, solo & group sale rounds, COSMO Spins, P2P trades, seasonal cutoffs, and Base Gravity votes (`0x06e4f92d6284d12848ff4fa2e9394236bdf2ec12`).

## Architecture

- **Frontend & API (`apps/web`):** TanStack Start + Vite 8 + Tailwind CSS v4 deployed on **Cloudflare Workers** (`objektstats.com`, `www.objektstats.com`)
- **Database (`packages/db`):** Drizzle ORM + **Cloudflare D1** (`objekt-stats-db`) storing pre-aggregated collections, daily mints, sale rounds, member stats, events, and live-sync dedupe state
- **Archive Storage:** **Cloudflare R2** (`objekt-stats-snapshots`) for historical summaries and SQLite backfill checkpoints
- **Stats Engine (`packages/stats`):** Pure TypeScript ranking, roster-size normalization (`relativeIndex`), z-score, rolling average, anomaly detection, and event correlation library
- **Tri-Chain Indexer (`packages/indexer`):** Resumable Node 24 `node:sqlite` indexer supporting **Base Mainnet** (`0xfff1b07ea8439d571c35dd36e942c66e3f63f56c`, Dec 7, 2026 – present, native block `67373256+`), **Abstract Mainnet** (`0x99bb83ae9bb0c0a6be865cacf67760947f91cb70`, Apr 18, 2025 – Dec 7, 2026), and **Polygon** (`0xa4b37be40f7b231ee9574c4b16b7ddb7eacdc99b`, May 2022 – Apr 18, 2025 via SQD Portal), enriched via COSMO v3 metadata (`/bff/v3/objekts/nft-metadata/{tokenId}`)
- **Git-Tracked Curation (`data/`):** Zod-validated YAML definitions for `data/artists/`, `data/events/`, and `data/rounds/`

## Common Commands

```bash
# Validate curation YAML, run all tests, build & typecheck
npm run validate:data
npm test
npm run build
npm run typecheck

# Run local web app
npm run dev

# Indexer CLI (resumable in data/raw/indexer.sqlite)
npm run indexer -- status
npm run indexer -- sync-abstract --blocks 20000 --concurrency 40
npm run indexer -- backfill-abstract --blocks 200000 --window 20000 --concurrency 40
npm run indexer -- sync-polygon --from 34500000 --to 35000000 --resolve true
npm run indexer -- export-rounds-draft
npm run indexer -- aggregate
# Use a new private database and a fresh export directory for each Gravity replay.
npm run indexer -- sync-gravity-all --gravity-db data/raw/gravity-review.sqlite --out-dir data/raw/gravity-review

# Prepare the curation seed locally
npm run db:seed-sql

# Compare legacy and Base evidence in a fresh, private SQLite file
npm run indexer -- history-shadow --out data/raw/history-review.sqlite
```

## Protecting live data

The Worker is the only live mint publisher. The old GitHub publisher has been retired. Its Abstract snapshot omitted Base activity.

Use `aggregate` and `emit-base-d1` only on disposable, migrated shadow databases with the cron stopped. Never apply previously generated SQL to the live database. Old files lack the new import guards. Generate each Base export in a fresh directory using `--out-dir`, then load files in generation order. An interrupted or rejected import requires a fresh shadow database. Neither export establishes a safe live handoff.

Before switching Workers, preserve a versioned database backup and run [the reconciliation queries](audit/reconcile.sql) on a copy. See [the integrity rollout notes](audit/INTEGRITY.md).

The Worker requires migrations through 0027. [Spin wallets and retries](audit/SPIN-RETRIES.md) describes the per-artist address sets, conservative counts for incomplete imports, and reserved trade and Gravity retries. Migration 0027 indexes receipt quantities for each release and member. The live query adjusts only the wallets that received probable rewards and keeps the full ledger calculation for archived buyers.

[Phase 7](audit/INTEGRITY.md#phase-7-wallet-gravity-trades-and-estimates) adds retryable Base Gravity reveals, trade metadata and trader membership. Gravity capture and poll reconciliation are separate. Import a Gravity summary and every wallet file in its manifest together on a disposable shadow only. Check [secondary reconciliation](audit/secondary-reconcile.sql) before comparing with any other snapshot.

The earnings calculator separates digital list-price equivalents, modeled fan spending and speculative payouts. Mixed and unverified distributions and cards without a single member are excluded from member estimates. Round and member market summaries show the median of card medians and price coverage.

[Phase 6 community usability](audit/INTEGRITY.md#phase-6-community-usability) adds scheduled feed checks, mobile release and member views, and shareable catalog searches. Try `/rounds?q=S23+309Z` or `/rounds?artist=artms&q=A1+347Z`. The More menu includes cutoffs, trades, Spins, Gravity, wallet costs, earnings and methodology. The audit runbook describes isolated browser tests and the limits of the local evidence.

[Phase 5 release discovery](audit/INTEGRITY.md#phase-5-automatic-release-discovery) queues every new card for review, including Unit and group cards. Unknown releases retain supply without a price or member-demand ranking. The Worker rechecks card evidence without waiting for another mint. The curation seed now includes versioned release rules. Test changes with the isolated Worker drills in that runbook.

Tracked and ignored archives are disabled by default. See [retention and recovery](audit/INTEGRITY.md#retention-and-recovery) for the storage budget, private R2 backup requirements and offline recovery drills.

`history-shadow` opens the local index and Base backfill read-only. Use [the shadow checks](audit/history-reconcile.sql) to inspect cross-chain token overlap and missing coverage. The resulting database contains private wallet evidence. Keep it out of Git. The additive Base export refuses known overlapping IDs. Historical totals and purchasing-wallet counts still require migration reconciliation.

For independent historical evidence, see [the Phase 4 runbook](audit/INTEGRITY.md#independent-chain-evidence). `history-scan` stores finalized Transfer logs and separate coverage for each contract and stream. `history-probe` records ownership at fixed blocks and retries unresolved metadata. Both use dedicated private SQLite files. The offline comparison keeps repeated mints separate from tokens whose origin remains unresolved.
