#!/usr/bin/env node
import { access, readFile } from "node:fs/promises";
import { constants } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import YAML from "yaml";
import { normalizeListing, applyFreshness } from "./lib/normalize.mjs";
import { assignDuplicateGroups } from "./lib/deduplicate.mjs";
import { mergeInventory, readInventory, writeInventory } from "./lib/inventory.mjs";
import { renderReport, writeReport } from "./lib/report.mjs";
import { createListingValidator } from "./lib/validate.mjs";
import { validateRegion } from "./lib/region.mjs";
import { appendProviderRuns } from "./lib/provider-health.mjs";
import { loadProviders } from "../providers/_registry.mjs";
import { runProviders } from "../providers/_runner.mjs";
import { ProviderParseError, errorDiagnostic } from "../providers/_errors.mjs";
import {
  evaluateListings, evaluationReportLinks, loadEvaluationProfile, syncTrackerEvaluations,
  writeEvaluationSet, writeTrackerArtifacts
} from "./lib/evaluation-workflow.mjs";
import {
  assertOutputsNotNestedUnderInputs, assertSafeOutputPaths, filesystemIdentity, prepareDirectories
} from "./lib/path-safety.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PROVIDERS_DIR = join(ROOT, "providers");

const BOOLEAN_OPTIONS = new Set(["evaluateAndTrack"]);
const VALUE_OPTIONS = new Set([
  "config", "input", "format", "provider", "inventory", "reportsDir", "cacheDir",
  "providerRuns", "now", "profile", "tracker", "trackerOutput", "trackerHtmlOutput"
]);

function parseArgs(argv) {
  const args = {};
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--help" || argument === "-h") args.help = true;
    else if (argument.startsWith("--")) {
      const key = argument.slice(2).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
      if (BOOLEAN_OPTIONS.has(key)) { args[key] = true; continue; }
      if (!VALUE_OPTIONS.has(key)) throw new Error(`Unknown option: ${argument}`);
      const value = argv[index + 1];
      if (!value || value.startsWith("--")) throw new Error(`${argument} requires a value`);
      args[key] = value;
      index += 1;
    } else throw new Error(`Unknown argument: ${argument}`);
  }
  return args;
}

function usage() {
  return `Usage: npm run scan -- [options]

Options:
  --config <path>       Config file (default: config/home-ops.yml)
  --input <path>        Import one JSON or CSV file instead of configured sources
  --format <json|csv>   Input format; inferred from --input extension by default
  --provider <name>     Source name for --input (default: local-import)
  --inventory <path>    Override canonical JSONL path
  --reports-dir <path>  Override report directory
  --cache-dir <path>    Override private provider cache directory
  --provider-runs <path> Override provider health ledger path
  --evaluate-and-track Run evaluation, tracker sync, and both tracker views
  --profile <path>      Private profile (default: config/profile.yml)
  --tracker <path>      Canonical tracker (default: data/tracker.jsonl)
  --tracker-output <path> Tracker Markdown (default: <reports-dir>/tracker.md)
  --tracker-html-output <path> Tracker HTML (default: <reports-dir>/tracker.html)
  --now <ISO datetime>  Deterministic run time, useful for tests
`;
}

async function exists(path) {
  try {
    await access(path, constants.F_OK);
    return true;
  } catch {
    return false;
  }
}

function projectPath(path) {
  return isAbsolute(path) ? path : resolve(ROOT, path);
}

async function loadYaml(path) {
  return YAML.parse(await readFile(path, "utf8"));
}

async function loadConfiguration(configPath) {
  if (!(await exists(configPath))) {
    return {
      region: "uy-montevideo",
      inventory: "data/listings.jsonl",
      reports_dir: "reports",
      sources: []
    };
  }
  const config = await loadYaml(configPath);
  if (!config || typeof config !== "object") throw new Error(`${configPath}: expected a YAML object`);
  return config;
}

function resolveSources(args, config) {
  if (args.input) {
    const extension = args.input.split(".").at(-1)?.toLowerCase();
    const format = args.format ?? extension;
    return [{
      type: format === "json" || format === "csv" ? `local-${format}` : format,
      path: args.input,
      provider: args.provider ?? "local-import"
    }];
  }
  return config.sources ?? [];
}

function reportFilename(now) {
  return `scan-${now.replace(/[:.]/g, "-")}.md`;
}

function shellArg(value) {
  return `'${String(value).replaceAll("'", `'"'"'`)}'`;
}

