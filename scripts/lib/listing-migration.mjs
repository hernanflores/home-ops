import { randomUUID } from "node:crypto";
import { mkdir, rename, unlink, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { readInventory } from "./inventory.mjs";

export const PET_POLICY_PATH = "property.features.pet_policy";

export function migrateListingV1ToV2(listing) {
  if (listing.schema_version === 2) return structuredClone(listing);
  if (listing.schema_version !== 1) throw new Error(`Unsupported listing schema version: ${listing.schema_version ?? "missing"}`);
  return {
    ...structuredClone(listing),
    schema_version: 2,
    property: {
      ...structuredClone(listing.property),
      features: { ...structuredClone(listing.property.features), pet_policy: "unknown" }
    },
    provenance: { ...structuredClone(listing.provenance), [PET_POLICY_PATH]: "unknown" },
    unknown_fields: [...new Set([...listing.unknown_fields, PET_POLICY_PATH])]
  };
}

export function rollbackListingV2ToV1(listing) {
  if (listing.schema_version === 1) return structuredClone(listing);
  if (listing.schema_version !== 2) throw new Error(`Unsupported listing schema version: ${listing.schema_version ?? "missing"}`);
  const result = structuredClone(listing);
  result.schema_version = 1;
  delete result.property.features.pet_policy;
  delete result.provenance[PET_POLICY_PATH];
  result.unknown_fields = result.unknown_fields.filter((path) => path !== PET_POLICY_PATH);
  return result;
}

export async function replaceInventoryAtomically(path, listings, operations = {}) {
  const write = operations.writeFile ?? writeFile;
  const move = operations.rename ?? rename;
  const remove = operations.unlink ?? unlink;
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.tmp-${process.pid}-${randomUUID()}`;
  const content = listings.map((listing) => JSON.stringify(listing)).join("\n") + (listings.length ? "\n" : "");
  try {
    await write(temporary, content, { encoding: "utf8", flag: "wx" });
    await move(temporary, path);
  } catch (error) {
    await remove(temporary).catch(() => {});
    throw error;
  }
}

export async function migrateInventory(path, direction, validators, operations) {
  if (!["up", "down"].includes(direction)) throw new Error("Migration direction must be up or down");
  const listings = await readInventory(path);
  const sourceValidate = direction === "up" ? validators.v1 : validators.v2;
  const targetValidate = direction === "up" ? validators.v2 : validators.v1;
  const transform = direction === "up" ? migrateListingV1ToV2 : rollbackListingV2ToV1;
  const expectedVersion = direction === "up" ? 1 : 2;
  const targetVersion = direction === "up" ? 2 : 1;

  for (const listing of listings) {
    if (listing.schema_version !== expectedVersion && listing.schema_version !== targetVersion) {
      throw new Error(`Unsupported listing schema version: ${listing.schema_version ?? "missing"}`);
    }
    (listing.schema_version === expectedVersion ? sourceValidate : targetValidate)(listing);
  }
  const migrated = listings.map(transform);
  migrated.forEach(targetValidate);
  await replaceInventoryAtomically(path, migrated, operations);
  return migrated;
}
