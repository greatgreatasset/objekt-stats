// Matched against the 112-release audit register in audit/POPULARITY.md.
// Exact reviewed terms, member rosters and numbers only. Changes require review.
export type ReviewedCampaign = {
  artist: "artms" | "triples";
  season: string;
  event: string;
  numbers: string[];
  confidence: "confirmed" | "probable";
  cards: { members: string; description: string; detail: string }[];
};
const artms = "choerry haseul heejin jinsoul kimlip";
const triples24 =
  "chaewon chaeyeon dahyun hayeon hyerin jiwoo jiyeon joobin kaede kotone lynn mayu nakyoung nien seoah seoyeon shion sohyun soomin sullin xinyu yeonji yooyeon yubin";

export const reviewedCampaigns: ReviewedCampaign[] = [
  {
    event: "artms-christmas-2023",
    artist: "artms",
    season: "atom01",
    numbers: ["334Z", "335Z", "336Z"],
    confidence: "confirmed",
    cards: [
      {
        members: artms,
        description:
          "Sold member by member on the COSMO shop app from December 20th to December 25th, 2023, for Christmas.",
        detail: "Shop event objekts sold member by member for Christmas.",
      },
    ],
  },
  {
    event: "artms-birth",
    artist: "artms",
    season: "atom01",
    numbers: ["342Z", "343Z"],
    confidence: "confirmed",
    cards: [
      {
        members: artms,
        description:
          "Sold member by member from March 16th to March 20th, 2024, to celebrate the release of ‘Birth'.",
        detail:
          "Shop event objekts celebrating the release of Birth pre-release single.",
      },
    ],
  },
  {
    event: "pixel-memory-special-video-hanbok-version",
    artist: "artms",
    season: "atom02",
    numbers: ["343Z", "344Z", "345Z"],
    confidence: "probable",
    cards: [
      {
        members: "choerry heejin jinsoul kimlip",
        description:
          "Pixel Memory Special Video Hanbok Version, sold on the COSMO app shop.",
        detail: "Hanbok themed shop event objekts with set completion bonus.",
      },
    ],
  },
  {
    event: "metallic-ego",
    artist: "artms",
    season: "atom02",
    numbers: ["353Z", "354Z", "355Z"],
    confidence: "probable",
    cards: [
      {
        members: artms,
        description: "Metallic-Ego Event, sold on the COSMO app shop.",
        detail:
          "Metallic-Ego themed shop event objekts with set completion bonus.",
      },
    ],
  },
  {
    event: "artms-garage",
    artist: "artms",
    season: "atom02",
    numbers: ["357Z", "358Z", "359Z"],
    confidence: "probable",
    cards: [
      {
        members: artms,
        description: "Garage Event, sold on the COSMO app shop.",
        detail: "Garage themed shop event objekts with set completion bonus.",
      },
    ],
  },
  {
    event: "artms-autumn-breeze",
    artist: "artms",
    season: "atom02",
    numbers: ["368Z", "369Z", "370Z"],
    confidence: "probable",
    cards: [
      {
        members: "haseul kimlip",
        description: "Autumn Breeze Event, sold on the COSMO app shop.",
        detail:
          "Autumn themed shop event objekts featuring HaSeul and Kim Lip with set completion bonus.",
      },
    ],
  },
  {
    event: "artms-summer-2024",
    artist: "artms",
    season: "binary01",
    numbers: ["314Z", "315Z", "316Z"],
    confidence: "probable",
    cards: [
      {
        members: artms,
        description: "2024 ARTMS Summer Edition, sold on the COSMO app shop.",
        detail: "Shop event objekts for summer.",
      },
    ],
  },
  {
    event: "artms-christmas-2024",
    artist: "artms",
    season: "cream01",
    numbers: ["305Z", "306Z", "307Z"],
    confidence: "probable",
    cards: [
      {
        members: artms,
        description:
          "Sold on the COSMO app shop from December 20th to December 25th, 2024 for Christmas.",
        detail: "Shop event objekts for Christmas.",
      },
    ],
  },
  {
    event: "artms-cherry-blossom-2025",
    artist: "artms",
    season: "cream01",
    numbers: ["356Z", "357Z", "358Z"],
    confidence: "probable",
    cards: [
      {
        members: artms,
        description: "2025 Cherry Blossom Event, sold on the COSMO app shop.",
        detail: "Shop event objekts for cherry blossom season.",
      },
    ],
  },
  {
    event: "artms-summer-2025",
    artist: "artms",
    season: "divine01",
    numbers: ["314Z", "315Z", "316Z"],
    confidence: "probable",
    cards: [
      {
        members: artms,
        description: "2025 ARTMS Summer Edition, sold on the COSMO app shop.",
        detail: "Shop event objekts for summer.",
      },
    ],
  },
  {
    event: "artms-summer-2025-night",
    artist: "artms",
    season: "divine01",
    numbers: ["322Z", "323Z", "324Z"],
    confidence: "probable",
    cards: [
      {
        members: artms,
        description:
          "2025 ARTMS Summer Edition Night Version, sold on the COSMO app shop.",
        detail: "Shop event objekts for summer (night version).",
      },
    ],
  },
  {
    event: "artms-vintage-autumn-2025",
    artist: "artms",
    season: "divine01",
    numbers: ["327Z", "328Z", "329Z"],
    confidence: "probable",
    cards: [
      {
        members: artms,
        description: "2025 Vintage Autumn Edition, sold on the COSMO app shop.",
        detail:
          "Vintage autumn themed shop event objekts with set completion bonus.",
      },
    ],
  },
  {
    event: "artms-christmas-2025",
    artist: "artms",
    season: "ever01",
    numbers: ["307Z", "308Z", "309Z"],
    confidence: "probable",
    cards: [
      {
        members: artms,
        description: "2025 Christmas Event, sold on the COSMO app shop.",
        detail:
          "Christmas themed shop event objekts with set completion bonus.",
      },
    ],
  },
  {
    event: "grand-club-icarus-europe-digital",
    artist: "artms",
    season: "ever01",
    numbers: ["311Z", "312Z", "313Z", "314Z"],
    confidence: "probable",
    cards: [
      {
        members: artms,
        description:
          "Grand Club Icarus Europe Event, sold on the COSMO app shop.",
        detail:
          "Shop event celebrating the Europe leg of the 2025-2026 ARTMS Grand Club Icarus World Tour.",
      },
    ],
  },
  {
    event: "artms-bunny",
    artist: "artms",
    season: "ever01",
    numbers: ["316Z", "317Z", "318Z"],
    confidence: "probable",
    cards: [
      {
        members: artms,
        description: "Bunny Event, sold on the COSMO app shop.",
        detail: "Bunny themed shop event objekts with set completion bonus.",
      },
    ],
  },
  {
    event: "artms-valentines-day-2026",
    artist: "artms",
    season: "ever01",
    numbers: ["323Z", "324Z", "325Z"],
    confidence: "probable",
    cards: [
      {
        members: artms,
        description: "2026 Valentine's Day Event, sold on the COSMO app shop.",
        detail:
          "Shop event objekts for Valentine's Day with set completion bonus.",
      },
    ],
  },
  {
    event: "artms-blooming-flower-2026",
    artist: "artms",
    season: "ever01",
    numbers: ["327Z", "328Z", "329Z"],
    confidence: "probable",
    cards: [
      {
        members: artms,
        description:
          "2026 ARTMS Blooming Flower Event, sold on the COSMO app shop.",
        detail: "Shop event objekts for spring.",
      },
    ],
  },
  {
    event: "artms-blue-blood-dco",
    artist: "artms",
    season: "ever01",
    numbers: ["334Z", "335Z", "336Z"],
    confidence: "probable",
    cards: [
      {
        members: artms,
        description:
          "Blue Blood Event, sold on the COSMO app shop. Contains Blue Blood snippet.",
        detail:
          "Shop event objekts featuring snippets of the concept track Blue Blood.",
      },
    ],
  },
  {
    event: "triples-summer-edition-2025",
    artist: "triples",
    season: "atom02",
    numbers: ["331Z", "332Z", "333Z"],
    confidence: "probable",
    cards: [
      {
        members: triples24,
        description: "2025 tripleS Summer Edition, sold on the COSMO app shop.",
        detail:
          "Sold on the COSMO app shop. Set owners received a bonus objekt.",
      },
    ],
  },
  {
    event: "triples-summer-edition-2025-night",
    artist: "triples",
    season: "atom02",
    numbers: ["345Z", "346Z", "347Z"],
    confidence: "probable",
    cards: [
      {
        members:
          "chaewon chaeyeon dahyun hayeon jiwoo jiyeon joobin kaede kotone lynn mayu nakyoung nien seoah seoyeon shion sohyun soomin sullin xinyu yeonji yooyeon yubin",
        description:
          "2025 tripleS Summer Edition Night Version, sold on the COSMO app shop.",
        detail: "Night version sold on the COSMO app shop.",
      },
      {
        members: "hyerin",
        description:
          "2025 tripleS Summer Edition Night Version, sold on the COSMO app shop. HyeRin's Objekts used a temporary image that was updated later because she was on vacation.",
        detail: "Night version sold on the COSMO app shop.",
      },
    ],
  },
  {
    event: "triples-christmas-2025",
    artist: "triples",
    season: "binary02",
    numbers: ["317Z", "318Z", "319Z"],
    confidence: "probable",
    cards: [
      {
        members:
          "chaewon chaeyeon dahyun hayeon hyerin jiwoo jiyeon joobin kaede lynn mayu nakyoung nien seoah seoyeon shion sohyun soomin sullin xinyu yeonji yooyeon yubin",
        description: "2025 Christmas Event, sold on the COSMO app shop.",
        detail:
          "Christmas themed shop event objekts with set completion bonus.",
      },
      {
        members: "kotone",
        description:
          "2025 Christmas Event, sold on the COSMO app shop. Kotone's Objekts used a temporary image that was updated later because she was on rest.",
        detail:
          "Christmas themed shop event objekts with set completion bonus.",
      },
    ],
  },
  {
    event: "triples-valentines-day-2026",
    artist: "triples",
    season: "binary02",
    numbers: ["326Z", "327Z", "328Z"],
    confidence: "probable",
    cards: [
      {
        members: triples24,
        description: "2026 Valentine's Day Event, sold on the COSMO app shop.",
        detail:
          "Shop event objekts for Valentine's Day with set completion bonus.",
      },
    ],
  },
  {
    event: "triples-first-love",
    artist: "triples",
    season: "binary02",
    numbers: ["349Z", "350Z", "351Z"],
    confidence: "probable",
    cards: [
      {
        members: triples24,
        description: "First Love Event, sold on the COSMO app shop.",
        detail:
          "First Love themed shop event objekts with set completion bonus.",
      },
    ],
  },
  {
    event: "triples-christmas-2023",
    artist: "triples",
    season: "cream01",
    numbers: ["311Z", "312Z", "313Z"],
    confidence: "probable",
    cards: [
      {
        members:
          "chaeyeon dahyun hayeon hyerin jiwoo joobin kaede kotone lynn mayu nakyoung nien seoyeon shion sohyun soomin xinyu yeonji yooyeon yubin",
        description: "2023 Christmas Event, sold on the COSMO app shop.",
        detail:
          "Christmas event objekts sold on the COSMO app shop, and featuring the first NXT objekts.",
      },
    ],
  },
  {
    event: "triples-suit-up",
    artist: "triples",
    season: "cream02",
    numbers: ["316Z", "317Z", "318Z"],
    confidence: "probable",
    cards: [
      {
        members: triples24,
        description: "Suit Up Event, sold on the COSMO app shop.",
        detail: "Suit Up shop event objekts with set completion bonus.",
      },
    ],
  },
  {
    event: "triples-summer-edition-2026",
    artist: "triples",
    season: "cream02",
    numbers: ["331Z", "332Z"],
    confidence: "probable",
    cards: [
      {
        members: triples24,
        description: "2026 tripleS Summer Edition, sold on the COSMO app shop.",
        detail:
          "Sold on the COSMO app shop. Set owners received a bonus objekt.",
      },
    ],
  },
  {
    event: "badge-war-4-spin-off-whos-mvp",
    artist: "triples",
    season: "cream02",
    numbers: ["359Z", "360Z", "361Z"],
    confidence: "probable",
    cards: [
      {
        members: "chaewon hyerin seoyeon xinyu",
        description:
          "Badge War 4 Spin-off: Who's MVP Event, sold on the COSMO app shop.",
        detail:
          "Sold on the COSMO app shop to celebrate the MVP spin-off of season 4 of Badge War.",
      },
    ],
  },
  {
    event: "random-date-ep2-escape-room",
    artist: "triples",
    season: "cream02",
    numbers: ["367Z", "368Z"],
    confidence: "probable",
    cards: [
      {
        members: "chaeyeon hayeon",
        description:
          "Random Date ep.2 Escape Room Event, sold on the COSMO app shop.",
        detail: "Shop event commemorating the Random Date series on YouTube.",
      },
    ],
  },
  {
    event: "kakomalynn-cover-song-torisetsu",
    artist: "triples",
    season: "cream02",
    numbers: ["369Z", "370Z"],
    confidence: "probable",
    cards: [
      {
        members: "kaede kotone lynn mayu",
        description:
          "KaKoMaLynn Cover Song Torisetsu Event, sold on the COSMO app shop.",
        detail:
          "Shop event objekts to celebrate the release of the KaKoMaLynn 'Torisetsu' cover.",
      },
    ],
  },
  {
    event: "triples-autumn-breeze",
    artist: "triples",
    season: "cream02",
    numbers: ["372Z", "373Z", "374Z"],
    confidence: "probable",
    cards: [
      {
        members:
          "dahyun hyerin jiwoo nien seoah shion sohyun soomin sullin yubin",
        description: "Autumn Breeze Event, sold on the COSMO app shop.",
        detail:
          "Autumn themed shop event objekts featuring ten members with set completion bonus.",
      },
    ],
  },
  {
    event: "triples-summer-edition-2024",
    artist: "triples",
    season: "divine01",
    numbers: ["324Z", "325Z", "326Z"],
    confidence: "probable",
    cards: [
      {
        members: triples24,
        description: "2024 tripleS Summer Edition, sold on the COSMO app shop.",
        detail:
          "2024 tripleS Summer Edition objekts sold on the COSMO app shop.",
      },
    ],
  },
  {
    event: "triples-christmas-2024",
    artist: "triples",
    season: "ever01",
    numbers: ["317Z", "318Z", "319Z"],
    confidence: "probable",
    cards: [
      {
        members: triples24,
        description: "2024 Christmas Event, sold on the COSMO app shop.",
        detail:
          "2024 Christmas Event objekts sold on the COSMO app shop. Collecting the full 317-319Z set awarded a bonus 320Z objekt.",
      },
    ],
  },
  {
    event: "triples-cherry-blossom-2025",
    artist: "triples",
    season: "ever01",
    numbers: ["347Z", "348Z", "349Z"],
    confidence: "probable",
    cards: [
      {
        members: triples24,
        description: "2025 Cherry Blossom Event, sold on the COSMO app shop.",
        detail: "2025 Cherry Blossom Event objekts sold on the COSMO app shop.",
      },
    ],
  },
];