function command(parts) {
  return parts.map((part) => /^(?:npm|run|scan|evaluate|tracker|sync|report|--(?:[a-z-]+)?)$/.test(part) ? part : shellArg(part)).join(" ");
}

function trackerReportCommand(pipeline, inventoryPath, now) {
  return command(["npm", "run", "tracker", "--", "report", "--html",
    "--profile", pipeline.profilePath, "--inventory", inventoryPath,
    "--tracker", pipeline.trackerPath, "--output", pipeline.trackerReportPath,
    "--html-output", pipeline.trackerViewPath, "--now", now]);
}

function scanResumeCommand(options, paths = {}) {
  const parts = ["npm", "run", "scan", "--", "--evaluate-and-track"];
  const values = [
    ["--config", paths.configPath], ["--inventory", paths.inventoryPath],
    ["--reports-dir", paths.reportsDirectory], ["--cache-dir", paths.cacheDir],
    ["--provider-runs", paths.providerRunsPath], ["--profile", paths.profilePath],
    ["--tracker", paths.trackerPath], ["--tracker-output", paths.trackerReportPath],
    ["--tracker-html-output", paths.trackerViewPath], ["--now", paths.now]
  ];
  if (options.input) values.push(["--input", options.input]);
  if (options.format) values.push(["--format", options.format]);
  if (options.provider) values.push(["--provider", options.provider]);
  for (const [flag, value] of values) if (value !== undefined) parts.push(flag, value);
  return command(parts);
}

async function rejectReservedEvaluationPaths(reportsDirectory, namedPaths) {
  const reportsIdentity = await filesystemIdentity(reportsDirectory);
  for (const [name, path] of Object.entries(namedPaths)) {
    if (!path || await filesystemIdentity(dirname(path)) !== reportsIdentity) continue;
    if (/^evaluation-.*\.(?:json|md)$/.test(basename(path))) {
      throw new Error(`Pipeline output path is unsafe: ${name} uses a reserved evaluation report name`);
    }
  }
}

function phaseError(error, details) {
  const completed = [...(details.completedArtifacts ?? []), ...(error.completedArtifacts ?? [])];
  const message = [
    `Pipeline phase ${details.phase} failed: ${error.message}`,
    `Inventory: ${details.inventoryCommitted ? `${details.inventoryPath} (committed)` : "not committed"}`,
    `Scan report: ${details.scanReportPath ?? "not completed"}`,
    `Tracker changed: ${details.trackerChanged ? "yes" : "no"}`,
    `Completed artifacts: ${completed.length ? completed.join(", ") : "none"}`,
    `Resume: ${details.resumeCommand}`
  ].join("\n");
  const wrapped = new Error(message, { cause: error });
  Object.assign(wrapped, {
    phase: details.phase,
    phases: details.phases,
    inventoryCommitted: details.inventoryCommitted,
    inventoryPath: details.inventoryPath,
    scanReportPath: details.scanReportPath,
    trackerChanged: details.trackerChanged,
    completedArtifacts: completed,
    resumeCommand: details.resumeCommand
  });
  return wrapped;
}

function resolvePipelinePaths(options, reportsDirectory, now) {
  const profilePath = projectPath(options.profile ?? "config/profile.yml");
  const trackerPath = projectPath(options.tracker ?? "data/tracker.jsonl");
  const trackerReportPath = projectPath(options.trackerOutput ?? join(reportsDirectory, "tracker.md"));
  const trackerViewPath = projectPath(options.trackerHtmlOutput ?? join(reportsDirectory, "tracker.html"));
  const scanReportPath = join(reportsDirectory, reportFilename(now));
  return { profilePath, trackerPath, trackerReportPath, trackerViewPath, scanReportPath };
}

