// Run from the repository root with Node 24 and the installed workspace dependencies.
// This report-only probe uses an in-memory DB and intercepts all Worker fetches.
import { fixture, mint, spin, time, start, hex, topic, transfer } from "../apps/web/test/live-fixture.mjs"
import { detectLegacyPolygonAddress } from "../apps/web/src/lib/server/wallet-service.ts"
import { GRAVITY_TOPICS, classifyCollectionForEarnings } from "@objekt-stats/stats"


const originalFetch = globalThis.fetch
async function probe(label, fn) {
  const f = fixture()
  try { console.log(label, JSON.stringify(await fn(f))) }
  finally { f.db.close(); globalThis.fetch = originalFetch }
}

await probe("Control, two distinct wallets and a sequential retry", async ({ tick, totals, one }) => {
  const logs = [mint(1), mint(2, start, 2)]
  await tick(logs, start)
  await tick(logs)
  return { ...totals(), ...one("SELECT unique_buyers FROM sale_rounds") }
})
await probe("One wallet mints one copy per member, then repeats S1", async ({ tick, one }) => {
  await tick([mint(1), mint(2)])
  await tick([mint(3, start + 6)], start + 7)
  return one(`SELECT unique_buyers AS reportedRoundBuyers,
    (SELECT count(distinct wallet) FROM live_round_buyers) AS distinctWallets,
    (SELECT unique_buyers FROM sale_round_member_stats WHERE member_id='s1') AS reportedS1Buyers
    FROM sale_rounds`)
})
await probe("Two simultaneous runs see the same two mints", async ({ tick, totals }) => {
  await tick([mint(1), mint(2)], start + 5, true)
  return totals()
})
for (const [size, sql] of [[81, "INSERT INTO collections"], [2, "INSERT INTO sale_rounds"]]) {
  await probe("Retry after failure at " + sql, async ({ tick, options, totals }) => {
    const logs = Array.from({ length: size }, (_, i) => mint(i + 1))
    options.fail = sql
    try { await tick(logs); throw Error("did not reach failure") }
    catch (e) { if (e.message !== "injected failure") throw e }
    options.fail = ""
    await tick(logs)
    return totals()
  })
}
await probe("Two temporary metadata 404s, then successful metadata is available", async ({ tick, options, totals }) => {
  const logs = [mint(1), mint(2)]
  options.unavailable = true
  await tick(logs, start)
  options.unavailable = false
  await tick(logs)
  return totals()
})
await probe("41 uncached spins in one block, then another tick", async ({ tick, totals }) => {
  await tick([mint(1), mint(2)])
  const logs = Array.from({ length: 41 }, (_, i) => spin(i + 10, start + 6))
  await tick(logs, start + 7)
  await tick(logs, start + 8)
  return totals()
})
await probe("A paired FCO spin reward", async ({ tick, one }) => {
  await tick([mint(1), mint(2)])
  await tick([spin(11, start + 6), mint(3, start + 7)], start + 8)
  return one(`SELECT total_mints, sale_mechanic, include_in_popularity,
    (SELECT count(*) FROM processed_live_spins WHERE status='paired') AS paired,
    (SELECT sum(objekt_count) FROM seasonal_wallet_leaderboard) AS eligible
    FROM sale_rounds`)
})
await probe("Nine single-member DCO mints with no Apollo event", async ({ tick, totals, options }) => {
  Object.assign(options, { card: "321Z", cls: "Double" })
  await tick(Array.from({ length: 9 }, (_, i) => mint(i + 10)))
  return totals()
})

await probe("Unclassified online DCO for two members", async ({ tick, one, options }) => {
  Object.assign(options, { card: "321Z", cls: "Double" })
  await tick([mint(1), mint(2)])
  return one("SELECT sale_mechanic, unit_price_usd, include_in_popularity FROM sale_rounds")
})
await probe("One reciprocal 13-for-13 exchange, two sync attempts", async ({ tick, one }) => {
  const a = topic(123456), b = topic(654321)
  const logs = Array.from({ length: 26 }, (_, i) => ({
    ...mint(i + 10), blockTimestamp: hex(time - 2100),
    topics: [transfer, i < 13 ? a : b, i < 13 ? b : a, topic(i + 10)],
  }))
  await tick(logs)
  await tick(logs, start + 6)
  return one("SELECT COUNT(*) AS stillOpen FROM pending_p2p_transfers WHERE status='open'")
})
await probe("A delayed event with no timestamp", async ({ tick, one }) => {
  const log = mint(1)
  delete log.blockTimestamp
  await tick([log])
  return one("SELECT abs(unixepoch('now') - unixepoch(first_mint_at)) AS secondsFromProcessing FROM collections")
})
await probe("16 Gravity reveals with unavailable transaction bodies", async ({ tick, one, options }) => {
  const logs = Array.from({ length: 16 }, (_, i) => ({
    ...mint(i + 1), topics: [GRAVITY_TOPICS.ABSTRACT_REVEALED, topic(1), topic(42)],
  }))
  await tick(logs)
  await tick(logs, start + 6)
  return { lookups: options.revealReads, eventBlock: start,
    ...one("SELECT count(*) AS pending FROM gravity_reveals WHERE resolved=0"),
    ...one("SELECT last_indexed_block AS captured FROM sync_state WHERE chain='base_gravity_capture'") }
})
await probe("Conflicting Polygon owners for three migration samples", async () => {
  let calls = 0
  globalThis.fetch = async () => Response.json({ result: topic(++calls) })
  const address = await detectLegacyPolygonAddress([1, 2, 3], "https://mock.invalid")
  return { linkedDespiteDisagreement: !!address }
})
console.log("Mixed gift and shop DCO earnings bucket", classifyCollectionForEarnings({
  objektClass: "Double", onOffline: "online", collectionNo: "341Z",
  apolloProvenanceClass: "dual_distribution", roundSaleMechanic: "dual_distribution",
}))
