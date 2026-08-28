import assert from "node:assert/strict";
import test from "node:test";
import buscandoCasa, { parseBuscandoCasaPage, parseBuscandoCasaPrice } from "../../providers/buscando-casa.mjs";

const NOW = "2026-08-28T12:00:00.000Z";
const SOURCE = {
  id: "buscando-casa-apartments",
  type: "buscando-casa",
  url: "https://www.buscandocasa.com/bc/0_promocion.asp?promo=1",
  provider: "buscando-casa",
  max_listings: 2,
  min_interval_ms: 5_000,
  max_retries: 1,
  defaults: { country_code: "UY" },
  compliance: {
    confirmed: true,
    terms_url: "https://www.buscandocasa.com/",
    reviewed_at: "2026-08-28",
    terms_status: "absent",
    mode: "personal-use",
    risk_acknowledged: true
  }
};

function card(label, overrides = {}) {
  const values = {
    href: `https://${label}.ver.uy/`,
    taxonomy: "Apartamento en alquiler",
    title: "Apartamento luminoso",
    price: "$ 35.500",
    location: "Cordón | Montevideo",
    features: "2 dormitorios | 1 baño",
    area: "55 m2 cubiertos | 63 m2 totales",
    date: "Publicado 27/08/2026",
    ...overrides
  };
  return `<div id="div_inmuebles">
    <a href="${values.href}"><img src="https://images.example.test/private.jpg" alt="Foto"></a>
    <div class="operacion-tipo">${values.taxonomy}</div>
    <div class="resumen">${values.title}</div>
    <div class="precio">${values.price}</div>
    <div class="ubicacion">${values.location}</div>
    <div class="caracteristicas">${values.features}</div>
    <div class="superficie">${values.area}</div>
    ${values.date === null ? "" : `<div class="fecha">${values.date}</div>`}
    <p>Texto libre: llamar 099 123 456 o escribir a broker@example.test</p>
  </div>`;
}

function page(cards) {
  return `<!doctype html><html><body>${cards.join("")}<footer>WhatsApp 098 000 000</footer></body></html>`;
}

function legacyCard(label, taxonomy = "APARTAMENTO ALQUILER") {
  return `<div id="div_inmuebles">
    <a href="https://${label}.ver.uy/">
      <div><img src="ignored.jpg"></div>
      <p style="clear: both;"></p>
      <p>${taxonomy}</p>
      <p>$ 27.000</p>
      <p style="clear: both;"></p>
      <p>La&nbsp;Blanqueada | Montevideo</p>
      <p>Belgrano 2964</p>
      <p>1 dorm. 1 ba&ntilde;o 44m&sup2;<br>22/08/2026</p>
    </a>
  </div>`;
}

test("BuscandoCasa maps promo 1 apartment rentals from selected card fields", () => {
  const [listing] = parseBuscandoCasaPage(page([card("Apto-Cordon")]), SOURCE, NOW);
  assert.equal(listing.external_id, "apto-cordon");
  assert.equal(listing.url, "https://apto-cordon.ver.uy/");
  assert.equal(listing.operation, "rent");
  assert.equal(listing.property_type, "apartment");
  assert.equal(listing.title, "Apartamento luminoso");
  assert.equal(listing.price, 35500);
  assert.equal(listing.currency, "UYU");
  assert.equal(listing.neighborhood, "Cordón");
  assert.equal(listing.city, "Montevideo");
  assert.equal(listing.bedrooms, 2);
  assert.equal(listing.bathrooms, 1);
  assert.equal(listing.area_covered_m2, 55);
  assert.equal(listing.area_total_m2, 63);
  assert.equal(listing.published_at, "2026-08-27T00:00:00.000Z");
  assert.equal(listing.description, null);
  assert.equal(listing.address, null);
  assert.doesNotMatch(JSON.stringify(listing), /private\.jpg|Texto libre|099 123 456|broker@example|WhatsApp/);
});

test("BuscandoCasa maps promo 2 to house rentals and USD variants", () => {
  const source = { ...SOURCE, url: SOURCE.url.replace("promo=1", "promo=2") };
  const [listing] = parseBuscandoCasaPage(page([card("casa-malvin", {
    taxonomy: "Casa en alquiler",
    price: "US$ 1.250",
    location: "Malvín | Montevideo",
    area: "90 m2 construidos",
    date: null
  })]), source, NOW);
  assert.equal(listing.property_type, "house");
  assert.equal(listing.operation, "rent");
  assert.equal(listing.price, 1250);
  assert.equal(listing.currency, "USD");
  assert.equal(listing.area_covered_m2, 90);
  assert.equal(listing.area_total_m2, undefined);
  assert.equal(listing.published_at, null);
  assert.deepEqual(parseBuscandoCasaPrice("USD 900"), { price: 900, currency: "USD" });
  assert.deepEqual(parseBuscandoCasaPrice("U$S 900"), { price: 900, currency: "USD" });
});

test("BuscandoCasa parses the legacy leaf paragraphs without parent-text contamination", () => {
  const [listing] = parseBuscandoCasaPage(page([legacyCard("197APa2964")]), SOURCE, NOW);
  assert.equal(listing.title, "Belgrano 2964");
  assert.equal(listing.neighborhood, "La Blanqueada");
  assert.equal(listing.city, "Montevideo");
  assert.equal(listing.area_covered_m2, 44);
  assert.equal(listing.published_at, "2026-08-22T00:00:00.000Z");
});

