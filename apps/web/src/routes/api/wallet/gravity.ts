import { walletLimit } from "../../../lib/server/wallet-requests";
import { createFileRoute } from "@tanstack/react-router";
import { env } from "cloudflare:workers";
import { BASE_COMO } from "../../../lib/base-history";
import { fetchComoBalance } from "../../../lib/json-rpc";
import { GRAVITY_CONTRACTS } from "@objekt-stats/stats";

export interface WalletGravityHistoryItem {
  cosmoPollId: number;
  gravityId: number;
  artistId: string;
  chain: string;
  gravityTitle: string;
  pollTitle: string;
  gravityType: string;
  bannerImageUrl: string | null;
  startAt: string;
  totalComo: number;
  voteCount: number;
  pollTotalComo: number;
  shareOfPollPct: number;
  primaryCandidateId: number | null;
  primaryCandidateTitle: string | null;
  votedForWinner: boolean | null;
  candidates: Array<{
    candidateId: number | null;
    title: string;
    como: number;
  }>;
  firstVoteAt: string;
  lastVoteAt: string;
}

export interface WalletGravityApiResponse {
  liveComoBalance: {
    triples: number | null;
    artms: number | null;
  };
  summary: {
    totalComoSpent: number;
    triplesComoSpent: number;
    artmsComoSpent: number;
    polygonComoSpent: number;
    abstractComoSpent: number;
    baseComoSpent: number;
    totalVotes: number;
    pollsParticipated: number;
    gravitiesParticipated: number;
    winningPolls: number;
    revealedPolls: number;
    winRatePct: number | null;
    maxSinglePollComo: number;
    maxSinglePollTitle: string | null;
    maxSinglePollGravityId: number | null;
  };
  history: WalletGravityHistoryItem[];
}