async function pipelinePreflight({ configPath, sources, inventoryPath, reportsDirectory, providerRunsPath, pipeline }) {
  const { profilePath, trackerPath, trackerReportPath, trackerViewPath, scanReportPath } = pipeline;
  const { profile } = await loadEvaluationProfile(profilePath, { requireTrackerView: true });
  const sourceInputs = Object.fromEntries(sources
    .filter((source) => source.path)
    .map((source, index) => [`source${index + 1}`, projectPath(source.path)]));
  const protectedPaths = { config: configPath, profile: profilePath, inventory: inventoryPath, ...sourceInputs };
  const outputPaths = {
    tracker: trackerPath, providerRuns: providerRunsPath, scanReport: scanReportPath,
    trackerReport: trackerReportPath, trackerView: trackerViewPath
  };
  await assertOutputsNotNestedUnderInputs(protectedPaths, outputPaths, "Pipeline output path is unsafe");
  await prepareDirectories([
    reportsDirectory, dirname(inventoryPath), dirname(trackerPath),
    dirname(trackerReportPath), dirname(trackerViewPath), dirname(providerRunsPath)
  ]);
  await assertSafeOutputPaths(
    protectedPaths,
    outputPaths,
    "Pipeline output path is unsafe"
  );
  await rejectReservedEvaluationPaths(reportsDirectory, {
    config: configPath, profile: profilePath, inventory: inventoryPath, ...sourceInputs,
    tracker: trackerPath, providerRuns: providerRunsPath, scanReport: scanReportPath,
    trackerReport: trackerReportPath, trackerView: trackerViewPath
  });
  return { ...pipeline, profile, sourceInputs };
}

