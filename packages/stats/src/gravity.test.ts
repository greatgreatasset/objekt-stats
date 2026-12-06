import { describe, expect, it } from "vitest";
import {
  GRAVITY_TOPICS,
  computeGiniCoefficient,
  computeMemberGravityCorrelation,
  computePollAnalytics,
  decodeAbstractRevealCalldata,
  decodeAbstractVotedLog,
  decodePolygonRevealCalldata,
  decodePolygonVotedLog,
  decodeVotesPerCandidatesResult,
  matchCandidateMembers,
  parseApolloGravityDetailHtml,
  parseApolloGravityListHtml,
  resolveOnChainPollId,
  type GravityMemberRef,
  type RawGravityVoteInput,
} from "./gravity.js";

function padHex(val: number | bigint): string {
  return BigInt(val).toString(16).padStart(64, "0");
}

function padAddr(addr: string): string {
  return addr.toLowerCase().replace(/^0x/, "").padStart(64, "0");
}

describe("gravity on-chain decoders & pollId mapping", () => {
  it("resolves Polygon historical pollId quirks and Abstract 1:1 pollIds", () => {
    expect(
      resolveOnChainPollId({
        chain: "polygon",
        gravityCosmoId: 2,
        pollCosmoId: 1,
        pollIdOnChain: 0,
      }),
    ).toBe(0);
    expect(
      resolveOnChainPollId({
        chain: "polygon",
        gravityCosmoId: 10,
        pollCosmoId: 15,
        pollIdOnChain: 0,
      }),
    ).toBe(15);
    expect(
      resolveOnChainPollId({
        chain: "polygon",
        gravityCosmoId: 12,
        pollCosmoId: 40,
        pollIdOnChain: 37,
      }),
    ).toBe(37);
    expect(
      resolveOnChainPollId({
        chain: "abstract",
        gravityCosmoId: 257,
        pollCosmoId: 298,
        pollIdOnChain: 0,
      }),
    ).toBe(298);
  });

  it("decodes Abstract Voted log (0-decimal COMO) and Polygon Voted log (18-decimal COMO)", () => {
    const absLog = {
      topics: [GRAVITY_TOPICS.ABSTRACT_VOTED, "0x" + padHex(1), "0x" + padHex(298)],
      data:
        "0x" +
        padAddr("0x390cc67be39b10c021720e0b7c9d89c4121d0f44") +
        padHex(7500) +
        "aa".repeat(32),
    };
    const decodedAbs = decodeAbstractVotedLog(absLog);
    expect(decodedAbs).toEqual({
      tokenId: 1,
      pollId: 298,
      voter: "0x390cc67be39b10c021720e0b7c9d89c4121d0f44",
      comoAmount: 7500,
      commitHash: "0x" + "aa".repeat(32),
    });

    const polyLog = {
      topics: [GRAVITY_TOPICS.POLYGON_VOTED, "0x" + padHex(110)],
      data:
        "0x" +
        padHex(2753) +
        padAddr("0x5223d66832ce64941228764033b972181ca4ff74") +
        padHex(2n * 10n ** 18n) +
        "bb".repeat(32),
    };
    const decodedPoly = decodePolygonVotedLog(polyLog);
    expect(decodedPoly).toEqual({
      pollId: 110,
      voteIndex: 2753,
      voter: "0x5223d66832ce64941228764033b972181ca4ff74",
      comoAmount: 2,
      commitHash: "0x" + "bb".repeat(32),
    });
  });

  it("decodes Abstract & Polygon reveal calldata and votesPerCandidates view output", () => {
    // Abstract reveal(tokenId=1, pollId=298, offset=100, data=[{2, salt}, {0, salt}])
    const absInput =
      "0x63cf5547" +
      padHex(1) +
      padHex(298) +
      padHex(128) + // byte offset to array (word 4)
      padHex(100) + // offset
      padHex(2) + // length
      padHex(2) +
      "11".repeat(32) +
      padHex(0) +
      "22".repeat(32);
    expect(decodeAbstractRevealCalldata(absInput)).toEqual({
      tokenId: 1,
      pollId: 298,
      offset: 100,
      candidateIds: [2, 0],
    });

    // Polygon reveal(pollId=110, offset=0, data=[{0, salt}, {8, salt}])
    const polyInput =
      "0x0f9acac6" +
      padHex(110) +
      padHex(96) + // byte offset to array (word 3)
      padHex(0) + // offset
      padHex(2) + // length
      padHex(0) +
      "33".repeat(32) +
      padHex(8) +
      "44".repeat(32);
    expect(decodePolygonRevealCalldata(polyInput)).toEqual({
      pollId: 110,
      offset: 0,
      candidateIds: [0, 8],
    });

    const vpcHex =
      "0x" + padHex(32) + padHex(4) + padHex(10257) + padHex(19695) + padHex(18533) + padHex(3699);
    expect(decodeVotesPerCandidatesResult(vpcHex)).toEqual([
      10257, 19695, 18533, 3699,
    ]);
  });
});

