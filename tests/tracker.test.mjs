import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import YAML from "yaml";
import { normalizeListing } from "../scripts/lib/normalize.mjs";
import { writeInventory } from "../scripts/lib/inventory.mjs";
import { discardTrackedListing, removeTrackedListing, replayTrackerRecord } from "../scripts/lib/tracker.mjs";
import { withTrackerLock } from "../scripts/lib/tracker-store.mjs";
import { runTracker, runTrackerDiscard, runTrackerReport, runTrackerSync } from "../scripts/tracker.mjs";
import { runTrackerCheck } from "../scripts/tracker-check.mjs";

const NOW = "2026-08-20T12:00:00.000Z";
const REGION = { id: "uy-montevideo", country_code: "UY", city: "Montevideo", currency: "USD" };

async function setup() {
  const directory = await mkdtemp(join(tmpdir(), "home-ops-tracker-"));
  const inventory = join(directory, "listings.jsonl");
  const tracker = join(directory, "tracker.jsonl");
  const profile = join(directory, "profile.yml");
  const output = join(directory, "tracker.md");
  const listing = normalizeListing({
    id: "tracked-1", url: "https://example.test/tracked-1", operation: "rent", property_type: "apartment",
    title: "Unsafe | *title*", city: "Montevideo", neighborhood: "Cordón", price: 900, currency: "USD",
    bedrooms: 1, bathrooms: 1, area_total_m2: 50, parking_spaces: 1,
    _home_ops_source: { provider: "fixture", retrieved_at: NOW }
  }, REGION, NOW);
  await writeInventory(inventory, [listing]);
  await writeFile(profile, YAML.stringify({
    schema_version: 1, name: "Tracker profile", stale_after_days: 45,
    hard_filters: [{ id: "rent", label: "Rent", field: "property.operation", operator: "equals", value: "rent" }],
    weighted_criteria: [{ id: "area", label: "Area", field: "property.features.area_total_m2", operator: "at_least", value: 40, weight: 100 }],
    recommendation: { discard_below_score: 50, visit_score: 60, prioritize_score: 80 }
  }));
  return { directory, inventory, tracker, profile, output, listing };
}

function options(fixture, command, extra = {}) {
  return { command, listing: fixture.listing.id, inventory: fixture.inventory, tracker: fixture.tracker, now: NOW, ...extra };
}

test("tracker enforces lifecycle transitions and terminal archive", async () => {
  const fixture = await setup();
  await runTracker(options(fixture, "start"));
  await runTracker(options(fixture, "transition", { to: "shortlisted", now: "2026-08-20T13:00:00Z" }));
  await assert.rejects(runTracker(options(fixture, "transition", { to: "watching", now: "2026-08-20T14:00:00Z" })), /Invalid state transition/);
  await runTracker(options(fixture, "transition", { to: "contacted", now: "2026-08-20T15:00:00Z" }));
  await runTracker(options(fixture, "transition", { to: "visited", now: "2026-08-20T16:00:00Z" }));
  const archived = await runTracker(options(fixture, "transition", { to: "archived", now: "2026-08-20T17:00:00Z" }));
  assert.equal(archived.record.state, "archived");
  await assert.rejects(runTracker(options(fixture, "transition", { to: "watching", now: "2026-08-20T18:00:00Z" })), /Invalid state transition/);
  assert.equal((await runTrackerCheck({ inventory: fixture.inventory, tracker: fixture.tracker })).records.length, 1);
});

test("composite discard records one decision and one terminal archive in one write", async () => {
  const fixture = await setup();
  const started = await runTracker(options(fixture, "start"));
  const before = JSON.parse((await readFile(fixture.tracker, "utf8")).trim());
  const result = await runTrackerDiscard({
    inventory: fixture.inventory,
    tracker: fixture.tracker,
    listing: fixture.listing.id,
    expectedUpdatedAt: started.record.updated_at,
    reason: "Too far away",
    now: NOW
  });

  assert.equal(result.record.state, "archived");
  assert.equal(result.record.events.length, before.events.length + 2);
  assert.deepEqual(result.events.map((event) => event.type), ["decision_recorded", "state_changed"]);
  assert.deepEqual(result.events[0].payload, { decision: "discard", reason: "Too far away" });
  assert.deepEqual(result.events[1].payload, { from: "watching", to: "archived" });
  assert.equal(result.events[0].recorded_at, result.events[1].recorded_at);
  assert.ok(result.record.updated_at > started.record.updated_at, "a distinct mutation advances the stale-page token");
  assert.deepEqual(replayTrackerRecord(result.record), {
    state: "archived",
    availability: "unknown",
    created_at: NOW,
    updated_at: result.record.updated_at
  });
  assert.equal((await runTrackerCheck({ inventory: fixture.inventory, tracker: fixture.tracker })).records[0].state, "archived");
  assert.equal((await stat(fixture.tracker)).mode & 0o777, 0o600);

  const archivedSource = await readFile(fixture.tracker, "utf8");
  await assert.rejects(runTrackerDiscard({
    inventory: fixture.inventory,
    tracker: fixture.tracker,
    listing: fixture.listing.id,
    expectedUpdatedAt: result.record.updated_at,
    now: "2026-08-20T13:00:00Z"
  }), /already archived/);
  assert.equal(await readFile(fixture.tracker, "utf8"), archivedSource);
});