export const Route = createFileRoute("/api/wallet/gravity")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const limited = walletLimit(request);
        if (limited) return limited;
        const url = new URL(request.url);
        const rawBase = (url.searchParams.get("base") ?? "").trim().toLowerCase();
        const rawAbstract = (url.searchParams.get("abstract") ?? "")
          .trim()
          .toLowerCase();
        const rawPolygon = (url.searchParams.get("polygon") ?? "")
          .trim()
          .toLowerCase();

        const isAddr = (s: string) => /^0x[a-f0-9]{40}$/.test(s);
        const wallets = Array.from(
          new Set([rawBase, rawAbstract, rawPolygon].filter(isAddr)),
        );

        if (wallets.length === 0 || [rawBase,rawAbstract,rawPolygon].some(s => s && !isAddr(s))) {
          return Response.json(
            { error: "Provide at least one valid 0x wallet address (`base`, `abstract` or `polygon`)." },
            { status: 400 },
          );
        }

        const abstractRpc = env.ABSTRACT_RPC_URL || "https://api.mainnet.abs.xyz";

        // Leaderboard names come only from the indexed Gravity data.
        const current = isAddr(rawBase);
        const owner = current ? rawBase : rawAbstract;
        const balance = (id: number) => fetchComoBalance(
          current ? "https://mainnet.base.org" : abstractRpc,
          current ? BASE_COMO : GRAVITY_CONTRACTS.ABSTRACT_COMO,
          owner, id,
        );
        const [triplesBal, artmsBal] = isAddr(owner)
          ? await Promise.all([balance(1), balance(2)])
          : [null, null];

        let rows: Array<{
          wallet: string;
          cosmo_poll_id: number;
          gravity_id: number;
          artist_id: string;
          chain: string;
          total_como: number;
          vote_count: number;
          primary_candidate_id: number | null;
          candidates_json: string | null;
          voted_for_winner: number | null;
          first_vote_at: string;
          last_vote_at: string;
          gravity_title: string | null;
          gravity_type: string | null;
          banner_image_url: string | null;
          poll_title: string | null;
          poll_start_at: string | null;
          poll_total_como: number | null;
        }> = [];

        try {
          const res = await env.DB.prepare(
            `SELECT
               w.wallet, w.cosmo_poll_id, w.gravity_id, w.artist_id, w.chain,
               w.total_como, w.vote_count, w.primary_candidate_id, w.candidates_json,
               CASE WHEN p.finalized=1 AND p.total_como=p.official_total_como AND p.total_como=p.revealed_como
                 AND p.total_votes=p.revealed_votes AND (w.chain!='base' OR c.state='complete')
                 AND (SELECT count(*) FROM gravity_poll_candidates a WHERE a.cosmo_poll_id=p.cosmo_poll_id AND a.como_rank=1)=1
                 THEN w.voted_for_winner END AS voted_for_winner, w.first_vote_at, w.last_vote_at,
               g.title AS gravity_title, g.gravity_type, g.banner_image_url,
               p.title AS poll_title, p.start_at AS poll_start_at, p.total_como AS poll_total_como
             FROM gravity_wallet_poll_totals w
             LEFT JOIN gravities g ON g.cosmo_id = w.gravity_id
             LEFT JOIN gravity_polls p ON p.cosmo_poll_id = w.cosmo_poll_id
             LEFT JOIN gravity_coverage c ON c.poll_id=w.cosmo_poll_id
             WHERE ((w.wallet=? AND w.chain='base') OR (w.wallet=? AND w.chain='abstract') OR (w.wallet=? AND w.chain='polygon'))
             ORDER BY COALESCE(p.start_at, w.first_vote_at) DESC, w.cosmo_poll_id DESC
             `,
          )
            .bind(...[rawBase,rawAbstract,rawPolygon].map(address => isAddr(address) ? address : null))
            .all<(typeof rows)[number]>();
          rows = res.results ?? [];
        } catch {
          return Response.json({error:"Gravity history is temporarily unavailable."},{status:503});
        }

        // Fetch candidate titles for all polls this wallet participated in
        const pollIds = Array.from(new Set(rows.map((r) => r.cosmo_poll_id)));
        const candTitleMap = new Map<string, string>();
        if (pollIds.length > 0) {
          try {
            for (let i = 0; i < pollIds.length; i += 60) {
              const slice = pollIds.slice(i, i + 60);
              const ph = slice.map(() => "?").join(", ");
              const cRes = await env.DB.prepare(
                `SELECT cosmo_poll_id, candidate_id, title
                 FROM gravity_poll_candidates
                 WHERE cosmo_poll_id IN (${ph})`,
              )
                .bind(...slice)
                .all<{ cosmo_poll_id: number; candidate_id: number; title: string }>();
              for (const c of cRes.results ?? []) {
                candTitleMap.set(`${c.cosmo_poll_id}:${c.candidate_id}`, c.title);
              }
            }
          } catch {
            // Non-fatal
          }
        }

        // Merge rows if somehow both addresses appeared in the same poll (edge case)
        const history: WalletGravityHistoryItem[] = rows.map((r) => {
          const parsedCands: Record<string, number> = r.candidates_json
            ? (JSON.parse(r.candidates_json) as Record<string, number>)
            : {};
          const candidates = Object.entries(parsedCands)
            .map(([k, como]) => {
              const cid = k === "unrevealed" ? null : Number(k);
              const title =
                cid === null
                  ? "Unrevealed"
                  : candTitleMap.get(`${r.cosmo_poll_id}:${cid}`) ??
                    `Candidate #${cid + 1}`;
              return { candidateId: cid, title, como };
            })
            .sort((a, b) => b.como - a.como);

          const primaryTitle =
            r.primary_candidate_id !== null
              ? candTitleMap.get(`${r.cosmo_poll_id}:${r.primary_candidate_id}`) ??
                `Candidate #${r.primary_candidate_id + 1}`
              : null;

          const pollTotalComo = r.poll_total_como ?? 0;
          const shareOfPollPct =
            pollTotalComo > 0
              ? Math.round((r.total_como / pollTotalComo) * 10_000) / 100
              : 0;

          return {
            cosmoPollId: r.cosmo_poll_id,
            gravityId: r.gravity_id,
            artistId: r.artist_id,
            chain: r.chain,
            gravityTitle: r.gravity_title ?? `Gravity #${r.gravity_id}`,
            pollTitle: r.poll_title ?? `Poll #${r.cosmo_poll_id}`,
            gravityType: r.gravity_type ?? "event-gravity",
            bannerImageUrl: r.banner_image_url,
            startAt: r.poll_start_at ?? r.first_vote_at,
            totalComo: r.total_como,
            voteCount: r.vote_count,
            pollTotalComo,
            shareOfPollPct,
            primaryCandidateId: r.primary_candidate_id,
            primaryCandidateTitle: primaryTitle,
            votedForWinner:
              r.voted_for_winner === null ? null : r.voted_for_winner === 1,
            candidates,
            firstVoteAt: r.first_vote_at,
            lastVoteAt: r.last_vote_at,
          };
        });

        let totalComoSpent = 0;
        let triplesComoSpent = 0;
        let artmsComoSpent = 0;
        let polygonComoSpent = 0;
        let abstractComoSpent = 0, baseComoSpent = 0;
        let totalVotes = 0;
        let winningPolls = 0;
        let revealedPolls = 0;
        let maxSinglePollComo = 0;
        let maxSinglePollTitle: string | null = null;
        let maxSinglePollGravityId: number | null = null;
        const gravitySet = new Set<number>();

        for (const h of history) {
          totalComoSpent += h.totalComo;
          totalVotes += h.voteCount;
          gravitySet.add(h.gravityId);
          if (h.artistId === "artms") artmsComoSpent += h.totalComo;
          else triplesComoSpent += h.totalComo;
          if (h.chain === "polygon") polygonComoSpent += h.totalComo;
          else if (h.chain === "base") baseComoSpent += h.totalComo;
          else if (h.chain === "abstract") abstractComoSpent += h.totalComo;
          if (h.votedForWinner !== null) {
            revealedPolls++;
            if (h.votedForWinner) winningPolls++;
          }
          if (h.totalComo > maxSinglePollComo) {
            maxSinglePollComo = h.totalComo;
            maxSinglePollTitle = h.gravityTitle;
            maxSinglePollGravityId = h.gravityId;
          }
        }

        const payload: WalletGravityApiResponse = {
          liveComoBalance: {
            triples: triplesBal,
            artms: artmsBal,
          },
          summary: {
            totalComoSpent,
            triplesComoSpent,
            artmsComoSpent,
            polygonComoSpent,
            abstractComoSpent, baseComoSpent,
            totalVotes,
            pollsParticipated: history.length,
            gravitiesParticipated: gravitySet.size,
            winningPolls,
            revealedPolls,
            winRatePct:
              revealedPolls > 0
                ? Math.round((winningPolls / revealedPolls) * 1000) / 10
                : null,
            maxSinglePollComo,
            maxSinglePollTitle,
            maxSinglePollGravityId,
          },
          history,
        };

        return Response.json(payload, {
          headers: { "cache-control": "private, no-store" },
        });
      },
    },
  },
});