describe("Apollo SSR Gravity seroval parsers", () => {
  it("parses active and past gravity cards from Apollo /gravity HTML", () => {
    const html = `
      <script>$R[153]($R[132],$R[157]={pages:$R[158]=[$R[159]={gravities:$R[160]=[
        $R[161]={id:487,artist:"idntt",cosmoId:260,title:"idntt test",description:"skip",image:"https://x/1.webp",gravityType:"event-gravity",pollType:"single-poll",startDate:$R[162]=new Date("2026-12-02T02:00:00.000Z"),endDate:$R[163]=new Date("2026-12-03T01:00:00.000Z"),pollStartDate:$R[164]=new Date("2026-12-02T02:00:00.000Z"),pollEndDate:$R[165]=new Date("2026-12-03T00:00:00.000Z")},
        $R[166]={id:484,artist:"tripleS",cosmoId:257,title:"tripleS \\x3CANDLESS> Encore",description:"Final song!",image:"https://x/2.webp",gravityType:"event-gravity",pollType:"single-poll",startDate:$R[167]=new Date("2026-11-27T03:34:00.000Z"),endDate:$R[168]=new Date("2026-11-27T05:34:00.000Z"),pollStartDate:$R[169]=new Date("2026-11-27T03:34:00.000Z"),pollEndDate:$R[170]=new Date("2026-11-27T04:04:00.000Z")}
      ]}]})</script>`;
    const items = parseApolloGravityListHtml(html);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      cosmoId: 257,
      artistId: "triples",
      title: "tripleS <ANDLESS> Encore",
      gravityType: "event-gravity",
      startAt: "2026-11-27T03:34:00.000Z",
    });
  });

  it("parses full Gravity detail, polls, official results, and 0-indexed choices", () => {
    const html = `
      <script>
        $R[40]={id:257,artist:"tripleS",title:"tripleS \\x3CANDLESS> Encore",description:"Decide final song!",type:"event-gravity",pollType:"single-poll",bannerImageUrl:"https://x/banner.webp",entireStartDate:"2026-11-27T03:34:00.000Z",entireEndDate:"2026-11-27T05:34:00.000Z",polls:$R[50]=[$R[51]={id:298,artist:"tripleS",pollIdOnChain:0,gravityId:257,type:"single-poll",indexInGravity:1,title:"Vancouver Encore",imageUrl:"https://x/p.webp",startDate:"2026-11-27T03:34:00.000Z",endDate:"2026-11-27T04:04:00.000Z",revealDate:"2026-11-27T05:34:00.000Z",finalized:!0,result:$R[52]={totalComoUsed:52184,voteResults:$R[53]=[$R[54]={rank:1,votedChoice:$R[55]={choiceName:"Midnight Flower",choiceImageUrl:"https://x/c1.webp",comoUsed:19695}}]}}]}
      </script>
      <script>
        $R[200]={id:298,artist:"tripleS",pollIdOnChain:0,gravityId:257,type:"single-poll",indexInGravity:1,title:"Vancouver Encore",imageUrl:"https://x/p.webp",startDate:"2026-11-27T03:34:00.000Z",endDate:"2026-11-27T04:04:00.000Z",revealDate:"2026-11-27T05:34:00.000Z",finalized:!0,choices:$R[243]=[$R[244]={id:"HeartRaider",title:"Heart Raider",description:"",txImageUrl:"https://x/c0.webp"},$R[245]={id:"MidnightFlower",title:"Midnight Flower",description:"",txImageUrl:"https://x/c1.webp"}]}
      </script>`;
    const detail = parseApolloGravityDetailHtml(html, 257);
    expect(detail).not.toBeNull();
    expect(detail!.chain).toBe("abstract");
    expect(detail!.polls).toHaveLength(1);
    expect(detail!.polls[0]!.officialTotalComo).toBe(52184);
    expect(detail!.polls[0]!.choices).toHaveLength(2);
    expect(detail!.polls[0]!.choices[1]).toMatchObject({
      candidateId: 1,
      title: "Midnight Flower",
    });
  });

  it("extracts multi-day loader polls and embedded leaderboard nicknames for legacy Grand Gravities", () => {
    const html = `
      <script>
        $R[40]={id:2,artist:"tripleS",title:"Our First Grand Gravity",description:"Assign units",type:"grand-gravity",pollType:"combination-poll",bannerImageUrl:"https://x/g2.png",entireStartDate:"2022-09-21T13:00:00.000Z",entireEndDate:"2022-09-24T22:00:00.000Z",polls:$R[70]=[$R[71]={id:1,artist:"tripleS",pollIdOnChain:0,gravityId:2,type:"combination-poll",indexInGravity:1,title:"Day 1",imageUrl:"https://x/d1.png",startDate:"2022-09-21T13:00:00.000Z",endDate:"2022-09-22T11:00:00.000Z",revealDate:"2022-09-22T12:00:00.000Z",finalized:!0}],leaderboard:$R[79]={userRanking:$R[80]=[$R[81]={rank:1,totalComoUsed:573,user:$R[82]={nickname:"ALUMINUM",address:"0xf2B7C0a767489575378f730d8A3d3b7CC2699Fa9",profileImageUrl:""}}]}},polls:$R[101]=[$R[102]={cosmoId:1,title:"Day 1",startDate:$R[103]=new Date("2022-09-21T13:00:00.000Z"),endDate:$R[104]=new Date("2022-09-22T11:00:00.000Z")},$R[105]={cosmoId:2,title:"Day 2",startDate:$R[106]=new Date("2022-09-22T01:00:00.000Z"),endDate:$R[107]=new Date("2022-09-22T23:00:00.000Z")},$R[108]={cosmoId:3,title:"Day 3",startDate:$R[109]=new Date("2022-09-23T01:00:00.000Z"),endDate:$R[110]=new Date("2022-09-23T23:00:00.000Z")}]
      </script>`;
    const detail = parseApolloGravityDetailHtml(html, 2);
    expect(detail).not.toBeNull();
    expect(detail!.chain).toBe("polygon");
    expect(detail!.polls.map((p) => p.cosmoPollId)).toEqual([1, 2, 3]);
    expect(detail!.nicknames).toEqual([
      {
        wallet: "0xf2b7c0a767489575378f730d8a3d3b7cc2699fa9",
        nickname: "ALUMINUM",
      },
    ]);
  });
});

