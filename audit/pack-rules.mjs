// Reviewed exceptions for the frozen December 18 evidence only. A rule
// applies to the listed numbers within the exact event, never its siblings.
// The associated release post and catalog are linked separately in the report.
const wiki = "https://www.namu.moe/w/tripleS/Objekt";
const reference = (id) =>
  "https://www.reddit.com/r/triples/comments/" + id + "/";
const image = (id) => "https://pbs.twimg.com/media/" + id + ".jpg?name=orig";

export const rules = [
  [
    "artms-april-fools-2025",
    "354Z",
    "holder_bonus",
    "Same member as 355Z at Apr 3 17:00 KST.",
    "https://www.reddit.com/r/LOONA/comments/1jor8gk/",
  ],
  [
    "artms-april-fools-day-2026",
    "331Z",
    "holder_bonus",
    "Corresponding 330Z holder. The five-member purchase rule concerns the prerequisite.",
    "https://dark.namu.moe/w/ARTMS/Objekt",
  ],
  [
    "triples-april-fools-2025",
    "356Z",
    "holder_bonus",
    "Later holder notice identifies 357Z as prerequisite despite the earlier 356Z purchase wording.",
    reference("1joksp2"),
  ],
  [
    "triples-qatar-world-cup-2022",
    "317Z 318Z 319Z",
    "match_bonus",
    "One DCO per two FCOs on match days. Japan had only S9. Korea had S1–8 with random allocation and a set provision.",
    image("FiKIj6eUoAAL5Zn"),
  ],
  [
    "triples-qatar-world-cup-2022",
    "329Z",
    "knockout_bonus",
    "Later round-of-16 gift. The first flyer does not cover this number.",
    reference("zd4ph2"),
  ],
  [
    "triples-christmas-2022",
    "331Z 332Z 333Z",
    "mixed_unknown",
    "Purchase and participation reported. The Dec 24 combined release does not explain the earlier mints.",
    wiki,
  ],
  [
    "triples-badge-war",
    "315Z",
    "mixed_team",
    "Two random team packs plus separate winner distributions. Do not price all copies.",
    reference("18rz5yd"),
  ],
  [
    "triples-daily-fashion",
    "325Z",
    "member_window_hold",
    "Four individual starts. Offline Gravity connection confirmed. Separate gift claim remains unresolved.",
    image("HL8VaFbbQAAf59i"),
  ],
  [
    "triples-cherry-blossom-2024",
    "326Z 327Z",
    "partial_pool",
    "Random in two ten-member pools. This post does not cover S21–24.",
    reference("1bnw7nv"),
  ],
  [
    "triples-valentines-day-2024",
    "322Z 323Z",
    "random_haus",
    "Three HAUS-specific random packs of 7, 7 and 6.",
    image("GGLzb5RbkAAO4mP"),
  ],
  [
    "badge-war-2-girls-never-die",
    "314Z",
    "team_set",
    "Six four-member packs. Three bought yielded four cards. Six and eleven had set rules.",
    image("GOVeT9lbUAAW8YZ"),
  ],
  [
    "badge-war-2-girls-never-die",
    "315Z",
    "team_report",
    "Team sale reported separately. Do not transfer the 314Z quantity rule.",
    wiki,
  ],
  [
    "triples-badge-war-3",
    "316Z",
    "mixed_unresolved",
    "EP2 reward on the shop number. The launch post specifies 315Z only.",
    reference("1l7388l"),
  ],
  [
    "badge-war-4-trust-no-one",
    "346Z",
    "mixed_unresolved",
    "EP4 reward on the shop number. The launch post specifies 344Z only.",
    reference("1wdh1wu"),
  ],
  [
    "triples-summer-edition-2026",
    "330Z",
    "member_compensation",
    "Individual openings plus reported Talk compensation. 333Z is a separate set benefit.",
    "https://www.sina.cn/news/detail/5326810583929703.html",
  ],
  [
    "triples-assemble24-2nd-anniversary",
    "363Z",
    "version_cap",
    "Three versions of eight. Duplicate protection through eight in a purchase.",
    image("HHrXmmMa8AA1Rqd"),
  ],
  [
    "artms-water-festival-2025",
    "318Z",
    "duplicate_cap",
    "No repeated members up to five. Single-card choice unspecified.",
  ],
  [
    "artms-april-fools-day-2026",
    "330Z",
    "duplicate_cap",
    "Five-member limit. Flyer resolves conflicting end year in caption.",
    image("HEqI4Z6a4AAP9jE"),
  ],
  [
    "triples-ballad-dimension-2-snippet",
    "342Z",
    "duplicate_cap",
    "Four-member limit. The promised later portrait is separate.",
    image("HQ5AAzraQAAB4pk"),
  ],
  [
    "artms-abstract",
    "347Z",
    "badge_offer",
    "Minting earned a portal badge. No card giveaway or individual choice stated.",
    image("G6CH-qVbMAEcKr2"),
  ],
];