test("composite discard rejects stale, missing, and blank-reason requests without writing", async () => {
  const fixture = await setup();
  const started = await runTracker(options(fixture, "start"));
  const source = await readFile(fixture.tracker, "utf8");
  const base = {
    inventory: fixture.inventory,
    tracker: fixture.tracker,
    listing: fixture.listing.id,
    expectedUpdatedAt: started.record.updated_at,
    now: "2026-08-20T13:00:00Z"
  };
  await assert.rejects(runTrackerDiscard({ ...base, expectedUpdatedAt: "2026-08-20T00:00:00Z" }), /changed after this page/);
  await assert.rejects(runTrackerDiscard({ ...base, reason: "   " }), /non-whitespace/);
  await assert.rejects(runTrackerDiscard({ ...base, listing: "lst_0000000000000000" }), /not found/i);
  assert.equal(await readFile(fixture.tracker, "utf8"), source);

  const pure = discardTrackedListing([started.record], fixture.listing.id, { now: "2026-08-20T13:00:00Z" });
  assert.equal(pure.events[0].payload.reason, null);
});

test("source absence marks an active listing removed and archived", async () => {
  const fixture = await setup();
  const started = await runTracker(options(fixture, "start"));
  const result = removeTrackedListing([started.record], fixture.listing.id, { now: NOW });

  assert.equal(result.changed, true);
  assert.equal(result.record.state, "archived");
  assert.equal(result.record.availability, "removed");
  assert.deepEqual(result.events.map((event) => event.type), ["availability_changed", "state_changed"]);
  assert.deepEqual(result.events[0].payload, { from: "unknown", to: "removed" });
  assert.deepEqual(result.events[1].payload, { from: "watching", to: "archived" });
  assert.deepEqual(replayTrackerRecord(result.record), {
    state: "archived",
    availability: "removed",
    created_at: NOW,
    updated_at: result.record.updated_at
  });
});

test("composite discard refuses malformed canonical tracker data without rewriting it", async () => {
  const fixture = await setup();
  const started = await runTracker(options(fixture, "start"));
  const malformed = JSON.parse((await readFile(fixture.tracker, "utf8")).trim());
  malformed.state = "visited";
  const source = `${JSON.stringify(malformed)}\n`;
  await writeFile(fixture.tracker, source);
  await assert.rejects(runTrackerDiscard({
    inventory: fixture.inventory,
    tracker: fixture.tracker,
    listing: fixture.listing.id,
    expectedUpdatedAt: started.record.updated_at,
    now: "2026-08-20T13:00:00Z"
  }), /state does not match event history/);
  assert.equal(await readFile(fixture.tracker, "utf8"), source);
});

test("tracker sync adds non-discarded listings once and preserves existing states", async () => {
  const fixture = await setup();
  const discarded = normalizeListing({
    id: "discarded", url: "https://example.test/discarded", operation: "sale", property_type: "apartment",
    title: "Discarded", city: "Montevideo", neighborhood: "Cordón", price: 900, currency: "USD",
    bedrooms: 1, bathrooms: 1, area_total_m2: 50, parking_spaces: 1,
    _home_ops_source: { provider: "fixture", retrieved_at: NOW }
  }, REGION, NOW);
  await writeInventory(fixture.inventory, [fixture.listing, discarded]);

  const syncOptions = {
    inventory: fixture.inventory,
    tracker: fixture.tracker,
    profile: fixture.profile,
    now: NOW
  };
  const first = await runTrackerSync(syncOptions);
  assert.deepEqual(first.candidates, [fixture.listing.id]);
  assert.deepEqual(first.added, [fixture.listing.id]);
  assert.equal(first.records[0].state, "watching");
  assert.equal(first.records[0].availability, "unknown");

  await runTracker(options(fixture, "transition", { to: "shortlisted", now: "2026-08-20T13:00:00Z" }));
  const second = await runTrackerSync({ ...syncOptions, now: "2026-08-20T14:00:00Z" });
  assert.deepEqual(second.added, []);
  assert.equal(second.changed, false);
  assert.equal(second.records[0].state, "shortlisted");
  assert.equal(second.records[0].events.length, 2);
});

