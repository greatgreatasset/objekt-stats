// Deliver the exact 36 reviewed cards after all 8,630 transfers have
// settled. The only clock adjustment is to make their retry deadlines due.
import assert from "node:assert/strict";
import { sandbox, unavailable } from "./worker-local.mjs";
import {
  seed,
  upgrade,
  drain,
  rpc,
  verify,
  checkpoint,
  state,
} from "./worker-handoff.mjs";
import { frozenReview, prime } from "./seasonal-evidence.mjs";
import { fingerprint } from "./site-template.mjs";

const cards = await frozenReview();
const bySlug = new Map(
  [...cards.values()].map((row) => [row.slug, row.payload]),
);
const seen = new Set();
let calls = 0;
async function late(req) {
  const url = new URL(req.url);
  if (
    url.hostname !== "apollo.cafe" ||
    !url.pathname.startsWith("/api/objekts/metadata/")
  )
    return rpc(req);
  calls++;
  const slug = url.pathname.split("/").at(-1);
  const payload = bySlug.get(slug);
  if (!payload) return unavailable();
  assert(!seen.has(slug));
  seen.add(slug);
  const { collectionId, description, event } = payload.data;
  // Same scope as prime(), excluding optional marketing and price fields.
  return Response.json({
    data: {
      collectionId,
      description,
      event: {
        slug: event.slug,
        name: event.name,
        eventType: event.eventType,
        description: event.description,
      },
    },
  });
}

await sandbox(async ({ run }) => {
  await run(
    null,
    unavailable,
    async (ctx) => {
      await seed(ctx);
      await upgrade(ctx);
    },
    "ready",
  );
  const original = await run(
    "ready",
    rpc,
    async (ctx) => {
      await drain(ctx);
      return verify(ctx.db);
    },
    "unreviewed",
  );
  const revised = await run(
    "unreviewed",
    late,
    async ({ db, tick }) => {
      assert.deepEqual(await checkpoint(db), original);
      const before = await state(db);
      await db
        .prepare(
          `UPDATE release_reviews SET retry_at=CASE
      WHEN collection_slug IN (SELECT value FROM json_each(?)) THEN 0 ELSE unixepoch()+86400 END`,
        )
        .bind(JSON.stringify([...cards.keys()]))
        .run();
      for (let n = 1; n <= 24; n++) {
        calls = 0;
        assert.equal((await tick()).outcome, "ok");
        assert(calls <= 5);
        const pending = await db
          .prepare(
            `SELECT count(*) n FROM release_reviews WHERE
        dirty OR credit_pending OR retry_at<=unixepoch()`,
          )
          .first("n");
        if (!pending) {
          console.log("Late review calls", n);
          break;
        }
        if (n === 24) assert.fail("Release replay failed to drain");
      }
      assert.deepEqual(seen, new Set(bySlug.keys()));
      assert.deepEqual(await state(db), before);
      const result = await verify(db, cards);
      for (const table of [
        "collections",
        "collection_daily_mints",
        "live_round_buyers",
        "processed_live_spins",
        "processed_live_mints",
        "spin_outcome_stats",
        "spin_member_outcome_stats",
      ])
        assert.equal(result[table], original[table], table);
      return result;
    },
    "reviewed",
  );
  await run("ready", rpc, async (ctx) => {
    await prime(ctx.db, cards);
    await drain(ctx);
    assert.deepEqual(await verify(ctx.db, cards), revised);
  });
  for (const [copy, expected] of [
    ["reviewed", revised],
    ["unreviewed", original],
  ])
    await run(copy, unavailable, async ({ db }) =>
      assert.deepEqual(await checkpoint(db), expected),
    );
  assert.equal(
    fingerprint(original),
    "efb1828f4b727dcac649d892c564113a4ed092281cf3dc598d94bc8c0a7513bd",
  );
  assert.equal(
    fingerprint(revised),
    "7edacb8a787abadc1928771a579d4f4860c94719a01343ada368cd1161eba760",
  );
  console.log(
    "Recorded release replay and rollback matched",
    fingerprint(original),
    fingerprint(revised),
  );
});
