# HomeOps Roadmap

This document is the persistent source of truth for milestones and project
tasks. Update checkboxes and status when scope is completed or changed.

Before starting milestone work, review this roadmap and confirm the target
milestone status. Do not advance a completed, blocked, or unapproved milestone
without reconciling its status and scope here first.

## Status Legend

- `Completed`: implemented and verified.
- `In progress`: active implementation work.
- `Planned`: agreed scope, not started.
- `Proposed`: provisional scope requiring review.

## Milestone 1: Local Listing Intake

**Status:** Completed

Build a deterministic local pipeline from user-provided files to an auditable
canonical property inventory.

### Deliverables

- [x] Initialize the Node.js project and test runner.
- [x] Define the system/user data boundary in `DATA_CONTRACT.md`.
- [x] Keep `config/`, `data/`, and `reports/` private and ignored by Git.
- [x] Define and validate the canonical listing JSON Schema.
- [x] Add the initial Uruguay/Montevideo regional configuration.
- [x] Import user-provided JSON and CSV files through isolated providers.
- [x] Normalize identifiers, URLs, dates, prices, currencies, areas, and location.
- [x] Preserve source metadata, original payload, field provenance, and unknowns.
- [x] Persist the canonical inventory atomically in `data/listings.jsonl`.
- [x] Detect exact duplicates and cross-source duplicate candidates.
- [x] Preserve separate source records instead of destructively merging candidates.
- [x] Track updates and price changes with history.
- [x] Classify listing freshness using configurable regional thresholds.
- [x] Generate derived Markdown scan reports.
- [x] Add the canonical Agent Skill and OpenCode, Claude Code, and Codex wrappers.
- [x] Document setup, input fields, commands, and outputs.
- [x] Cover normalization, deduplication, idempotency, freshness, and history with tests.

### Exit Criteria

- [x] Re-importing unchanged data produces no new listings.
- [x] Updating a listing preserves its stable ID and records its changes.
- [x] Every canonical record validates against the schema.
- [x] Every normalized value retains source provenance or an inferred/unknown marker.
- [x] `npm test` passes.
- [x] An end-to-end example produces an inventory and report.

## Milestone 2: Compliant Source Providers

**Status:** Completed

Discover listings from permitted network sources while preserving the same
canonical intake pipeline established in Milestone 1.

Implementation starts with zero-key RSS/Atom feeds and a reusable provider
runtime. Mercado Libre remains excluded from crawling. InfoCasas supplies the
bounded opt-in public-page acceptance source for personal use; its terms leave
that scope unspecified rather than expressly permitting or prohibiting it.

### Deliverables

- [x] Define the provider interface, result contract, and error taxonomy.
- [x] Add provider-level health, diagnostics, and bounded retry behavior.
- [x] Prioritize official APIs, exports, RSS/feeds, and saved-search notifications.
- [x] Add HTTP caching, explicit user agent, timeouts, and rate limiting.
- [x] Evaluate source terms and robots directives before enabling each adapter.
- [x] Add bounded public-page extraction where the scoped use is not prohibited.
- [x] Keep Playwright conditional; no approved source currently requires it.
- [x] Never bypass login, CAPTCHA, anti-bot controls, or access restrictions.
- [x] Store retrieval metadata and enough source evidence for auditing.
- [x] Isolate provider failures so one source cannot abort the complete scan.
- [x] Use recorded fixtures in deterministic tests; keep live checks optional.
- [x] Document supported sources, access method, limitations, and compliance notes.
- [x] Implement zero-key RSS/Atom and Houzez/WordPress providers against fixtures.
- [x] Approve one source-specific live provider and run a bounded read-only acceptance scan.

### Exit Criteria

- [x] At least one structured network provider works end to end against a
      controlled live HTTPS feed.
- [x] At least one scoped public-page provider works end to end.
- [x] Repeated scans respect cache and rate-limit settings.
- [x] Provider failures produce diagnostics without corrupting the inventory.
- [x] No core provider requires shared credentials or a centralized backend.
- [x] `npm test` passes without network access.

Acceptance evidence: on 2026-08-20 the InfoCasas provider completed two bounded
live scans of two listings after excluding contact-bearing descriptions. The
first created both records; the second kept both unchanged. Requests were
serial, raw listing HTML was not cached, no contact branches or descriptions
were persisted, and the 32-test offline suite passed. See `docs/SOURCES.md`.

On 2026-08-20 a second scoped public-page provider, `prop`, was implemented and
accepted the same way against two bounded live scans of one Montevideo category
page. PROP publishes no terms of use, so it does not meet the "genuinely
unspecified" bar InfoCasas met; it was enabled as an explicit user override
recorded in `docs/SOURCES.md` and gated behind a separate
`terms_absent_acknowledged` setting. The offline suite grew to 44 tests.

