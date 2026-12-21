import { fcoRoundLabel, seasonalFcoEdition } from "./fco.js";
import { heldReleaseKeys, reviewedDistributions } from "./release-holds.js";
import {
  applyApolloToRoundMeta,
  buildEnrichedRoundTitle,
  buildSoloRoundTitle,
  makeApolloDropKey,
  toApolloSlug,
  type ApolloDropProvenance,
} from "./apollo.js";

function slugifyCollection(input: string): string {
  return input
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^\w\s-]/g, "")
    .replace(/\s+/g, "-");
}

export function inferAutoRoundGroup(
  artistId: string,
  season: string,
  objektClass: string,
  collectionNo: string,
  onOffline: "online" | "offline",
): {
  slug: string;
  title: string;
  saleMechanic: string;
  includeInPopularity: boolean;
  unitPriceUsd: number | null;
} {
  const numMatch = /^(\d+)/.exec(collectionNo);
  const num = numMatch ? Number(numMatch[1]) : 0;
  const seasonLower = season.toLowerCase();

  if (objektClass === "Welcome" || collectionNo.toUpperCase() === "100Z") {
    return {
      slug: `${artistId}-${seasonLower}-welcome-100z`,
      title: `${season} Welcome Objekt (100Z)`,
      saleMechanic: "reward",
      includeInPopularity: false,
      unitPriceUsd: 0,
    };
  }

  if (objektClass === "Zero") {
    return {
      slug: `${artistId}-${seasonLower}-zero-${collectionNo.toLowerCase()}`,
      title: `${season} Zero Class (${collectionNo})`,
      saleMechanic: "reward",
      includeInPopularity: false,
      unitPriceUsd: null,
    };
  }

  if (objektClass === "Special" || (num >= 200 && num < 300)) {
    return {
      slug: `${artistId}-${seasonLower}-sco-${collectionNo.toLowerCase()}`,
      title: `${season} Special Class (${collectionNo})`,
      saleMechanic: "reward",
      includeInPopularity: false,
      unitPriceUsd: null,
    };
  }

  if (objektClass === "First" || (num >= 101 && num < 200)) {
    const { editionKey, editionLabel } = fcoRoundLabel({
      objektClass,
      collectionNo,
      onOffline,
    });
    return {
      slug: `${artistId}-${seasonLower}-${editionKey}`,
      title: `${season} ${editionLabel}`,
      saleMechanic: onOffline === "offline" ? "physical_scan" : "member_select",
      includeInPopularity: onOffline === "online",
      unitPriceUsd: onOffline === "online" ? 3.29 : null,
    };
  }

  if (objektClass === "Double" || (num >= 300 && num < 400)) {
    return {
      slug: `${artistId}-${seasonLower}-dco-${collectionNo.toLowerCase()}`,
      title: `${season} DCO ${collectionNo}`,
      saleMechanic: onOffline === "offline" ? "physical_scan" : "member_select",
      includeInPopularity: onOffline === "online",
      unitPriceUsd: onOffline === "online" ? 3.29 : null,
    };
  }

  if (objektClass === "Premier" || (num >= 400 && num < 500)) {
    const colUpper = collectionNo.toUpperCase();
    const isSeasonalPremierReward = colUpper === "401Z" || colUpper === "402Z";
    return {
      slug: `${artistId}-${seasonLower}-pco-${collectionNo.toLowerCase()}`,
      title: `${season} PCO ${collectionNo}`,
      saleMechanic:
        onOffline === "offline"
          ? "physical_scan"
          : isSeasonalPremierReward
            ? "reward"
            : "member_select",
      includeInPopularity: onOffline === "online" && !isSeasonalPremierReward,
      unitPriceUsd:
        onOffline === "online" ? (isSeasonalPremierReward ? 0 : 3.29) : null,
    };
  }

  if (objektClass === "Motion" || (num >= 500 && num < 600)) {
    return {
      slug: `${artistId}-${seasonLower}-mco-${collectionNo.toLowerCase()}`,
      title: `${season} MCO ${collectionNo}`,
      saleMechanic: onOffline === "offline" ? "physical_scan" : "member_select",
      includeInPopularity: onOffline === "online",
      unitPriceUsd: onOffline === "online" ? 3.29 : null,
    };
  }

  if (objektClass === "Unit" || num >= 600) {
    return {
      slug: `${artistId}-${seasonLower}-unit-${collectionNo.toLowerCase()}`,
      title: `${season} Unit Objekt ${collectionNo}`,
      saleMechanic: onOffline === "offline" ? "physical_scan" : "unit_select",
      includeInPopularity: false,
      unitPriceUsd: onOffline === "online" ? 3.29 : null,
    };
  }

  return {
    slug: `${artistId}-${seasonLower}-${objektClass.toLowerCase()}-${collectionNo.toLowerCase()}`,
    title: `${season} ${objektClass} ${collectionNo}`,
    saleMechanic: onOffline === "offline" ? "physical_scan" : "member_select",
    includeInPopularity: onOffline === "online",
    unitPriceUsd: onOffline === "online" ? 3.29 : null,
  };
}

