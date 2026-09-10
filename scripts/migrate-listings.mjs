#!/usr/bin/env node
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { migrateInventory } from "./lib/listing-migration.mjs";
import { createListingValidator } from "./lib/validate.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function parseArgs(argv) {
  const direction = argv[0];
  if (direction === "--help" || direction === "-h") return { help: true };
  if (!["up", "down"].includes(direction)) throw new Error("Specify migration direction: up or down");
  const options = { direction };
  for (let index = 1; index < argv.length; index += 1) {
    if (argv[index] !== "--inventory" || !argv[index + 1]) throw new Error(`Unknown or incomplete argument: ${argv[index]}`);
    options.inventory = argv[index + 1];
    index += 1;
  }
  return options;
}

function usage() {
  return `Usage: npm run migrate:listings -- <up|down> [--inventory <path>]\n`;
}

export async function runListingMigration(options) {
  const inventoryPath = isAbsolute(options.inventory ?? "")
    ? options.inventory
    : resolve(ROOT, options.inventory ?? "data/listings.jsonl");
  const validators = {
    v1: await createListingValidator(join(ROOT, "schemas/listing.v1.schema.json"), { acceptedVersion: 1 }),
    v2: await createListingValidator(join(ROOT, "schemas/listing.schema.json"), { acceptedVersion: 2 })
  };
  const listings = await migrateInventory(inventoryPath, options.direction, validators, options.operations);
  return { inventoryPath, count: listings.length, schemaVersion: options.direction === "up" ? 2 : 1 };
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) return process.stdout.write(usage());
  const result = await runListingMigration(options);
  process.stdout.write(`Migrated ${result.count} listing(s) in ${result.inventoryPath} to schema version ${result.schemaVersion}.\n`);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    process.stderr.write(`home-ops migrate listings: ${error.message}\n`);
    process.exitCode = 1;
  });
}
