# Scan, Evaluate, And Track Pipeline Plan

**Status:** Completed

## Goal

Add one opt-in scan command that imports configured sources, evaluates the full
canonical inventory, synchronizes eligible untracked listings, and generates
the Markdown and HTML tracker views without successive user commands or repeated
evaluation passes.

## Command Interface

Add the boolean flag:

```bash
npm run scan -- --evaluate-and-track
```

Support these pipeline-specific path overrides:

```text
--profile <path>
--tracker <path>
--tracker-output <path>
--tracker-html-output <path>
```

When explicit outputs are absent, derive evaluation and tracker artifacts from
`--reports-dir` or `config.reports_dir`. Preserve current scan defaults when the
flag is absent.

## Decisions

- The flag runs the full pipeline over every canonical listing, not only records
  touched by the latest scan.
- It writes per-listing evaluation artifacts, additively synchronizes the
  tracker, and generates both tracker Markdown and HTML.
- Evaluate each canonical listing once per pipeline run and reuse the validated
  results in synchronization and report rendering.
- Use one timestamp for all pipeline phases and derived artifacts.
- Never replace an existing tracker lifecycle state with an evaluation
  recommendation.
- Preflight private inputs and output-path safety before network scanning.
- If a failure occurs after inventory commit, report the completed scan and the
  failed later phase explicitly; do not imply rollback occurred.

## Non-Goals

- Do not make full-pipeline behavior the default.
- Do not evaluate only new or updated records.
- Do not shell out to `npm run evaluate` or `npm run tracker` from the scan
  process.
- Do not archive a tracked listing when its current recommendation is `discard`.
- Do not make report generation the canonical source of tracker state.
- Do not attempt a cross-file transaction across inventory, tracker, and reports.

## Refactoring Design

The current top-level commands independently load profile and inventory and can
evaluate the same listing multiple times. Extract the smallest reusable
operations needed to compose them in process:

1. Load and validate an evaluation profile and its semantic constraints.
2. Evaluate a validated listing collection once in stable ID order.
3. Validate each evaluation result.
4. Write evaluation reports from supplied evaluations.
5. Synchronize a tracker from supplied evaluations under the existing tracker
   lock.
6. Generate tracker Markdown and optional HTML from supplied listings,
   evaluations, tracker records, and profile.

Keep CLI parsing and user-facing output in the existing entry points. Existing
`runEvaluate`, `runTrackerSync`, and `runTrackerReport` APIs should delegate to
the shared operations so their standalone behavior remains unchanged.

The synchronization operation must continue to add only untracked evaluations
whose recommendation is not `discard`. It must replay and validate tracker
integrity before and after applying changes and atomically write only when records
were added.

## Preflight

When `--evaluate-and-track` is set, complete these checks before provider network
requests:

- Resolve profile, inventory, tracker, report directory, tracker Markdown, and
  tracker HTML paths.
- Load and validate the profile.
- Validate the tracker HTML requirement for one usable currency-qualified price
  ceiling, or replace that implementation restriction with a separately tested
  graceful no-chart state before enabling the pipeline.
- Ensure outputs cannot alias inventory, tracker, profile, provider ledger, each
  other, or another canonical input by filesystem identity.
- Confirm report directories can be created without writing report files yet.
- Validate boolean and value-bearing CLI options with unknown-option rejection.

Preflight should not require the inventory to exist on a first scan. Validation
of listing contents occurs after the scan creates or merges the inventory.

## Pipeline Phases

Execute these phases in order:

1. `preflight`: resolve and validate configuration and safe paths.
2. `scan`: run providers, append diagnostics, normalize listings, merge and
   atomically persist inventory, then write the scan report.
3. `evaluate`: evaluate the complete post-scan inventory once and write current
   per-listing evaluation artifacts.
4. `tracker_sync`: add non-discarded untracked listings under the tracker lock.
5. `tracker_report`: render Markdown and HTML from the same evaluation set and
   timestamp.

If every enabled provider fails, retain current behavior: write the scan failure
report, leave inventory unchanged, and skip all later phases.

If at least one provider succeeds, the inventory is canonical once phase 2
commits. A later failure must produce an error containing:

- The successful inventory and scan-report paths.
- The failed phase name.
- Whether tracker canonical state changed.
- Which derived artifacts, if any, were completed.
- A safe standalone command that can resume the failed derived work.

Do not delete completed artifacts or revert canonical state to simulate a
transaction.

## Return And CLI Output

Extend the programmatic result with a stable phase summary such as:

```json
{
  "phases": {
    "scan": "success",
    "evaluate": "success",
    "tracker_sync": "success",
    "tracker_report": "success"
  }
}
```

Use `success`, `failed`, or `skipped`, and retain structured paths and counts for
each phase. The normal CLI output should print the existing scan summary first,
then evaluation count, tracker additions, tracker report path, and HTML view
path.

## Configuration

Do not require new configuration keys for the opt-in flag. Command-line defaults
are:

- Profile: `config/profile.yml`
- Tracker: `data/tracker.jsonl`
- Evaluation reports: configured reports directory
- Tracker Markdown: `<reports-dir>/tracker.md`
- Tracker HTML: `<reports-dir>/tracker.html`

Document CLI overrides. If later persistent configuration is desired, plan it
separately rather than adding duplicate path precedence in this change.

## Expected Files

- `scripts/scan.mjs`
- `scripts/evaluate.mjs`
- `scripts/tracker.mjs`
- A focused shared evaluation or orchestration module under `scripts/lib/`
- `tests/scan.test.mjs`
- `tests/evaluate.test.mjs`
- `tests/tracker.test.mjs`
- `tests/tracker-view.test.mjs`
- `modes/scan.md`
- `modes/evaluate.md`
- `modes/tracker.md`
- `README.md`
- `docs/ARCHITECTURE.md`
- `docs/ROADMAP.md`

## Test Plan

- Prove flag absence preserves scan-only behavior and does not read the profile
  or mutate the tracker.
- Prove a successful full pipeline writes inventory, scan report, all evaluation
  reports, additive tracker state, tracker Markdown, and tracker HTML.
- Instrument evaluation to prove each listing is evaluated once.
- Prove all artifacts share the supplied deterministic timestamp.
- Prove unchanged rescans add no tracker events and produce deterministic results.
- Prove existing watching, shortlisted, contacted, visited, and archived records
  retain their lifecycle states.
- Prove untracked `discard` recommendations get evaluation reports but are not
  added to the tracker.
- Prove partial provider success proceeds to all later phases.
- Prove all-source failure skips all later phases and leaves canonical files
  unchanged.
- Prove missing or invalid profiles and unsafe output aliases fail before provider
  requests.
- Prove custom inventory, tracker, reports, profile, and output paths stay
  consistent across every phase.
- Prove a post-scan report failure identifies the committed inventory rather than
  claiming the scan failed atomically.
- Run `npm test`.

## Acceptance Criteria

- One documented command performs the complete scan-to-tracker workflow.
- Standalone scan, evaluate, tracker sync, and tracker report commands preserve
  their shipped behavior.
- No listing is evaluated more than once during an integrated run.
- Tracker synchronization remains additive, locked, validated, and idempotent.
- Failure output distinguishes canonical commits from failed derived work.
- Private path ownership and output identity protections remain intact.