export async function runScan(options = {}) {
  const now = new Date(options.now ?? Date.now()).toISOString();
  const phases = {
    scan: "skipped", evaluate: "skipped", tracker_sync: "skipped", tracker_report: "skipped"
  };
  let configPath;
  let config;
  let region;
  let sources;
  let inventoryPath;
  let validate;
  let existing;
  let cacheDir;
  let providerRunsPath;
  let reportsDirectory;
  let pipeline = null;
  try {
    configPath = projectPath(options.config ?? "config/home-ops.yml");
    config = await loadConfiguration(configPath);
    const regionId = config.region ?? "uy-montevideo";
    const regionPath = projectPath(`regions/${regionId.replace(/^.*\//, "")}.yml`);
    if (!(await exists(regionPath))) throw new Error(`Unknown region: ${regionId}`);
    region = await loadYaml(regionPath);
    await validateRegion(region, ROOT);
    sources = resolveSources(options, config);
    if (sources.length === 0) throw new Error("No sources configured. Use --input or add entries under sources in config/home-ops.yml");
    inventoryPath = projectPath(options.inventory ?? config.inventory ?? "data/listings.jsonl");
    validate = await createListingValidator(join(ROOT, "schemas/listing.schema.json"));
    existing = await readInventory(inventoryPath);
    existing.forEach(validate);
    cacheDir = projectPath(options.cacheDir ?? config.cache_dir ?? "data/cache/providers");
    providerRunsPath = projectPath(options.providerRuns ?? config.provider_runs ?? "data/provider-runs.jsonl");
    reportsDirectory = projectPath(options.reportsDir ?? config.reports_dir ?? "reports");
    if (options.evaluateAndTrack) {
      pipeline = resolvePipelinePaths(options, reportsDirectory, now);
      pipeline = await pipelinePreflight({
        configPath, sources, inventoryPath, reportsDirectory, providerRunsPath, pipeline
      });
    }
  } catch (error) {
    if (!options.evaluateAndTrack) throw error;
    throw phaseError(error, {
      phase: "preflight", phases, inventoryCommitted: false, inventoryPath,
      scanReportPath: null, trackerChanged: false,
      resumeCommand: scanResumeCommand(options, {
        configPath: configPath ?? projectPath(options.config ?? "config/home-ops.yml"), inventoryPath,
        reportsDirectory, cacheDir, providerRunsPath, ...pipeline, now
      })
    });
  }

  const scanFailure = (error, { inventoryCommitted = false, scanReportPath = null, completedArtifacts = [] } = {}) => {
    if (!pipeline) return error;
    phases.scan = "failed";
    return phaseError(error, {
      phase: "scan", phases, inventoryCommitted, inventoryPath,
      scanReportPath, trackerChanged: false, completedArtifacts,
      resumeCommand: scanResumeCommand(options, {
        configPath, inventoryPath, reportsDirectory, cacheDir, providerRunsPath,
        profilePath: pipeline.profilePath, trackerPath: pipeline.trackerPath,
        trackerReportPath: pipeline.trackerReportPath, trackerViewPath: pipeline.trackerViewPath, now
      })
    });
  };

  let providerResult;
  try {
    const { providers, warnings } = await loadProviders(PROVIDERS_DIR);
    for (const warning of warnings) process.stderr.write(`home-ops provider: ${warning}\n`);
    providerResult = await runProviders(sources, {
      providers,
      now,
      cacheDir,
      resolvePath: projectPath,
      fetchImpl: options.fetchImpl,
      sleep: options.sleep,
      random: options.random,
      lookup: options.lookup,
      clock: options.clock,
      limiter: new Map()
    });
  } catch (error) {
    throw scanFailure(error);
  }
  const diagnostics = providerResult.diagnostics;
  const normalized = [];

  for (const batch of providerResult.batches) {
    try {
      const candidates = batch.listings.map((raw) => normalizeListing(raw, region, now));
      candidates.forEach(validate);
      normalized.push(...candidates);
    } catch (error) {
      batch.diagnostic.status = "failed";
      batch.diagnostic.count = 0;
      batch.diagnostic.error = errorDiagnostic(new ProviderParseError(
        `Provider output failed canonical validation: ${error.message}`,
        { cause: error }
      ));
    }
  }

  const successful = diagnostics.filter((diagnostic) => diagnostic.status === "success");
  const sourceStatuses = new Map();
  for (let index = 0; index < sources.length; index += 1) {
    const source = sources[index];
    const id = String(source.id ?? source.provider ?? `${source.type ?? "source"}-${index + 1}`);
    const key = source.provider ?? source.id ?? source.type;
    const diagnostic = diagnostics.find((entry) => entry.id === id);
    if (!sourceStatuses.has(key)) sourceStatuses.set(key, []);
    sourceStatuses.get(key).push(diagnostic?.status ?? "failed");
  }
  const successfulProviders = new Set([...sourceStatuses.entries()]
    .filter(([, statuses]) => statuses.length > 0 && statuses.every((status) => status === "success"))
    .map(([key]) => key));
  const incomingIds = new Set(normalized.map((listing) => listing.id));
  const absentListingIds = existing
    .filter((listing) => successfulProviders.has(listing.source.provider) && !incomingIds.has(listing.id))
    .map((listing) => listing.id);
  try {
    await appendProviderRuns(providerRunsPath, now, diagnostics);
  } catch (error) {
    throw scanFailure(error);
  }

  if (successful.length === 0) {
    const report = renderReport({ now, region, touched: [], duplicateGroups: [], diagnostics });
    let reportPath;
    try {
      reportPath = await writeReport(reportsDirectory, now, report);
    } catch (error) {
      throw scanFailure(error);
    }
    const error = new Error(`All enabled sources failed. Inventory was not modified. Report: ${reportPath}`);
    if (!pipeline) throw error;
    throw scanFailure(error, { scanReportPath: reportPath, completedArtifacts: [reportPath] });
  }

  let listings;
  let touched;
  try {
    ({ listings, touched } = mergeInventory(existing, normalized, now));
    const staleAfterDays = Number(config.freshness?.stale_after_days ?? region.freshness?.stale_after_days ?? 45);
    if (!Number.isFinite(staleAfterDays) || staleAfterDays < 0) throw new Error("freshness.stale_after_days must be a non-negative number");

    for (const listing of listings) listing.freshness = applyFreshness(listing, now, staleAfterDays);
    assignDuplicateGroups(listings);
    listings.forEach(validate);
    await writeInventory(inventoryPath, listings);
  } catch (error) {
    throw scanFailure(error);
  }

  const touchedSet = new Set(touched);
  const touchedListings = listings.filter((listing) => touchedSet.has(listing.id));
  const groups = Map.groupBy(listings.filter((listing) => listing.duplicate.group_id), (listing) => listing.duplicate.group_id);
  const duplicateGroups = [...groups.values()].filter((group) => group.some((listing) => touchedSet.has(listing.id)));
  const report = renderReport({ now, region, touched: touchedListings, duplicateGroups, diagnostics });
  let reportPath;
  try {
    reportPath = await writeReport(reportsDirectory, now, report);
  } catch (error) {
    throw scanFailure(error, { inventoryCommitted: true });
  }

  phases.scan = "success";
  const scanResult = { now, inventoryPath, reportPath, listings, touched: touchedListings, diagnostics };
  if (!pipeline) return { ...scanResult, phases };

  const completedArtifacts = [reportPath];
  let evaluations;
  let reportPaths;
  try {
    const evaluate = options.evaluateListingsImpl ?? evaluateListings;
    evaluations = await evaluate({
      listings, profile: pipeline.profile, now, profilePath: pipeline.profilePath, inventoryPath
    });
    reportPaths = await writeEvaluationSet(reportsDirectory, evaluations, {
      protectedPaths: {
        config: configPath, profile: pipeline.profilePath, inventory: inventoryPath,
        ...pipeline.sourceInputs, tracker: pipeline.trackerPath, providerRuns: providerRunsPath
      },
      otherOutputs: {
        scanReport: reportPath, trackerReport: pipeline.trackerReportPath,
        trackerView: pipeline.trackerViewPath
      }
    });
    completedArtifacts.push(...reportPaths.flatMap(({ jsonPath, markdownPath }) => [jsonPath, markdownPath]));
    phases.evaluate = "success";
  } catch (error) {
    phases.evaluate = "failed";
    throw phaseError(error, {
      phase: "evaluate", phases, inventoryCommitted: true, inventoryPath,
      scanReportPath: reportPath, trackerChanged: false, completedArtifacts,
      resumeCommand: `${command(["npm", "run", "evaluate", "--", "--profile", pipeline.profilePath,
        "--inventory", inventoryPath, "--tracker", pipeline.trackerPath,
        "--reports-dir", reportsDirectory, "--now", now])} && ${trackerReportCommand(pipeline, inventoryPath, now)}`
    });
  }

  let trackerSync;
  try {
    trackerSync = await syncTrackerEvaluations({
      trackerPath: pipeline.trackerPath, inventoryPath, profilePath: pipeline.profilePath,
      listings, evaluations, now, absentListingIds
    });
    phases.tracker_sync = "success";
  } catch (error) {
    phases.tracker_sync = "failed";
    throw phaseError(error, {
      phase: "tracker_sync", phases, inventoryCommitted: true, inventoryPath,
      scanReportPath: reportPath, trackerChanged: Boolean(error.trackerChanged), completedArtifacts,
      resumeCommand: `${command(["npm", "run", "tracker", "--", "sync", "--profile", pipeline.profilePath,
        "--inventory", inventoryPath, "--tracker", pipeline.trackerPath, "--now", now])} && ${trackerReportCommand(pipeline, inventoryPath, now)}`
    });
  }

  let trackerReport;
  try {
    trackerReport = await writeTrackerArtifacts({
      now, trackerPath: trackerSync.trackerPath, inventoryPath, records: trackerSync.records,
      listings, evaluations, profile: pipeline.profile, reportPath: pipeline.trackerReportPath,
      viewPath: pipeline.trackerViewPath,
      maxAgeDays: config.freshness?.report_max_age_days,
      evaluationReports: evaluationReportLinks(evaluations, reportPaths, dirname(pipeline.trackerReportPath))
    });
    completedArtifacts.push(pipeline.trackerReportPath, pipeline.trackerViewPath);
    phases.tracker_report = "success";
  } catch (error) {
    phases.tracker_report = "failed";
    throw phaseError(error, {
      phase: "tracker_report", phases, inventoryCommitted: true, inventoryPath,
      scanReportPath: reportPath, trackerChanged: trackerSync.changed, completedArtifacts,
      resumeCommand: trackerReportCommand(pipeline, inventoryPath, now)
    });
  }

  return {
    ...scanResult,
    phases,
    phaseResults: {
      scan: { inventoryPath, reportPath, count: touchedListings.length },
      evaluate: { count: evaluations.length, reportPaths },
      tracker_sync: {
        trackerPath: trackerSync.trackerPath, added: trackerSync.added,
        removed: trackerSync.removed, candidates: trackerSync.candidates,
        count: trackerSync.records.length, changed: trackerSync.changed
      },
      tracker_report: { reportPath: trackerReport.reportPath, viewPath: trackerReport.viewPath }
    },
    evaluations,
    evaluationReportPaths: reportPaths,
    trackerSync,
    trackerReport
  };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    process.stdout.write(usage());
    return;
  }
  const result = await runScan(args);
  const counts = Object.groupBy(result.touched, (listing) => listing.status);
  process.stdout.write(`Processed ${result.touched.length}: ${counts.new?.length ?? 0} new, ${counts.updated?.length ?? 0} updated, ${counts.unchanged?.length ?? 0} unchanged.\n`);
  process.stdout.write(`Inventory: ${result.inventoryPath}\nReport: ${result.reportPath}\n`);
  if (result.phases.evaluate === "success") {
    process.stdout.write(`Evaluated: ${result.evaluations.length}\n`);
    process.stdout.write(`Tracker sync: ${result.trackerSync.added.length} added, ${result.trackerSync.removed.length} removed, ${result.trackerSync.records.length} tracked.\n`);
    process.stdout.write(`Tracker report: ${result.trackerReport.reportPath}\nTracker view: ${result.trackerReport.viewPath}\n`);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    process.stderr.write(`home-ops scan: ${error.message}\n`);
    process.exitCode = 1;
  });
}
