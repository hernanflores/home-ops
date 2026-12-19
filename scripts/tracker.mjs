#!/usr/bin/env node
import { readFile } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parse as parseYaml } from "yaml";
import {
  evaluateListings, evaluationReportLinks, loadEvaluationProfile, syncTrackerEvaluations,
  writeEvaluationSet, writeTrackerArtifacts
} from "./lib/evaluation-workflow.mjs";
import { readInventory } from "./lib/inventory.mjs";
import {
  applyTrackerAction, assertTrackerIntegrity, discardTrackedListing,
  TrackerConflictError, TrackerNotFoundError
} from "./lib/tracker.mjs";
import { buildTrackerView } from "./lib/tracker-view.mjs";
import { parseMaxAgeDays, recordsWithinAge } from "./lib/report-age.mjs";
import { readTracker, trackerStoragePath, withTrackerLock, writeTracker } from "./lib/tracker-store.mjs";
import { createListingValidator, createSchemaValidator } from "./lib/validate.mjs";
import { assertOutputsNotNestedUnderInputs, assertSafeOutputPaths } from "./lib/path-safety.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const projectPath = (path) => isAbsolute(path) ? path : resolve(ROOT, path);

function iso(value, label) {
  if (typeof value === "string" && !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(value)) {
    throw new Error(`${label} must be an RFC 3339 datetime`);
  }
  const date = new Date(value);
  if (Number.isNaN(date.valueOf())) throw new Error(`${label} must be an RFC 3339 datetime`);
  return date.toISOString();
}

function nonBlank(value, label) {
  if (typeof value !== "string" || value.trim() === "") throw new Error(`${label} must contain non-whitespace text`);
  return value;
}

async function context(options) {
  const trackerPath = projectPath(options.tracker ?? "data/tracker.jsonl");
  const inventoryPath = projectPath(options.inventory ?? "data/listings.jsonl");
  const validateTracker = await createSchemaValidator(join(ROOT, "schemas/tracker.schema.json"), "tracker record");
  const validateListing = await createListingValidator(join(ROOT, "schemas/listing.schema.json"));
  const listings = await readInventory(inventoryPath);
  listings.forEach(validateListing);
  const tracker = await readTracker(trackerPath, validateTracker);
  assertTrackerIntegrity(tracker.records, listings);
  return { trackerPath, inventoryPath, validateTracker, listings, ...tracker };
}

async function evaluationContext(options) {
  const profilePath = projectPath(options.profile ?? "config/profile.yml");
  return loadEvaluationProfile(profilePath);
}

function action(options, now) {
  if (options.command === "start") return { type: "start" };
  if (options.command === "transition") return { type: "transition", to: options.to };
  if (options.command === "availability") return { type: "availability", to: options.to };
  if (options.command === "note") return { type: "note", text: nonBlank(options.text, "--text") };
  if (options.command === "question") return { type: "question", text: nonBlank(options.text, "--text") };
  if (options.command === "answer") return { type: "answer", questionId: options.question, text: nonBlank(options.text, "--text") };
  if (options.command === "visit") {
    const visitedAt = iso(options.visitedAt, "--visited-at");
    if (visitedAt > now) throw new Error("--visited-at cannot be after the event recording time");
    if (options.notes !== undefined) nonBlank(options.notes, "--notes");
    return { type: "visit", visitedAt, notes: options.notes };
  }
  if (options.command === "decision") {
    nonBlank(options.decision, "--decision");
    if (options.reason !== undefined) nonBlank(options.reason, "--reason");
    return { type: "decision", decision: options.decision, reason: options.reason };
  }
  throw new Error(`Unknown tracker command: ${options.command}`);
}

function requireActionInput(options) {
  if (["start", "transition", "availability", "note", "question", "answer", "visit", "decision"].includes(options.command) && !options.listing) {
    throw new Error(`${options.command} requires a canonical listing ID`);
  }
  const required = {
    transition: ["to"], availability: ["to"], note: ["text"], question: ["text"],
    answer: ["question", "text"], visit: ["visitedAt"], decision: ["decision"]
  }[options.command] ?? [];
  for (const key of required) if (!options[key]) throw new Error(`${options.command} requires --${key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}`);
}

export async function runTracker(options) {
  const now = iso(options.now ?? Date.now(), "--now");
  requireActionInput(options);
  const trackerPath = await trackerStoragePath(projectPath(options.tracker ?? "data/tracker.jsonl"));
  return withTrackerLock(trackerPath, async () => {
    const current = await context({ ...options, tracker: trackerPath });
    if (!current.listings.some((listing) => listing.id === options.listing)) throw new Error(`Listing not found: ${options.listing}`);
    const result = applyTrackerAction(current.records, options.listing, action(options, now), now);
    result.records.forEach(current.validateTracker);
    assertTrackerIntegrity(result.records, current.listings);
    if (result.changed) await writeTracker(current.trackerPath, result.records, current.source);
    return { now, trackerPath: current.trackerPath, inventoryPath: current.inventoryPath, ...result };
  });
}