## Milestone 3: Profile and Property Evaluation

**Status:** Completed

Evaluate canonical listings against a private user profile using deterministic
hard filters and a transparent AI-assisted assessment workflow.

### Deliverables

- [x] Define the private profile template and scoring configuration.
- [x] Implement deterministic hard filters and weighted score calculations.
- [x] Add an `evaluate` mode that consumes script output rather than recalculating it.
- [x] Report eligibility, score breakdown, matches, trade-offs, missing data, and red flags.
- [x] Suggest questions for the owner or broker without contacting them.
- [x] Produce one recommendation: discard, monitor, visit, or prioritize.
- [x] Preserve assumptions, evidence, and uncertainty in each report.
- [x] Add fixtures and evaluation consistency tests.

### Exit Criteria

- [x] Hard-filter and weighted-score results are deterministic and tested.
- [x] Unknown listing fields never become guessed profile matches.
- [x] Every recommendation links back to canonical listing and source evidence.
- [x] No external action occurs without explicit user approval.

Acceptance evidence: on 2026-08-20 the deterministic evaluator added tri-state
hard filters, fixed-maximum weighted scoring with evidence coverage, current
freshness checks, currency-safe comparisons, auditable JSON/Markdown reports,
and one scripted recommendation per canonical record. The 52-test offline suite
passed, including repeatability, inventory immutability, malformed inputs,
future timestamps, unsafe source URLs, and uncertainty preservation.

## Milestone 4: Tracker and Comparison

**Status:** Completed

Track the lifecycle of interesting properties and compare shortlisted options.

### Deliverables

- [x] Define canonical tracker states and valid transitions.
- [x] Track notes, visits, questions, decisions, and listing availability changes.
- [x] Add deterministic tracker update and integrity scripts.
- [x] Compare multiple listings using normalized fields and evaluation results.
- [x] Generate shortlist and status reports from canonical files.
- [x] Preserve history for status and price changes.
- [x] Add untracked non-discarded evaluations to the tracker as watching.
- [x] Render a derived read-only HTML reading copy of the tracker report.

### Exit Criteria

- [x] Invalid state transitions are rejected.
- [x] Rebuilding reports does not alter canonical data.
- [x] Comparisons clearly distinguish unknown values from unfavorable values.
- [x] The HTML view is read-only, self-contained, and offline at runtime.

Acceptance evidence: on 2026-08-20 the event-backed tracker added validated
forward-only lifecycle transitions, independent manual availability, immutable
notes/questions/visits/decisions, atomic locked persistence, replay-based
integrity checks, a stable one-row-per-listing tracker review with linked full evaluations,
and neutral JSON/Markdown comparisons using fresh deterministic evaluations.
Canonical immutability, unknown handling, duplicate warnings, Markdown safety,
concurrent writes, stale-lock recovery and terminal archive behavior are covered
by the offline suite. Full evaluations also perform an additive, idempotent
tracker synchronization while preserving every existing lifecycle state.

On 2026-08-24 a derived read-only HTML tracker view was added at
`reports/tracker.html`, written by `npm run tracker -- report --html` with an
optional `--html-output` path. It renders three screens from the same
evaluation pass as the Markdown report: listings grouped by fit and
filterable, one place in detail, and a per-neighborhood price chart against
the profile ceiling. The page is server-rendered so it works with JavaScript
disabled, is self-contained, opens from `file://`, makes no network request at
runtime, and carries a print stylesheet. Deterministic warning templates are
translated into plain language through a closed vocabulary of six red-flag and
four missing-data shapes; unmatched strings fall through verbatim with the
original text preserved in a tooltip. Score, coverage, eligibility, and field
paths are deliberately withheld from the reader. Listings priced in a currency
other than the profile's form an unranked trailing group excluded from the
chart, because HomeOps never converts currencies. The view has no mutation
path, both artifacts come from one evaluation pass so their timestamps cannot
drift, and the output path reuses the existing filesystem-identity guard so it
cannot overwrite a canonical input, a profile, or the Markdown report. The
offline suite grew to 98 tests.

## Milestone 5: Market Valuation

**Status:** Completed

Estimate a transparent market-value range from comparable listings without
presenting the result as a professional appraisal.

The initial scope produces separate sale asking-value and monthly asking-rent
ranges. Comparable evidence is preserved in a private canonical ledger;
listing asks and explicitly verified closed sales remain separate evidence
classes and are never blended. The baseline uses same-currency records from the
exact normalized neighborhood and property type, property-specific area rules,
median price per square meter, and an interquartile range. Fewer than five
eligible comparables produces `insufficient_evidence`, not an estimate.