test("BuscandoCasa nulls contact-bearing titles and strictly whitelists provider payload", () => {
  const [listing] = parseBuscandoCasaPage(page([card("contact-title", {
    title: "Apartamento, WhatsApp 099 111 222"
  })]), SOURCE, NOW);
  assert.equal(listing.title, null);
  assert.deepEqual(Object.keys(listing._provider_payload).sort(), [
    "area_covered_m2", "area_total_m2", "bathrooms", "bedrooms", "city", "currency",
    "external_id", "neighborhood", "price", "published_at", "title"
  ]);
  assert.doesNotMatch(JSON.stringify(listing), /099 111 222|WhatsApp/);
});

test("BuscandoCasa pins source URLs to the two exact promotion URLs", async () => {
  const context = { now: NOW, fetchText: async () => assert.fail("must not fetch") };
  for (const url of [
    "http://www.buscandocasa.com/bc/0_promocion.asp?promo=1",
    "https://buscandocasa.com/bc/0_promocion.asp?promo=1",
    `${SOURCE.url}#cards`,
    `${SOURCE.url}&ref=test`,
    "https://www.buscandocasa.com:443/bc/0_promocion.asp?promo=1",
    SOURCE.url.replace("promo=1", "promo=3"),
    "https://www.buscandocasa.com/bc/other.asp?promo=1"
  ]) {
    await assert.rejects(buscandoCasa.fetch({ ...SOURCE, url }, context), /source must be exactly|HTTPS/);
  }
});

test("BuscandoCasa rejects listing URLs outside root single-label ver.uy hosts", () => {
  for (const href of [
    "http://valid.ver.uy/",
    "https://ver.uy/",
    "https://two.labels.ver.uy/",
    "https://-bad.ver.uy/",
    "https://bad_.ver.uy/",
    "https://valid.ver.uy/path",
    "https://valid.ver.uy/?ref=x",
    "https://user:pass@valid.ver.uy/",
    "https://example.test/"
  ]) {
    assert.throws(() => parseBuscandoCasaPage(page([card("unused", { href })]), SOURCE, NOW), /listing URL/);
  }
});

test("BuscandoCasa skips malformed and mismatched cards, deduplicates IDs, and rejects unusable pages", () => {
  const listings = parseBuscandoCasaPage(page([
    card("same-id"),
    card("SAME-ID", { title: "Duplicate" }),
    card("wrong-type", { taxonomy: "Casa en alquiler" }),
    card("wrong-operation", { taxonomy: "Apartamento en venta" }),
    card("missing-location", { location: "Montevideo" })
  ]), SOURCE, NOW);
  assert.equal(listings.length, 1);
  assert.equal(listings[0].external_id, "same-id");
  assert.throws(() => parseBuscandoCasaPage("<html><body>Sin resultados</body></html>", SOURCE, NOW), /no property cards/);
  assert.throws(
    () => parseBuscandoCasaPage(page([card("bad", { taxonomy: "Casa en venta" })]), SOURCE, NOW),
    /no usable property records/
  );
  assert.throws(
    () => parseBuscandoCasaPage(page(Array.from({ length: 51 }, (_, index) => card(`listing-${index}`))), SOURCE, NOW),
    /more than 50/
  );
});

test("BuscandoCasa fetches the category once without cache using legacy decoding and caps records", async () => {
  const requests = [];
  const result = await buscandoCasa.fetch(SOURCE, {
    now: NOW,
    async fetchText(url, options) {
      requests.push({ url, options });
      return page([card("one"), card("two"), card("three")]);
    }
  });
  assert.equal(result.listings.length, 2);
  assert.deepEqual(requests, [{
    url: SOURCE.url,
    options: { cache: false, encoding: "windows-1252" }
  }]);
});

test("BuscandoCasa enforces compliance, volume, pacing, and retry limits before fetching", async () => {
  const context = { now: NOW, fetchText: async () => assert.fail("must not fetch") };
  await assert.rejects(buscandoCasa.fetch({ ...SOURCE, max_listings: 0 }, context), /from 1 to 25/);
  await assert.rejects(buscandoCasa.fetch({ ...SOURCE, max_listings: 26 }, context), /from 1 to 25/);
  await assert.rejects(buscandoCasa.fetch({ ...SOURCE, min_interval_ms: 4_999 }, context), /at least 5000/);
  await assert.rejects(buscandoCasa.fetch({ ...SOURCE, max_retries: 2 }, context), /from 0 to 1/);
  await assert.rejects(buscandoCasa.fetch({ ...SOURCE, max_retries: -1 }, context), /from 0 to 1/);
  await assert.rejects(buscandoCasa.fetch({ ...SOURCE, max_retries: 0.5 }, context), /from 0 to 1/);
  await assert.rejects(buscandoCasa.fetch({
    ...SOURCE, compliance: { ...SOURCE.compliance, confirmed: false }
  }, context), /compliance\.confirmed/);
  await assert.rejects(buscandoCasa.fetch({
    ...SOURCE, compliance: { ...SOURCE.compliance, terms_status: "ambiguous" }
  }, context), /requires absent terms/);
  await assert.rejects(buscandoCasa.fetch({
    ...SOURCE, compliance: { ...SOURCE.compliance, mode: "commercial" }
  }, context), /personal-use mode/);
  await assert.rejects(buscandoCasa.fetch({
    ...SOURCE, compliance: { ...SOURCE.compliance, risk_acknowledged: false }
  }, context), /risk_acknowledged/);
});
