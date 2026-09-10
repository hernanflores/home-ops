import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import YAML from "yaml";
import { writeInventory } from "../scripts/lib/inventory.mjs";
import { normalizeListing } from "../scripts/lib/normalize.mjs";
import { startTrackerServer } from "../scripts/lib/tracker-server.mjs";
import { runTracker } from "../scripts/tracker.mjs";
import { runTrackerCheck } from "../scripts/tracker-check.mjs";

const NOW = "2026-08-20T12:00:00.000Z";
const REGION = { id: "uy-montevideo", country_code: "UY", city: "Montevideo", currency: "USD" };

async function setup() {
  const directory = await mkdtemp(join(tmpdir(), "home-ops-tracker-server-"));
  const inventory = join(directory, "listings.jsonl");
  const tracker = join(directory, "tracker.jsonl");
  const profile = join(directory, "profile.yml");
  const listing = normalizeListing({
    id: "server", url: "https://example.test/server", operation: "rent", property_type: "apartment",
    title: "Server listing", city: "Montevideo", neighborhood: "Cordón", price: 900, currency: "USD",
    area_total_m2: 50, pet_policy: "allowed",
    _home_ops_source: { provider: "fixture", retrieved_at: NOW }
  }, REGION, NOW);
  await writeInventory(inventory, [listing]);
  await writeFile(profile, YAML.stringify({
    schema_version: 1,
    name: "Server profile",
    stale_after_days: 45,
    hard_filters: [{ id: "price", label: "Budget", field: "property.pricing.price", operator: "at_most", value: 1000, currency: "USD" }],
    weighted_criteria: [{ id: "area", label: "Area", field: "property.features.area_total_m2", operator: "at_least", value: 40, weight: 1 }],
    recommendation: { visit_score: 50, prioritize_score: 100 }
  }));
  const started = await runTracker({ command: "start", listing: listing.id, inventory, tracker, now: NOW });
  return { directory, inventory, tracker, profile, listing, started };
}

function assertPrivateHeaders(response) {
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  assert.equal(response.headers.get("x-frame-options"), "DENY");
  assert.equal(response.headers.get("referrer-policy"), "no-referrer");
  assert.match(response.headers.get("content-security-policy"), /default-src 'none'.*frame-ancestors 'none'/);
  assert.equal(response.headers.get("access-control-allow-origin"), null);
}

function discard(running, listingId, body, options = {}) {
  const method = options.method ?? "POST";
  const request = {
    method,
    headers: {
      "Content-Type": options.contentType ?? "application/json",
      Origin: options.origin ?? running.url.slice(0, -1),
      ...options.headers
    }
  };
  if (method !== "GET" && method !== "HEAD") request.body = options.rawBody ?? JSON.stringify(body);
  return fetch(`${running.url}api/listings/${listingId}/discard`, request);
}

function requestWithHost(running, host, path = "/") {
  return new Promise((resolve, reject) => {
    const request = httpRequest({
      hostname: running.host,
      port: running.port,
      path,
      headers: { Host: host }
    }, (response) => {
      response.resume();
      response.once("end", () => resolve({ status: response.statusCode, headers: new Headers(response.headers) }));
    });
    request.once("error", reject);
    request.end();
  });
}