const context = {
  "artms-asian-games-2023":
    "Separate days by number followed by a combined opening.",
  "artms-valentines-2024":
    "Korean caption and schedule agree. English flyer footer uses tripleS numbers.",
  "artms-childrens-day-2024": "349Z purchase qualified for a same-member 350Z.",
  "artms-lunar-new-year-2025": "326–328Z are set inputs. 329Z is the gift.",
  "artms-green-haus": "The draw is for an event invitation.",
  "triples-nxt-glow-spring-break": "The draw is for screening invitations.",
  "triples-hatchi-summer-vacation": "The draw is for screening invitations.",
  "five-sisters-pajama-party": "The draw is for event invitations.",
  "triples-awards-2025-winner": "601Z is a separate unit offer.",
  "triples-hatchi-2nd-anniversary":
    "The additional 377Z listing is outside 353Z.",
  "artms-hyper-ego-aura-ver":
    "307Z is digital. A later physical issue was announced.",
  "triples-krystal-eyes-2nd-anniversary": "The flyer has conflicting years.",
};
export function decision(slug, number, scope) {
  const hits = rules.filter(
    ([s, n]) => s === slug && n.split(" ").includes(number),
  );
  if (hits.length > 1 || (!hits.length && scope !== "flagged"))
    throw Error("Unreviewed exception " + slug + " " + number);
  const [, , basis, note, link] = hits[0] ?? [
    null,
    null,
    "unresolved",
    context[slug] ??
      (slug.startsWith("artms-moonshot-")
        ? "Two numbers marketed together. Check cross-number batches."
        : "Release confirmed. Individual selection and draw rules unstated."),
  ];
  return { basis, note, link: link ?? null };
}

// Indexes are tripleS S-numbers from the pinned roster. Pool boundaries
// are transcribed from the releases before testing observed co-occurrence.
export const pools = {
  mixed_team: [
    [3, 4, 5, 6, 11, 12, 14, 16],
    [1, 2, 7, 8, 9, 10, 13, 15],
  ],
  random_haus: [
    [5, 9, 12, 13, 14, 16, 17],
    [1, 3, 6, 10, 15, 18, 20],
    [2, 4, 7, 8, 11, 19],
  ],
  partial_pool: [
    [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
    [11, 12, 13, 14, 15, 16, 17, 18, 19, 20],
  ],
  team_set: [
    [5, 6, 11, 12],
    [3, 4, 18, 24],
    [1, 2, 7, 8],
    [9, 10, 20, 21],
    [13, 14, 15, 16],
    [17, 19, 22, 23],
  ],
  version_cap: [
    [4, 8, 12, 16, 18, 19, 21, 24],
    [1, 3, 6, 7, 9, 15, 17, 23],
    [2, 5, 10, 11, 13, 14, 20, 22],
  ],
};

export function schedule(slug, member) {
  const summer = slug === "triples-summer-edition-2026";
  const slots = summer
    ? [
        1, 14, 18, 16, 11, 15, 23, 8, 24, 3, 6, 7, 13, 22, 2, 4, 9, 10, 12, 19,
        5, 17, 20, 21,
      ]
    : slug === "triples-daily-fashion"
      ? [1, 5, 14, 19]
      : [];
  const i = slots.indexOf(member);
  if (i < 0) return null;
  const start =
    Date.parse(
      summer ? "2026-08-04T10:00:00+09:00" : "2026-07-01T10:00:00+09:00",
    ) / 1000;
  return start + Math.floor(i / 4) * 86400 + (i % 4) * (summer ? 1800 : 900);
}
