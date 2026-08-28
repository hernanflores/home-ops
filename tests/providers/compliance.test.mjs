import assert from "node:assert/strict";
import test from "node:test";
import { validateCompliance } from "../../providers/_compliance.mjs";

test("compliance review rejects nonexistent and expired dates", () => {
  const source = {
    type: "rss",
    compliance: {
      confirmed: true,
      terms_url: "https://agency.example.test/terms",
      reviewed_at: "2026-02-31"
    }
  };
  assert.throws(() => validateCompliance(source, "2026-08-19T12:00:00.000Z"), /date or max_age_days is invalid/);
  assert.throws(() => validateCompliance({
    ...source,
    compliance: { ...source.compliance, reviewed_at: "2025-01-01" }
  }, "2026-08-19T12:00:00.000Z"), /older than 365 days/);
});

test("ambiguous and absent terms require an explicit personal-use opt-in", () => {
  const source = {
    type: "rss",
    compliance: {
      confirmed: true,
      terms_url: "https://agency.example.test/legal",
      reviewed_at: "2026-08-19",
      terms_status: "ambiguous"
    }
  };
  assert.throws(
    () => validateCompliance(source, "2026-08-19T12:00:00.000Z"),
    /personal-use mode and risk_acknowledged/
  );
  assert.doesNotThrow(() => validateCompliance({
    ...source,
    compliance: { ...source.compliance, mode: "personal-use", risk_acknowledged: true }
  }, "2026-08-19T12:00:00.000Z"));
  assert.doesNotThrow(() => validateCompliance({
    ...source,
    compliance: {
      ...source.compliance,
      terms_status: "absent",
      mode: "personal-use",
      risk_acknowledged: true
    }
  }, "2026-08-19T12:00:00.000Z"));
});

test("prohibited and unknown terms classifications cannot be enabled", () => {
  const compliance = {
    confirmed: true,
    terms_url: "https://agency.example.test/terms",
    reviewed_at: "2026-08-19"
  };
  assert.throws(
    () => validateCompliance({ type: "rss", compliance: { ...compliance, terms_status: "prohibited" } },
      "2026-08-19T12:00:00.000Z"),
    /terms prohibit this use/
  );
  assert.throws(
    () => validateCompliance({ type: "rss", compliance: { ...compliance, terms_status: "unknown" } },
      "2026-08-19T12:00:00.000Z"),
    /terms_status is invalid/
  );
});