export type ReleaseCard = {
  slug: string;
  artistId: string;
  season: string;
  collectionNo: string;
  objektClass: string;
  onOffline: string;
  memberId: string | null;
  rawMemberName: string;
  firstMintAt: string | null;
  lastMintAt: string | null;
  updatedAt: string;
  totalMints: number;
  uniqueMinters: number;
};

type Override = {
  slug: string;
  title: string;
  saleMechanic: string;
  notes?: string | null;
  unitPriceUsd?: number | null;
  includeInPopularity?: boolean;
};

export type ReleaseRule = Override & {
  season: string;
  objektClass: string;
  onOffline: string;
  startAt: string;
  endAt?: string;
  collectionMatchers: {
    seasons: string[];
    collectionNos: string[];
    memberIds?: string[];
  };
};

type Options = {
  memberNames: ReadonlyMap<string, string>;
  rules: ReadonlyMap<string, readonly ReleaseRule[]>;
  legacy?: ReadonlyMap<string, Override>;
  evidence?: ReadonlyMap<string, ApolloDropProvenance>;
};

function matchRule(card: ReleaseCard, auto: string, options: Options) {
  const rules = options.rules.get(card.artistId);
  // Old snapshots only have manual overrides on sale_rounds. Once seeded,
  // use the explicit rule set, including removals, never yesterday's output.
  if (!rules) return options.legacy?.get(auto);
  const issued = card.firstMintAt ? Date.parse(card.firstMintAt) : NaN;
  const matches = rules.filter((r) => {
    const m = r.collectionMatchers;
    return (
      r.onOffline === card.onOffline &&
      (r.objektClass === "Mixed" || r.objektClass === card.objektClass) &&
      m.seasons.includes(card.season) &&
      m.collectionNos.includes(card.collectionNo) &&
      (!m.memberIds ||
        (!!card.memberId && m.memberIds.includes(card.memberId))) &&
      issued >= Date.parse(r.startAt) &&
      (!r.endAt ||
        issued <=
          Date.parse(r.endAt) + (r.endAt.length === 10 ? 86_399_999 : 0))
    );
  });
  if (matches.length > 1)
    throw Error("Overlapping release rules for " + card.slug);
  return matches[0];
}

function classify(
  card: ReleaseCard,
  base: ReturnType<typeof inferAutoRoundGroup>,
  curated: Override | undefined,
  evidence: ApolloDropProvenance | null,
  solo: boolean,
) {
  const hold = {
    saleMechanic: "unverified",
    includeInPopularity: false,
    unitPriceUsd: null,
  };
  const reviewed = reviewedDistributions.get(base.slug);
  if (reviewed)
    return {
      ...hold,
      saleMechanic: reviewed,
      unitPriceUsd: reviewed === "reward" ? 0 : null,
    };
  if (heldReleaseKeys.has(base.slug)) return hold;
  if (curated) {
    const selectable = ["member_select", "unit_select"].includes(
      curated.saleMechanic,
    );
    return {
      saleMechanic: curated.saleMechanic,
      includeInPopularity: selectable && (curated.includeInPopularity ?? true),
      unitPriceUsd: [
        "unverified",
        "mixed",
        "subscription",
        "dual_distribution",
      ].includes(curated.saleMechanic)
        ? null
        : (curated.unitPriceUsd ?? null),
    };
  }
  if (
    seasonalFcoEdition(card) ||
    base.saleMechanic === "reward" ||
    card.onOffline === "offline"
  )
    return base;
  if (!evidence || evidence.provenanceClass === "unknown") return hold;
  if (evidence.provenanceClass === "pass_plus")
    return { ...hold, saleMechanic: "subscription" };
  if (evidence.provenanceClass === "dual_distribution")
    return { ...hold, saleMechanic: "dual_distribution" };
  if (evidence.provenanceClass === "free_reward" || evidence.isFreeDistribution)
    return { ...hold, saleMechanic: "reward", unitPriceUsd: 0 };
  if (evidence.provenanceClass !== "shop_paid") return hold;
  const result = applyApolloToRoundMeta({
    objektClass: card.objektClass,
    onOffline: "online",
    baseSaleMechanic: base.saleMechanic,
    baseIncludeInPopularity: base.includeInPopularity,
    baseUnitPriceUsd: base.unitPriceUsd,
    provenance: evidence,
  });
  if (result.saleMechanic === "dual_distribution")
    return { ...hold, saleMechanic: result.saleMechanic };
  if (!["member_select", "unit_select"].includes(result.saleMechanic))
    return result;
  if (!card.memberId || card.objektClass === "Unit") return hold;
  const label = slugifyCollection(card.rawMemberName).replaceAll("-", "");
  const event = slugifyCollection(evidence.eventSlug ?? "").replaceAll("-", "");
  const namedSolo = solo && label.length > 2 && event.includes(label);
  // A shop listing alone says nothing about which member a buyer can choose.
  const terms = [evidence.description, evidence.eventDescription].join(" ");
  if (
    (!namedSolo &&
      !/\b(?:member[- ](?:select(?:ion|able)?|choice)|(?:choose|select|pick) (?:a |the |your )?(?:preferred |favorite )?member)\b/i.test(
        terms,
      )) ||
    /\b(?:random(?:ly)? (?:assigned )?member|cannot|can't|not selectable|no member choice)\b/i.test(
      terms,
    )
  )
    return hold;
  return solo
    ? { ...result, saleMechanic: "solo_select", includeInPopularity: false }
    : result;
}

