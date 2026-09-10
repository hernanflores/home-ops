import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { PET_POLICY_PATH, migrateListingV1ToV2, rollbackListingV2ToV1 } from "../scripts/lib/listing-migration.mjs";
import { normalizeListing } from "../scripts/lib/normalize.mjs";
import { runListingMigration } from "../scripts/migrate-listings.mjs";

const NOW = "2026-08-20T12:00:00.000Z";
const REGION = { id: "uy-montevideo", country_code: "UY", city: "Montevideo", currency: "USD" };

function versionOneListing() {
  const listing = normalizeListing({
    id: "migration", title: "Preserve me", price: 1200, currency: "USD",
    _home_ops_source: { provider: "test", retrieved_at: NOW }
  }, REGION, NOW);
  listing.history.push({ at: NOW, changes: { "property.pricing": { from: { price: 1300 }, to: { price: 1200 } } } });
  listing.original = { nested: { untouched: true } };
  return rollbackListingV2ToV1(listing);
}

test("listing migration is reversible, idempotent, and does not duplicate unknown fields", async () => {
  const directory = await mkdtemp(join(tmpdir(), "home-ops-migration-"));
  const inventory = join(directory, "listings.jsonl");
  const original = versionOneListing();
  original.unknown_fields.push(PET_POLICY_PATH);
  original.provenance[PET_POLICY_PATH] = "unknown";
  await writeFile(inventory, `${JSON.stringify(original)}\n`);

  await runListingMigration({ direction: "up", inventory });
  const migrated = JSON.parse((await readFile(inventory, "utf8")).trim());
  assert.equal(migrated.schema_version, 2);
  assert.equal(migrated.property.features.pet_policy, "unknown");
  assert.equal(migrated.provenance[PET_POLICY_PATH], "unknown");
  assert.equal(migrated.unknown_fields.filter((path) => path === PET_POLICY_PATH).length, 1);
  assert.deepEqual(migrated.id, original.id);
  assert.deepEqual(migrated.history, original.history);
  assert.deepEqual(migrated.original, original.original);

  const once = await readFile(inventory, "utf8");
  await runListingMigration({ direction: "up", inventory });
  assert.equal(await readFile(inventory, "utf8"), once);

  await runListingMigration({ direction: "down", inventory });
  const rolledBack = JSON.parse((await readFile(inventory, "utf8")).trim());
  const expected = structuredClone(original);
  delete expected.provenance[PET_POLICY_PATH];
  expected.unknown_fields = expected.unknown_fields.filter((path) => path !== PET_POLICY_PATH);
  assert.deepEqual(rolledBack, expected);
});

test("pure migration transformations preserve all unrelated parsed values", () => {
  const original = versionOneListing();
  const migrated = migrateListingV1ToV2(original);
  assert.deepEqual(rollbackListingV2ToV1(migrated), original);
  assert.deepEqual(migrateListingV1ToV2(migrated), migrated);
  assert.deepEqual(rollbackListingV2ToV1(original), original);
});

test("a failed atomic rename leaves the canonical inventory unchanged and cleans its temporary file", async () => {
  const directory = await mkdtemp(join(tmpdir(), "home-ops-migration-failure-"));
  const inventory = join(directory, "listings.jsonl");
  const content = `${JSON.stringify(versionOneListing())}\n`;
  await writeFile(inventory, content);

  await assert.rejects(runListingMigration({
    direction: "up",
    inventory,
    operations: { rename: async () => { throw new Error("simulated interruption"); } }
  }), /simulated interruption/);
  assert.equal(await readFile(inventory, "utf8"), content);
  assert.deepEqual(await readdir(directory), ["listings.jsonl"]);
});

test("migration rejects malformed source records without rewriting the inventory", async () => {
  const directory = await mkdtemp(join(tmpdir(), "home-ops-migration-invalid-"));
  const inventory = join(directory, "listings.jsonl");
  const malformed = versionOneListing();
  malformed.property.features.unexpected = true;
  const content = `${JSON.stringify(malformed)}\n`;
  await writeFile(inventory, content);
  await assert.rejects(runListingMigration({ direction: "up", inventory }), /Invalid canonical listing/);
  assert.equal(await readFile(inventory, "utf8"), content);
});