test("tracker sync preserves every existing lifecycle state byte-for-byte", async () => {
  const cases = {
    watching: [],
    shortlisted: ["shortlisted"],
    contacted: ["shortlisted", "contacted"],
    visited: ["shortlisted", "contacted", "visited"],
    archived: ["shortlisted", "contacted", "visited", "archived"]
  };
  for (const [state, transitions] of Object.entries(cases)) {
    const fixture = await setup();
    await runTracker(options(fixture, "start"));
    for (let index = 0; index < transitions.length; index += 1) {
      await runTracker(options(fixture, "transition", {
        to: transitions[index],
        now: `2026-08-20T${String(13 + index).padStart(2, "0")}:00:00Z`
      }));
    }
    const before = await readFile(fixture.tracker, "utf8");
    const result = await runTrackerSync({
      inventory: fixture.inventory,
      tracker: fixture.tracker,
      profile: fixture.profile,
      now: "2026-08-21T12:00:00Z"
    });
    assert.equal(result.changed, false, state);
    assert.equal(result.records[0].state, state);
    assert.equal(await readFile(fixture.tracker, "utf8"), before, state);
  }
});

test("tracker records independent events idempotently and renders a safe review", async () => {
  const fixture = await setup();
  await runTracker(options(fixture, "start"));
  await runTracker(options(fixture, "availability", { to: "available", now: "2026-08-20T13:00:00Z" }));
  await runTracker(options(fixture, "transition", { to: "shortlisted", now: "2026-08-20T13:30:00Z" }));
  const noteOptions = options(fixture, "note", { text: "Review | *carefully*\r# not a heading", now: "2026-08-20T14:00:00Z" });
  await runTracker(noteOptions);
  const beforeRepeat = await readFile(fixture.tracker, "utf8");
  const repeated = await runTracker(noteOptions);
  assert.equal(repeated.changed, false);
  assert.equal(await readFile(fixture.tracker, "utf8"), beforeRepeat);
  const question = await runTracker(options(fixture, "question", { text: "Are expenses included?", now: "2026-08-20T15:00:00Z" }));
  await runTracker(options(fixture, "answer", { question: question.event.id, text: "Reported separately", now: "2026-08-20T16:00:00Z" }));
  await runTracker(options(fixture, "question", { text: "Is the listing still available?", now: "2026-08-20T16:30:00Z" }));
  await runTracker(options(fixture, "visit", { visitedAt: "2026-08-19T18:00:00Z", notes: "User-recorded visit", now: "2026-08-20T17:00:00Z" }));
  await runTracker(options(fixture, "decision", { decision: "Keep watching", reason: "Price uncertainty", now: "2026-08-20T18:00:00Z" }));

  const inventoryBefore = await readFile(fixture.inventory, "utf8");
  const trackerBefore = await readFile(fixture.tracker, "utf8");
  await runTrackerReport({ inventory: fixture.inventory, tracker: fixture.tracker, profile: fixture.profile, output: fixture.output, now: "2026-10-21T12:00:00Z" });
  assert.equal(await readFile(fixture.inventory, "utf8"), inventoryBefore);
  assert.equal(await readFile(fixture.tracker, "utf8"), trackerBefore);
  const report = await readFile(fixture.output, "utf8");
  assert.match(report, /HomeOps Tracker Review/);
  assert.match(report, /\| Listing \/ Source \| Canonical ID \| State \|/);
  assert.equal(report.split("\n").filter((line) => line.startsWith("|") && line.includes(`\`${fixture.listing.id}\``)).length, 1);
  assert.match(report, /Unsafe \\| \\\*title\\\*/);
  assert.match(report, /Listing may be stale/);
  assert.match(report, /\| 1 \| 2026-08-20T18:00:00\.000Z \| \[full\]/);
  assert.match(report, new RegExp(`\\[full\\]\\(<evaluation-${fixture.listing.id}-2026-10-21T12-00-00-000Z\\.md>\\)`));
  assert.doesNotMatch(report, /Active Shortlist|### Timeline/);
  assert.doesNotMatch(report, /\r/);
  assert.match(report, /HomeOps did not contact an owner/);

  const fullEvaluation = await readFile(join(fixture.directory, `evaluation-${fixture.listing.id}-2026-10-21T12-00-00-000Z.md`), "utf8");
  assert.match(fullEvaluation, /HomeOps Property Evaluation/);
  assert.match(fullEvaluation, new RegExp(fixture.listing.id));
});

test("integrity rejects malformed projections and dangling references", async () => {
  const fixture = await setup();
  await runTracker(options(fixture, "start"));
  const record = JSON.parse((await readFile(fixture.tracker, "utf8")).trim());
  record.state = "visited";
  await writeFile(fixture.tracker, `${JSON.stringify(record)}\n`);
  await assert.rejects(runTrackerCheck({ inventory: fixture.inventory, tracker: fixture.tracker }), /state does not match event history/);

  record.state = "watching";
  record.listing_id = "lst_0000000000000000";
  await writeFile(fixture.tracker, `${JSON.stringify(record)}\n`);
  await assert.rejects(runTrackerCheck({ inventory: fixture.inventory, tracker: fixture.tracker }), /missing listing/);

  await writeFile(fixture.tracker, "{not-json}\n");
  await assert.rejects(runTrackerCheck({ inventory: fixture.inventory, tracker: fixture.tracker }), /tracker\.jsonl:1:/);
});

test("integrity rejects duplicate records and event-content tampering", async () => {
  const fixture = await setup();
  await runTracker(options(fixture, "start"));
  const source = await readFile(fixture.tracker, "utf8");
  await writeFile(fixture.tracker, `${source}${source}`);
  await assert.rejects(runTrackerCheck({ inventory: fixture.inventory, tracker: fixture.tracker }), /Duplicate tracker record/);

  const record = JSON.parse(source.trim());
  record.events[0].payload.availability = "available";
  record.availability = "available";
  await writeFile(fixture.tracker, `${JSON.stringify(record)}\n`);
  await assert.rejects(runTrackerCheck({ inventory: fixture.inventory, tracker: fixture.tracker }), /Invalid tracker record|event id does not match/);
});

test("tracker serializes concurrent writers and rejects unsafe inputs", async () => {
  const fixture = await setup();
  await runTracker(options(fixture, "start"));
  await writeFile(`${fixture.tracker}.lock`, "999999999 0\n");
  await Promise.all([
    runTracker(options(fixture, "note", { text: "First", now: "2026-08-20T13:00:00Z" })),
    runTracker(options(fixture, "note", { text: "Second", now: "2026-08-20T13:00:00Z" }))
  ]);
  const checked = await runTrackerCheck({ inventory: fixture.inventory, tracker: fixture.tracker });
  assert.equal(checked.records[0].events.length, 3);
  await assert.rejects(runTracker(options(fixture, "note", { text: "   ", now: "2026-08-20T15:00:00Z" })), /non-whitespace/);
  await assert.rejects(runTracker(options(fixture, "visit", { visitedAt: "2026-08-21T00:00:00Z", now: "2026-08-20T16:00:00Z" })), /cannot be after/);
  await assert.rejects(runTracker(options(fixture, "note", { text: "Date", now: "2026-08-20" })), /RFC 3339/);
});

test("report output cannot overwrite canonical inputs and CLI rejects typoed options", async () => {
  const fixture = await setup();
  await runTracker(options(fixture, "start"));
  const trackerBefore = await readFile(fixture.tracker, "utf8");
  await assert.rejects(runTrackerReport({ inventory: fixture.inventory, tracker: fixture.tracker, profile: fixture.profile, output: fixture.tracker, now: NOW }), /must not overwrite/);
  const alias = join(fixture.directory, "directory-alias");
  await symlink(fixture.directory, alias, "dir");
  await assert.rejects(runTrackerReport({ inventory: fixture.inventory, tracker: fixture.tracker, profile: fixture.profile, output: join(alias, "tracker.jsonl"), now: NOW }), /must not overwrite/);
  assert.equal(await readFile(fixture.tracker, "utf8"), trackerBefore);

  const result = spawnSync(process.execPath, ["scripts/tracker.mjs", "start", fixture.listing.id, "--trakcer", fixture.tracker], { cwd: process.cwd(), encoding: "utf8" });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Unknown option/);
});

test("tracker safely reclaims a lock owned by a dead process", async () => {
  const fixture = await setup();
  await runTracker(options(fixture, "start"));
  await writeFile(`${fixture.tracker}.lock`, "999999999 0\n");
  const result = await runTracker(options(fixture, "note", { text: "Recovered", now: "2026-08-20T13:00:00Z" }));
  assert.equal(result.changed, true);
  assert.equal(result.record.events.at(-1).payload.text, "Recovered");
});

test("orphaned recovery guard fails closed without hanging", async () => {
  const fixture = await setup();
  await writeFile(`${fixture.tracker}.lock`, "999999999 0\n");
  await writeFile(`${fixture.tracker}.lock.recovery`, "999999999 0\n");
  const started = Date.now();
  await assert.rejects(withTrackerLock(fixture.tracker, async () => {}, 25), /stale-lock recovery is held/);
  assert.ok(Date.now() - started < 1000);
});
