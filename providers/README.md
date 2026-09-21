# Providers

Providers adapt permitted listing sources to raw objects consumed by the
Milestone 1 normalization pipeline.

## Contract

Every non-underscore `*.mjs` file exports a default object:

```js
export default {
  id: "source-type",
  async fetch(source, context) {
    return { listings: [] };
  }
};
```

`context` supplies `now`, `resolvePath`, `fetchText`, `fetchJson`, and a lazy
`renderPage` browser transport. Network
providers must use the context transport so timeouts, HTTPS validation, cache,
rate limiting, retries, secret redaction, and diagnostics remain consistent.

## Source Policy

- Core network providers must work without shared or project-owned credentials.
- Review source terms before enabling a feed and record the review in config.
- Unspecified, ambiguous, or absent terms may be accepted only for private
  personal use with `terms_status`, `risk_acknowledged: true`, conservative
  limits, and source-specific review. This is not permission from the source.
- Public accessibility is not permission to automate.
- Never bypass login, CAPTCHA, rate limits, robots directives, or anti-bot controls.
- Pin request hosts and reject redirects for source-specific providers.
- Bound pagination and pace requests.
- Export pure parsers for fixture-based tests.
- Every ambiguous or absent-terms integration starts disabled. Expressly
  prohibited, authenticated, challenged, or access-denied sources remain unsupported.

## Implemented Providers

- `local-json`: user-provided JSON.
- `local-csv`: user-provided CSV.
- `rss`: zero-key RSS or Atom feeds explicitly approved by the user.
- `houzez`: zero-key WordPress REST listings from Houzez-based agency sites,
  enabled only after a source-specific compliance review. Opt-in sources are
  capped at 25 listings, omit prose, and remove precise coordinates.
- `infocasas`: opt-in personal-use SSR listing extraction from one declared CDE
  sitemap, with strict pacing and limits. Structured contact branches and
  free-form descriptions are omitted because descriptions can contain broker
  or adviser contact details.
- `prop`: opt-in personal-use extraction of PROP category-page cards from one
  declared `/propiedades/{alquilar|comprar}/...` URL, followed by at most one
  uncached detail request per retained card for bounded labeled area and pet
  facts. The site publishes no terms of use, so the adapter additionally
  requires `compliance.terms_absent_acknowledged: true`.
- `vignolo`: opt-in personal-use extraction from Vignolo's public RSS feed.
  Agent entries, author email, descriptions and raw feed caching are excluded.
- `portales-uruguay`: opt-in personal-use Playwright rendering of one public,
  filtered `/es/s/propiedades/...` search. It reads cards only, blocks private
  and third-party routes, opens no detail page, retries zero times, and requires
  the optional Playwright Chromium runtime.
- `casasweb`: opt-in personal-use extraction from Casasweb's documented,
  zero-key property API. Only two pinned Montevideo rental queries are accepted;
  contact branches and raw JSON caching are excluded.
- `buscando-casa`: opt-in personal-use extraction from the two public SSR
  "Últimos 40 ingresos" rental pages. It retains leaf-card facts only, opens no
  detail or contact page, and does not cache raw HTML.
- `zenith`: opt-in personal-use extraction from Zenith category-page cards. It
  requests only exact sale/rent category paths, retains property facts only, and
  does not cache raw HTML or open detail/contact pages.
- `montevideo-estate`: opt-in personal-use extraction from Montevideo Estate
  rental category cards. It requests only exact apartment/house category paths,
  retains sanitized card facts, and does not cache raw HTML or open details.

Files beginning with `_` implement the shared registry, contract, HTTP/browser
transports, runner, and error taxonomy and are never loaded as providers.

Market observations use a separate canonical contract and are not listing
provider output. Current listing asks are synchronized from canonical listings,
and verified closed sales are accepted only through explicit local JSON import.
No network market-evidence provider is currently implemented.
