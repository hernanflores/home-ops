import assert from "node:assert/strict";
import test from "node:test";
import casasweb, { parseCasaswebResponse } from "../../providers/casasweb.mjs";

const NOW = "2026-08-28T12:00:00.000Z";
const SOURCE = {
  id: "casasweb-montevideo-apartments",
  type: "casasweb",
  provider: "casasweb",
  url: "https://api.casasweb.com/propiedades?contrato=A&tipo=a&depto=1&dorm=2&garaje=1",
  max_listings: 2,
  min_interval_ms: 5_000,
  max_retries: 1,
  defaults: { country_code: "UY", city: "Montevideo" },
  compliance: {
    confirmed: true,
    terms_url: "https://casasweb.com/terminos",
    reviewed_at: "2026-08-28",
    terms_status: "ambiguous",
    mode: "personal-use",
    risk_acknowledged: true
  }
};

function record(ref = "CW123456", overrides = {}) {
  return {
    ref,
    fechaMod: "2026-08-27T20:00:00",
    titulo: "Apartamento luminoso con garaje",
    Departamento: "Montevideo",
    Zona: "Cordón",
    precioA: "42500",
    MonA: "$U",
    expensas: 5500,
    dorms: "2",
    banos: 1,
    garaje: "Si",
    cantVehiculos: 1,
    areaEdificada: "64.5",
    tipo: "Apartamento",
    inmobiliaria: "Synthetic Realty",
    agente: "Synthetic Agent",
    celAgente: "099 123 456",
    Resumen: "Llame al 099 123 456",
    foto: "https://images.example.test/private.jpg",
    ...overrides
  };
}

test("Casasweb maps only declared API facts and marks query/default fields inferred", () => {
  const [listing] = parseCasaswebResponse([record()], SOURCE, NOW);
  assert.deepEqual({
    external_id: listing.external_id,
    url: listing.url,
    published_at: listing.published_at,
    operation: listing.operation,
    property_type: listing.property_type,
    title: listing.title,
    description: listing.description,
    country_code: listing.country_code,
    admin_area: listing.admin_area,
    city: listing.city,
    neighborhood: listing.neighborhood,
    price: listing.price,
    currency: listing.currency,
    expenses: listing.expenses,
    bedrooms: listing.bedrooms,
    bathrooms: listing.bathrooms,
    parking_spaces: listing.parking_spaces,
    area_covered_m2: listing.area_covered_m2
  }, {
    external_id: "CW123456",
    url: "https://casasweb.com/CW123456",
    published_at: null,
    operation: "rent",
    property_type: "apartment",
    title: "Apartamento luminoso con garaje",
    description: null,
    country_code: "UY",
    admin_area: "Montevideo",
    city: "Montevideo",
    neighborhood: "Cordón",
    price: 42500,
    currency: "UYU",
    expenses: 5500,
    bedrooms: 2,
    bathrooms: 1,
    parking_spaces: 1,
    area_covered_m2: 64.5
  });
  assert.equal(listing.area_total_m2, undefined);
  assert.deepEqual(listing._home_ops_inferred_fields, [
    "property.operation",
    "property.property_type",
    "property.location.country_code",
    "property.location.city"
  ]);
});

test("Casasweb excludes contact branches and nulls contact-bearing titles", () => {
  const [listing] = parseCasaswebResponse([
    record("CW7", { titulo: "Apartamento, WhatsApp 099 123 456" })
  ], SOURCE, NOW);
  assert.equal(listing.title, null);
  const serialized = JSON.stringify(listing);
  assert.doesNotMatch(serialized, /Synthetic Realty|Synthetic Agent|099 123 456|private\.jpg|Resumen|celAgente/);
  assert.deepEqual(Object.keys(listing._provider_payload), [
    "ref", "fecha_mod", "title", "admin_area", "neighborhood", "price", "currency",
    "expenses", "bedrooms", "bathrooms", "parking_spaces", "area_covered_m2"
  ]);
});

test("Casasweb maps currencies as pairs and preserves unusable or non-positive values as unknown", () => {
  const listings = parseCasaswebResponse([
    record("CW1", { MonA: "U$S", precioA: 900, areaEdificada: 0, cantVehiculos: null, garaje: "No" }),
    record("CW2", { MonA: "EUR", precioA: 900, expensas: -1, dorms: -1, areaEdificada: -5 })
  ], SOURCE, NOW);
  assert.deepEqual([listings[0].price, listings[0].currency], [900, "USD"]);
  assert.equal(listings[0].area_covered_m2, null);
  assert.equal(listings[0].parking_spaces, 0);
  assert.deepEqual([listings[1].price, listings[1].currency], [null, null]);
  assert.equal(listings[1].expenses, null);
  assert.equal(listings[1].bedrooms, null);
  assert.equal(listings[1].area_covered_m2, null);
});

test("Casasweb derives house taxonomy from tipo=c and keeps first duplicate ref", () => {
  const houseSource = { ...SOURCE, url: SOURCE.url.replace("tipo=a", "tipo=c") };
  const listings = parseCasaswebResponse([
    record("CW10", { titulo: "First", tipo: "Casa" }),
    record("CW10", { titulo: "Second", tipo: "Casa" }),
    record("CW11", { tipo: "Casa" })
  ], houseSource, NOW);
  assert.deepEqual(listings.map((item) => item.external_id), ["CW10", "CW11"]);
  assert.equal(listings[0].title, "First");
  assert.equal(listings[0].property_type, "house");
});