describe("member matcher & whale analytics engine", () => {
  const members: GravityMemberRef[] = [
    { id: "triples-seoyeon", artistId: "triples", code: "S1", name: "Seoyeon", cosmoName: "SeoYeon" },
    { id: "triples-yooyeon", artistId: "triples", code: "S5", name: "Yooyeon", cosmoName: "YooYeon" },
    { id: "triples-nakyoung", artistId: "triples", code: "S7", name: "Nakyoung", cosmoName: "NaKyoung" },
    { id: "artms-heejin", artistId: "artms", code: "A1", name: "HeeJin", cosmoName: "HeeJin" },
  ];

  it("matches solo members and unit pairs without false-matching songs", () => {
    expect(matchCandidateMembers("S5 Yooyeon", "S5", "triples", members)).toEqual({
      primaryMemberId: "triples-yooyeon",
      memberIds: ["triples-yooyeon"],
    });
    expect(
      matchCandidateMembers("AAA:S7 KRE:S1", "S7+S1", "triples", members, ["nakyoung", "seoyeon"]),
    ).toEqual({
      primaryMemberId: null,
      memberIds: ["triples-nakyoung", "triples-seoyeon"],
    });
    expect(
      matchCandidateMembers("S7-EVOLution, S1-LOVElution", "S7+S1", "triples", members),
    ).toEqual({
      primaryMemberId: null,
      memberIds: ["triples-nakyoung", "triples-seoyeon"],
    });
    expect(matchCandidateMembers("Midnight Flower", "MidnightFlower", "triples", members)).toEqual({
      primaryMemberId: null,
      memberIds: [],
    });
  });

  it("detects whale flips (1-wallet-1-vote vs COMO), decisive whale count, Gini, and snipe share", () => {
    // 10 casual 1-COMO voters pick Candidate 0 (10 voters, 10 COMO)
    // 2 whales spend 500 COMO and 200 COMO on Candidate 1 (2 voters, 700 COMO) in the final hour!
    const votes: RawGravityVoteInput[] = [];
    for (let i = 0; i < 10; i++) {
      votes.push({
        txHash: `0x${String(i).padStart(64, "a")}`,
        logIndex: i,
        blockNumber: 1000 + i,
        votedAt: "2026-05-01T10:00:00.000Z",
        voter: `0x${String(i + 1).padStart(40, "1")}`,
        comoAmount: 1,
        candidateId: 0,
      });
    }
    votes.push(
      {
        txHash: "0x" + "f".repeat(64),
        logIndex: 100,
        blockNumber: 2000,
        votedAt: "2026-05-02T09:45:00.000Z",
        voter: "0x" + "9".repeat(40),
        comoAmount: 500,
        candidateId: 1,
      },
      {
        txHash: "0x" + "e".repeat(64),
        logIndex: 101,
        blockNumber: 2001,
        votedAt: "2026-05-02T09:50:00.000Z",
        voter: "0x" + "8".repeat(40),
        comoAmount: 200,
        candidateId: 1,
      },
    );

    const analytics = computePollAnalytics({
      votes,
      candidates: [
        { candidateId: 0, title: "Option A" },
        { candidateId: 1, title: "Option B" },
      ],
      startAt: "2026-05-01T10:00:00.000Z",
      endAt: "2026-05-02T10:00:00.000Z",
    });

    expect(analytics.totalComo).toBe(710);
    expect(analytics.uniqueVoters).toBe(12);
    expect(analytics.comoWinnerCandidateId).toBe(1);
    expect(analytics.voterWinnerCandidateId).toBe(0);
    expect(analytics.flippedByWhales).toBe(true);
    expect(analytics.winningMarginComo).toBe(690);
    // Removing whale #1 (500) leaves 200 > 10; removing whale #1 + #2 (700 > 690) flips it => decisiveTopVoters = 2
    expect(analytics.decisiveTopVoters).toBe(2);
    expect(analytics.lastHourComo).toBe(700);
    expect(analytics.lastHourComoPct).toBeCloseTo(98.59, 1);
    expect(analytics.oneComoVoterCount).toBe(10);
    expect(analytics.whaleWalletCount).toBe(2);
    expect(analytics.giniCoefficient).toBeGreaterThan(0.75);
    expect(computeGiniCoefficient([10, 10, 10, 10])).toBe(0);
  });

  it("computes Pearson and Spearman correlation for member Gravity vs Objekt indices", () => {
    const corr = computeMemberGravityCorrelation([
      { memberId: "m1", gravityIndex: 1.5, objektIndex: 1.4 },
      { memberId: "m2", gravityIndex: 1.1, objektIndex: 1.1 },
      { memberId: "m3", gravityIndex: 0.9, objektIndex: 0.85 },
      { memberId: "m4", gravityIndex: 0.5, objektIndex: 0.65 },
    ]);
    expect(corr.sampleSize).toBe(4);
    expect(corr.pearsonR).toBeGreaterThan(0.95);
    expect(corr.spearmanRho).toBe(1);
  });
});
