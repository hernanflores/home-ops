# Provider Fact Enrichment Plan

**Status:** Completed

## Goal

Use structured fields and bounded listing text to recover useful property facts,
especially area and pet policy, while preserving provider isolation, source
compliance, uncertainty, and privacy.

The immediate gap is PROP: category cards omit square footage even though the
listing detail page displays it. The design also establishes rules that each
provider can use for other explicitly stated facts.

## Decisions

- Keep extraction inside each source adapter; do not run a generic prose parser
  over canonical descriptions.
- Prefer structured fields and labeled card facts before requesting detail pages.
- Fetch PROP detail pages during normal PROP scans.
- Treat explicit structured or labeled facts as `reported` provenance.
- Leave unlabeled, ambiguous, contradictory, or semantically different values
  unknown.
- Parse source text in memory and retain only normalized facts and minimal
  sanitized evidence, never full prose or HTML solely for extraction.
- Disable raw response caching for PROP category and detail HTML.

## Non-Goals

- Do not retain contact-bearing descriptions, raw HTML, images, analytics data,
  account data, or owner and broker details.
- Do not infer total area from covered, built, lot, terrace, balcony, or common
  area.
- Do not map one unlabeled square-meter number to multiple canonical fields.
- Do not bypass authentication, CAPTCHA, rate limiting, access denial, or other
  resistance.
- Do not broaden another provider's network scope without a source-specific
  policy review and explicit configuration.

## Provider Audit

Before editing adapters, add a short implementation matrix to `docs/SOURCES.md`
covering each provider's available evidence and approved request scope:

| Provider | Current useful text or structure | Planned action |
|---|---|---|
| Local JSON/CSV | User-supplied fields and descriptions | Normalize explicit aliases; preserve user-provided uncertainty. |
| RSS | Mapped fields, title, description, feed item | Use only source-reviewed mapped fields or bounded phrases. |
| Houzez | Structured property metadata; prose currently excluded | Extend structured metadata mapping before considering prose. |
| InfoCasas | Existing detail response and sanitized facts | Add only explicit structured pet/area facts not already mapped. |
| PROP | Category cards plus newly approved detail requests | Add bounded detail enrichment for area and pet policy. |
| Vignolo | Sanitized feed fields; description excluded | Use safe structured fields only. |
| Casasweb | Whitelisted API fields | Extend whitelist only for documented typed fields. |
| BuscandoCasa | Selected labeled card lines | Extend deterministic labeled parsing where fixtures prove semantics. |
| Zenith | Selected card facts | Extend card parsing only when labels are unambiguous. |
| Montevideo Estate | Selected card facts | Extend card parsing only when labels are unambiguous. |
| Portales del Uruguay | Rendered cards in approved browser scope | Use card facts only unless separately re-onboarded. |

The coding agent must confirm actual fixture and live markup before claiming a
provider supplies either fact. Unknown fields remain unknown when no approved
evidence exists.

## Area Extraction Rules

Recognize a closed source-specific vocabulary and map labels by meaning:

| Source meaning | Canonical field |
|---|---|
| Total area, surface area, total square meters | `area_total_m2` |
| Covered, built, or interior area when the source defines it that way | `area_covered_m2` |
| Lot or land area | No apartment/house total-area mapping without a dedicated canonical field |
| Terrace, balcony, patio, garden, common, or amenity area | No mapping |
| Unlabeled square meters | Unknown |

Parsing must support expected local number formatting, reject zero and negative
values, reject ranges unless the source exposes one exact typed value, and avoid
numbers belonging to prices, addresses, unit identifiers, or contact data.

Retain a bounded evidence object in `_provider_payload`, for example the source
label and normalized numeric value. Do not retain the containing paragraph or
page. The resulting canonical provenance is `reported` because the source
explicitly states the fact; parser confidence is enforced by accepting only
unambiguous labels.

## Pet Policy Extraction Rules

Implement closed positive, negative, and conditional phrase sets per provider
and language. Normalize case, accents, punctuation, and whitespace before
matching. Evaluate negative and conditional phrases before positive keywords.

Examples of meanings, not a universal regex:

| Meaning | Canonical value |
|---|---|
| Explicitly accepts or allows pets | `allowed` |
| Explicitly prohibits or does not accept pets | `not_allowed` |
| Subject to approval, size, species, count, deposit, or building rules | `conditional` |
| Silence, contradiction, unclear language | `unknown` |

Do not match `mascotas` alone. Store only the normalized policy and a short
sanitized evidence label. The canonical and evaluation behavior is defined in
[pet-policy-filter.md](pet-policy-filter.md).

## PROP Detail Enrichment