test("Casasweb accepts documented syndicated CWTKA references", () => {
  const [listing] = parseCasaswebResponse([record("CWTKA8454315")], SOURCE, NOW);
  assert.equal(listing.external_id, "CWTKA8454315");
  assert.equal(listing.url, "https://casasweb.com/CWTKA8454315");
});

test("Casasweb accepts bare TKA references", () => {
  const [listing] = parseCasaswebResponse([record("TKA7919965")], SOURCE, NOW);
  assert.equal(listing.url, "https://casasweb.com/TKA7919965");
});

test("Casasweb skips and reports a bad record but fails when none or the taxonomy is wrong", async () => {
  const run = (records) => casasweb.fetch(SOURCE, { now: NOW, fetchJson: async () => records });
  const result = await run([record("123"), record("CW2")]);
  assert.deepEqual(result.listings.map((item) => item.external_id), ["CW2"]);
  assert.match(result.warnings[0], /record 1/);
  await assert.rejects(run([record("123")]), /supported CW reference/);
  await assert.rejects(run([record("CW1"), record("CW2", { tipo: "Casa" })]), /taxonomy/);
});

test("Casasweb rejects hosts, paths, fragments, unknown, duplicate, and malformed query values", async () => {
  const context = { now: NOW, fetchJson: async () => assert.fail("must not fetch") };
  const invalid = [
    "https://casasweb.com/propiedades?contrato=A&tipo=a&depto=1",
    "https://api.casasweb.com/other?contrato=A&tipo=a&depto=1",
    "https://api.casasweb.com/propiedades?contrato=A&tipo=a&depto=1#top",
    "https://api.casasweb.com/propiedades?contrato=A&tipo=a&depto=1&page=2",
    "https://api.casasweb.com/propiedades?contrato=A&tipo=a&tipo=c&depto=1",
    "https://api.casasweb.com/propiedades?contrato=V&tipo=a&depto=1",
    "https://api.casasweb.com/propiedades?contrato=A&tipo=x&depto=1",
    "https://api.casasweb.com/propiedades?contrato=A&tipo=a&depto=2",
    "https://api.casasweb.com/propiedades?contrato=A&tipo=a&depto=1&dorm=2x",
    "https://api.casasweb.com/propiedades?contrato=A&tipo=a&depto=1&privado=true"
  ];
  for (const url of invalid) await assert.rejects(casasweb.fetch({ ...SOURCE, url }, context));
});

test("Casasweb rejects malformed response containers and records", () => {
  assert.throws(() => parseCasaswebResponse({}, SOURCE, NOW), /must be an array/);
  assert.throws(() => parseCasaswebResponse([null], SOURCE, NOW), /must be objects/);
  assert.throws(() => parseCasaswebResponse([record("123")], SOURCE, NOW), /supported CW reference/);
  assert.throws(() => parseCasaswebResponse([record("CW1", { dorms: "two" })], SOURCE, NOW), /dorms is malformed/);
  assert.throws(() => parseCasaswebResponse([record("CW1", { Departamento: [] })], SOURCE, NOW), /Departamento must be/);
  assert.throws(() => parseCasaswebResponse([record("CW1", { Departamento: "Maldonado" })], SOURCE, NOW), /taxonomy/);
  assert.throws(() => parseCasaswebResponse([record("CW1", { tipo: "Casa" })], SOURCE, NOW), /taxonomy/);
  assert.throws(() => parseCasaswebResponse(Array.from({ length: 51 }, (_, index) => record(`CW${index}`)), SOURCE, NOW), /more than 50/);
});

test("Casasweb performs one uncached JSON request and caps deduplicated listings", async () => {
  const requests = [];
  const result = await casasweb.fetch(SOURCE, {
    now: NOW,
    async fetchJson(url, options) {
      requests.push({ url, options });
      return [record("CW1"), record("CW1", { titulo: "duplicate" }), record("CW2"), record("CW3")];
    }
  });
  assert.deepEqual(result.listings.map((item) => item.external_id), ["CW1", "CW2"]);
  assert.deepEqual(requests, [{ url: SOURCE.url, options: { cache: false } }]);
});

test("Casasweb requires ambiguous compliance and conservative volume, pacing, and retry settings", async () => {
  const context = { now: NOW, fetchJson: async () => [] };
  await assert.rejects(casasweb.fetch({ ...SOURCE, compliance: { ...SOURCE.compliance, confirmed: false } }, context), /compliance.confirmed/);
  await assert.rejects(casasweb.fetch({ ...SOURCE, compliance: { ...SOURCE.compliance, terms_status: "compatible" } }, context), /terms_status: ambiguous/);
  await assert.rejects(casasweb.fetch({ ...SOURCE, compliance: { ...SOURCE.compliance, risk_acknowledged: false } }, context), /risk_acknowledged/);
  await assert.rejects(casasweb.fetch({ ...SOURCE, max_listings: 26 }, context), /from 1 to 25/);
  await assert.rejects(casasweb.fetch({ ...SOURCE, max_listings: 1.5 }, context), /from 1 to 25/);
  await assert.rejects(casasweb.fetch({ ...SOURCE, min_interval_ms: 4_999 }, context), /at least 5000/);
  await assert.rejects(casasweb.fetch({ ...SOURCE, max_retries: 2 }, context), /from 0 to 1/);
});
