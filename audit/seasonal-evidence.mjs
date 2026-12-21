// Public per-card metadata supplement. Token IDs and wallets stay local.
import { writeFileSync, readFileSync, existsSync } from "node:fs";
import { pathToFileURL } from "node:url";
import assert from "node:assert/strict";
import { identify, request } from "./member-evidence.mjs";
import { digest } from "./custody.mjs";
import {
  toApolloSlug,
  classifyApolloProvenance,
  makeApolloDropKey,
} from "../packages/stats/src/apollo.ts";

// Load the private replay only for an actual review. Public policy tests
// and seed verification must not need the wallet fixture or built Worker.
async function targets() {
  const { events, meta, expected } = await import("./worker-handoff.mjs");
  const groups = new Map();
  for (const e of events) {
    if (e.kind !== "mint" || expected.get(e.token_id).input) continue;
    const m = meta.get(e.token_id);
    if (
      m.held ||
      !(
        m.basis === "unverified" ||
        (m.basis === "physical_scan" && m.objektClass === "Double")
      )
    )
      continue;
    const slug = toApolloSlug(m.season, m.rawMember, m.collectionNo);
    assert(/^[a-z0-9]+-[a-z0-9]+-[a-z0-9]+$/.test(slug));
    const group = groups.get(slug) ?? { m, n: 0 };
    assert.equal(m.slug, group.m.slug);
    group.n++;
    groups.set(slug, group);
  }
  assert.equal(groups.size, 36);
  assert.equal(
    [...groups.values()].reduce((n, r) => n + r.n, 0),
    397,
  );
  return groups;
}
async function collect(out) {
  const { file } = await import("./worker-handoff.mjs");
  if (!out?.endsWith(".json") || existsSync(out))
    throw Error("Choose a new private JSON file");
  const rows = [];
  for (const slug of [...(await targets()).keys()].sort()) {
    const [status, http, payload] = await request(slug, fetch);
    if (status === "retry") throw Error("Stop on unavailable Apollo: " + http);
    rows.push({
      slug,
      status,
      http,
      at: new Date().toISOString(),
      payload: JSON.parse(payload),
    });
  }
  writeFileSync(out, JSON.stringify({ fixture: await digest(file), rows }), {
    flag: "wx",
    mode: 0o600,
  });
  console.log(await digest(out));
}
export async function review(path) {
  const { file } = await import("./worker-handoff.mjs");
  const result = JSON.parse(readFileSync(path, "utf8"));
  assert.equal(result.fixture, await digest(file));
  const groups = await targets(),
    cards = new Map(),
    ids = new Set();
  for (const row of result.rows) {
    const { slug, payload, status, http } = row;
    assert(groups.has(slug));
    assert.equal(http, 200);
    assert.equal(status, "matched");
    assert.equal(identify(slug, payload), "matched");
    const { m, n } = groups.get(slug),
      d = payload.data,
      ev = d.event;
    assert(!ids.has(d.id));
    ids.add(d.id);
    const p = classifyApolloProvenance({
      ...m,
      description: d.description,
      eventSlug: ev?.slug,
      eventName: ev?.name,
      eventType: ev?.eventType,
      eventDescription: ev?.description,
    });
    cards.set(m.slug, {
      slug,
      n,
      basis: m.basis,
      event: ev?.slug,
      provenance: p.provenanceClass,
      payload,
    });
    groups.delete(slug);
  }
  assert.equal(groups.size, 0);
  return cards;
}
export async function frozenReview() {
  const path = "data/raw/shadow-seasonal-evidence-2026-12-18-v1.json";
  assert.equal(
    await digest(path),
    "a38dfb9f1c1b75895cf289beae498cb81d849705ca2461e4d3e762e742372b43",
  );
  return review(path);
}

// Seed only a newly migrated disposable fixture. No shared drop-level
// provenance or member-choice overrides are introduced by this comparison.
export async function prime(db, cards) {
  const add =
    db.prepare(`INSERT INTO apollo_collection_cache(apollo_slug,drop_key,description,event_slug,event_name,
    event_description,event_type,fetched_at) VALUES(?,?,?,?,?,?,?,?)`);
  const groups = await targets();
  await db.batch(
    [...cards.values()].map(({ payload, slug }) => {
      const { m } = groups.get(slug);
      const { description, event } = payload.data;
      return add.bind(
        slug,
        makeApolloDropKey(m.artistId, m.season, m.collectionNo),
        description,
        event.slug,
        event.name,
        event.description,
        event.eventType,
        new Date().toISOString(),
      );
    }),
  );
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const [mode, path] = process.argv.slice(2);
  if (mode === "collect") await collect(path);
  else if (mode !== "check") throw Error("Pass collect NEW or check FILE");
  console.table(
    [...(await review(path)).values()].map(({ payload, ...row }) => row),
  );
}
