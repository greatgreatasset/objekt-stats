import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/methodology")({
  component: MethodologyPage,
});

function MethodologyPage() {
  return (
    <div className="mx-auto max-w-3xl space-y-8">
      <div className="space-y-2">
        <h1 className="text-3xl font-bold tracking-tight text-white">
          Methodology &amp; On-Chain Data
        </h1>
        <p className="text-sm leading-relaxed text-zinc-400">
          How Objekt Stats indexes COSMO blockchain history and normalizes
          member popularity across evolving group sizes and release formats.
        </p>
      </div>

      <section className="space-y-3 rounded-2xl border border-zinc-800/80 bg-zinc-900/40 p-6">
        <h2 className="text-lg font-semibold text-white">
          1. Three-Chain History: Polygon → Abstract → Base
        </h2>
        <p className="text-sm leading-relaxed text-zinc-300">
          Modhaus launched COSMO on <strong>Polygon</strong> in May 2022,
          migrated to <strong>Abstract</strong> (Chain ID 2741) on{" "}
          <span className="font-mono text-zinc-100">April 18, 2025</span>, and
          migrated to <strong>Base</strong> (Chain ID 8453, contract{" "}
          <code className="text-zinc-200">0xfff1…f56c</code>) on{" "}
          <span className="font-mono text-zinc-100">December 7, 2026</span>.
        </p>
        <ul className="list-disc space-y-2 pl-5 text-sm text-zinc-400">
          <li>
            <strong>No Spin Undercounting &amp; Zero Re-Mint Double-Counting:</strong>{" "}
            Historical Polygon mints preserve pre-Abstract spun cards, Abstract
            captures April 2025–December 7, 2026 native activity, and Base live
            indexing starts at block{" "}
            <span className="font-mono text-zinc-200">67,373,256</span>{" "}
            (immediately after Modhaus&apos;s bulk migration re-mint) so migrated
            cards are never double-counted.
          </li>
          <li>
            <strong>True Sale Timestamps &amp; Live 1-Minute Sync:</strong>{" "}
            Historical round windows come directly from original chain block
            timestamps, joined seamlessly with live Base mints, Spins, P2P
            trades, seasonal cutoffs, and Gravity votes every minute.
          </li>
        </ul>
      </section>

      <section className="space-y-3 rounded-2xl border border-zinc-800/80 bg-zinc-900/40 p-6">
        <h2 className="text-lg font-semibold text-white">
          2. Filtering Sale Mechanics
        </h2>
        <p className="text-sm leading-relaxed text-zinc-300">
          Not every Objekt mint measures individual member demand:
        </p>
        <ul className="list-disc space-y-2 pl-5 text-sm text-zinc-400">
          <li>
            <strong>Member-Selectable Drops (Included by Default):</strong>{" "}
            Public digital releases where buyers choose a specific member — the
            cleanest signal of relative demand.
          </li>
          <li>
            <strong>Solo-Member Shop Drops (Tracked, Excluded from Rank Trends):</strong>{" "}
            Single-member releases (such as birthday, debut anniversary, or solo
            series drops) track full combined mints, deduplicated unique buyers,
            and per-card splits under <code className="text-zinc-200">/rounds</code>{" "}
            without inflating cross-member popularity averages.
          </li>
          <li>
            <strong>Random Packs (Tracked, Excluded from Rank Trends):</strong>{" "}
            Uniform draws pull every member toward 1/24th and would dilute true
            popularity trends if mixed in.
          </li>
          <li>
            <strong>Grid Rewards, Welcome &amp; Physical QR Scans:</strong>{" "}
            Cataloged separately from digital shop primary sales.
          </li>
        </ul>
      </section>

      <section className="space-y-3 rounded-2xl border border-zinc-800/80 bg-zinc-900/40 p-6">
        <h2 className="text-lg font-semibold text-white">
          3. Unique Purchasers vs. Total Mints &amp; Whale Concentration
        </h2>
        <p className="text-sm leading-relaxed text-zinc-300">
          Raw mint totals measure revenue volume, but a single wealthy collector
          minting 40+ copies of one card can temporarily vault a member to #1 in
          a small or low-volume batch. To separate broad fandom popularity from
          spending depth, every round computes both{" "}
          <strong>Unique Buyers</strong> (deduplicated receiving wallets) and{" "}
          <strong>Total Mints</strong>:
        </p>
        <ul className="list-disc space-y-2 pl-5 text-sm text-zinc-400">
          <li>
            <strong>Unique Buyers (Default Popularity View):</strong> Counts
            distinct wallets that minted a member&apos;s Objekt in a round,
            along with a dedicated <em>Unique Buyers Rank</em> and{" "}
            <em>Buyers Relative Index</em>.
          </li>
          <li>
            <strong>Mints / Buyer:</strong> Measures average purchase depth per
            collector (<code className="text-zinc-200">mints / unique_buyers</code>
            ). Higher ratios indicate stronger bulk collecting or grid hunting.
          </li>
          <li>
            <strong>Top Wallet Share % (Whale Flag):</strong> Exact share of a
            member&apos;s round mints coming from the single largest minting
            wallet. When a single wallet accounts for ≥ 35% of a member&apos;s
            mints in a round, Objekt Stats highlights a{" "}
            <span className="font-mono text-amber-300">Top wallet XX%</span>{" "}
            concentration badge.
          </li>
        </ul>
      </section>

      <section className="space-y-3 rounded-2xl border border-zinc-800/80 bg-zinc-900/40 p-6">
        <h2 className="text-lg font-semibold text-white">
          4. Roster-Normalized Popularity &amp; Anomaly Detection
        </h2>
        <p className="text-sm leading-relaxed text-zinc-300">
          tripleS grew from S1 to S24 over two years while fandom volume scaled
          rapidly. Alongside ordinal <strong>Rank (#1–#N)</strong> and{" "}
          <strong>Batch Share %</strong>, we compute a{" "}
          <strong>Relative Share Index</strong>:
        </p>
        <pre className="overflow-x-auto rounded-xl border border-zinc-800 bg-zinc-950 p-4 font-mono text-xs text-sky-300">
          Relative Index = member_mints / (round_total_mints / participating_members)
        </pre>
        <p className="text-sm leading-relaxed text-zinc-400">
          A score of <span className="font-mono text-zinc-200">1.00×</span> is
          always exact average whether 4, 12, or 24 members participated. When a
          member shifts by ≥ 4 ranks (tripleS) or ≥ 25% in Relative Index
          against their 5-round trailing average, we flag a{" "}
          <strong>Surge</strong> or <strong>Drop</strong> and cross-link nearby
          curated events within a −14 to +7 day window.
        </p>
      </section>

      <section className="space-y-3 rounded-2xl border border-zinc-800/80 bg-zinc-900/40 p-6">
        <h2 className="text-lg font-semibold text-white">
          5. Secondary Trade Detection (User-to-User Swaps)
        </h2>
        <p className="text-sm leading-relaxed text-zinc-300">
          Because COSMO does not use an on-chain swap escrow contract, secondary
          trading appears on-chain as direct ERC-721{" "}
          <code className="text-zinc-200">Transfer(from, to, tokenId)</code>{" "}
          events between user wallets. We detect and isolate trades as follows:
        </p>
        <ul className="list-disc space-y-2 pl-5 text-sm text-zinc-400">
          <li>
            <strong>Strict Separation from Newly Minted Sales:</strong>{" "}
            Primary sales and sale rounds only count{" "}
            <code className="text-zinc-200">from = 0x0000…0000</code> mint
            events. Secondary user-to-user transfers are indexed in dedicated
            trade tables and never inflate primary mint counts or round
            rankings.
          </li>
          <li>
            <strong>Reciprocal Swap Clustering (Confirmed Trades):</strong>{" "}
            Eligible user-to-user transfers (excluding{" "}
            <code className="text-zinc-200">0x0</code> mints/burns,{" "}
            <code className="text-zinc-200">0xdead</code>, the COSMO Spin
            address, and self-transfers) are grouped by wallet pair{" "}
            <code className="text-zinc-200">{"{A, B}"}</code> into rolling
            sessions (≤ 30 min gap between legs, ≤ 60 min span). A session is
            classified as a <strong>Confirmed Trade</strong> when both wallets
            send at least 1 distinct Objekt to each other (capturing 1↔1, 2↔2,
            3↔2, and asymmetric multi-card swaps while filtering out single-card
            bounce-backs).
          </li>
          <li>
            <strong>Asymmetric Swaps, COSMO Grid Equivalence &amp; Anti-Whale Filtering:</strong>{" "}
            To prevent alt-wallet consolidations or bulk cash purchases (such as
            66-for-1 transfers) from distorting demand stats, asymmetric
            premium metrics exclude extreme outliers above{" "}
            <code className="text-zinc-200">6:1</code> or{" "}
            <code className="text-zinc-200">&gt;10</code> cards on one side. The
            default <em>Grid-Tier Clean N:1</em> leaderboard isolates unambiguous{" "}
            <code className="text-zinc-200">2:1–6:1</code> swaps where exactly 1
            Objekt sits on the scarce side, both sides share the exact same
            Objekt Class, Digital/Physical format, and{" "}
            <strong>COSMO Grid Tier</strong> — separating{" "}
            <strong className="text-zinc-200">8-card grid FCOs</strong> (
            <code className="text-zinc-200">101–116Z</code>, worth 1/8 SCO) from{" "}
            <strong className="text-zinc-200">4-card grid FCOs</strong> (
            <code className="text-zinc-200">117–120Z</code>, worth 1/4 SCO) so
            fair 2× 1st/2nd-Ed → 1× 3rd-Ed grid utility swaps are never
            misclassified as member premiums. A stricter{" "}
            <em>Exact Same-Edition</em> toggle further requires the exact same
            season &amp; edition/DCO number. Members are ranked by{" "}
            <strong>Unique Overpayers</strong> (distinct wallets willing to pay
            2:1+), with a{" "}
            <span className="font-mono text-amber-300">Top wallet XX%</span>{" "}
            flag whenever a single wallet accounts for ≥ 25% of a member&apos;s
            clean 2:1+ swaps.
          </li>
          <li>
            <strong>COSMO Grid Lock % &amp; Estimated Tradable Float:</strong>{" "}
            Completing a Digital First Class grid permanently locks the required
            FCOs as unsendable (8 cards for 1st/2nd Ed →{" "}
            <code className="text-zinc-200">201Z–204Z</code> SCO; 4 cards for
            3rd Ed → <code className="text-zinc-200">205Z–206Z</code> SCO).
            Because every minted grid SCO locks exactly 1 copy of every slot in
            its edition, we compute exact{" "}
            <code className="text-zinc-200">Grid Lock %</code> and{" "}
            <code className="text-zinc-200">
              Est. Tradable Float = Mints − Grids Completed − Spins
            </code>{" "}
            per card, edition, and member, as well as each wallet&apos;s exact{" "}
            <strong>Grids Completed</strong> total on{" "}
            <code className="text-zinc-200">/wallet</code>.
          </li>
          <li>
            <strong>Direct Transfers Tracked Separately:</strong> One-way P2P
            transfers (gifts, alt-wallet consolidation, or off-chain cash sales)
            are excluded from Confirmed Trades and tracked separately under the{" "}
            <em>All Direct Transfers</em> view.
          </li>
        </ul>
      </section>

      <section className="space-y-3 rounded-2xl border border-zinc-800/80 bg-zinc-900/40 p-6">
        <h2 className="text-lg font-semibold text-white">
          6. User Cost Estimation &amp; Wallet Linking
        </h2>
        <p className="text-sm leading-relaxed text-zinc-300">
          Because COSMO does not store fiat purchase prices on-chain, the{" "}
          <strong>User Cost Estimator</strong> reconstructs a collector&apos;s
          available Polygon, Abstract and Base history. It estimates costs using
          the mint date, card class and pack size.
        </p>
        <ul className="list-disc space-y-2 pl-5 text-sm text-zinc-400">
          <li>
            <strong>December 2026 migration to Base.</strong> Nickname searches
            start with the current Base wallet. We compare its migrated cards
            with the holdings of the previous Abstract wallet. When the sets
            match, we include the earlier transactions. Migrated cards count
            toward holdings without adding a purchase. If the link cannot be
            verified, we flag the missing history.
          </li>
          <li>
            <strong>Automatic Polygon ↔ Abstract Wallet Linking:</strong> When
            Modhaus migrated from Polygon (Ramper) to Abstract Global Wallets in
            April 2025, existing users received new Abstract addresses and their
            pre-migration Objekts (<code className="text-zinc-200">tokenId &lt; 9,419,276</code>)
            were re-minted on Abstract. We call{" "}
            <code className="text-zinc-200">ownerOf()</code> on the frozen
            Polygon Objekt contracts (both tripleS and ARTMS) for migrated
            tokens to automatically discover the user&apos;s legacy Polygon
            wallet and prevent double-counting migrated cards.
          </li>
          <li>
            <strong>COSMO Spin &amp; Free Reward Exclusion:</strong> Every
            outgoing transfer to the COSMO Spin address is paired with the
            subsequent single-token replacement mint (within 3 minutes) and
            priced at <span className="font-mono text-zinc-200">$0.00</span>{" "}
            new cash. Welcome (<code className="text-zinc-200">100Z</code>),
            online Grid Special Class (<code className="text-zinc-200">2xxZ</code>),
            Zero, Premier rewards, and reciprocal P2P trade swaps are also
            counted at <span className="font-mono text-zinc-200">$0.00</span>{" "}
            additional primary spend.
          </li>
          <li>
            <strong>COSMO Talk / Pass+ Subscription Deduction:</strong> Paid
            monthly <code className="text-zinc-200">Pass+</code> subscriptions
            distribute exclusive member-specific Double Class Objekts on the
            15th of the following month (such as{" "}
            <code className="text-zinc-200">Cream02 358Z</code>,{" "}
            <code className="text-zinc-200">362Z</code>, and{" "}
            <code className="text-zinc-200">376Z</code>). When minted directly (
            <code className="text-zinc-200">from = 0x0</code>), we deduplicate
            them from regular shop mints, deduce the active tier or optimal
            stacked tier combination from the number of distinct members minted,
            and apply tier-specific bulk pricing — reflecting real per-member
            economies of scale (1-Member $4.89/mo [$4.89/ea], 2-Member $9.19/mo
            [$4.60/ea], 4-Member $17.49/mo [$4.37/ea], 8-Member $32.99/mo
            [$4.12/ea], All-Member 24 $90.00/mo pre-tax [$3.75/ea], all editable
            to include local sales tax). Note that chat-only standard Pass tiers
            without Objekts leave no on-chain footprint.
          </li>
          <li>
            <strong>Historical Store &amp; Bundle Pricing:</strong> Digital
            mints before{" "}
            <span className="font-mono text-zinc-200">September 2024</span>{" "}
            predate <code className="text-zinc-200">shop.cosmo.fans</code> and
            use mobile App Store tiers ($2.99–$3.29/FCO). From September 2024
            onward, multi-card mints in the same transaction hash infer bulk
            pack sizes (4-pack, 8-pack, 12-pack, 24-pack down to $1.88/ea) and
            display both a Web Shop floor and App Store retail ceiling. Physical
            QR scans (<code className="text-zinc-200">A</code>-suffix) and
            one-way P2P transfers can be toggled and customized freely.
          </li>
        </ul>
      </section>

      <section className="space-y-3 rounded-2xl border border-zinc-800/80 bg-zinc-900/40 p-6">
        <h2 className="text-lg font-semibold text-white">
          7. Release Provenance, Tradeable Supply &amp; Market Stats (Apollo)
        </h2>
        <p className="text-sm leading-relaxed text-zinc-300">
          On-chain <code className="text-zinc-200">Transfer</code> logs prove
          exact mint volumes and wallet ownership, but do not encode human
          release names, promotional eligibility rules, or live{" "}
          <code className="text-zinc-200">transferable</code> lock states.
          Objekt Stats caches public collection metadata from{" "}
          <a
            href="https://apollo.cafe"
            target="_blank"
            rel="noreferrer"
            className="text-sky-400 underline underline-offset-2 hover:text-sky-300"
          >
            Apollo (apollo.cafe)
          </a>{" "}
          in D1 to enrich both Sale Rounds and the User Cost Estimator:
        </p>
        <ul className="list-disc space-y-2 pl-5 text-sm text-zinc-400">
          <li>
            <strong>Clean Popularity Filtering:</strong> Community-curated event
            types and descriptions let us automatically identify and exclude
            free promotional voting drops, set-completion bonus cards, tour
            attendance perks, offline pop-up exclusives, and monthly Pass+
            subscription drops from paid shop popularity averages.
          </li>
          <li>
            <strong>Automatic Free Event &amp; Pass+ Detection:</strong> In{" "}
            <code className="text-zinc-200">/wallet</code>, verified free event
            drops automatically price at{" "}
            <span className="font-mono text-zinc-200">$0.00</span>, while newly
            released <code className="text-zinc-200">Pass+</code> monthly drops
            are recognized without manual hardcoding.
          </li>
          <li>
            <strong>All-Time Copies, Tradeable % &amp; Median Market Prices:</strong>{" "}
            Round detail pages and wallet item cards surface Apollo&apos;s
            all-time Polygon + Abstract supply, circulating tradeable share, and
            secondary-market median listing prices (with direct links back to
            Apollo).
          </li>
        </ul>
      </section>

      <section className="space-y-3 rounded-2xl border border-zinc-800/80 bg-zinc-900/40 p-6">
        <h2 className="text-lg font-semibold text-white">
          8. Member Objekt Revenue &amp; Settlement Estimation
        </h2>
        <p className="text-sm leading-relaxed text-zinc-300">
          While Modhaus has confirmed that Objekt sales are settled separately
          from traditional trainee/debut debt recoupment, the exact contractual
          percentage split between Modhaus and individual members has{" "}
          <strong>never been publicly disclosed</strong>. The{" "}
          <code className="text-zinc-200">/earnings</code> estimator models
          member payouts transparently using adjustable assumptions:
        </p>
        <ul className="list-disc space-y-2 pl-5 text-sm text-zinc-400">
          <li>
            <strong>COSMO Spin Replacement Deduction:</strong> Sending any
            Objekt (including physical or free promo cards) to the COSMO Spin
            address mints a free current-season FCO replacement at published
            drop rates (<span className="font-mono text-zinc-200">90.63%</span>{" "}
            in <code className="text-zinc-200">Binary02+</code> / ARTMS{" "}
            <code className="text-zinc-200">Ever01+</code>;{" "}
            <span className="font-mono text-zinc-200">87.50%</span> in legacy
            Spin seasons; <span className="font-mono text-zinc-200">0%</span> on
            pre-Spin seasons that ended before COSMO Spin launched on Feb 26,
            2025). Because Spin draws uniformly across participating members of
            a season, we deduct{" "}
            <code className="text-zinc-200">
              (season_total_spins × return_rate) / participating_members
            </code>{" "}
            from each member&apos;s raw FCO count before pricing.
          </li>
          <li>
            <strong>Strict $0 Free-Reward Filtering:</strong> Welcome (
            <code className="text-zinc-200">100Z</code>), online Grid SCOs (
            <code className="text-zinc-200">2xxZ</code>), Spin-jackpot PCOs (
            <code className="text-zinc-200">4xxZ</code>), Zero class, and
            Apollo-verified voting/set-bonus/event gifts are excluded at $0.00.
            Solo-member shop drops (e.g., birthday DCOs) are included alongside
            group rounds.
          </li>
          <li>
            <strong>Channel-Aware Platform Fees &amp; Full History:</strong>{" "}
            Digital Objekt revenue deducts a configurable blend of{" "}
            <code className="text-zinc-200">shop.cosmo.fans</code> payment
            processing (~4%) and Apple/Google IAP fees (30%, automatically
            enforced at 100% for pre-Sep 2024 Polygon seasons). All Polygon and
            Abstract seasons are 100% indexed on-chain and update automatically
            every minute as new drops launch.
          </li>
        </ul>
      </section>

      <section className="space-y-3 rounded-2xl border border-zinc-800/80 bg-zinc-900/40 p-6">
        <h2 className="text-lg font-semibold text-white">
          9. Seasonal COSMO Leaderboard Cutoffs (Objekts &amp; Grids)
        </h2>
        <p className="text-sm leading-relaxed text-zinc-300">
          The <code className="text-zinc-200">/leaderboards</code> tracker
          reconstructs COSMO&apos;s per-season member leaderboards directly from
          full-history Polygon + Abstract on-chain mints and cross-validates
          against live COSMO Top-10 cutoffs:
        </p>
        <ul className="list-disc space-y-2 pl-5 text-sm text-zinc-400">
          <li>
            <strong>Grids Leaderboard (Exact):</strong> Counts every seasonal
            online <code className="text-zinc-200">Special</code> Class (
            <code className="text-zinc-200">*Z</code>) grid-reward Objekt minted
            directly to each wallet during that season. Even if a collector later
            trades or spins the reward SCO, COSMO retains the completed grid
            credit for the original minter.
          </li>
          <li>
            <strong>Objekts Leaderboard (Primary Season Acquisitions):</strong>{" "}
            Counts primary purchased and physical-QR-scanned seasonal mints per
            wallet &mdash; including paired{" "}
            <code className="text-zinc-200">Si &times; Sj</code> Unit cards
            attributed to both members &mdash; while excluding{" "}
            <code className="text-zinc-200">Special</code> grid rewards,{" "}
            <code className="text-zinc-200">Welcome</code> (
            <code className="text-zinc-200">100Z</code>),{" "}
            <code className="text-zinc-200">Zero</code>, leaderboard/Spin reward
            Premiers (<code className="text-zinc-200">402Z</code>) and Units (
            <code className="text-zinc-200">602Z</code>), Apollo-verified free
            event &amp; <code className="text-zinc-200">Pass+</code> drops, and
            exact wallet-paired COSMO Spin replacement mints (1-card{" "}
            <code className="text-zinc-200">First</code> mints delivered to a
            wallet within 90 seconds of that wallet sending an Objekt to the
            Spin address).
          </li>
          <li>
            <strong>Whale Competition vs. Broad Popularity:</strong>{" "}
            Comparing a member&apos;s Top-10 cutoff rank against their total
            unique seasonal collectors rank separates intense top-end whale
            battles (high cutoff rank, high Top-10 supply concentration) from
            broad fanbase demand (high unique buyers, more accessible Top-10
            cutoff). Estimated minimum spend uses the standard{" "}
            <span className="font-mono text-zinc-200">$3.29</span> single-Objekt
            reference price; bulk Web Shop packs or physical album QR scans can
            lower real-world cost per card. Active and newly launching seasons
            (such as <code className="text-zinc-200">Divine02</code>) update
            automatically every minute on Cloudflare Cron alongside live mints,
            trades, Spins, and Apollo drop provenance.
          </li>
        </ul>
      </section>

      <section className="space-y-3 rounded-2xl border border-zinc-800/80 bg-zinc-900/40 p-6">
        <h2 className="text-lg font-semibold text-white">
          10. Gravity &amp; COMO Voting Analytics
        </h2>
        <p className="text-sm leading-relaxed text-zinc-300">
          The <code className="text-zinc-200">/gravity</code> tracker indexes
          every on-chain Gravity vote and post-poll reveal transaction directly
          across both Polygon (2022&ndash;Apr 2025) and Abstract (Apr
          2025&ndash;Dec 2026).
        </p>
        <ul className="list-disc space-y-2 pl-5 text-sm text-zinc-400">
          <li>
            <strong>Commit-Reveal On-Chain Indexing:</strong> During voting,
            MODHAUS contracts emit <code className="text-zinc-200">Voted</code>{" "}
            events with each voter&apos;s wallet, COMO spent (18-decimal ERC-20
            on Polygon Governors; 0-decimal ERC-1155 on Abstract{" "}
            <code className="text-zinc-200">0xf1a7...9b39</code>), and a hashed
            choice commitment. After voting closes, batched{" "}
            <code className="text-zinc-200">reveal()</code> transactions expose
            every individual vote&apos;s{" "}
            <code className="text-zinc-200">votedCandidateId</code> by exact
            on-chain position, cross-verified against{" "}
            <code className="text-zinc-200">votesPerCandidates()</code>.
          </li>
          <li>
            <strong>Whale Concentration &amp; 1-Wallet-1-Vote Flips:</strong>{" "}
            For every poll we compute Top-1/Top-10/Top-25 wallet share, exact
            Lorenz-curve Gini inequality, 1-COMO casual voter share, final-window
            snipe volume, whether the unique-voter winner disagreed with the
            COMO-weighted winner (<em>Whale Flip</em>), and the minimum number
            of top winning-side wallets whose removal would have flipped #1 to
            #2 (<em>Decisive Whales</em>).
          </li>
          <li>
            <strong>Member Backing vs. Objekt Sales &amp; Wallet History:</strong>{" "}
            Solo member-selection Gravities normalize each member&apos;s COMO
            share against the poll mean (<code className="text-zinc-200">1.00&times;</code>
            ) so 8-member 2022 polls and 24-member 2026 polls compare fairly
            against Objekt Sales Relative Share Index. Personal voting histories
            on <code className="text-zinc-200">/wallet</code> unify both the
            Abstract wallet and auto-linked legacy Polygon wallet alongside live
            Base COMO balances for current COSMO accounts.
          </li>
        </ul>
      </section>
    </div>
  );
}
