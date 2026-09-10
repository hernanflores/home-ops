# Interactive Tracker Synchronization Plan

**Status:** Completed

## Goal

Provide a local web view where a user can discard a tracked listing and have the
action safely persisted to the canonical event-backed tracker.

Keep `reports/tracker.html` as a portable, self-contained, read-only snapshot.
Add a separate loopback-only server command for mutations because a `file://`
document cannot safely use the Node filesystem or the tracker lock.

## Decisions

- Add a localhost interactive view; do not replace the static HTML artifact.
- A user discard atomically records a `decision_recorded` event with decision
  `discard` and a `state_changed` event to `archived`.
- The discard reason is optional.
- Archive remains terminal; this plan does not add undo or a new `discarded`
  lifecycle state.
- Evaluation recommendation `discard` remains separate from a user decision and
  never automatically archives an existing tracker record.
- Use Node's built-in HTTP server and existing tracker domain/store functions.

## Command Interface

Add:

```bash
npm run tracker -- serve
```

Supported options should include existing tracker, inventory, profile, and time
overrides plus an optional port. The server must always bind to `127.0.0.1`.
Use an ephemeral operating-system-assigned port by default and print the exact
URL. Do not accept a host override.

The command runs until interrupted. It must close cleanly on `SIGINT` and
`SIGTERM` without modifying canonical data.

## Domain Operation

Add one domain-level composite discard operation instead of making two separate
CLI writes:

1. Require an existing tracked record in an active state.
2. Validate an optional non-blank reason with the same bounds as tracker decision
   text.
3. Create a `decision_recorded` event with `{ decision: "discard", reason }`.
4. Apply that event in memory.
5. Create a `state_changed` event from the resulting current state to
   `archived`.
6. Apply both events to one updated aggregate.
7. Replay the aggregate and validate the tracker schema.
8. Return both events and one changed record.

Both events may use the same recording timestamp because event identity includes
the event type and payload. The operation must be deterministic and idempotency
behavior must be explicit. A repeated request against an already archived record
returns a conflict rather than adding another decision.

## Persistence And Concurrency

Handle mutation under `withTrackerLock` and write the tracker once after both
events pass validation. Never edit JSONL directly in the HTTP handler.

Each rendered discard form carries the tracker's current `updated_at` value.
Inside the lock, compare it with the canonical record before mutation. Return
HTTP 409 when the page is stale so a browser cannot overwrite a newer note,
transition, decision, or availability update.

Continue to use atomic temporary-file replacement, source identity checks,
schema validation, and replay-based integrity checks. A server failure before
the final write must leave the tracker unchanged.

## HTTP Surface

Expose the smallest same-origin interface:

```text
GET  /
GET  /listings/:id
POST /api/listings/:id/discard
```

The POST body contains only:

```json
{
  "csrf_token": "per-launch-token",
  "expected_updated_at": "RFC-3339 timestamp",
  "reason": "optional text"
}
```

Do not accept tracker paths, inventory paths, profile paths, event types,
lifecycle destinations, or arbitrary decisions through HTTP input.

Security requirements:

- Bind only to the IPv4 loopback address.
- Generate a cryptographically random per-launch CSRF token.
- Require the token on every mutation.
- Validate `Host` against the bound loopback host and actual port.
- Reject unexpected or absent mutation origins unless tests demonstrate the
  browser sends the exact same-origin value.
- Send no permissive CORS headers.
- Reject mutation through GET, query parameters, redirects, or alternate content
  types.
- Limit request-body size and require JSON.
- Add `Cache-Control: no-store` to pages and API responses containing private
  tracker data.
- Add restrictive content security, frame, referrer, and MIME-sniffing headers.
- Escape all listing and tracker text using the existing server-rendering path.
- Do not load external scripts, styles, fonts, images, or analytics.

## View Behavior

Reuse the current tracker view model and visual language. Add an explicit render
mode so mutation controls and request code appear only in the localhost view.
The generated static `reports/tracker.html` must contain neither controls nor API
URLs.

For every active listing:

- Show a clearly labeled Discard action.
- Require a confirmation step that states the listing will be archived.
- Allow an optional reason.
- Disable repeat submission while the request is active.
- On success, update from the canonical response or reload the canonical page.
- On HTTP 409, explain that tracker state changed and reload before retrying.
- On validation or server failure, preserve the form and show a safe message.

Archived listings show the recorded decision in history but no discard control.
Filtering and detail navigation continue to work. Pet-policy filtering from
[pet-policy-filter.md](pet-policy-filter.md) should be shared by both view modes.

## Report Freshness

A successful interactive mutation updates canonical tracker state only. Do not
silently rewrite `reports/tracker.md` or `reports/tracker.html`, because the
localhost server renders current canonical state and static artifacts are
explicit snapshots. Show that static reports may be older and provide the
existing report command to rebuild them.

## Expected Files

- `scripts/tracker.mjs`
- A focused `scripts/tracker-server.mjs` or server module under `scripts/lib/`
- `scripts/lib/tracker.mjs`
- `scripts/lib/tracker-store.mjs`
- `scripts/lib/tracker-view.mjs`
- `scripts/lib/tracker-view-assets.mjs`
- `tests/tracker.test.mjs`
- `tests/tracker-view.test.mjs`
- A new loopback server integration test
- `modes/tracker.md`
- `README.md`
- `docs/ARCHITECTURE.md`
- `docs/ROADMAP.md`

## Test Plan

- Prove the composite operation appends exactly one discard decision and one
  archive transition in one aggregate update.
- Prove event order, IDs, timestamps, replay, schema validation, and terminal
  archive behavior.
- Prove missing, unknown, already archived, malformed, and stale records are
  rejected without a write.
- Prove optional reason validation and untrusted-text escaping.
- Start the server on an ephemeral port in integration tests and verify it binds
  only to `127.0.0.1`.
- Cover valid mutation, CSRF failure, host failure, origin failure, wrong method,
  wrong content type, oversized body, malformed JSON, and stale `updated_at`.
- Issue concurrent requests and prove the lock prevents lost updates or corrupt
  JSONL.
- Prove no HTTP input can select a filesystem path or arbitrary tracker action.
- Prove all private responses use no-store and restrictive security headers.
- Prove static HTML remains self-contained, network-free, server-rendered,
  read-only, and usable through `file://`.
- Prove localhost HTML contains no external runtime resources.
- Run `npm test`.

## Acceptance Criteria

- A user can discard an active listing in the localhost view and immediately see
  the canonical tracker record archived with an explicit discard decision.
- The two events are validated and persisted in one locked atomic write.
- Stale browser state cannot overwrite newer tracker changes.
- The server exposes no non-loopback listener, permissive cross-origin surface,
  arbitrary action endpoint, or filesystem path input.
- Static tracker HTML preserves every current read-only and offline guarantee.
- Documentation distinguishes canonical state, live localhost rendering, and
  stale derived snapshots.
