// Synthetic feed, empty chain and disposable D1. Force one interrupted
// schedule publish and verify the active snapshot across a Worker restart.
import assert from "node:assert/strict";
import { sandbox, migrate, unavailable } from "./worker-local.mjs";
import { hex, seed, start, topic } from "../apps/web/test/live-fixture.mjs";
const now = Date.now();
const active = {
  artist: "tripleS",
  slug: "studio",
  name: "Studio session",
  eventType: "shop",
  startDate: new Date(now - 60_000).toISOString(),
  endDate: new Date(now + 3_600_000).toISOString(),
};
const alternate = { ...active, slug: "after-hours", name: "After hours" };
let response = [active];
let requests = 0;
async function outbound(req) {
  const url = new URL(req.url);
  if (
    url.hostname === "apollo.cafe" &&
    url.pathname === "/events" &&
    url.searchParams.get("artist") === "triples"
  ) {
    requests++;
    return response ? Response.json({ events: response }) : unavailable();
  }
  if (url.hostname !== "base.invalid") return unavailable();
  const { method, params } = await req.json();
  if (method === "eth_blockNumber")
    return Response.json({ result: hex(start) });
  if (method === "eth_getBlockByNumber")
    return Response.json({
      result: {
        number: params[0],
        timestamp: hex(Math.floor(now / 1000)),
        hash: topic(start),
      },
    });
  if (method === "eth_getLogs") return Response.json({ result: [] });
  return unavailable();
}
async function due(db) {
  await db
    .prepare("UPDATE schedule_checks SET attempted_at='2020-01-01T00:00:00Z'")
    .run();
}
function snapshot(db) {
  return db
    .prepare(
      "SELECT slug,name,source,fetched_at FROM drop_schedule ORDER BY slug",
    )
    .raw();
}
async function advance(ctx) {
  assert.equal((await ctx.tick()).outcome, "ok");
}
await sandbox(async ({ run }) => {
  const saved = await run(
    null,
    outbound,
    async (ctx) => {
      const { db } = ctx;
      await migrate(db);
      await db.batch(
        seed
          .split(";")
          .filter((s) => s.trim())
          .map((s) => db.prepare(s)),
      );
      await advance(ctx);
      const initial = await snapshot(db);
      assert.equal(initial.length, 1);
      assert.equal(initial[0][1], active.name);
      await advance(ctx);
      assert.equal(requests, 1);
      await due(db);
      response = null;
      await advance(ctx);
      assert.deepEqual(await snapshot(db), initial);
      assert.equal(
        await db
          .prepare("SELECT failure FROM schedule_checks")
          .first("failure"),
        "unavailable",
      );
      const page = await ctx.fetch("/");
      assert.equal(page.status, 200);
      assert.match(await page.text(), /Schedule check failed/);
      assert.equal(requests, 2, "a page read cannot refresh the feed");
      await due(db);
      response = [alternate];
      await db
        .prepare(
          `CREATE TRIGGER stop_schedule BEFORE INSERT ON drop_schedule
      WHEN NEW.slug='after-hours' BEGIN SELECT RAISE(ABORT,'drill_schedule_stop'); END`,
        )
        .run();
      await advance(ctx);
      assert.equal(requests, 3);
      assert.deepEqual(
        await snapshot(db),
        initial,
        "removal and replacement must roll back together",
      );
      assert.equal(
        await db
          .prepare("SELECT failure FROM schedule_checks")
          .first("failure"),
        "unavailable",
      );
      await db.prepare("DROP TRIGGER stop_schedule").run();
      return initial;
    },
    "interrupted",
  );
  await run("interrupted", outbound, async (ctx) => {
    const { db } = ctx;
    await advance(ctx);
    assert.deepEqual(
      (await snapshot(db)).map(([id, , source]) => [id, source]),
      [
        ["after-hours", "apollo"],
        ["studio", "apollo_unlisted"],
      ],
    );
    assert.equal(
      await db.prepare("SELECT failure FROM schedule_checks").first("failure"),
      null,
    );
    await due(db);
    response = [active, { ...alternate, cancelled: true }];
    await advance(ctx);
    assert.deepEqual(
      (await snapshot(db)).map(([id, , source]) => [id, source]),
      [
        ["after-hours", "apollo_cancelled"],
        ["studio", "apollo"],
      ],
    );
  });
  await run("interrupted", unavailable, async ({ db }) =>
    assert.deepEqual(await snapshot(db), saved),
  );
  console.log(
    "Schedule failure, atomic recovery, cancellation and restore matched.",
  );
});
