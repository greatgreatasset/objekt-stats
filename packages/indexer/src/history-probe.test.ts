import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { it, expect } from "vitest";
import {
  createReview,
  openReview,
  ownerResult,
  probeOwners,
  probeMetadata,
} from "./history-probe.js";
import { openLedger } from "./history-ledger.js";
import { BASE_START_BLOCK } from "./constants.js";

const word = (id: number) => id.toString(16).padStart(64, "0");
const revert = (id: number) => "0x7e273289" + word(id);
it("records only exact nonexistent-token responses and distinguishes them from unavailable ownership", () => {
  expect(ownerResult({ revert: revert(42) }, 42)).toEqual({
    owner: null,
    revert: revert(42),
  });
  for (const bad of [
    null,
    "0x",
    "0x" + word(0),
    { revert: revert(7) },
    { revert: "0x" },
  ])
    expect(() => ownerResult(bad, 42)).toThrow(/ownerOf/);
});

it("keeps review inputs read-only, pins probes, rejects bad batches and retries unresolved metadata", async () => {
  const dir = mkdtempSync(join(tmpdir(), "review-"));
  const ledger = join(dir, "ledger.sqlite"),
    lineage = join(dir, "lineage.sqlite"),
    out = join(dir, "review.sqlite");
  try {
    const log = openLedger(ledger);
    log.exec(
      `INSERT INTO events VALUES('abstract',89684293,2,'mint','tx','zero','recipient',2)`,
    );
    log.close();
    const h = new DatabaseSync(lineage);
    h.exec(`CREATE TABLE base_lineage(token_id,artist_id,block_number,prior_chain,prior_block,evidence,minted_at);
      INSERT INTO base_lineage VALUES(1,'triples',70000000,'polygon',100,'matching_prior_card','2026'),
        (2,'artms',70000000,NULL,NULL,'no_observed_prior','2026');
      CREATE TABLE legacy_review(token_id,artist_id,collection_id,block_number,below_boundary,unresolved,minted_at);
      INSERT INTO legacy_review VALUES(3,NULL,NULL,1,0,1,'2025')`);
    h.close();
    const original = readFileSync(lineage);
    expect(() => openReview(lineage)).toThrow();
    expect(() => createReview(ledger, lineage, lineage)).toThrow(/EEXIST/);
    createReview(ledger, lineage, out);
    expect(readFileSync(lineage).equals(original)).toBe(true);
    const db = openReview(out);
    try {
      const block = {
        number: "0x" + (BASE_START_BLOCK - 1).toString(16),
        hash: "0x" + word(12),
        timestamp: "0x1000",
      };
      const owners: unknown[] = ["0x" + word(1), null];
      const rpc = async (calls: { method: string }[]) =>
        calls[0]?.method === "eth_chainId" ? ["0x2105", block, block] : owners;
      await expect(probeOwners(db, "base", rpc)).rejects.toThrow(/ownerOf/);
      expect(db.prepare("SELECT count(*) n FROM ownership").get()?.n).toBe(0);
      owners[1] = { revert: revert(2) };
      await probeOwners(db, "base", rpc);
      expect(await probeOwners(db, "base", rpc)).toEqual([
        { cohort: "late_abstract", n: 1, owners: 0, absent: 1 },
        { cohort: "prior", n: 1, owners: 1, absent: 0 },
      ]);
      block.hash = "0x" + word(13);
      await expect(probeOwners(db, "base", rpc)).rejects.toThrow(/checkpoint/);
      await probeMetadata(db, async () => null);
      expect(db.prepare("SELECT status FROM metadata").get()?.status).toBe(
        "pending",
      );
      db.exec("UPDATE metadata SET checked_at=0");
      await probeMetadata(db, async (tokenId) => ({
        tokenId,
        slug: "a",
        collectionId: "A",
        artistId: "triples",
        rawArtist: "tripleS",
        rawMember: "member",
        season: "season",
        objektClass: "First",
        collectionNo: "101Z",
        onOffline: "online",
        imageUrl: "",
        backgroundColor: "",
      }));
      expect(db.prepare("SELECT status,attempts FROM metadata").get()).toEqual({
        status: "resolved",
        attempts: 2,
      });
    } finally {
      db.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
