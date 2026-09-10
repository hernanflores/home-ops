# HomeOps Architecture

HomeOps is organized around a local canonical inventory and small deterministic
operations:

```text
Local files / approved sources
              |
          providers
              |
       normalization + validation
              |
       data/listings.jsonl
          /       |       \
     evaluate  valuation  financing
          \       |       /
          tracker + derived reports
```

The `data/` inventory, tracker, and market-observation ledger are canonical
user-owned files. Markdown and JSON reports under `reports/` are derived and
can be rebuilt. The AI layer consumes deterministic script output; it does not
reimplement calculations in prose.

Derived reports render in Markdown and JSON. The tracker can additionally
render a read-only HTML reading copy at `reports/tracker.html` for someone
who will not open a terminal. It is a rendering of the same deterministic
output as `reports/tracker.md`, produced in the same evaluation pass, and is
never a second source of truth.
The HTML copy is generated when the tracker runs with `--html`.

`npm run scan -- --evaluate-and-track` composes the same operations in process.
Before provider requests it resolves private inputs and outputs, validates the
profile and tracker-view ceiling, creates report directories, and rejects
filesystem aliases involving canonical inputs, the provider ledger, or derived
outputs. After scan commits the inventory and scan report, one stable-ID-ordered
evaluation set feeds per-listing reports, locked additive tracker
synchronization, and both tracker renderers. All phases receive the same
timestamp. Standalone evaluate and tracker commands delegate to these shared
operations.

The pipeline is deliberately not a cross-file transaction. An all-source
failure leaves inventory unchanged and skips derived phases. Once inventory is
committed, a later failure preserves completed canonical state and artifacts;
the structured phase error identifies the failed phase, tracker mutation state,
completed paths, and a standalone resume command.

`npm run tracker -- serve` is a separate loopback-only live projection. It
rebuilds the same tracker view model in memory from canonical listings, tracker
events, and the profile on each request, without writing derived reports. Its
only mutation is a composite discard operation: one decision event and one
terminal archive transition are validated, replayed, and atomically persisted
under the existing tracker lock. A per-launch CSRF token, exact Host and Origin
checks, closed JSON body, no-store responses, and restrictive browser headers
keep the HTTP surface local and narrow. Static HTML contains no mutation
controls or API request code.

## Boundaries

- `providers/` adapts permitted source formats and cannot alter canonical
  storage directly.
- `scripts/` owns normalization, identifiers, deduplication, scoring, market
  statistics, financing formulas, and integrity checks.
- `modes/` describes portable agent workflows.
- `regions/` contains public, schema-validated regional defaults.
- `config/`, `data/`, and `reports/` are private and ignored by Git.
- `plugins/` defines optional contracts; plugins are disabled by default and
  are not loaded by the core workflow.
- `site/` is a public static landing page. It contains no user data and is
  not part of the tool. Its pages load Google Fonts from
  `fonts.googleapis.com` and `fonts.gstatic.com`, the only external runtime
  dependency in the shipped surface and a deliberate exception to the
  local-first principle.
- `.github/` holds continuous integration and the site deployment workflow.

Every external action remains human-approved. Network providers must use the
shared bounded transport and must not bypass logins, CAPTCHAs, robots rules,
rate limits, or source restrictions.