// Resolve a whole season together. Never use a sibling's drop sample for
// grouping or payment inference. Sorting makes metadata selection stable
// across different RPC arrival orders and database query plans.
export function resolveReleases<C extends ReleaseCard>(
  cards: readonly C[],
  options: Options,
) {
  const memberSets = new Map<string, Set<string>>();
  const eventSets = new Map<string, Set<string>>();
  function add(map: Map<string, Set<string>>, key: string, value: string) {
    if (!map.has(key)) map.set(key, new Set());
    map.get(key)!.add(value);
  }
  const prepared = cards
    .filter(
      (c) => c.totalMints > 0 && ["triples", "artms"].includes(c.artistId),
    )
    .sort((a, b) => a.slug.localeCompare(b.slug))
    .map((col) => {
      const channel =
        col.onOffline === "offline"
          ? ("offline" as const)
          : ("online" as const);
      const auto = inferAutoRoundGroup(
        col.artistId,
        col.season,
        col.objektClass,
        col.collectionNo,
        channel,
      );
      const curated = matchRule(col, auto.slug, options);
      const raw = options.evidence?.get(col.slug);
      const apolloProv =
        raw &&
        raw.dropKey ===
          makeApolloDropKey(col.artistId, col.season, col.collectionNo) &&
        raw.sampleApolloSlug ===
          toApolloSlug(col.season, col.rawMemberName, col.collectionNo)
          ? raw
          : null;
      const event = apolloProv?.eventSlug;
      const eventKey = [
        col.artistId,
        col.season,
        col.objektClass,
        channel,
        event,
      ].join("|");
      if (!curated && col.memberId) {
        add(memberSets, auto.slug, col.memberId);
        if (event) {
          add(eventSets, auto.slug, event);
          add(memberSets, eventKey, col.memberId);
        }
      }
      const reviewed = reviewedDistributions.get(auto.slug);
      const cutoffRule =
        reviewed && reviewed !== "random_pack"
          ? {
              ...auto,
              saleMechanic: reviewed,
              includeInPopularity: false,
              unitPriceUsd: null,
            }
          : curated;
      return { col, auto, curated, cutoffRule, apolloProv, eventKey, channel };
    });

  function resolve(item: (typeof prepared)[number]) {
    const { col, auto, curated, apolloProv: p, eventKey, channel } = item;
    const event = p?.eventSlug;
    const splittable =
      !curated &&
      !["First", "Welcome", "Special", "Zero", "Unit"].includes(
        col.objektClass,
      );
    const split = splittable && (eventSets.get(auto.slug)?.size ?? 0) > 1;
    const singleEvent = !!event && memberSets.get(eventKey)?.size === 1;
    const isSolo =
      !!col.memberId &&
      splittable &&
      (split ? singleEvent : memberSets.get(auto.slug)?.size === 1);
    const member = col.memberId
      ? (options.memberNames.get(col.memberId) ?? col.rawMemberName)
      : null;
    const decision = classify(col, auto, curated, p, isSolo);
    let slug = curated?.slug ?? auto.slug;
    if (!curated && !col.memberId && col.objektClass !== "Unit")
      slug += "-group";
    else if (isSolo && member) {
      const suffix = channel === "offline" ? "-physical" : "";
      const variant =
        col.objektClass === "Double" ? "" : "-" + col.objektClass.toLowerCase();
      const bonus =
        decision.saleMechanic === "reward" && p?.eventType === "shop"
          ? "-bonus"
          : "";
      const id =
        singleEvent && event
          ? slugifyCollection(event) + variant + suffix + bonus
          : slugifyCollection(member) +
            "-" +
            col.collectionNo.toLowerCase() +
            suffix;
      slug = col.artistId + "-" + col.season.toLowerCase() + "-solo-" + id;
    } else if (split)
      slug += "-" + (event ? slugifyCollection(event) : "pending");
    // A date- or member-limited rule can reserve the otherwise automatic
    // slug. Keep unmatched cards separate even if the curated side is empty.
    if (
      !curated &&
      options.rules.get(col.artistId)?.some((rule) => rule.slug === slug)
    )
      slug += "-unmatched";
    const title =
      curated?.title ??
      (p
        ? buildEnrichedRoundTitle({
            fallbackTitle: auto.title,
            season: col.season,
            objektClass: col.objektClass,
            collectionNo: col.collectionNo,
            apolloEventName: p.eventName,
            apolloDescription: p.description,
            provenanceClass: p.provenanceClass,
          })
        : auto.title);
    return {
      ...decision,
      slug,
      title,
      artistId: col.artistId,
      season: col.season,
      objektClass: col.objektClass,
      onOffline: channel,
      startAt: col.firstMintAt ?? col.updatedAt,
      endAt: col.lastMintAt ?? col.updatedAt,
      isAutoDetected: !curated,
      isSolo,
      soloMemberId: isSolo ? col.memberId : null,
      soloMemberName: isSolo ? member : null,
      notes: curated?.notes ?? p?.description ?? null,
      apolloEventSlug: event ?? null,
      apolloEventName: p?.eventName ?? null,
      apolloEventType: p?.eventType ?? null,
      apolloEraName: p?.eraName ?? null,
      apolloTwitterUrl: p?.twitterUrl ?? null,
      apolloDescription: p?.description ?? null,
      provenanceClass: p?.provenanceClass ?? "unknown",
      seasonalFco: !!seasonalFcoEdition(col) && !!col.memberId,
      collectionSlugs: [] as string[],
      componentAutoSlugs: new Set<string>(),
      collectionNos: new Set<string>(),
      memberMints: new Map<string, number>(),
      memberUniqueBuyers: new Map<string, number>(),
      totalMints: 0,
    };
  }
  const rounds = new Map<string, ReturnType<typeof resolve>>();
  for (const item of prepared) {
    const { col, auto } = item;
    const next = resolve(item);
    const r = rounds.get(next.slug) ?? next;
    if (
      r.artistId !== col.artistId ||
      r.season !== col.season ||
      r.isAutoDetected !== next.isAutoDetected ||
      r.onOffline !== next.onOffline ||
      r.soloMemberId !== next.soloMemberId ||
      r.seasonalFco !== next.seasonalFco
    )
      throw Error("Ambiguous release slug " + next.slug);
    if (
      r.saleMechanic !== next.saleMechanic ||
      r.unitPriceUsd !== next.unitPriceUsd
    ) {
      r.saleMechanic = "unverified";
      r.unitPriceUsd = null;
      r.includeInPopularity = false;
    }
    r.totalMints += col.totalMints;
    r.collectionSlugs.push(col.slug);
    r.collectionNos.add(col.collectionNo.toUpperCase());
    r.componentAutoSlugs.add(auto.slug);
    if (col.memberId) {
      r.memberMints.set(
        col.memberId,
        (r.memberMints.get(col.memberId) ?? 0) + col.totalMints,
      );
      r.memberUniqueBuyers.set(
        col.memberId,
        Math.max(
          r.memberUniqueBuyers.get(col.memberId) ?? 0,
          col.uniqueMinters,
        ),
      );
    }
    if (next.startAt < r.startAt) r.startAt = next.startAt;
    if (next.endAt > r.endAt) r.endAt = next.endAt;
    rounds.set(r.slug, r);
  }
  for (const r of rounds.values()) {
    if (!r.memberMints.size || (!r.seasonalFco && r.memberMints.size === 1))
      r.includeInPopularity = false;
    if (
      !r.memberMints.size &&
      r.isAutoDetected &&
      r.saleMechanic === "member_select"
    ) {
      r.saleMechanic = "unverified";
      r.unitPriceUsd = null;
    }
    if (r.isSolo && r.soloMemberName)
      r.title = buildSoloRoundTitle({
        memberName: r.soloMemberName,
        season: r.season,
        objektClass: r.objektClass,
        collectionNos: [...r.collectionNos].sort(),
        apolloEventName: r.apolloEventName,
        apolloDescription: r.apolloDescription,
        provenanceClass: r.provenanceClass,
      });
  }
  return { prepared, rounds };
}