export async function runTrackerSync(options = {}) {
  const now = iso(options.now ?? Date.now(), "--now");
  const current = await context(options);
  const { profilePath, profile } = await evaluationContext(options);
  const evaluations = await evaluateListings({
    listings: current.listings, profile, now, profilePath, inventoryPath: current.inventoryPath
  });
  return syncTrackerEvaluations({
    trackerPath: current.trackerPath, inventoryPath: current.inventoryPath, profilePath,
    listings: current.listings, evaluations, now
  });
}

export async function runTrackerDiscard(options) {
  const now = iso(options.now ?? Date.now(), "--now");
  const expectedUpdatedAt = iso(options.expectedUpdatedAt, "expected_updated_at");
  const trackerPath = await trackerStoragePath(projectPath(options.tracker ?? "data/tracker.jsonl"));
  return withTrackerLock(trackerPath, async () => {
    const current = await context({ ...options, tracker: trackerPath });
    if (!current.listings.some((listing) => listing.id === options.listing)) {
      throw new TrackerNotFoundError(`Listing not found: ${options.listing}`);
    }
    const record = current.records.find((entry) => entry.listing_id === options.listing);
    if (!record) throw new TrackerNotFoundError(`Listing is not tracked: ${options.listing}`);
    if (record.updated_at !== expectedUpdatedAt) throw new TrackerConflictError("Tracker record changed after this page was loaded");
    const result = discardTrackedListing(current.records, options.listing, { reason: options.reason, now });
    result.records.forEach(current.validateTracker);
    assertTrackerIntegrity(result.records, current.listings);
    await writeTracker(current.trackerPath, result.records, current.source);
    return { now: result.record.updated_at, trackerPath: current.trackerPath, inventoryPath: current.inventoryPath, ...result };
  });
}

export async function runTrackerReport(options = {}) {
  const now = iso(options.now ?? Date.now(), "--now");
  const current = await context(options);
  const { profilePath, profile } = await evaluationContext(options);
  const reportPath = projectPath(options.output ?? "reports/tracker.md");
  const viewPath = options.html ? projectPath(options.htmlOutput ?? "reports/tracker.html") : null;
  const canonicalInputs = {
    tracker: current.trackerPath, inventory: current.inventoryPath, profile: profilePath
  };
  await assertOutputsNotNestedUnderInputs(canonicalInputs, {
    trackerReport: reportPath, trackerView: viewPath
  }, "Tracker output must not be nested under a canonical input or profile");
  await assertSafeOutputPaths(canonicalInputs, { trackerReport: reportPath },
    "Tracker report output must not overwrite a canonical input or profile");
  if (viewPath) {
    await assertSafeOutputPaths(canonicalInputs, { trackerView: viewPath },
      "Tracker view output must not overwrite a canonical input or profile");
    await assertSafeOutputPaths({ trackerReport: reportPath }, { trackerView: viewPath },
      "Tracker view output must not overwrite the tracker report");
  }
  const listingById = new Map(current.listings.map((listing) => [listing.id, listing]));
  const trackedListings = current.records.map((record) => listingById.get(record.listing_id));
  const evaluations = await evaluateListings({
    listings: trackedListings, profile, now, profilePath, inventoryPath: current.inventoryPath
  });
  const reportPaths = await writeEvaluationSet(dirname(reportPath), evaluations, {
    protectedPaths: canonicalInputs,
    otherOutputs: { trackerReport: reportPath, trackerView: viewPath }
  });
  return writeTrackerArtifacts({
    now, trackerPath: current.trackerPath, inventoryPath: current.inventoryPath,
    records: current.records, listings: current.listings, evaluations, profile, reportPath, viewPath,
    maxAgeDays: options.maxAgeDays,
    evaluationReports: evaluationReportLinks(evaluations, reportPaths, dirname(reportPath))
  });
}

export async function buildLiveTrackerView(options = {}) {
  const now = iso(options.now ?? Date.now(), "--now");
  const current = await context(options);
  const { profilePath, profile } = await evaluationContext(options);
  const listingById = new Map(current.listings.map((listing) => [listing.id, listing]));
  const records = recordsWithinAge(current.records, current.listings, now, options.maxAgeDays);
  const evaluations = await evaluateListings({
    listings: records.map((record) => listingById.get(record.listing_id)),
    profile, now, profilePath, inventoryPath: current.inventoryPath
  });
  return buildTrackerView({
    now,
    trackerPath: current.trackerPath,
    inventoryPath: current.inventoryPath,
    records,
    listings: current.listings,
    evaluations,
    profile
  });
}

