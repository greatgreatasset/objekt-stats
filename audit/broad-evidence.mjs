// Additional public collection slugs for the wider cutoff only. The frozen
// member review and the 36 handoff cards are separate evidence generations.
import { pathToFileURL } from "node:url";
import { toApolloSlug } from "../packages/stats/src/apollo.ts";
import { prepare } from "./member-evidence.mjs";
import { aggregate, aggregateHash } from "./site-facts.mjs";
import { digest } from "./custody.mjs";
import { frozenReview } from "./seasonal-evidence.mjs";

export function needsEvidence(c) {
  return (
    ["triples", "artms"].includes(c.artist_id) &&
    ((c.member_id &&
      ["random_pack", "unit_random", "unverified"].includes(c.basis)) ||
      (c.objekt_class === "Unit" && c.collection_no === "601Z"))
  );
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const file = process.argv[2];
  if (!file?.endsWith(".sqlite") || (await digest(aggregate)) !== aggregateHash)
    throw Error("Pass NEW.sqlite and check aggregation");
  const known = new Set(
    [...(await frozenReview()).values()].map((r) => r.slug),
  );
  console.log(
    await prepare(
      aggregate,
      file,
      (c) =>
        needsEvidence(c) &&
        !known.has(toApolloSlug(c.season, c.member, c.collection_no)),
    ),
  );
}
