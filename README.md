# Objekt Stats (`objektstats.com`)

Blockchain-backed COSMO Objekt sale round tracker and member popularity analytics for **tripleS** (S1–S24), with secondary support for **ARTMS** (HeeJin, HaSeul, Kim Lip, JinSoul, Choerry).

Live site: **[https://objektstats.com](https://objektstats.com)**

## Features

- **Every Sale Round (`/rounds`, `/rounds/$slug`):** Filterable catalog of COSMO drops grouped into FCO editions (`101–108`, `109–116`, `117–120`), DCO (`3xx`), PCO (`4xx`), MCO (`5xx`), Solo Drops (`solo_select` with per-card breakdown), Physical (`A`), and Rewards. Each round includes official-color member leaderboards (or per-card breakdowns for solo drops), exact mints, `% share`, roster-normalized Relative Share Index (`1.00×` = average), daily mint velocity, COSMO card previews, correlated real-world events, and a one-click X/Twitter recap copy button.
- **User Cost & Transaction Estimator (`/wallet`):** Search any COSMO nickname or EVM wallet to inspect Base activity and verified Abstract and Polygon history. December 2026 Base re-mints set opening balances, with native activity starting at block `67373256`. The estimator checks migrated token IDs against Abstract holdings, links the older Polygon wallet and caches verified history in R2. Wallet features include COSMO Talk `Pass+` monthly subscription deduction (1/2/4/8/24-member tiers), COSMO Spin replacement pairing (`$0` cash), reciprocal trade detection, date-aware App Store vs. `shop.cosmo.fans` bulk pack pricing, customizable unit rates, monthly spend charts, member breakdowns, and CSV export.
- **Most Traded Objekts (`/trades`):** Isolated secondary-market analytics detecting reciprocal user-to-user swaps (`≥2` Objekts within 30 minutes) without contaminating primary sales.
- **Gravity & COMO Voting Analytics (`/gravity`, `/gravity/$gravityId`):** Historical Polygon (2022–Apr 2025) + Abstract (Apr 2025–Dec 2026) + live Base (Dec 2026–present) on-chain Gravity vote ledger for tripleS & ARTMS — active countdowns, candidate standings comparing COMO weight vs. 1-wallet-1-vote outcomes, whale concentration (Top-10 share, Gini, decisive top-N whales, final-hour snipes), all-time top voter leaderboards, member Gravity backing vs. Objekt sales correlation, and personal Gravity voting history + live Base COMO balance on `/wallet`.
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
npm run indexer -- sync-gravity-all

# Apply curation & on-chain aggregates to Cloudflare D1
npm run db:seed-sql
npx --workspace=@objekt-stats/web wrangler d1 migrations apply objekt-stats-db --remote
npx --workspace=@objekt-stats/web wrangler d1 execute objekt-stats-db --remote --file=../../packages/db/generated/seed-curation.sql --yes
npx --workspace=@objekt-stats/web wrangler d1 execute objekt-stats-db --remote --file=../../packages/db/generated/sync-onchain.sql --yes
npx --workspace=@objekt-stats/web wrangler d1 execute objekt-stats-db --remote --file=../../packages/db/generated/sync-gravity-summary.sql --yes
```

## Optional GitHub Actions Heavy Sync

The optional two-hour GitHub Actions Node 24 workflow (`.github/workflows/live-sync.yml`) targets the legacy index. To enable it:
1. Add `CLOUDFLARE_API_TOKEN` (D1 + R2 edit) and `CLOUDFLARE_ACCOUNT_ID` to repository Secrets.
2. Set repository Variable `ENABLE_GH_SYNC=true`.
