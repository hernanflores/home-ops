# HomeOps

[![Tests](https://github.com/hernanflores/home-ops/actions/workflows/test.yml/badge.svg)](https://github.com/hernanflores/home-ops/actions/workflows/test.yml)
[![Node.js 22+](https://img.shields.io/badge/node.js-22%2B-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

Local-first, AI-agnostic property search, evaluation, valuation, financing,
and tracking for Codex, Claude Code, OpenCode, and compatible agent CLIs.

HomeOps turns local listing files and approved sources into an auditable
canonical inventory. It detects duplicates, preserves uncertainty, evaluates
properties against a private profile, tracks shortlists, estimates transparent
market ranges, and runs educational financing scenarios—without requiring a
hosted backend, account, or LLM API key.

## Why HomeOps?

- **Private by default:** profiles, configuration, canonical data, and reports
  remain in ignored local paths.
- **Deterministic mechanics:** normalization, deduplication, scoring, valuation,
  financing, and tracker integrity are handled by tested scripts.
- **AI-agnostic:** reasoning workflows are portable Markdown modes shared across
  agent-compatible CLIs.
- **Human-in-the-loop:** HomeOps never contacts brokers, schedules visits,
  submits offers, shares personal data, or applies for financing.
- **Source-compliant:** providers use approved files, feeds, or bounded public
  sources and never bypass access controls.

Project milestones and their task checklists are tracked in
[`docs/ROADMAP.md`](docs/ROADMAP.md).

No account, hosted backend or LLM API key is required for the deterministic
pipeline.

## Quick Start

```bash
git clone https://github.com/hernanflores/home-ops.git
cd home-ops
npm install
cp templates/config.example.yml config/home-ops.yml
cp templates/profile.example.yml config/profile.yml
npm test
```

Try the included sanitized listing fixture:

```bash
npm run scan -- --input templates/listings.example.json --provider example
npm run evaluate -- --json
```

Generated inventory and reports stay under the private `data/` and `reports/`
directories. The fixture is synthetic and uses `example.invalid`; it does not
contact a real property portal.

## Requirements

- Node.js 22 or newer.

## Setup

```bash
npm install
cp templates/config.example.yml config/home-ops.yml
cp templates/profile.example.yml config/profile.yml
```

`config/`, `data/` and `reports/` are private, ignored user paths. See
`DATA_CONTRACT.md` before changing their roles.

## Import One File

JSON input may be an array of listing objects or an object with a `listings`
array:

```bash
npm run scan -- --input /path/to/listings.json --provider saved-search
npm run scan -- --input /path/to/listings.csv --provider portal-export
```

The format is inferred from the extension. Use `--format json` or
`--format csv` to override it. Pet policy may be supplied through the bounded
fields `pet_policy`, `pets_allowed`, `accepts_pets`, or
`features.pet_policy`. Accepted values normalize to `allowed`, `not_allowed`,
`conditional`, or `unknown`; missing or unrecognized values remain `unknown`,
and a generic mention of pets is not treated as permission.

Inventories created before schema version 2 require an explicit migration:

```bash
npm run migrate:listings -- up
# Reversible rollback, if needed:
npm run migrate:listings -- down
```

Add `--inventory <path>` after the direction for a non-default inventory. Both
directions validate their input and output and replace the JSONL file atomically.

## Configured Sources

Edit the private `config/home-ops.yml`:

```yaml
region: uy-montevideo
inventory: data/listings.jsonl
reports_dir: reports
freshness:
  stale_after_days: 45
sources:
  - type: local-json
    path: data/imports/saved-search.json
    provider: saved-search
  - type: local-csv
    path: data/imports/export.csv
    provider: portal-export
```

Then run:

```bash
npm run scan
```

The command prints the canonical inventory and generated report paths.

To run the complete review pipeline after a configured scan, opt in explicitly:

```bash
npm run scan -- --evaluate-and-track
```

This scans configured sources, evaluates every listing in the complete
post-scan canonical inventory once, writes the per-listing evaluation reports,
additively synchronizes non-discarded untracked listings, and rebuilds both
`reports/tracker.md` and `reports/tracker.html`. Existing tracker lifecycle
states are never replaced by evaluation recommendations. Active tracked listings
absent from every successful source for their provider are marked `removed` and
archived; failed or partial providers do not trigger this cleanup. The profile
defaults to `config/profile.yml`, and every phase uses one timestamp.

Use `--profile <path>`, `--tracker <path>`, `--tracker-output <path>`, and
`--tracker-html-output <path>` for pipeline-specific paths. Evaluation reports
and default tracker outputs follow `--reports-dir` or the configured
`reports_dir`. Without `--evaluate-and-track`, scan behavior remains unchanged.
Pipeline preflight validates the profile, HTML price ceiling, and filesystem
identities before provider requests. A failure after inventory commit reports
the failed phase, completed artifacts, whether tracker state changed, and a
standalone resume command instead of claiming rollback.

## Evaluate Property Fit

Edit the private `config/profile.yml` to define hard filters, weighted criteria,
and recommendation thresholds. Criteria are restricted to normalized canonical
fields. Monetary criteria declare their currency because Milestone 3 does not
perform currency conversion.

The primary agent workflow is the `evaluate` mode. Evaluate every canonical
listing or select one stable ID through OpenCode:

```text
/home-ops evaluate
/home-ops evaluate lst_0123456789abcdef
/home-ops-evaluate lst_0123456789abcdef
```

The mode follows `modes/evaluate.md` and invokes the deterministic evaluator.
Evaluating the full inventory also atomically adds every untracked `monitor`,
`visit`, or `prioritize` result to `data/tracker.jsonl` as `watching`. Existing
tracker states are preserved, and evaluating one listing does not synchronize
the tracker.
For direct scripting, testing, or use without an agent, run the backend CLI:

```bash
npm run evaluate
npm run evaluate -- --listing lst_0123456789abcdef
npm run evaluate -- --listing lst_0123456789abcdef --json
```

### Profile Operators

Hard filters and weighted criteria use the same operators:

| Operator | Meaning | Supported fields |
|---|---|---|
| `equals` | Actual value equals the configured value | Text and numeric |
| `one_of` | Actual value equals one member of the configured list | Text only |
| `at_least` | Actual value is greater than or equal to the configured value | Numeric only |
| `at_most` | Actual value is less than or equal to the configured value | Numeric only |

Text comparisons are case-insensitive. Geographic fields also ignore accents,
punctuation, and whitespace differences, so `Cordón` and `Cordon` compare
equally. This is not fuzzy or substring matching: semantic variants must be
declared in the region's alias map, and `Pocitos` remains distinct from
`Pocitos Nuevo`. Each weighted criterion requires a positive `weight`; a
passing criterion earns its full weight and a failing or unknown criterion
earns zero. Monetary fields such as `property.pricing.price` also require
`currency`. Set `allow_inferred: true` explicitly when inferred canonical
evidence may satisfy a criterion.

`property.features.pet_policy` has dedicated semantics for a requirement such
as `equals: allowed`: `allowed` passes, `not_allowed` fails, and `conditional`
or `unknown` stays indeterminate and generates a confirmation question.
Conditional means permission depends on conditions the source did not specify;
it is never promoted to a match. Inferred pet evidence still requires
`allow_inferred: true`.

Hard filters produce `eligible`, `ineligible`, or `indeterminate`. Unknown or
disallowed inferred values never pass. Weighted unknowns earn zero points while
evidence coverage reports how much of the configured score had usable evidence.
`recommendation.discard_below_score` can define a low-fit floor. The floor uses
the maximum possible score (earned weight plus all unknown weight), so missing
evidence cannot by itself cause a discard. A failed hard filter or a maximum
possible score below the floor produces `discard`; otherwise indeterminate
eligibility produces `monitor`, and eligible listings can reach `visit` or
`prioritize` at their configured thresholds. Omitting the floor preserves the
previous hard-filter-only discard behavior. The script deterministically
returns exactly one recommendation: `discard`, `monitor`, `visit`, or
`prioritize`.

## Tracker And Comparison

Tracker state is private canonical data in `data/tracker.jsonl`. Each record
references one canonical listing and preserves lifecycle, availability, notes,
questions, visits and decisions as immutable events. Source price history stays
in `data/listings.jsonl`.

Users normally invoke these workflows through the HomeOps command. The agent
routes the request through `modes/tracker.md` and runs the deterministic scripts
internally:

```text
/home-ops tracker start lst_0123456789abcdef
/home-ops tracker sync
/home-ops tracker shortlist lst_0123456789abcdef
/home-ops tracker status
/home-ops compare lst_0123456789abcdef lst_fedcba9876543210
/home-ops compare shortlist
```

Direct npm commands are the implementation layer. They remain available for
debugging, automation and non-agent CLI use:

```bash
npm run tracker -- start lst_0123456789abcdef
npm run tracker -- sync
npm run tracker -- transition lst_0123456789abcdef --to shortlisted
npm run tracker -- availability lst_0123456789abcdef --to available
npm run tracker -- note lst_0123456789abcdef --text "Review common expenses"
npm run tracker -- question lst_0123456789abcdef --text "Is parking assigned?"
npm run tracker -- answer lst_0123456789abcdef --question evt_0123456789abcdef --text "Reported as optional"
npm run tracker -- visit lst_0123456789abcdef --visited-at 2026-08-20T18:00:00Z --notes "User-recorded visit"
npm run tracker -- decision lst_0123456789abcdef --decision "Keep watching" --reason "Price uncertainty"
npm run tracker:check
npm run tracker -- report
npm run tracker -- report --html
npm run tracker -- serve
```

The forward lifecycle is `watching → shortlisted → contacted → visited →
archived`. `watching` may move directly to `contacted`, any active state may be
archived, and archive is terminal. Availability is tracked independently as
`unknown`, `available`, `reserved`, `unavailable`, or `removed`.
Tracker synchronization is additive and idempotent: it starts missing
non-discarded listings in `watching` but never changes or archives an existing
record.

`reports/tracker.html` is a derived, read-only reading copy of the same data for
someone who will not open a terminal: listings grouped by fit and filterable,
one place in detail, and a per-neighborhood price chart against the profile
ceiling. It is written by `npm run tracker -- report --html`, is self-contained
and offline (no network at runtime), states plainly that it is a snapshot
holding private search data, and has no mutation path. Listings priced in a
currency other than the profile's are kept in their own unranked group and out
of the chart, because HomeOps never converts currencies. Pet policy is visible
on every card and detail page and can be filtered as allowed, conditional, not
allowed, or unknown. That filter combines with lifecycle and neighborhood and
is restored from the URL hash. Unknown remains distinct from prohibited.

`npm run tracker -- serve` starts a separate live view on
`http://127.0.0.1:<assigned-port>/` and prints the exact URL. It uses an
operating-system-assigned port by default; pass `--port <0-65535>` to select
one. The server never accepts a host override and runs until interrupted. Each
active listing has a confirmed Discard action with an optional reason. A
successful discard records one canonical `decision_recorded` event and one
terminal archive transition in a single locked atomic tracker write. Stale
pages return a conflict instead of overwriting newer tracker activity.

The localhost page is current at request time and can mutate only that discard
operation. It uses a per-launch CSRF token, strict same-origin checks, closed
JSON input, no-store responses, and no external runtime resources. It does not
rewrite `reports/tracker.md` or `reports/tracker.html`; those remain explicit,
portable snapshots and may be older until rebuilt.

`reports/tracker.md` is a derived, one-row-per-listing table with lifecycle and
availability state, location, price, evaluation status, score, coverage,
recommendation, warnings, open-question count, last update and links to current
full evaluation reports. Rebuilding it does not modify either canonical JSONL
file; complete tracker event history remains in `data/tracker.jsonl`.

Compare explicit listings or the active shortlist:

```bash
npm run compare -- --listing lst_0123456789abcdef --listing lst_fedcba9876543210
npm run compare -- --shortlist
```

Comparison recomputes evaluations from the current profile and produces
timestamped JSON and Markdown reports. It is a neutral matrix: unknown values
remain unknown, provenance is shown, different currencies are not converted or
ordered, and duplicate source records remain separate.

The `contacted` and `visited` states only record actions reported by the user.
They do not authorize HomeOps to contact anyone, schedule a visit, submit data,
or take another external action.

## Market Valuation

Market evidence is private canonical data in
`data/market-observations.jsonl`. Synchronize current canonical listings as
explicitly typed asking-price observations, then value one subject listing:

```bash
npm run market -- sync
npm run valuation -- --listing lst_0123456789abcdef
npm run valuation -- --listing lst_0123456789abcdef --json
```

The valuation command is read-only. Synchronization is a separate append-only,
idempotent operation: unchanged observations keep stable IDs, while changed
valuation evidence creates a new immutable observation. Earlier observations
remain auditable and are excluded as superseded when a newer observation for
the same listing exists.

Verified closed-sale evidence can be imported from a local JSON array or an
object with an `observations` array:

```bash
npm run market -- import --input /path/to/verified-sales.json
```

Every imported record must explicitly declare
`evidence_type: verified_closed_sale`, include the effective transaction date,
and provide verification metadata and a non-empty evidence reference. HomeOps
never infers a sale from a removed listing, tracker state, or missing data.

The Montevideo baseline compares the same operation, property type, currency,
and exact normalized neighborhood. It applies Q1, median, and Q3 price per m²
to the subject's property-specific area basis. At least five eligible
comparables are required. Asking-price and verified closed-sale ranges remain
separate, no currency conversion or statistical outlier deletion occurs, and
every included or excluded observation is shown with its reason. Configuration
defaults live under `valuation` in the region file; use a private file based on
`templates/valuation.example.yml` with `--config` to override them.

Evidence confidence (`insufficient`, `low`, `medium`, or `high`) describes the
available comparable evidence. It is not a confidence interval or professional
appraisal confidence. Every report includes a non-appraisal disclaimer.

## Financing Scenarios

Financing is an offline, read-only mode for educational simulations. Copy
`templates/financing.example.yml` to the private `config/` directory, edit the
hypothetical scenarios, and run:

```bash
npm run financing -- --config config/financing.yml
npm run financing -- --config config/financing.yml --json
```

Each scenario reports the down payment, loan principal, fixed-rate monthly
installment, total interest, recurring costs, total cash outlay, and any
explicitly supplied currency-exposure conversion. Named scenarios can model
different rates, terms, or down payments for comparison. Values are not live
lender offers, affordability decisions, or financial advice; HomeOps does not
contact lenders or submit financing applications.

## Network Sources

The shared runtime includes these zero-key network adapters:

- `rss`: RSS or Atom property feeds.
- `houzez`: public WordPress REST property endpoints from Houzez-based sites.
- `infocasas`: bounded, opt-in personal-use extraction from one declared
  InfoCasas listing sitemap.
- `prop`: bounded, opt-in personal-use extraction from one declared PROP
  category page, plus uncached detail enrichment for explicitly labeled area
  and pet facts on retained cards.
- `vignolo`: sanitized, uncached extraction from Vignolo's public RSS feed.
- `portales-uruguay`: bounded Playwright rendering of one public filtered
  search, using result cards only.
- `casasweb`: bounded use of Casasweb's documented zero-key API for Montevideo
  apartment or house rentals.
- `buscando-casa`: bounded SSR card extraction from BuscandoCasa's apartment or
  house rental promotion pages, without opening details.
- `zenith`: bounded SSR card extraction from Zenith category pages, without
  opening details or retaining descriptions, images, addresses, or contacts.
- `montevideo-estate`: bounded SSR card extraction from Montevideo Estate's
  Montevideo rental apartment and house categories.

Network sources are disabled until their source-specific terms have been
reviewed and recorded. See `templates/config.example.yml` for configuration and
[`docs/SOURCES.md`](docs/SOURCES.md) for policy and current source research.
Ambiguous or absent terms require `terms_status`, private personal-use mode and
`risk_acknowledged: true`; that opt-in records user risk acceptance, not source
permission. Express prohibitions and access controls remain unsupported.

The runtime uses HTTPS, DNS/private-address checks, host-pinned redirects,
timeouts, response-size limits, private cache, per-host pacing and bounded
retries. A failed source is reported without discarding valid sources. If every
enabled source fails, the inventory is not modified.

`portales-uruguay` uses the optional Playwright dependency and a local Chromium
browser. Install the browser once before enabling that source:

```bash
npx playwright install chromium
```

## Add A Portal

The canonical HomeOps skill can research and onboard a portal URL or discover
candidate portals for a geographic area:

```text
/home-ops-add-source Uruguay, Montevideo, apartments for sale and rent
/home-ops add-source https://portal.example/
```

The workflow reviews official terms, robots rules, APIs, feeds, sitemaps,
privacy, retention, and rate limits before selecting RSS, API, SSR HTML, or
Playwright. It reuses an existing provider where possible, otherwise adds an
isolated adapter with fixtures and hard limits. Initial live acceptance uses one
or two listings and temporary storage; private configuration is activated only
after the user chooses exact geography, operations, property types, and volume.

See `modes/add-source.md` for the complete reusable process. Claude and Codex
route equivalent natural-language requests through the same canonical skill.

## Input Fields

Adapters accept common English and Spanish aliases. Useful fields include:

- Identity: `external_id`, `listing_id`, `id`, `url`.
- Classification: `operation`, `property_type`, `title`, `description`.
- Location: `country_code`, `city`, `neighborhood`/`barrio`, `address`.
- Price: `price`, `currency`, `expenses`/`gastos_comunes`.
- Features: `bedrooms`/`dormitorios`, `bathrooms`, `area_total_m2`,
  `area_covered_m2`, `parking_spaces`.
- Dates: `published_at`.

Unknown fields remain `null` and are listed in `unknown_fields`. Values supplied
by a source are `reported`; URLs observed by the importer are `verified`; region
defaults such as country and currency are marked `inferred`.

## Outputs

- `data/listings.jsonl`: canonical, schema-validated inventory.
- `data/cache/providers/`: private expiring HTTP cache, safe to delete.
- `data/provider-runs.jsonl`: append-only source health ledger.
- `data/market-observations.jsonl`: canonical immutable asking-price and
  explicitly verified closed-sale evidence.
- `reports/scan-<timestamp>.md`: derived scan summary.
- `reports/evaluation-<listing-id>-<timestamp>.json`: structured deterministic
  evaluation.
- `reports/evaluation-<listing-id>-<timestamp>.md`: human-readable evaluation
  with evidence and uncertainty.
- `reports/valuation-<listing-id>-<timestamp>.json`: deterministic comparable
  selection, exclusions, statistics, ranges, and confidence factors.
- `reports/valuation-<listing-id>-<timestamp>.md`: human-readable non-appraisal
  report with all included and excluded evidence.

Stable IDs prefer source identifiers, then normalized URLs, then a conservative
property fingerprint. Exact source records are updated in place with change
history. Cross-source candidates remain separate and receive a duplicate group
with `medium` or `high` confidence.

## Agent Usage

The canonical Agent Skill is `.agents/skills/home-ops/SKILL.md`. OpenCode exposes
`/home-ops`, `/home-ops-evaluate`, `/home-ops-valuation`,
`/home-ops-financing`, and
`/home-ops-add-source`; Claude Code and Codex route equivalent natural-language
requests through the same workflows.

## Regional and Plugin Extensions

Regional files under `regions/` are schema-validated public configuration. The
reference set includes Uruguay country-wide, Montevideo, Buenos Aires, São
Paulo, Santiago, CDMX, and Bogotá. The country-wide Uruguay region deliberately
keeps city unknown. Adding a region means adding a validated YAML file; core
normalization does not contain city-specific branches.

Run the compatibility and plugin contract checks with:

```bash
npm run compatibility
npm run plugin:check
```

Plugins are disabled by default. Public manifests declare capabilities,
least-privilege permissions, allowed network hosts, and credential names only.
Private activation belongs in ignored `config/plugins.yml`; HomeOps does not
install or execute third-party plugin code as part of the core workflow. See
[`plugins/README.md`](plugins/README.md) and the templates under `templates/`.

## Tests

```bash
npm test
```

The offline suite covers profile and evaluation schema validation, deterministic
hard filters, weighted scores, evidence coverage, evaluation reports, regional
normalization, URL cleanup, freshness, cross-source duplicate detection,
idempotent re-imports, price change history, provider isolation, RSS/Atom,
  Houzez, Vignolo RSS sanitization, Portales del Uruguay rendered-card parsing,
  Casasweb API mapping, BuscandoCasa legacy-encoding SSR card parsing,
conditional browser transport, cache, rate limits, response bounds,
request-level cache exclusion, InfoCasas SSR parsing, PROP card parsing and
pagination, contact-data and precise-coordinate exclusion,
secret redaction, SSRF defenses, immutable market evidence, comparable
selection, quantiles, evidence separation, valuation reports, and canonical
data immutability.

## Milestone Boundary

This release supports local JSON/CSV, approved and personal-use opt-in RSS/Atom
and Houzez sources,
deterministic private-profile evaluation, event-backed tracking, deterministic
comparable-based valuation, and educational financing scenarios, plus
  opt-in personal-use InfoCasas, PROP, Vignolo, Portales del Uruguay, Casasweb,
  and BuscandoCasa providers. InfoCasas and BuscandoCasa use server-rendered
  HTML, Casasweb uses its documented API, and Portales del Uruguay uses
  Playwright because its public cards render client-side. Ambiguous and absent
terms remain undetermined rather than permitted, require explicit risk
acknowledgement, and never override login, CAPTCHA, rate limits, robots
directives, source prohibitions, or anti-bot controls.
