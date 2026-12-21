// Exercise actual local selections, including an interrupted change and a
// prior reader spanning the switch. Never write to a selected database.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { active, bundle, command, head, select } from "./site-selector.mjs";
import { aggregate, aggregateHash, attach, scenarios } from "./site-facts.mjs";
import { verifySession } from "./site-verify.mjs";
import { digest } from "./custody.mjs";

export async function drill(dir) {
  const data = bundle(dir);
  const { results } = JSON.parse(
    readFileSync(join(dir, "checks.json"), "utf8"),
  );
  const ref = new DatabaseSync(":memory:");
  const log = [];
  const verify = async (name) => {
    const h = await active(dir);
    try {
      assert.equal(h.manifest.scenario, name);
      const state = await verifySession(h, ref);
      assert.deepEqual(
        { ...state, hash: data.builds[name].hash },
        results[name],
      );
      const seq = head(dir, data).seq;
      log.push({
        seq,
        name,
        eligible: state.eligible,
        queryDigest: state.queryDigest,
      });
      console.log(seq, name, state.eligible, state.queryDigest);
    } finally {
      h.close();
    }
  };
  try {
    await attach(ref, "a", aggregate, aggregateHash);
    ref.exec("PRAGMA query_only=ON");
    const start = await select(dir, "baseline");
    await verify("baseline");
    await assert.rejects(
      select(dir, "exclude65", {
        beforeLink: () => {
          throw Error("Injected interruption");
        },
      }),
      /Injected interruption/,
    );
    assert.deepEqual(head(dir, data), start);
    const previous = await active(dir);
    try {
      const next = await select(dir, "exclude65", { expected: start.seq });
      assert.deepEqual(await select(dir, "exclude65"), next);
      await assert.rejects(
        select(dir, "joint", { expected: start.seq }),
        /Stale selection/,
      );
      const old = await previous.queries.getRoundDetail(
        "artms-binary01-dco-321z",
      );
      assert.equal(old.eligibleMints, 3198);
      await verify("exclude65");
    } finally {
      previous.close();
    }
    await command(["rollback", dir]);
    await verify("baseline");
    await select(dir, "exclude65");
    await select(dir, "joint");
    await verify("joint");
    await command(["rollback", dir]);
    await verify("exclude65");
    for (const name of scenarios)
      assert.equal(
        await digest(join(dir, name + ".sqlite")),
        data.builds[name].hash,
      );
    return log;
  } finally {
    ref.close();
  }
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  if (process.argv.length !== 3) throw Error("Pass a checked site directory");
  const dir = process.argv[2],
    log = await drill(dir);
  writeFileSync(
    join(dir, "rollback-" + log.at(-1).seq + ".json"),
    JSON.stringify(log, null, 2) + "\n",
    { flag: "wx", mode: 0o600 },
  );
}
