import assert from "node:assert/strict";
import test from "node:test";
import zenith, { parseZenithCategory } from "../../providers/zenith.mjs";

const SOURCE = {
  id: "zenith-apartments-sale",
  type: "zenith",
  url: "https://www.zenithrealestate.com.uy/apartamentos/en-venta/",
  provider: "zenith",
  max_listings: 2,
  max_pages: 2,
  min_interval_ms: 5_000,
  max_retries: 1,
  defaults: { country_code: "UY", admin_area: "Maldonado" },
  compliance: {
    confirmed: true,
    terms_url: "https://www.zenithrealestate.com.uy/",
    reviewed_at: "2026-08-31",
    terms_status: "absent",
    mode: "personal-use",
    risk_acknowledged: true,
    automation_unspecified_acknowledged: true,
    terms_absent_acknowledged: true
  }
};

function card(id, price = "U$S 340.000") {
  return `<div class="latest_properties_single">
    <div class="latest_properties_img"><a href="https://www.zenithrealestate.com.uy/Apartamento/${id}">En Venta</a></div>
    <div class="latest_properties_content"><div class="latest_properties_top_content">
      <h4><a href="https://www.zenithrealestate.com.uy/Apartamento/${id}">Apartamento N° ${id} | Aidy Grill</a></h4>
      <p>Texto de contacto hola@zenithrealestate.com</p>
    </div><div class="latest_properties_bottom_content"><ul>
      <li>3 Dormitorios</li><li>2 Baños</li><li>97 m2</li>
    </ul></div></div><div class="featured_and_price_btn">${price}</div>
  </div>`;
}
function page(cards) { return `<!doctype html><html><body>${cards.join("")}<a href="tel:+59895420900">WhatsApp</a></body></html>`; }

test("Zenith maps category cards and excludes contact-bearing prose", () => {
  const [listing] = parseZenithCategory(page([card("873")]), SOURCE, "2026-08-31T12:00:00.000Z", SOURCE.url);
  assert.deepEqual(listing, {
    ...listing,
    external_id: "873",
    operation: "sale",
    property_type: "apartment",
    price: 340000,
    currency: "USD",
    neighborhood: "Aidy Grill",
    bedrooms: 3,
    bathrooms: 2,
    area_total_m2: 97,
    city: null,
    description: null,
    address: null
  });
  assert.doesNotMatch(JSON.stringify(listing), /hola@|tel:/);
  assert.deepEqual(listing._home_ops_inferred_fields, [
    "property.operation", "property.property_type", "property.location.country_code", "property.location.admin_area"
  ]);
});

test("Zenith paginates with the source pagina parameter and caps results", async () => {
  const requests = [];
  const result = await zenith.fetch({ ...SOURCE, max_listings: 2 }, {
    now: "2026-08-31T12:00:00.000Z",
    async fetchText(url, options) { requests.push({ url, options }); return page([card(requests.length === 1 ? "1" : "2")]); }
  });
  assert.deepEqual(result.listings.map((item) => item.external_id), ["1", "2"]);
  assert.deepEqual(requests.map(({ url }) => url), [SOURCE.url, `${SOURCE.url}?pagina=2`]);
  assert.equal(requests[0].options.cache, false);
});

test("Zenith rejects unsafe category paths and requires absent-terms acknowledgement", async () => {
  assert.throws(() => parseZenithCategory(page([card("1")]), SOURCE, "2026-08-31T12:00:00.000Z", "https://www.zenithrealestate.com.uy/Contacto"), /category path/);
  await assert.rejects(zenith.fetch({ ...SOURCE, compliance: { ...SOURCE.compliance, terms_absent_acknowledged: false } }, { now: "2026-08-31T12:00:00.000Z", fetchText: async () => assert.fail("must not fetch") }), /no terms of use/);
});