The existing accepted PROP scope in `docs/SOURCES.md` explicitly says detail
pages are never fetched. Implementation must revise that source decision before
the provider behavior changes.

1. Recheck current robots directives, privacy policy, absence of terms, allowed
   listing paths, and detail-page response behavior.
2. Record that the user selected standard detail enrichment despite the site's
   absent terms, while keeping private personal-use restrictions.
3. Keep the current category URL and listing URL validators; never accept
   arbitrary paths or query parameters.
4. Add a pure `parsePropDetail` function tested against a sanitized fixture.
5. Fetch each retained unique listing URL serially after category parsing.
6. Set `cache: false` explicitly for category and detail requests regardless of
   response headers.
7. Apply the existing minimum interval to all requests, including transitions
   from category to detail pages.
8. Keep retries bounded at the existing maximum and stop on resistance.
9. Limit detail requests to the already bounded `max_listings`; do not fetch
   detail pages for cards discarded by deduplication or the limit.
10. Merge only accepted normalized facts into the card-derived listing.
11. Isolate detail parse and request failures per listing, keep valid card data,
    and report a sanitized warning through provider diagnostics.
12. Ensure `_provider_payload` contains no raw page content or contact data.

The updated documentation must state that a full scan costs category-page
requests plus up to one detail request per retained listing. Preserve maximum
pages, maximum listings, serial execution, and five-second minimum pacing.

## Area Presentation Follow-Up

Some providers report covered area but not total area. Improve tracker and
comparison presentation so a covered-only listing shows a labeled covered-area
value. Do not substitute covered area into `area_total_m2`, ranking,
deduplication, valuation, or a total-area profile criterion.

## Expected Files

- `providers/prop.mjs`
- Other `providers/*.mjs` adapters where existing approved responses expose
  typed facts
- Provider fixtures and `tests/providers/*.test.mjs`
- `scripts/lib/normalize.mjs`
- `scripts/lib/tracker-view.mjs`
- `scripts/lib/comparison-report.mjs` if covered-area display is expanded there
- `templates/config.example.yml`
- `providers/README.md`
- `docs/SOURCES.md`
- `README.md`
- `docs/ROADMAP.md`

## Test Plan

- Add pure parser fixtures for total, covered, lot, terrace, multiple-area,
  malformed, localized-number, missing, and contradictory cases.
- Add pet fixtures for explicit permission, prohibition, conditional permission,
  negation, keyword-only text, silence, and contradictions.
- Surround accepted facts with synthetic phone numbers, emails, contact links,
  agent names, and unrelated numbers; prove none enter canonical output.
- Prove PROP category and detail requests set `cache: false`.
- Prove requests remain serial, paced, capped, deduplicated, and retry-bounded.
- Prove one failed detail request preserves card data and emits a safe warning.
- Prove resistance errors are not bypassed.
- Prove unchanged rescans remain idempotent and fact changes enter history.
- Audit serialized listing records and provider diagnostics for private data.
- Run `npm test` without network access.

## Live Acceptance

Do not perform live acceptance as an implicit part of implementation. Ask for
explicit approval immediately before network access. Once approved, run two
bounded read-only scans against isolated temporary inventory, cache, provider
ledger, and report paths. Confirm stable IDs, unchanged second-pass behavior,
request counts, zero raw HTML cache entries, and absence of contact data. Record
the evidence and date in `docs/SOURCES.md`.

## Acceptance Criteria

- PROP scans enrich retained listings from bounded detail requests without
  retaining arbitrary detail-page content.
- Area values preserve total-versus-covered semantics and provenance.
- Pet values follow the four-state canonical contract without false positive
  keyword matching.
- A provider without approved or unambiguous evidence continues to emit unknown.
- Provider failures remain isolated and all-source behavior remains unchanged.
- Source documentation accurately reflects request scope, limits, retention,
  and acceptance evidence.

## Live Acceptance Evidence

On 2026-09-18 two bounded live scans ran against an isolated temporary
configuration, inventory, cache, provider ledger, and report directory. Scope
was one Montevideo apartment-rental category page limited to two listings.

- Each run made three serial requests (one category page and two detail pages),
  with zero retries, zero cache hits, and no browser navigation. Durations were
  12.234 seconds and 10.869 seconds.
- The first run created two records. The second reported `0 new, 0 updated,
  2 unchanged`, preserving both stable IDs.
- The cache contained only one rate-limit state file; no listing or detail HTML
  was cached.
- The records retained no contact fields, email addresses, phone-shaped values,
  or raw page content. One pet policy was reported as `not_allowed`; the other
  remained `unknown`. No area fact was promoted because the sampled detail
  pages exposed no accepted labeled area value.
