import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { isEligibleP2PTransfer, makeWalletPairKey } from "@objekt-stats/stats";
import { fields, pendingAndHeld } from "./trade-boundary.mjs";
import { slugifyCollection } from "../packages/indexer/src/constants.ts";
import { start, end } from "./worker-evidence.mjs";

export const iso = (t) => new Date(t * 1000).toISOString();
export const key = (l) => l.tx + ":" + l.idx;
export function extension(db, fixturePath) {
  const { headers, events, metadata } = JSON.parse(readFileSync(fixturePath));
  const first = headers[0],
    last = headers.at(-1);
  assert.equal(first.height, start);
  assert.equal(last.height, end);
  const stamp = db
    .prepare("SELECT cutoff FROM src.streams WHERE source='base'")
    .get().cutoff;
  assert.equal(first.time, stamp);
  const previous = db
    .prepare(
      `SELECT ${fields} FROM src.legs JOIN stage.deferred USING(chain,block,idx)
 WHERE chain='base' AND reason='open' ORDER BY block,idx`,
    )
    .all();
  assert.equal(previous.length, 798);
  const additions = events
    .filter(
      (e) => e.kind === "other" && isEligibleP2PTransfer(e.sender, e.recipient),
    )
    .map((l) => ({
      block: l.block_number,
      idx: l.log_index,
      tx: l.tx_hash,
      sender: l.sender,
      recipient: l.recipient,
      token: l.token_id,
      ts: l.block_time,
      ambiguous: 0,
      source: "base",
    }));
  assert.equal(additions.length, 1279);
  const lookup = db.prepare(
    `SELECT c.* FROM projection.token_cards k JOIN projection.cards c USING(card_id) WHERE token_id=?`,
  );
  const meta = new Map(metadata);
  const cards = new Map(
    db
      .prepare("SELECT * FROM stage.collection_catalog")
      .all()
      .map((c) => [c.col_id, c]),
  );
  let next = Math.max(...cards.keys()) + 1;
  const code = new Map([...cards].map(([id, c]) => [c.slug, id]));
  const appended = [];
  for (const l of [...previous, ...additions]) {
    assert(l.ts <= last.time && l.block <= start === l.ts <= first.time);
    const x = lookup.get(l.token);
    const m = meta.get(l.token);
    if (x && m)
      assert.deepEqual(
        [x.artist_id, x.member, x.season, x.objekt_class, x.collection_no],
        [m.artistId, m.rawMember, m.season, m.objektClass, m.collectionNo],
      );
    assert(x || m);
    if (x) {
      if (l.card) assert.equal(x.card_id, l.card);
      l.card = x.card_id;
    } else {
      const name = m.season + " " + m.rawMember + " " + m.collectionNo;
      const slug = slugifyCollection(m.artistId + "-" + name);
      if (!code.has(slug)) {
        const id = next++;
        const card = {
          col_id: id,
          slug,
          collection_id: name,
          artist_id: m.artistId,
          raw_member: m.rawMember,
          season: m.season,
          objekt_class: m.objektClass,
          collection_no: m.collectionNo,
          on_offline: m.onOffline,
          image_url: "",
          background_color: "",
        };
        cards.set(id, card);
        code.set(slug, id);
        appended.push(card);
      }
      l.card = code.get(slug);
    }
    const c = cards.get(l.card);
    assert(c);
    if (!meta.has(l.token))
      meta.set(l.token, {
        artistId: c.artist_id,
        rawMember: c.raw_member,
        season: c.season,
        objektClass: c.objekt_class,
        collectionNo: c.collection_no,
        onOffline: c.on_offline,
      });
  }
  const all = [...previous, ...additions];
  assert.equal(new Set(all.map(key)).size, all.length);
  const { pending, held } = pendingAndHeld(all, last.time);
  assert.equal(held.length, 0);
  const open = new Set(pending.map(key));
  const settled = all.filter((l) => !open.has(key(l)));
  const pair = (l) => makeWalletPairKey("base", l.sender, l.recipient).pairKey;
  const earlier = new Set(previous.map(pair)),
    active = new Set(pending.map(pair));
  const crossings = additions.filter((l) => earlier.has(pair(l)));
  console.log({
    carried: previous.length,
    additional: additions.length,
    renewed: crossings.length,
    settled: settled.length,
    open: pending.length,
    closedOnOpenPair: settled.filter((l) => active.has(pair(l))).length,
  });
  return {
    previous,
    additions,
    all,
    first,
    last,
    pending,
    settled,
    meta,
    cards,
    appended,
  };
}