### Deliverables

- [x] Define deterministic comparable-selection and normalization inputs.
- [x] Normalize price, currency, area, date, condition, and location where possible.
- [x] Distinguish listing prices from verified closed-sale prices.
- [x] Show all comparables used and excluded, with reasons.
- [x] Produce value ranges, confidence, assumptions, and limitations.
- [x] Add region-specific valuation parameters without changing the core.
- [x] Persist immutable, explicitly typed market observations and idempotently
      synchronize canonical listing asks.
- [x] Keep market evidence synchronization separate from read-only valuation.
- [x] Add deterministic valuation CLI, reports, agent workflow, and offline tests.

### Exit Criteria

- [x] Every estimate is reproducible from stored comparables and configuration.
- [x] Reports include the non-appraisal disclaimer and source limitations.
- [x] Missing transaction data cannot be presented as closed-sale evidence.
- [x] Asking-price and closed-sale ranges are calculated and reported separately.
- [x] Valuation never mutates listings, tracker records, or market observations.

Acceptance evidence: on 2026-08-20 the immutable market-evidence ledger added
content-addressed listing asks, explicit verified closed-sale imports, stable
transaction identity, atomic locked persistence, supersession, duplicate-group
control, same-currency exact-neighborhood selection, property-specific area
bases, deterministic quartile ranges, evidence confidence, and complete
included/excluded JSON and Markdown reports. Asking rents and sale asks are
reported separately from verified transactions; fewer than five comparables
produces no estimate. Unchanged rescans, A-B-A price history, conflicting
transaction evidence, unsafe URLs, zero prices, condition normalization,
concurrent writers, stale-lock recovery, canonical immutability, and report
disclaimers are covered by the 75-test offline suite.

## Milestone 6: Financing Scenarios

**Status:** Completed

Provide deterministic educational financing simulations with explicit regional
assumptions.

### Deliverables

- [x] Define financing assumptions and regional rule configuration.
- [x] Calculate down payment, installment, total cost, and recurring costs.
- [x] Add interest-rate and currency-exposure sensitivity scenarios.
- [x] Compare multiple hypothetical financing options.
- [x] Keep calculations independent from the AI reasoning layer.
- [x] Include educational-use and non-financial-advice disclaimers.

### Exit Criteria

- [x] All calculations are covered by deterministic tests.
- [x] Every result exposes its inputs, formula assumptions, currency, and units.
- [x] No financing application or personal-data submission is initiated.

Acceptance evidence: on 2026-08-24 the financing mode added schema-validated
YAML scenarios, fixed-rate monthly amortization, recurring-cost totals, named
rate/term/down-payment comparisons, explicit supplied currency-exposure
scenarios, JSON and Markdown reports, and a non-financial-advice disclaimer.
The 79-test offline suite passed. The implementation is read-only and does not
contact lenders or submit financing applications.

## Milestone 7: Regional and Plugin Expansion

**Status:** Completed

Make HomeOps straightforward to extend across LATAM while keeping optional
integrations outside the core.

### Deliverables

- [x] Formalize the regional configuration schema and validation.
- [x] Add reference configurations for Buenos Aires, Sao Paulo, Santiago, CDMX,
      and Bogota.
- [x] Define an opt-in plugin manifest and permission model.
- [x] Keep credentials and private plugin configuration in ignored user paths.
- [x] Add compatibility checks for Agent Skills-capable CLIs.
- [x] Document how to add a region, provider, and plugin.
- [x] Add a reusable Agent Skill workflow for geographic portal discovery,
      policy review, provider implementation, and bounded live acceptance.

### Exit Criteria

- [x] A new region can be added without modifying core normalization logic.
- [x] Plugins are disabled by default and require explicit activation.
- [x] Core workflows remain usable without plugins, hosted services, or a
      proprietary model provider.

Acceptance evidence: on 2026-08-24 the shared regional schema and validator
were added, six LATAM reference regions passed validation, and scan, valuation,
and financing validate their active region before use. The plugin manifest and
private activation contracts enforce explicit enablement and least-privilege
grants without loading third-party code. Compatibility checks report Codex,
Claude Code, and OpenCode support with no warnings. The 84-test offline suite
passed; the default plugin check found zero enabled plugins.

On 2026-08-27 source expansion added an explicit personal-use opt-in policy for
ambiguous and absent terms without weakening prohibition or access-control stop
conditions. A sanitized Vignolo RSS adapter, bounded absent/ambiguous Houzez
mode, optional Playwright transport, Portales del Uruguay card adapter, and
country-wide `uy-uruguay` region were implemented. Two isolated live scans
across Vignolo, five Uruguay Houzez endpoints and Portales processed 14 records;
the second kept all 14 unchanged. No contact prose, precise coordinates or false
capital-city fallback was retained, and the 122-test offline suite passed.

