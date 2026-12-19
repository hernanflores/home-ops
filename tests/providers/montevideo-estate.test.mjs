import assert from "node:assert/strict";
import test from "node:test";
import provider, { parseMontevideoEstateCategory } from "../../providers/montevideo-estate.mjs";

const SOURCE = {
  type: "montevideo-estate",
  url: "https://montevideo.estate/es/montevideo/alquiler/apartamentos",
  provider: "montevideo-estate",
  max_listings: 2,
  max_pages: 2,
  min_interval_ms: 5000,
  max_retries: 1,
  defaults: { country_code: "UY" },
  compliance: {
    confirmed: true,
    terms_url: "https://montevideo.estate/info/termsofuse",
    reviewed_at: "2026-08-31",
    terms_status: "ambiguous",
    mode: "personal-use",
    risk_acknowledged: true,
    authorization_acknowledged: true
  }
};

function card(id, price = "$ 34,000", href = `/es/montevideo/apartamento-pocitos-${id}`) {
  return `<div class="listing-style7">
    <div class="list-thumb-img" role="img" aria-label="Apartamento en alquiler en Pocitos"></div>
    <div class="list-content">
    <div class="list-price"><span>${price}</span><span class="list-market"><i></i></span></div>
    <h5 class="list-title"><a href="${href}">
      <span class="list-facts"><span aria-label="2 dormitorios"><i class="flaticon-bed"></i><b>2</b></span><span aria-label="1 baño"><i class="flaticon-shower"></i><b>1</b></span><span aria-label="60 m²"><i class="flaticon-expand"></i><b>60</b> m²</span></span>
      <span class="list-kind">Apartamento<span class="list-op"> en alquiler</span></span></a></h5>
    <p class="list-place">Pocitos, Montevideo</p>
  </div></div>`;
}
function page(cards) { return `<html><body>${cards.join("")}<a href="mailto:contact@example.com">Contacto</a></body></html>`; }

test("maps rental card facts and omits contact-bearing fields", () => {
  const [listing] = parseMontevideoEstateCategory(page([card("109884")]), SOURCE, "2026-08-31T12:00:00.000Z", SOURCE.url);
  assert.equal(listing.external_id, "109884");
  assert.equal(listing.operation, "rent");
  assert.equal(listing.property_type, "apartment");
  assert.equal(listing.neighborhood, "Pocitos");
  assert.equal(listing.title, "Apartamento en alquiler en Pocitos");
  assert.equal(listing.price, 34000);
  assert.equal(listing.currency, "UYU");
  assert.equal(listing.bedrooms, 2);
  assert.equal(listing.bathrooms, 1);
  assert.equal(listing.area_total_m2, 60);
  assert.equal(listing.description, null);
  assert.equal(listing.address, null);
  assert.doesNotMatch(JSON.stringify(listing), /contact@example\.com|mailto:/);
});

test("parses USD and rejects non-listing links", () => {
  const listings = parseMontevideoEstateCategory(page([
    card("100", "U$S 1'500"),
    card("101", "$ 20,000", "https://example.test/not-a-listing-101")
  ]), SOURCE, "2026-08-31T12:00:00.000Z", SOURCE.url);
  assert.equal(listings.length, 1);
  assert.equal(listings[0].currency, "USD");
  assert.equal(listings[0].price, 1500);
});

test("paginates, disables cache, and enforces authorization and limits", async () => {
  const requests = [];
  const result = await provider.fetch(SOURCE, {
    now: "2026-08-31T12:00:00.000Z",
    async fetchText(url, options) { requests.push({ url, options }); return page([card(String(requests.length))]); }
  });
  assert.deepEqual(result.listings.map((item) => item.external_id), ["1", "2"]);
  assert.deepEqual(requests.map(({ url }) => url), [SOURCE.url, `${SOURCE.url}/2`]);
  assert.equal(requests[0].options.cache, false);
  await assert.rejects(provider.fetch({ ...SOURCE, compliance: { ...SOURCE.compliance, authorization_acknowledged: false } }, { now: SOURCE.compliance.reviewed_at, fetchText: async () => assert.fail("must not fetch") }), /authorization acknowledgement/);
});
