import assert from "node:assert/strict";
import test from "node:test";
import vignolo, { parseVignoloFeed, parseVignoloPrice } from "../../providers/vignolo.mjs";

const SOURCE = {
  id: "vignolo-uruguay",
  type: "vignolo",
  url: "https://www.inmobiliariavignolo.com/portal/rss.php",
  provider: "vignolo",
  max_listings: 2,
  min_interval_ms: 5_000,
  max_retries: 1,
  defaults: { country_code: "UY" },
  compliance: {
    confirmed: true,
    terms_url: "https://www.inmobiliariavignolo.com/",
    reviewed_at: "2026-08-27",
    terms_status: "absent",
    mode: "personal-use",
    risk_acknowledged: true
  }
};

function feed(items) {
  return `<?xml version="1.0"?><rss version="2.0"><channel>
    <title>InmobiliariaVignolo.com</title>
    <managingEditor>private@example.test</managingEditor>
    ${items.join("\n")}
  </channel></rss>`;
}

function item(id, title, category = "Latest Property Listings") {
  return `<item>
    <title><![CDATA[${title}]]></title>
    <link>https://www.inmobiliariavignolo.com/portal/viewlisting.php?id=${id}</link>
    <description><![CDATA[Llame al 099 123 456]]></description>
    <pubDate>Thu, 27 Aug 2026 17:17:45 -0300</pubDate>
    <author>agent@example.test</author><category>${category}</category>
  </item>`;
}

test("Vignolo keeps property facts while excluding agents and contact-bearing branches", () => {
  const listings = parseVignoloFeed(feed([
    item(338, "BUENA CASA EN PLAYA MANSA (USD 590,000)"),
    item(1, "Enrique Vignolo", "Latest Realtors / Agents")
  ]), SOURCE, "2026-08-27T20:00:00.000Z");
  assert.equal(listings.length, 1);
  assert.equal(listings[0].external_id, "338");
  assert.equal(listings[0].property_type, "house");
  assert.equal(listings[0].price, 590000);
  assert.equal(listings[0].currency, "USD");
  assert.equal(listings[0].published_at, null);
  assert.equal(listings[0].description, null);
  assert.doesNotMatch(JSON.stringify(listings), /private@example|agent@example|099 123 456/);
});

test("Vignolo parses supported prices and preserves unknown prices", () => {
  assert.deepEqual(parseVignoloPrice("Casa (USD 590,000)"), { price: 590000, currency: "USD" });
  assert.deepEqual(parseVignoloPrice("Casa (UYU 2.500.000)"), { price: 2500000, currency: "UYU" });
  assert.deepEqual(parseVignoloPrice("Consulte"), { price: null, currency: null });
});

test("Vignolo fetch disables raw feed caching and enforces limits", async () => {
  const requests = [];
  const context = {
    now: "2026-08-27T20:00:00.000Z",
    async fetchText(url, options) {
      requests.push({ url, options });
      return feed([item(338, "Casa (USD 590,000)"), item(337, "Chacra (USD 120,000)"), item(336, "Casa (USD 89,000)")]);
    }
  };
  const result = await vignolo.fetch(SOURCE, context);
  assert.equal(result.listings.length, 2);
  assert.equal(requests[0].options.cache, false);
  await assert.rejects(vignolo.fetch({ ...SOURCE, max_listings: 26 }, context), /from 1 to 25/);
  await assert.rejects(vignolo.fetch({ ...SOURCE, min_interval_ms: 1000 }, context), /at least 5000/);
  await assert.rejects(vignolo.fetch({ ...SOURCE, max_retries: 2 }, context), /cannot exceed 1/);
});

test("Vignolo rejects unexpected feed and listing URLs", async () => {
  const context = { now: "2026-08-27T20:00:00.000Z", fetchText: async () => assert.fail("must not fetch") };
  await assert.rejects(vignolo.fetch({ ...SOURCE, url: "https://example.test/rss.php" }, context), /feed must be/);
  assert.throws(
    () => parseVignoloFeed(feed([item(1, "Casa (USD 1)").replace("viewlisting.php", "viewuser.php")]), SOURCE,
      "2026-08-27T20:00:00.000Z"),
    /unexpected listing URL/
  );
});
