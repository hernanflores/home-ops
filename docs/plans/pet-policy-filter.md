# Pet Policy Filter Plan

**Status:** Completed

## Goal

Represent whether a listing permits pets as canonical evidence, use that evidence
in deterministic profile evaluation, and make it filterable in tracker views.

## Decisions

- Add `property.features.pet_policy` with the values `allowed`, `not_allowed`,
  `conditional`, and `unknown`.
- An explicit `allowed` value passes a profile requirement for pets.
- An explicit `not_allowed` value fails that requirement.
- `conditional` and `unknown` produce an `unknown` criterion outcome so the user
  is prompted to confirm the policy.
- Silence never implies permission or prohibition.
- Provider text may supply pet-policy evidence only through bounded,
  provider-specific extraction described in
  [provider-fact-enrichment.md](provider-fact-enrichment.md).
- Expose pet policy in both the portable static tracker view and the interactive
  localhost tracker view.

## Scope

- Migrate persisted canonical listing records to a schema that includes pet
  policy.
- Normalize pet policy and retain provenance.
- Add pet policy to profile hard filters and weighted criteria.
- Implement the selected conditional-policy evaluation semantics.
- Display and filter pet policy in tracker views.
- Document configuration, unknown handling, and migration.

## Non-Goals

- Do not guess pet permission from property type, neighborhood, or silence.
- Do not treat a generic occurrence of `mascotas` as positive evidence.
- Do not add arbitrary regular expressions or free-text profile criteria.
- Do not contact an owner or broker to resolve an unknown or conditional policy.
- Do not add provider-side search parameters in this milestone.

## Canonical Model And Migration

The repository has persisted schema-version-1 listings, so the change must not
make existing `data/listings.jsonl` unreadable without an explicit migration
path. Complete the roadmap's schema-migration prerequisite before changing the
canonical schema.

1. Define listing schema version 2 with required
   `property.features.pet_policy`.
2. Add a deterministic v1-to-v2 migration that sets existing records to
   `pet_policy: unknown`.
3. Add `property.features.pet_policy: unknown` to provenance when no evidence
   exists.
4. Add `property.features.pet_policy` to `unknown_fields` without duplicating an
   existing entry.
5. Preserve IDs, source metadata, timestamps, duplicate groups, history, and
   `original` exactly.
6. Provide a tested rollback transformation that removes only the new field and
   its associated unknown/provenance entries.
7. Write through a temporary file and atomic rename; never partially rewrite the
   canonical inventory.
8. Require an explicit migration command rather than silently rewriting private
   data during report generation.

Document the exact migration command after the implementation names the script.
Scan and evaluation commands should detect schema version 1 and return that
instruction instead of a generic schema-validation failure.

## Normalization

Update normalization so every newly scanned listing receives one pet-policy
value. Accept only a closed set of provider output aliases and normalize them to
the canonical values. Unknown or invalid source values must remain `unknown` or
fail the provider batch; they must never be coerced to `allowed`.

Provenance rules:

- Structured source fields and explicit source statements are `reported`.
- A user-verified import may be `verified` when the import format supports that
  provenance explicitly.
- Ambiguous interpretation is not retained as a pet-policy value.
- Missing evidence is `unknown`.

Add pet policy to inventory change tracking so a later source change records the
old and new canonical values in listing history.

## Evaluation Semantics

Add `property.features.pet_policy` to the profile schema's allowed fields. Keep
the current operators; a typical requirement is:

```yaml
hard_filters:
  - id: pets
    label: Pets explicitly allowed
    field: property.features.pet_policy
    operator: equals
    value: allowed
```

Pet policy needs dedicated criterion handling rather than ordinary string
comparison:

| Actual value | Outcome for `equals: allowed` |
|---|---|
| `allowed` | `pass` |
| `not_allowed` | `fail` |
| `conditional` | `unknown` |
| `unknown` | `unknown` |

The `conditional` result reason must state that approval depends on unspecified
conditions. Both conditional and unknown outcomes should generate a confirmation
question in the evaluation report. Inferred pet evidence, if ever introduced,
continues to follow `allow_inferred`; provider text extraction should normally be
reported only when the source statement is explicit.

## Tracker Views

Add pet policy to each tracker view item and render a plain-language value in
cards and detail pages. Add filter controls for:

- Any policy
- Allowed
- Conditional
- Not allowed
- Unknown

The client filter must combine with existing lifecycle and neighborhood filters.
Persist the selection in the URL hash using the existing closed-state parsing
pattern. Unknown must remain a distinct visible category and must not be grouped
with `not_allowed`.

Server-render all listing content and policy labels so the static HTML remains
useful with JavaScript disabled. JavaScript may enhance filtering but must not be
required to read the policy.

## Expected Files

- `schemas/listing.schema.json`
- `schemas/profile.schema.json`
- `scripts/lib/normalize.mjs`
- `scripts/lib/inventory.mjs`
- `scripts/lib/evaluate.mjs`
- `scripts/lib/tracker-view.mjs`
- `scripts/lib/tracker-view-assets.mjs`
- `templates/profile.example.yml`
- A versioned listing migration script and focused tests
- `tests/scan.test.mjs`
- `tests/evaluate.test.mjs`
- `tests/tracker-view.test.mjs`
- Provider tests for every adapter that emits pet evidence
- `DATA_CONTRACT.md`
- `README.md`
- `modes/evaluate.md`
- `modes/tracker.md`
- `docs/ROADMAP.md`

## Test Plan

- Migrate representative schema-version-1 inventories and validate every result.
- Prove migration is idempotent and rollback preserves all unrelated bytes or
  parsed values.
- Cover missing fields, malformed values, duplicate unknown-field entries, and
  interrupted writes.
- Cover all four pet-policy values in hard and weighted criteria.
- Prove `conditional` is indeterminate, not pass or fail, for an allowed-pets
  requirement.
- Prove `not_allowed` fails and `unknown` cannot be promoted to a match.
- Cover inferred provenance with and without `allow_inferred`.
- Cover static tracker rendering, combined filters, URL-hash restoration, and
  no-JavaScript readability.
- Prove existing evaluation recommendations remain unchanged when no pet
  criterion is configured.
- Run `npm test` after deterministic behavior changes.

## Acceptance Criteria

- Every schema-version-2 listing has a valid canonical pet-policy value and
  provenance.
- Existing private inventories have an explicit, reversible migration path.
- A profile can require explicit pet permission without treating conditional or
  missing information as a match.
- Tracker views can filter each policy state without hiding the distinction
  between unknown and prohibited.
- Provider evidence remains auditable without retaining arbitrary listing prose.
- Documentation and roadmap status match shipped behavior.
