import { recordsWithinAge } from "./report-age.mjs";
import { readFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import YAML from "yaml";
import { evaluateListing, validateProfileSemantics } from "./evaluate.mjs";
import { evaluationReportPaths, writeEvaluationReports } from "./evaluation-report.mjs";
import { applyTrackerAction, assertTrackerIntegrity, removeTrackedListing } from "./tracker.mjs";
import { renderTrackerReport, writeTrackerReport } from "./tracker-report.mjs";
import { buildTrackerView, readCeiling, renderTrackerView, writeTrackerView } from "./tracker-view.mjs";
import { readTracker, trackerStoragePath, withTrackerLock, writeTracker } from "./tracker-store.mjs";
import { createSchemaValidator } from "./validate.mjs";
import { assertOutputsNotNestedUnderInputs, assertSafeOutputPaths } from "./path-safety.mjs";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));

export async function loadEvaluationProfile(profilePath, { requireTrackerView = false } = {}) {
  const profile = YAML.parse(await readFile(profilePath, "utf8"));
  const validateProfile = await createSchemaValidator(join(ROOT, "schemas/profile.schema.json"), "evaluation profile");
  validateProfile(profile);
  validateProfileSemantics(profile);
  if (requireTrackerView) readCeiling(profile);
  return { profilePath, profile };
}

export async function evaluateListings({ listings, profile, now, profilePath, inventoryPath }) {
  const validateEvaluation = await createSchemaValidator(join(ROOT, "schemas/evaluation.schema.json"), "evaluation result");
  return listings.toSorted((left, right) => left.id.localeCompare(right.id)).map((listing) => {
    const evaluation = evaluateListing(listing, profile, { now, profilePath, inventoryPath });
    validateEvaluation(evaluation);
    return evaluation;
  });
}

export async function writeEvaluationSet(directory, evaluations, { protectedPaths = {}, otherOutputs = {} } = {}) {
  const outputs = Object.fromEntries(evaluations.flatMap((evaluation, index) => {
    const paths = evaluationReportPaths(directory, evaluation);
    return [[`evaluationJson${index}`, paths.jsonPath], [`evaluationMarkdown${index}`, paths.markdownPath]];
  }));
  await assertOutputsNotNestedUnderInputs(
    protectedPaths, outputs, "Evaluation report output path is unsafe"
  );
  await assertSafeOutputPaths(
    { ...protectedPaths, ...otherOutputs }, outputs, "Evaluation report output path is unsafe"
  );
  const reportPaths = [];
  try {
    for (const evaluation of evaluations) reportPaths.push(await writeEvaluationReports(directory, evaluation));
  } catch (error) {
    error.completedArtifacts = [
      ...reportPaths.flatMap(({ jsonPath, markdownPath }) => [jsonPath, markdownPath]),
      ...(error.completedArtifacts ?? [])
    ];
    throw error;
  }
  return reportPaths;
}

export async function syncTrackerEvaluations({ trackerPath, inventoryPath, profilePath, listings, evaluations, now, absentListingIds = [] }) {
  const storagePath = await trackerStoragePath(trackerPath);
  let committed = false;
  try {
    return await withTrackerLock(storagePath, async () => {
      const validateTracker = await createSchemaValidator(join(ROOT, "schemas/tracker.schema.json"), "tracker record");
      const current = await readTracker(storagePath, validateTracker);
      assertTrackerIntegrity(current.records, listings);
      const tracked = new Set(current.records.map((record) => record.listing_id));
      const candidates = evaluations.filter((evaluation) => evaluation.recommendation !== "discard");
      const added = [];
      const removed = [];
      let records = current.records;
      for (const evaluation of candidates) {
        if (tracked.has(evaluation.listing.id)) continue;
        records = applyTrackerAction(records, evaluation.listing.id, { type: "start" }, now).records;
        tracked.add(evaluation.listing.id);
        added.push(evaluation.listing.id);
      }
      for (const listingId of absentListingIds) {
        const record = records.find((candidate) => candidate.listing_id === listingId);
        if (!record || record.state === "archived") continue;
        const result = removeTrackedListing(records, listingId, { now });
        records = result.records;
        if (result.changed) removed.push(listingId);
      }
      records.forEach(validateTracker);
      assertTrackerIntegrity(records, listings);
      if (added.length || removed.length) {
        await writeTracker(storagePath, records, current.source);
        committed = true;
      }
      return {
        now,
        trackerPath: storagePath,
        inventoryPath,
        profilePath,
        records,
        evaluations,
        candidates: candidates.map((evaluation) => evaluation.listing.id),
        added,
        removed,
        changed: added.length > 0 || removed.length > 0
      };
    });
  } catch (error) {
    if (committed) error.trackerChanged = true;
    throw error;
  }
}

export function evaluationReportLinks(evaluations, reportPaths, reportDirectory) {
  return new Map(evaluations.map((evaluation, index) => [
    evaluation.listing.id,
    relative(reportDirectory, reportPaths[index].markdownPath).replaceAll("\\", "/")
  ]));
}

export async function writeTrackerArtifacts({
  now, trackerPath, inventoryPath, records, listings, evaluations, profile,
  reportPath, viewPath = null, evaluationReports = new Map(), maxAgeDays = null
}) {
  const shown = recordsWithinAge(records, listings, now, maxAgeDays);
  const report = renderTrackerReport({
    now, trackerPath, inventoryPath, records: shown, listings, evaluations, evaluationReports
  });
  await writeTrackerReport(reportPath, report);
  if (viewPath) {
    try {
      const view = buildTrackerView({
        now, trackerPath, inventoryPath, records: shown, listings, evaluations, evaluationReports, profile
      });
      await writeTrackerView(viewPath, renderTrackerView(view));
    } catch (error) {
      error.completedArtifacts = [reportPath];
      throw error;
    }
  }
  return { now, reportPath, viewPath, records, evaluations, hiddenByAge: records.length - shown.length };
}
