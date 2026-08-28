import assert from "node:assert/strict";
import test from "node:test";
import portalesUruguay, { parsePortalesUruguayPage } from "../../providers/portales-uruguay.mjs";

const SEARCH_URL = "https://www.portalesdeluruguay.com.uy/es/s/propiedades/uruguay/casas-cabanas-complejos-apartamentos/venta?seed=20260827";
const SOURCE = {
  id: "portales-uruguay-sale",
  type: "portales-uruguay",
  url: SEARCH_URL,
  provider: "portales-uruguay",
  max_listings: 2,
  max_pages: 1,
  min_interval_ms: 5_000,
  max_retries: 0,
  defaults: { country_code: "UY" },
  compliance: {
    confirmed: true,
    terms_url: "https://www.portalesdeluruguay.com.uy/es/terminos_condiciones",
    reviewed_at: "2026-08-27",
    terms_status: "ambiguous",
    mode: "personal-use",
    risk_acknowledged: true
  }
};

function card(path, title, price = "US 140.000") {
  return `<div class="bg-white rounded-[10px] drop-shadow-sm relative">
    <a href="${path}"><img alt="ignored image"></a>
    <a class="text-accent font-semibold text-xl line-clamp-2" href="${path}">${title}</a>
    <p>Montevideo</p><div>*Venta ${price}</div>
    <p>3 personas 2 dormitorios 1 baño</p>
  </div>`;
}

function page(cards) {
  return `<!doctype html><html><body><article>${cards.join("")}
    <footer>Contacto: 099 123 456, agente@example.test</footer>
  </article></body></html>`;
}

test("Portales del Uruguay maps filtered rendered cards and excludes page contacts", () => {
  const listings = parsePortalesUruguayPage(page([
    card("/es/propiedades/apartamento/apartamento-familiar-Malvin", "Apartamento familiar en Malvín")
  ]), SOURCE, "2026-08-27T20:00:00.000Z", SEARCH_URL);
  assert.equal(listings.length, 1);
  assert.equal(listings[0].external_id, "/es/propiedades/apartamento/apartamento-familiar-Malvin");
  assert.equal(listings[0].operation, "sale");
  assert.equal(listings[0].property_type, "apartment");
  assert.equal(listings[0].price, 140000);
  assert.equal(listings[0].currency, "USD");
  assert.equal(listings[0].description, null);
  assert.doesNotMatch(JSON.stringify(listings), /099 123 456|agente@example\.test|3 personas/);
});

test("Portales del Uruguay ignores action links that share the property URL", () => {
  const path = "/es/propiedades/apartamento/apartamento-familiar-Malvin";
  const html = page([
    card(path, "Apartamento familiar en Malvín").replace(
      "</div>",
      `<a href="${path}">Ver detalle y galería completa</a></div>`
    )
  ]);
  const listings = parsePortalesUruguayPage(html, SOURCE, "2026-08-27T20:00:00.000Z", SEARCH_URL);
  assert.equal(listings.length, 1);
  assert.equal(listings[0].title, "Apartamento familiar en Malvín");
});

test("Portales del Uruguay keeps consulted prices unknown", () => {
  const rentUrl = SEARCH_URL.replace("/venta", "/alquiler-mensual");
  const [listing] = parsePortalesUruguayPage(page([
    card("/es/propiedades/casa/casa-en-la-paloma", "Casa en La Paloma", "Consultar")
      .replace("*Venta", "*Alquiler Mensual")
  ]), { ...SOURCE, url: rentUrl }, "2026-08-27T20:00:00.000Z", rentUrl);
  assert.equal(listing.operation, "rent");
  assert.equal(listing.price, null);
  assert.equal(listing.currency, null);
});

test("Portales del Uruguay recognizes the portal's US$ currency label", () => {
  const [listing] = parsePortalesUruguayPage(page([
    card("/es/propiedades/casa/casa-en-la-paloma", "Casa en La Paloma", "US$ 95.000")
  ]), SOURCE, "2026-08-27T20:00:00.000Z", SEARCH_URL);
  assert.equal(listing.price, 95000);
  assert.equal(listing.currency, "USD");
});

test("Portales del Uruguay deduplicates repeated card links and paginates through rendered pages", async () => {
  const requested = [];
  const result = await portalesUruguay.fetch({ ...SOURCE, max_listings: 3, max_pages: 2 }, {
    now: "2026-08-27T20:00:00.000Z",
    async renderPage(url) {
      requested.push(url);
      return requested.length === 1
        ? page([
          card("/es/propiedades/apartamento/uno", "Apartamento uno"),
          card("/es/propiedades/casa/dos", "Casa dos")
        ])
        : page([
          card("/es/propiedades/casa/dos", "Casa dos"),
          card("/es/propiedades/terreno/tres", "Terreno tres")
        ]);
    }
  });
  assert.deepEqual(result.listings.map((listing) => listing.title), ["Apartamento uno", "Casa dos", "Terreno tres"]);
  assert.equal(new URL(requested[0]).searchParams.has("page"), false);
  assert.equal(new URL(requested[1]).searchParams.get("page"), "2");
});

test("Portales del Uruguay pins filtered public paths and strict browser limits", async () => {
  const context = { now: "2026-08-27T20:00:00.000Z", renderPage: async () => assert.fail("must not render") };
  await assert.rejects(portalesUruguay.fetch({ ...SOURCE, url: "https://example.test/es/s/propiedades/x/y/venta" }, context), /must use/);
  await assert.rejects(portalesUruguay.fetch({ ...SOURCE, url: `${SEARCH_URL}&tracking=yes` }, context), /only permits/);
  await assert.rejects(portalesUruguay.fetch({ ...SOURCE, max_listings: 26 }, context), /from 1 to 25/);
  await assert.rejects(portalesUruguay.fetch({ ...SOURCE, max_pages: 3 }, context), /from 1 to 2/);
  await assert.rejects(portalesUruguay.fetch({ ...SOURCE, min_interval_ms: 1000 }, context), /at least 5000/);
  await assert.rejects(portalesUruguay.fetch({ ...SOURCE, max_retries: 1 }, context), /does not retry/);
});

test("Portales del Uruguay requires the source-specific ambiguous or absent classification", async () => {
  const context = { now: "2026-08-27T20:00:00.000Z", renderPage: async () => assert.fail("must not render") };
  await assert.rejects(portalesUruguay.fetch({
    ...SOURCE,
    compliance: { ...SOURCE.compliance, terms_status: "compatible" }
  }, context), /ambiguous or absent/);
});
