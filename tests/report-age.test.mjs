import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { recordsWithinAge } from "../scripts/lib/report-age.mjs";
import { resolveMaxAgeDays } from "../scripts/tracker.mjs";

const NOW = "2026-12-19T00:00:00.000Z";
const listing = (id, published_at, last_seen_at = NOW) => ({ id, last_seen_at, source: { published_at } });
const listings = [
  listing("old", "2026-09-01T00:00:00.000Z"),
  listing("limit", "2026-09-20T00:00:00.000Z"),
  listing("undated-seen", null),
  listing("undated-gone", null, "2026-09-01T00:00:00.000Z")
];
const records = listings.map(({ id }) => ({ listing_id: id }));
const shown = (limit) => recordsWithinAge(records, listings, NOW, limit).map((record) => record.listing_id);

test("age limit hides only listings older than the limit", () => {
  assert.deepEqual(shown(90), ["limit", "undated-seen"]);
  assert.equal(shown(undefined).length, 4);
  assert.throws(() => shown(-1), /non-negative/);
});

test("age limit comes from the flag, then the config file", async () => {
  const config = join(await mkdtemp(join(tmpdir(), "home-ops-age-")), "config.yml");
  await writeFile(config, "freshness:\n  report_max_age_days: 90\n");
  assert.equal(await resolveMaxAgeDays({ config }), 90);
  assert.equal(await resolveMaxAgeDays({ config, maxAgeDays: "30" }), 30);
  await assert.rejects(resolveMaxAgeDays({ config: `${config}.missing` }), /ENOENT/);
});
