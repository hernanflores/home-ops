import assert from "node:assert/strict";
import { access, mkdtemp, readFile, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";
import YAML from "yaml";
import { runScan } from "../scripts/scan.mjs";
import { assignDuplicateGroups } from "../scripts/lib/deduplicate.mjs";
import { evaluateListings } from "../scripts/lib/evaluation-workflow.mjs";
import { normalizeListing } from "../scripts/lib/normalize.mjs";
import { rollbackListingV2ToV1 } from "../scripts/lib/listing-migration.mjs";

const FIXTURES = resolve("tests/fixtures");

async function setup() {
  const directory = await mkdtemp(join(tmpdir(), "home-ops-"));
  const jsonPath = join(directory, "portal-a.json");
  const csvPath = join(directory, "portal-b.csv");
  await writeFile(jsonPath, await readFile(join(FIXTURES, "portal-a.json"), "utf8"));
  await writeFile(csvPath, await readFile(join(FIXTURES, "portal-b.csv"), "utf8"));
  const configPath = join(directory, "config.yml");
  const profilePath = join(directory, "profile.yml");
  const trackerPath = join(directory, "tracker.jsonl");
  await writeFile(profilePath, await readFile(join(FIXTURES, "evaluation-profile.yml"), "utf8"));
  await writeFile(configPath, YAML.stringify({
    region: "uy-montevideo",
    inventory: join(directory, "listings.jsonl"),
    reports_dir: join(directory, "reports"),
    cache_dir: join(directory, "cache"),
    provider_runs: join(directory, "provider-runs.jsonl"),
    freshness: { stale_after_days: 45 },
    sources: [
      { type: "local-json", path: jsonPath, provider: "portal-a" },
      { type: "local-csv", path: csvPath, provider: "portal-b" }
    ]
  }));
  return { directory, configPath, jsonPath, profilePath, trackerPath };
}

async function pathExists(path) {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

test("scan normalizes, validates, reports and groups cross-source duplicates", async () => {
  const fixture = await setup();
  const result = await runScan({ config: fixture.configPath, now: "2026-08-19T12:00:00.000Z" });

  assert.equal(result.listings.length, 3);
  assert.equal(result.touched.filter((listing) => listing.status === "new").length, 3);
  const primary = result.listings.find((listing) => listing.source.external_id === "a-100");
  const duplicate = result.listings.find((listing) => listing.source.external_id === "b-900");
  const stale = result.listings.find((listing) => listing.source.external_id === "a-200");
  assert.equal(primary.source.url, "https://example.test/a-100");
  assert.equal(primary.property.pricing.price, 1200);
  assert.equal(primary.property.pricing.expenses, 8500);
  assert.equal(primary.provenance["property.location.country_code"], "inferred");
  assert.equal(primary.property.features.pet_policy, "unknown");
  assert.equal(primary.provenance["property.features.pet_policy"], "unknown");
  assert.ok(primary.unknown_fields.includes("property.features.pet_policy"));
  assert.equal(primary.duplicate.group_id, duplicate.duplicate.group_id);
  assert.equal(primary.duplicate.confidence, "high");
  assert.equal(stale.freshness.state, "potentially_stale");

  const report = await readFile(result.reportPath, "utf8");
  assert.match(report, /\*\*New:\*\* 3/);
  assert.match(report, /Duplicate Candidates/);
  assert.match(report, /Potentially stale:\*\* 1/);
});

test("pet policy normalization accepts only bounded aliases and tracks later changes", async () => {
  const fixture = await setup();
  const payload = JSON.parse(await readFile(fixture.jsonPath, "utf8"));
  payload.listings[0].pets_allowed = "yes";
  payload.listings[1].pet_policy = "mascotas";
  await writeFile(fixture.jsonPath, JSON.stringify(payload));
  const first = await runScan({ config: fixture.configPath, now: "2026-08-19T12:00:00.000Z" });
  assert.equal(first.listings.find((listing) => listing.source.external_id === "a-100").property.features.pet_policy, "allowed");
  assert.equal(first.listings.find((listing) => listing.source.external_id === "a-200").property.features.pet_policy, "unknown");

  payload.listings[0].pets_allowed = "conditional";
  await writeFile(fixture.jsonPath, JSON.stringify(payload));
  const second = await runScan({ config: fixture.configPath, now: "2026-08-20T12:00:00.000Z" });
  const changed = second.listings.find((listing) => listing.source.external_id === "a-100");
  assert.equal(changed.history[0].changes["property.features"].from.pet_policy, "allowed");
  assert.equal(changed.history[0].changes["property.features"].to.pet_policy, "conditional");
});

test("scan rejects a version 1 inventory before provider execution", async () => {
  const fixture = await setup();
  const first = await runScan({ config: fixture.configPath, now: "2026-08-19T12:00:00.000Z" });
  await writeFile(join(fixture.directory, "listings.jsonl"), `${first.listings.map((listing) => JSON.stringify(rollbackListingV2ToV1(listing))).join("\n")}\n`);
  await assert.rejects(
    runScan({ config: fixture.configPath, now: "2026-08-20T12:00:00.000Z" }),
    /npm run migrate:listings -- up/
  );
});

test("re-import is idempotent and records later changes", async () => {
  const fixture = await setup();
  const first = await runScan({ config: fixture.configPath, now: "2026-08-19T12:00:00.000Z" });
  const second = await runScan({ config: fixture.configPath, now: "2026-08-20T12:00:00.000Z" });

  assert.deepEqual(second.listings.map((listing) => listing.id), first.listings.map((listing) => listing.id));
  assert.equal(second.touched.every((listing) => listing.status === "unchanged"), true);

  const payload = JSON.parse(await readFile(fixture.jsonPath, "utf8"));
  payload.listings[0].price = 1150;
  await writeFile(fixture.jsonPath, JSON.stringify(payload));
  const third = await runScan({ config: fixture.configPath, now: "2026-08-21T12:00:00.000Z" });
  const changed = third.listings.find((listing) => listing.source.external_id === "a-100");

  assert.equal(changed.status, "updated");
  assert.equal(changed.property.pricing.price, 1150);
  assert.equal(changed.history.length, 1);
  assert.deepEqual(changed.history[0].changes["property.pricing"].from.price, 1200);
  assert.deepEqual(changed.history[0].changes["property.pricing"].to.price, 1150);
});

test("same URL is an exact duplicate across providers without property details", () => {
  const region = { id: "uy-montevideo", country_code: "UY", city: "Montevideo", currency: "USD" };
  const now = "2026-08-19T12:00:00.000Z";
  const left = normalizeListing({
    url: "https://example.test/listing/42?utm_source=one",
    _home_ops_source: { provider: "one", retrieved_at: now }
  }, region, now);
  const right = normalizeListing({
    url: "https://example.test/listing/42?utm_medium=two",
    _home_ops_source: { provider: "two", retrieved_at: now }
  }, region, now);

  assignDuplicateGroups([left, right]);
  assert.equal(left.duplicate.group_id, right.duplicate.group_id);
  assert.equal(left.duplicate.confidence, "high");
  assert.deepEqual(left.duplicate.reasons, ["same normalized source URL"]);
});

test("listing URLs never retain credentials or secret query parameters", () => {
  const region = { id: "uy-montevideo", country_code: "UY", city: "Montevideo", currency: "USD" };
  const now = "2026-08-19T12:00:00.000Z";
  const listing = normalizeListing({
    id: "secret-url",
    url: "https://user:password@example.test/listing/1?access_token=secret",
    nested: { authorization: "Bearer abc.def", password: "secret", api_key: "secret" },
    _home_ops_source: { provider: "local", retrieved_at: now }
  }, region, now);
  assert.equal(listing.source.url, null);
  assert.equal(listing.original.url, "https://example.test/listing/1?access_token=%5BREDACTED%5D");
  assert.equal(listing.original.nested.authorization, "[REDACTED]");
  assert.equal(listing.original.nested.password, "[REDACTED]");
  assert.equal(listing.original.nested.api_key, "[REDACTED]");
});

test("scan remains scan-only unless the integrated pipeline is requested", async () => {
  const fixture = await setup();
  const trackerSource = "private tracker sentinel\n";
  await writeFile(fixture.trackerPath, trackerSource);
  const result = await runScan({
    config: fixture.configPath,
    profile: join(fixture.directory, "missing-profile.yml"),
    tracker: fixture.trackerPath,
    now: "2026-08-19T12:00:00.000Z"
  });

  assert.deepEqual(result.phases, {
    scan: "success", evaluate: "skipped", tracker_sync: "skipped", tracker_report: "skipped"
  });
  assert.equal(await readFile(fixture.trackerPath, "utf8"), trackerSource);
  assert.equal(await pathExists(join(fixture.directory, "reports", "tracker.md")), false);
});

test("integrated scan evaluates once and writes synchronized artifacts with one timestamp", async () => {
  const fixture = await setup();
  const now = "2026-09-01T10:11:12.000Z";
  const reportsDir = join(fixture.directory, "pipeline-reports");
  const trackerOutput = join(fixture.directory, "views", "review.md");
  const trackerHtmlOutput = join(fixture.directory, "views", "review.html");
  let evaluated = 0;
  const result = await runScan({
    config: fixture.configPath,
    inventory: join(fixture.directory, "custom-listings.jsonl"),
    reportsDir,
    profile: fixture.profilePath,
    tracker: fixture.trackerPath,
    trackerOutput,
    trackerHtmlOutput,
    evaluateAndTrack: true,
    now,
    evaluateListingsImpl: async (options) => {
      evaluated += options.listings.length;
      return evaluateListings(options);
    }
  });

  assert.equal(evaluated, result.listings.length);
  assert.deepEqual(result.phases, {
    scan: "success", evaluate: "success", tracker_sync: "success", tracker_report: "success"
  });
  assert.equal(result.evaluations.length, 3);
  assert.equal(result.evaluationReportPaths.length, 3);
  assert.equal(result.trackerSync.added.length, 2);
  assert.equal(result.trackerReport.reportPath, trackerOutput);
  assert.equal(result.trackerReport.viewPath, trackerHtmlOutput);
  assert.ok(result.evaluations.every((evaluation) => evaluation.evaluated_at === now));
  assert.ok(result.trackerSync.records.every((record) => record.created_at === now));
  assert.match(await readFile(result.reportPath, "utf8"), new RegExp(now.replaceAll(".", "\\.")));
  assert.match(await readFile(trackerOutput, "utf8"), new RegExp(now.replaceAll(".", "\\.")));
  assert.match(await readFile(trackerHtmlOutput, "utf8"), new RegExp(now.replaceAll(".", "\\.")));
  assert.equal(result.evaluations.filter((evaluation) => evaluation.recommendation === "discard").length, 1);

  const trackerBefore = await readFile(fixture.trackerPath, "utf8");
  const repeated = await runScan({
    config: fixture.configPath,
    inventory: result.inventoryPath,
    reportsDir,
    profile: fixture.profilePath,
    tracker: fixture.trackerPath,
    trackerOutput,
    trackerHtmlOutput,
    evaluateAndTrack: true,
    now
  });
  assert.equal(repeated.trackerSync.added.length, 0);
  assert.equal(await readFile(fixture.trackerPath, "utf8"), trackerBefore);
  assert.deepEqual(repeated.evaluations, result.evaluations);
});

test("integrated scan removes tracked listings absent from a fully successful source", async () => {
  const fixture = await setup();
  const first = await runScan({
    config: fixture.configPath,
    profile: fixture.profilePath,
    tracker: fixture.trackerPath,
    evaluateAndTrack: true,
    now: "2026-09-01T10:11:12.000Z"
  });
  const removedListing = first.listings.find((listing) => listing.source.external_id === "a-100");
  const payload = JSON.parse(await readFile(fixture.jsonPath, "utf8"));
  payload.listings = payload.listings.filter((listing) => listing.id !== "a-100");
  await writeFile(fixture.jsonPath, JSON.stringify(payload));

  const second = await runScan({
    config: fixture.configPath,
    profile: fixture.profilePath,
    tracker: fixture.trackerPath,
    evaluateAndTrack: true,
    now: "2026-09-02T10:11:12.000Z"
  });
  const record = second.trackerSync.records.find((candidate) => candidate.listing_id === removedListing.id);
  assert.deepEqual(second.trackerSync.removed, [removedListing.id]);
  assert.equal(record.state, "archived");
  assert.equal(record.availability, "removed");
});

test("integrated preflight rejects unsafe paths before reading providers", async () => {
  const fixture = await setup();
  const config = YAML.parse(await readFile(fixture.configPath, "utf8"));
  config.sources[0].path = join(fixture.directory, "provider-must-not-run.json");
  config.sources = [config.sources[0]];
  await writeFile(fixture.configPath, YAML.stringify(config));

  await assert.rejects(runScan({
    config: fixture.configPath,
    profile: fixture.profilePath,
    trackerOutput: config.inventory,
    evaluateAndTrack: true,
    now: "2026-09-01T10:11:12.000Z"
  }), /Pipeline phase preflight failed: Pipeline output path is unsafe/);
  assert.equal(await pathExists(config.inventory), false);
});

test("integrated preflight rejects dangling aliases and reserved evaluation output names", async () => {
  const dangling = await setup();
  const config = YAML.parse(await readFile(dangling.configPath, "utf8"));
  const alias = join(dangling.directory, "tracker-report.md");
  await symlink(config.inventory, alias);
  await assert.rejects(runScan({
    config: dangling.configPath,
    profile: dangling.profilePath,
    trackerOutput: alias,
    evaluateAndTrack: true,
    now: "2026-09-01T10:11:12.000Z"
  }), /Pipeline output path is unsafe/);

  const reserved = await setup();
  const first = await runScan({ config: reserved.configPath, now: "2026-09-01T09:00:00.000Z" });
  const timestamp = "2026-09-01T10-11-12-000Z";
  const reservedOutput = join(reserved.directory, "reports", `evaluation-${first.listings[0].id}-${timestamp}.md`);
  const changed = YAML.parse(await readFile(reserved.configPath, "utf8"));
  changed.sources.forEach((source) => { source.path = join(reserved.directory, "provider-must-not-run"); });
  await writeFile(reserved.configPath, YAML.stringify(changed));
  await assert.rejects(runScan({
    config: reserved.configPath,
    profile: reserved.profilePath,
    trackerOutput: reservedOutput,
    evaluateAndTrack: true,
    now: "2026-09-01T10:11:12.000Z"
  }), /reserved evaluation report name/);
});

test("post-scan pipeline failures report committed canonical state and a resume command", async () => {
  const fixture = await setup();
  let caught;
  try {
    await runScan({
      config: fixture.configPath,
      profile: fixture.profilePath,
      tracker: fixture.trackerPath,
      evaluateAndTrack: true,
      now: "2026-09-01T10:11:12.000Z",
      evaluateListingsImpl: async () => { throw new Error("injected evaluation failure"); }
    });
  } catch (error) {
    caught = error;
  }
  assert.equal(caught.phase, "evaluate");
  assert.equal(caught.inventoryCommitted, true);
  assert.equal(caught.phases.scan, "success");
  assert.equal(caught.phases.evaluate, "failed");
  assert.match(caught.message, /Inventory: .+ \(committed\)/);
  assert.match(caught.message, /Scan report: .+scan-/);
  assert.match(caught.resumeCommand, /^npm run evaluate --/);
  assert.match(caught.resumeCommand, /&& npm run tracker -- report --html/);
  assert.equal(await pathExists(caught.inventoryPath), true);
  assert.equal(await pathExists(caught.scanReportPath), true);
});

test("integrated scan continues after partial provider failure and skips derived phases when all fail", async () => {
  const partialFixture = await setup();
  const partialConfig = YAML.parse(await readFile(partialFixture.configPath, "utf8"));
  partialConfig.sources[1].path = join(partialFixture.directory, "missing.csv");
  await writeFile(partialFixture.configPath, YAML.stringify(partialConfig));
  const partial = await runScan({
    config: partialFixture.configPath,
    profile: partialFixture.profilePath,
    tracker: partialFixture.trackerPath,
    evaluateAndTrack: true,
    now: "2026-09-01T10:11:12.000Z"
  });
  assert.deepEqual(partial.diagnostics.map((diagnostic) => diagnostic.status), ["success", "failed"]);
  assert.equal(partial.phases.tracker_report, "success");

  const failedFixture = await setup();
  const failedConfig = YAML.parse(await readFile(failedFixture.configPath, "utf8"));
  failedConfig.sources.forEach((source, index) => { source.path = join(failedFixture.directory, `missing-${index}`); });
  await writeFile(failedFixture.configPath, YAML.stringify(failedConfig));
  let caught;
  try {
    await runScan({
      config: failedFixture.configPath,
      profile: failedFixture.profilePath,
      tracker: failedFixture.trackerPath,
      evaluateAndTrack: true,
      now: "2026-09-01T10:11:12.000Z"
    });
  } catch (error) {
    caught = error;
  }
  assert.equal(caught.phase, "scan");
  assert.deepEqual(caught.phases, {
    scan: "failed", evaluate: "skipped", tracker_sync: "skipped", tracker_report: "skipped"
  });
  assert.equal(caught.inventoryCommitted, false);
  assert.equal(await pathExists(failedConfig.inventory), false);
  assert.equal(await pathExists(failedFixture.trackerPath), false);
});

test("scan CLI accepts the boolean pipeline flag and rejects unknown or valueless options", async () => {
  const fixture = await setup();
  const unknown = spawnSync(process.execPath, ["scripts/scan.mjs", "--unknown", "value"], {
    cwd: process.cwd(), encoding: "utf8"
  });
  assert.notEqual(unknown.status, 0);
  assert.match(unknown.stderr, /Unknown option/);

  const missing = spawnSync(process.execPath, ["scripts/scan.mjs", "--profile"], {
    cwd: process.cwd(), encoding: "utf8"
  });
  assert.notEqual(missing.status, 0);
  assert.match(missing.stderr, /--profile requires a value/);

  const integrated = spawnSync(process.execPath, [
    "scripts/scan.mjs", "--config", fixture.configPath, "--profile", fixture.profilePath,
    "--tracker", fixture.trackerPath, "--evaluate-and-track", "--now", "2026-09-01T10:11:12.000Z"
  ], { cwd: process.cwd(), encoding: "utf8" });
  assert.equal(integrated.status, 0, integrated.stderr);
  assert.match(integrated.stdout, /Evaluated: 3/);
  assert.match(integrated.stdout, /Tracker view:/);
});