export async function runTrackerServe(options = {}) {
  const { startTrackerServer } = await import("./lib/tracker-server.mjs");
  return startTrackerServer(options);
}

// --max-age-days wins over freshness.report_max_age_days; a missing default config means no limit.
export async function resolveMaxAgeDays(options) {
  if (options.maxAgeDays !== undefined) return parseMaxAgeDays(options.maxAgeDays);
  let source;
  try {
    source = await readFile(projectPath(options.config ?? "config/home-ops.yml"), "utf8");
  } catch (error) {
    if (error.code === "ENOENT" && options.config === undefined) return null;
    throw error;
  }
  return parseMaxAgeDays(parseYaml(source)?.freshness?.report_max_age_days);
}

const BOOLEAN_OPTIONS = new Set(["json", "html"]);

function parse(argv) {
  const [command, possibleListing, ...rest] = argv;
  if (!command || command === "--help" || command === "-h") return { help: true };
  const options = { command };
  const common = ["tracker", "inventory", "now", "json"];
  const commandOptions = {
    start: [], transition: ["to"], availability: ["to"], note: ["text"], question: ["text"],
    answer: ["question", "text"], visit: ["visitedAt", "notes"], decision: ["decision", "reason"],
    report: ["profile", "output", "html", "htmlOutput", "config", "maxAgeDays"], sync: ["profile"],
    serve: ["profile", "port", "config", "maxAgeDays"]
  };
  if (!Object.hasOwn(commandOptions, command)) throw new Error(`Unknown tracker command: ${command}`);
  const allowed = new Set([...common, ...commandOptions[command]]);
  const noListing = command === "report" || command === "sync" || command === "serve";
  const args = noListing ? [possibleListing, ...rest].filter(Boolean) : rest;
  if (!noListing) options.listing = possibleListing;
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument.startsWith("--")) {
      const key = argument.slice(2).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
      if (!allowed.has(key)) throw new Error(`Unknown option for ${command}: ${argument}`);
      if (BOOLEAN_OPTIONS.has(key)) { options[key] = true; continue; }
      const value = args[++index];
      if (!value || value.startsWith("--")) throw new Error(`${argument} requires a value`);
      options[key] = value;
    } else throw new Error(`Unknown argument: ${argument}`);
  }
  return options;
}

function usage() {
  return `Usage: npm run tracker -- <command> [listing-id] [options]

Commands: start, transition, availability, note, question, answer, visit, decision, sync, report, serve
Common options: --tracker <path> --inventory <path> --now <ISO> --json
Sync options: --profile <path>
Report options: --profile <path> --output <path> --html --html-output <path>
Report and serve age limit: --max-age-days <n> --config <path> (default: freshness.report_max_age_days)
Serve options: --profile <path> --port <0-65535> (default: operating-system assigned)
`;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  Promise.resolve().then(async () => {
    const options = parse(process.argv.slice(2));
    if (options.help) return process.stdout.write(usage());
    if (options.command === "report" || options.command === "serve") options.maxAgeDays = await resolveMaxAgeDays(options);
    if (options.command === "serve") {
      const running = await runTrackerServe(options);
      process.stdout.write(`Tracker server: ${running.url}\n`);
      await new Promise((resolve, reject) => {
        let closing = false;
        const shutdown = () => {
          if (closing) return;
          closing = true;
          running.close().then(resolve, reject);
        };
        process.once("SIGINT", shutdown);
        process.once("SIGTERM", shutdown);
      });
      return;
    }
    const result = options.command === "report"
      ? await runTrackerReport(options)
      : options.command === "sync"
        ? await runTrackerSync(options)
        : await runTracker(options);
    if (options.json) return process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    if (options.command === "report") {
      process.stdout.write(`Tracker report: ${result.reportPath}\n`);
      if (result.viewPath) process.stdout.write(`Tracker view: ${result.viewPath}\n`);
      if (result.hiddenByAge) process.stdout.write(`Hidden by age limit: ${result.hiddenByAge}\n`);
      return;
    }
    if (options.command === "sync") return process.stdout.write(`Tracker sync: ${result.added.length} added, ${result.candidates.length} non-discarded, ${result.records.length} tracked.\n`);
    process.stdout.write(`${result.record.listing_id}: ${result.record.state}, ${result.record.availability}; ${result.changed ? "updated" : "unchanged"}\n`);
  }).catch((error) => {
    process.stderr.write(`home-ops tracker: ${error.message}\n`);
    process.exitCode = 1;
  });
}
