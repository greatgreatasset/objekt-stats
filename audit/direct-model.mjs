// One missing metadata mapping omits every transfer of that token. Work on
// whole tokens and only use the card margins to fit the historical scenario.
export function groupTokens(rows) {
  const byId = new Map();
  for (const l of rows) {
    let t = byId.get(l.tokenId);
    if (!t) {
      t = { id: l.tokenId, slug: l.slug, rows: [] };
      byId.set(t.id, t);
    }
    if (l.slug !== t.slug) throw Error("Conflicting token mapping");
    t.rows.push(l);
  }
  return [...byId.values()].sort((a, b) => a.id - b.id);
}
export function count(rows, key) {
  const totals = new Map();
  for (const l of rows) {
    const k = key(l);
    if (k != null) totals.set(k, (totals.get(k) ?? 0) + 1);
  }
  return totals;
}
export function difference(actual, expected) {
  const out = new Map();
  for (const k of new Set([...actual.keys(), ...expected.keys()])) {
    const d = (actual.get(k) ?? 0) - (expected.get(k) ?? 0);
    if (d) out.set(k, d);
  }
  return out;
}
export function closestPrefix(tokens, deficits) {
  const needs = new Map(deficits);
  let err = [...needs.values()].reduce((a, b) => a + Math.abs(b), 0);
  let best = { total: 0, err, through: null },
    total = 0;
  for (const t of tokens) {
    const left = needs.get(t.slug) ?? 0;
    total += t.rows.length;
    err += Math.abs(left - t.rows.length) - Math.abs(left);
    needs.set(t.slug, left - t.rows.length);
    if (err < best.err) best = { total, err, through: t.id };
  }
  return best;
}
export function fit(tokens, deficits) {
  const best = closestPrefix(tokens, deficits);
  const prefix = tokens.filter((t) => t.id <= best.through);
  const rest = difference(
    count(
      prefix.flatMap((t) => t.rows),
      (l) => l.slug,
    ),
    deficits,
  );
  const exceptions = [];
  for (const [slug, excess] of rest) {
    if (excess !== 1) throw Error("No unique single-transfer correction");
    const choices = prefix.filter(
      (t) => t.slug === slug && t.rows.length === 1,
    );
    if (choices.length !== 1) throw Error("Indistinguishable prior mappings");
    exceptions.push(choices[0]);
  }
  const omitted = prefix.filter((t) => !exceptions.includes(t));
  return { best, omitted, exceptions, next: tokens[prefix.length]?.id };
}
// Treat a token as either mapped for all its legs or absent for all.
// A constraint gives its remaining missing amount and total capacity. If
// removing this token would leave too little capacity it must be absent.
// If it alone would exceed the remaining gap it must have been mapped.
export function forceMappings(tokens, deficits, dates) {
  const limits = new Map(),
    byToken = new Map(),
    fixed = new Map();
  function add(bucket, id, n, need) {
    if (!limits.has(bucket))
      limits.set(bucket, { need, capacity: 0, entries: new Map() });
    const limit = limits.get(bucket);
    limit.entries.set(id, n);
    limit.capacity += n;
    byToken.get(id).push([bucket, n]);
  }
  for (const t of tokens) {
    byToken.set(t.id, []);
    add("card|" + t.slug, t.id, t.rows.length, deficits.get(t.slug) ?? 0);
    if (dates)
      for (const [day, n] of count(
        t.rows,
        (l) => l.artist + "|" + l.transferredAt.slice(0, 10),
      ))
        add("day|" + day, t.id, n, dates.get(day) ?? 0);
  }
  for (const [key, n] of deficits)
    if (n && !limits.has("card|" + key)) throw Error("Missing card candidates");
  if (dates)
    for (const [key, n] of dates)
      if (n && !limits.has("day|" + key)) throw Error("Missing day candidates");
  const queue = new Set(limits.keys());
  for (const k of queue) {
    queue.delete(k);
    const limit = limits.get(k);
    for (const [id, n] of limit.entries) {
      if (n <= limit.need && n <= limit.capacity - limit.need) continue;
      const absent = n > limit.capacity - limit.need;
      fixed.set(id, absent);
      for (const [key, weight] of byToken.get(id)) {
        const group = limits.get(key);
        group.capacity -= weight;
        if (absent) group.need -= weight;
        if (group.need < 0 || group.need > group.capacity)
          throw Error("Inconsistent direct margins");
        group.entries.delete(id);
        if (key !== k) queue.add(key);
      }
    }
  }
  return fixed;
}

// Test whether a different set can match every observed aggregate. Test for alternatives
// by comparing day profiles within the same card, without exposing addresses.
// A balanced exchange replaces two masked singleton tokens with two
// unmasked singletons on the opposite days, preserving card and date margins.
export function exchange(tokens, omitted) {
  const groups = new Map(),
    opposites = new Map();
  for (const t of tokens) {
    if (t.rows.length !== 1) continue;
    if (!groups.has(t.slug)) groups.set(t.slug, [[], []]);
    groups.get(t.slug)[omitted.has(t.id) ? 0 : 1].push(t);
  }
  const pairs = [],
    used = new Set();
  const day = (t) =>
    t.rows[0].artist + "|" + t.rows[0].transferredAt.slice(0, 10);
  for (const [masked, available] of groups.values()) {
    for (const a of masked)
      for (const b of available) {
        if (used.has(a.id) || used.has(b.id)) continue;
        if (day(a) === day(b)) {
          pairs.push({ remove: [a.id], add: [b.id] });
          used.add(a.id);
          used.add(b.id);
          continue;
        }
        const ab = day(a) + ">" + day(b),
          ba = day(b) + ">" + day(a);
        const other = opposites.get(ba);
        if (other && other.every((t) => !used.has(t.id))) {
          const [c, d] = other;
          pairs.push({ remove: [a.id, c.id], add: [b.id, d.id] });
          for (const t of [a, b, c, d]) used.add(t.id);
        } else opposites.set(ab, [a, b]);
      }
  }
  return pairs;
}
export function alternatives(tokens, omitted) {
  const masked = new Set(omitted);
  const profiles = new Map();
  for (const t of tokens) {
    const k = [
      t.slug,
      ...t.rows.map((l) => l.transferredAt.slice(0, 10)).sort(),
    ].join("|");
    if (!profiles.has(k)) profiles.set(k, [0, 0]);
    profiles.get(k)[masked.has(t.id) ? 0 : 1]++;
  }
  let exchanges = 0;
  for (const [n, m] of profiles.values()) exchanges += Math.min(n, m);
  return exchanges;
}