test("loopback server enforces its closed HTTP surface and persists a live discard", async (t) => {
  const fixture = await setup();
  const running = await startTrackerServer({
    inventory: fixture.inventory,
    tracker: fixture.tracker,
    profile: fixture.profile,
    now: NOW,
    port: 0
  });
  t.after(() => running.close());
  assert.equal(running.host, "127.0.0.1");
  assert.equal(running.server.address().address, "127.0.0.1");
  assert.ok(running.port > 0);

  const page = await fetch(running.url);
  assert.equal(page.status, 200);
  assertPrivateHeaders(page);
  const html = await page.text();
  assert.match(html, /live localhost view/);
  assert.match(html, /class="discard-form"/);
  assert.match(html, /Pets allowed/);
  assert.doesNotMatch(html, /<script[^>]+src=|<link[^>]+href=|@import/);

  const baseBody = {
    csrf_token: running.csrfToken,
    expected_updated_at: fixture.started.record.updated_at
  };
  const failures = [
    await discard(running, fixture.listing.id, { ...baseBody, csrf_token: "wrong" }),
    await discard(running, fixture.listing.id, baseBody, { origin: "http://localhost" }),
    await discard(running, fixture.listing.id, baseBody, { contentType: "text/plain" }),
    await discard(running, fixture.listing.id, baseBody, { rawBody: "{" }),
    await discard(running, fixture.listing.id, { ...baseBody, tracker: "/tmp/other" }),
    await discard(running, fixture.listing.id, { ...baseBody, expected_updated_at: "yesterday" }),
    await discard(running, fixture.listing.id, baseBody, { method: "GET", rawBody: undefined })
  ];
  assert.deepEqual(failures.map((response) => response.status), [403, 403, 415, 400, 400, 400, 405]);
  failures.forEach(assertPrivateHeaders);

  const hostFailure = await requestWithHost(running, `localhost:${running.port}`);
  assert.equal(hostFailure.status, 400);
  assertPrivateHeaders(hostFailure);
  const absoluteTarget = await requestWithHost(running, `127.0.0.1:${running.port}`, "http://example.test/");
  assert.equal(absoluteTarget.status, 400);
  assertPrivateHeaders(absoluteTarget);
  const oversized = await discard(running, fixture.listing.id, baseBody, { rawBody: JSON.stringify({ ...baseBody, reason: "x".repeat(9000) }) });
  assert.equal(oversized.status, 413);
  assertPrivateHeaders(oversized);
  const unknown = await discard(running, "lst_0000000000000000", baseBody);
  assert.equal(unknown.status, 404);
  assertPrivateHeaders(unknown);
  const queried = await fetch(`${running.url}?tracker=/tmp/other`);
  assert.equal(queried.status, 404);
  assertPrivateHeaders(queried);

  await runTracker({
    command: "note",
    listing: fixture.listing.id,
    inventory: fixture.inventory,
    tracker: fixture.tracker,
    text: "Changed elsewhere",
    now: "2026-08-20T13:00:00Z"
  });
  const stale = await discard(running, fixture.listing.id, baseBody);
  assert.equal(stale.status, 409);
  assertPrivateHeaders(stale);
  assert.match((await stale.json()).error, /changed after this page/);

  const refreshed = await (await fetch(`${running.url}listings/${fixture.listing.id}`)).text();
  const expected = /name="expected_updated_at" value="([^"]+)"/.exec(refreshed)[1];
  const hostileReason = "Too far </textarea><script>alert(1)</script>";
  const saved = await discard(running, fixture.listing.id, {
    csrf_token: running.csrfToken,
    expected_updated_at: expected,
    reason: hostileReason
  });
  assert.equal(saved.status, 200);
  assertPrivateHeaders(saved);
  const result = await saved.json();
  assert.equal(result.state, "archived");
  assert.deepEqual(result.events.map((event) => event.type), ["decision_recorded", "state_changed"]);

  const archived = await (await fetch(`${running.url}listings/${fixture.listing.id}`)).text();
  assert.doesNotMatch(archived, /class="discard-form"/);
  assert.doesNotMatch(archived, /<\/textarea><script>alert/);
  assert.match(archived, /&lt;\/textarea&gt;&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  const checked = await runTrackerCheck({ inventory: fixture.inventory, tracker: fixture.tracker });
  assert.equal(checked.records[0].state, "archived");
  assert.deepEqual(checked.records[0].events.slice(-2).map((event) => event.type), ["decision_recorded", "state_changed"]);
  assert.ok((await readdir(fixture.directory)).every((name) => !name.endsWith(".md") && !name.endsWith(".html")));
});

test("concurrent discard requests serialize to one update and one conflict", async (t) => {
  const fixture = await setup();
  const running = await startTrackerServer({ inventory: fixture.inventory, tracker: fixture.tracker, profile: fixture.profile, now: NOW });
  t.after(() => running.close());
  const body = { csrf_token: running.csrfToken, expected_updated_at: fixture.started.record.updated_at };
  const responses = await Promise.all([
    discard(running, fixture.listing.id, { ...body, reason: "First" }),
    discard(running, fixture.listing.id, { ...body, reason: "Second" })
  ]);
  assert.deepEqual(responses.map((response) => response.status).sort(), [200, 409]);
  const checked = await runTrackerCheck({ inventory: fixture.inventory, tracker: fixture.tracker });
  assert.equal(checked.records[0].events.filter((event) => event.type === "decision_recorded").length, 1);
  assert.equal(checked.records[0].events.filter((event) => event.type === "state_changed").length, 1);
});

test("serve CLI prints its loopback URL and SIGTERM closes without modifying canonical data", async (t) => {
  const fixture = await setup();
  const before = await readFile(fixture.tracker, "utf8");
  const child = spawn(process.execPath, [
    "scripts/tracker.mjs", "serve",
    "--inventory", fixture.inventory,
    "--tracker", fixture.tracker,
    "--profile", fixture.profile,
    "--port", "0"
  ], { cwd: process.cwd(), stdio: ["ignore", "pipe", "pipe"] });
  t.after(() => { if (child.exitCode === null) child.kill("SIGKILL"); });
  const output = await new Promise((resolve, reject) => {
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => reject(new Error("server did not start")), 5000);
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
      if (/Tracker server: http:\/\/127\.0\.0\.1:\d+\//.test(stdout)) {
        clearTimeout(timer);
        resolve(stdout);
      }
    });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`server exited early (${code}): ${stderr}`));
    });
  });
  assert.match(output, /Tracker server: http:\/\/127\.0\.0\.1:\d+\//);
  child.kill("SIGTERM");
  const exit = await new Promise((resolve) => child.once("exit", (code, signal) => resolve({ code, signal })));
  assert.deepEqual(exit, { code: 0, signal: null });
  assert.equal(await readFile(fixture.tracker, "utf8"), before);

  await assert.rejects(startTrackerServer({ port: "65536" }), /--port must be an integer/);
});