On 2026-08-28 source expansion added Casasweb's documented zero-key API and
BuscandoCasa's public SSR rental cards as strict, uncached personal-use opt-in
providers. A clean isolated acceptance created eight records across apartment
and house rental sources; the second pass kept all eight unchanged. All four
sources made one request with zero retries and zero cache hits, no raw response
was retained, and artifact audits found no contact fields, email addresses, or
phone-shaped values. The offline suite passed 141 tests.

On 2026-08-31 Montevideo Estate was added under user-supplied written
authorization for personal use. Its apartment and house rental card scans use
strict uncached HTTP extraction. Two isolated acceptance passes created four
sanitized records, then kept all four unchanged with one request per source,
zero retries, and no contact data retained. The offline suite passed 147 tests.

## Milestone 8: Integrated Review Workflow

**Status:** Completed

Improve the local review loop with canonical pet-policy evidence, bounded
provider fact enrichment, one-command scan postprocessing, and an interactive
loopback tracker view. Implementation scope and acceptance criteria are defined
in the linked plans.

### Plans

- [x] Implement the canonical pet-policy migration, profile criterion, and
      tracker filters in [the pet policy plan](plans/pet-policy-filter.md).
- [x] Extract area and pet facts through source-specific, privacy-preserving
      adapters in [the provider enrichment plan](plans/provider-fact-enrichment.md).
- [x] Add an opt-in one-pass scan, evaluation, tracker synchronization, and view
      pipeline in [the integrated scan plan](plans/scan-evaluate-track-pipeline.md).
- [x] Add safe canonical discard operations through a loopback-only server while
      preserving static HTML in [the tracker synchronization plan](plans/interactive-tracker-sync.md).

### Proposed Exit Criteria

- [x] Pet permission is canonical, provenance-backed, migration-safe, and
      deterministically filterable without treating unknown or conditional data
      as an explicit match.
- [x] Provider enrichment retains only approved normalized facts, preserves area
      semantics, and does not retain contact-bearing source prose or raw pages.
- [x] One opt-in scan command evaluates each listing once, synchronizes the
      tracker additively, and produces both tracker views with explicit phase
      failure reporting.
- [x] A localhost tracker discard records a decision and terminal archive in one
      locked atomic write while the static HTML view remains read-only.
- [x] Offline tests, migration tests, source documentation, architecture
      documentation, and bounded live acceptance evidence required by the plans
      are complete.

Interactive tracker acceptance evidence: the loopback-only server uses a
per-launch CSRF token, exact Host and Origin validation, closed bounded JSON,
restrictive no-store responses, and the shared server-rendered tracker model.
Discard appends one decision and one archive transition under one lock and one
atomic `0600` write; stale and concurrent requests conflict without data loss.
Static HTML remains free of mutation controls and request code. The 163-test
offline suite passed, including real ephemeral-port HTTP and clean SIGTERM
shutdown coverage.

Integrated pipeline acceptance evidence: `npm run scan --
--evaluate-and-track` preflights the profile, HTML ceiling, report directories,
and filesystem identities before providers; commits scan state before one
stable ordered evaluation pass; reuses validated evaluations for locked,
additive tracker synchronization and both tracker views; and reports explicit
phase, artifact, tracker-change, and resume details after post-commit failures.
Tests cover opt-out behavior, custom paths, one timestamp, one evaluation per
listing, unchanged rescans, discard exclusion, partial and total provider
failure, unsafe preflight aliases, CLI validation, and committed-state failure
reporting. The 172-test offline suite passed.

Provider enrichment acceptance evidence: on 2026-09-18 two isolated bounded
PROP scans of two retained apartment listings each made one category request and
two uncached detail requests. The first created two records; the second kept
both unchanged. Both runs had zero retries and zero cache hits, the cache held
only rate-limit state, and artifact audits found no contact data or raw page
content. The sampled detail pages yielded one reported `not_allowed` pet policy;
the other policy and both area values remained unknown when no accepted fact was
available.

## Cross-Cutting Backlog

- [x] Select and add an explicit open-source license.
- [x] Add continuous integration for `npm test`.
- [x] Add contribution and security-reporting documentation.
- [ ] Define safe system-update behavior that never overwrites user-owned paths.
- [x] Add migration tests before changing the canonical listing schema.
- [ ] Add privacy checks preventing personal data from entering public fixtures.
- [x] Keep `README.md`, `DATA_CONTRACT.md`, and this roadmap synchronized with
      shipped behavior.
- [x] Add disabled personal-use opt-in handling for reviewed ambiguous or absent
      source terms while preserving hard stops for prohibitions and resistance.
