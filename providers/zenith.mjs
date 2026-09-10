import { parse } from "parse5";
import { ProviderConfigError, ProviderParseError } from "./_errors.mjs";
import { assertPublicHttpsUrl } from "./_http.mjs";
import { validateCompliance } from "./_compliance.mjs";

const HOST = "www.zenithrealestate.com.uy";
const MAX_LISTINGS_CAP = 25;
const MAX_PAGES_CAP = 5;
const MIN_INTERVAL_MS = 5_000;

const OPERATIONS = { "en-venta": "sale", "en-alquiler": "rent" };
const PROPERTY_TYPES = {
  apartamentos: "apartment", casas: "house", chacras: "land", campos: "land",
  locales: "commercial", oficinas: "commercial", terrenos: "land"
};

function children(node) { return node?.childNodes ?? []; }
function collect(node, predicate, found = []) {
  if (predicate(node)) found.push(node);
  for (const child of children(node)) collect(child, predicate, found);
  return found;
}
function attribute(node, name) { return node?.attrs?.find((item) => item.name === name)?.value ?? null; }
function classes(node) { return String(attribute(node, "class") ?? "").split(/\s+/).filter(Boolean); }
function nodeText(node) {
  if (node?.nodeName === "#text") return node.value ?? "";
  return children(node).map(nodeText).join("");
}
function textOf(node) { return nodeText(node).replace(/\s+/g, " ").trim() || null; }
function normalized(value) { return String(value ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim(); }

function categoryUrl(value) {
  const url = assertPublicHttpsUrl(value);
  if (url.hostname !== HOST || url.hash) throw new ProviderConfigError(`zenith url must use https://${HOST} without a fragment`);
  if (!/^\/(apartamentos|casas|campos|chacras|locales|oficinas|terrenos)\/(en-venta|en-alquiler)\/$/.test(url.pathname)) {
    throw new ProviderConfigError(`zenith category path is not allowed: ${url.pathname}`);
  }
  for (const key of url.searchParams.keys()) {
    if (!["barrio", "dormitorios", "precioMinimo", "precioMaximo", "vista", "orden", "pagina"].includes(key)) {
      throw new ProviderConfigError(`zenith category url contains unsupported query parameter: ${key}`);
    }
  }
  return url;
}

function parsePrice(value) {
  const match = String(value ?? "").replace(/\s+/g, " ").trim().match(/^(U\$S|US\$|USD|\$U?)\s*([\d.,]+)$/i);
  if (!match) return { price: null, currency: null };
  const symbol = match[1].toUpperCase();
  const currency = ["U$S", "US$", "USD"].includes(symbol) ? "USD" : "UYU";
  const price = Number(match[2].replace(/\.(?=\d{3}(\D|$))/g, "").replace(",", "."));
  return Number.isFinite(price) && price >= 0 ? { price, currency } : { price: null, currency: null };
}

function numberFrom(value) {
  const match = String(value ?? "").match(/\d+(?:[.,]\d+)?/);
  if (!match) return null;
  const number = Number(match[0].replace(",", "."));
  return Number.isFinite(number) && number >= 0 ? number : null;
}

function taxonomy(url) {
  const parts = url.pathname.split("/").filter(Boolean);
  return { operation: OPERATIONS[parts[1]] ?? "unknown", propertyType: PROPERTY_TYPES[parts[0]] ?? "unknown" };
}

export function parseZenithCategory(html, source, now, sourceUrl) {
  const url = categoryUrl(sourceUrl);
  const { operation, propertyType } = taxonomy(url);
  const document = parse(html);
  const cards = collect(document, (node) => classes(node).includes("latest_properties_single"));
  if (cards.length === 0) throw new ProviderParseError("Zenith response contains no property cards");
  const listings = [];
  const seen = new Set();
  for (const card of cards) {
    const link = collect(card, (node) => node.tagName === "a" && /^https:\/\/(?:www\.)?zenithrealestate\.com\.uy\/(Apartamento|Casa|Campo|Chacra|Local|Oficina|Terreno)\/\d+$/.test(attribute(node, "href") ?? ""))[0];
    if (!link) continue;
    const listingUrl = new URL(attribute(link, "href"));
    const externalId = listingUrl.pathname.split("/").at(-1);
    if (seen.has(externalId)) continue;
    seen.add(externalId);
    const titleNode = collect(card, (node) => node.tagName === "h4")[0];
    const title = textOf(titleNode);
    const priceNode = collect(card, (node) => classes(node).includes("featured_and_price_btn"))[0];
    const { price, currency } = parsePrice(textOf(priceNode));
    const featureText = collect(card, (node) => node.tagName === "li").map(textOf);
    const bedrooms = numberFrom(featureText.find((value) => /dormitorio/i.test(value ?? "")));
    const bathrooms = numberFrom(featureText.find((value) => /baño/i.test(value ?? "")));
    const areaTotal = numberFrom(featureText.find((value) => /m2/i.test(value ?? "")));
    const neighborhood = title?.split("|").slice(1).join("|").trim() || null;
    listings.push({
      external_id: externalId,
      url: listingUrl.href,
      published_at: null,
      operation,
      property_type: propertyType,
      title,
      description: null,
      country_code: source.defaults?.country_code ?? null,
      admin_area: source.defaults?.admin_area ?? null,
      city: null,
      neighborhood,
      address: null,
      price,
      currency,
      bedrooms,
      bathrooms,
      area_total_m2: areaTotal,
      parking_spaces: null,
      _provider_payload: { external_id: externalId, category_url: url.href, title, price, currency, neighborhood, bedrooms, bathrooms, area_total_m2: areaTotal },
      _home_ops_inferred_fields: [
        operation !== "unknown" ? "property.operation" : null,
        propertyType !== "unknown" ? "property.property_type" : null,
        source.defaults?.country_code ? "property.location.country_code" : null,
        source.defaults?.admin_area ? "property.location.admin_area" : null
      ].filter(Boolean),
      _home_ops_source: { provider: source.provider ?? "zenith", retrieved_at: now }
    });
  }
  if (listings.length === 0) throw new ProviderParseError("Zenith response contained no usable property cards");
  return listings;
}

export default {
  id: "zenith",
  detect(source) { return typeof source.url === "string" && source.url.includes(`${HOST}/`); },
  async fetch(source, context) {
    validateCompliance(source, context.now);
    if (source.compliance?.mode !== "personal-use" || source.compliance?.automation_unspecified_acknowledged !== true) {
      throw new ProviderConfigError("zenith requires explicit personal-use acknowledgement");
    }
    if (source.compliance?.terms_absent_acknowledged !== true) {
      throw new ProviderConfigError("zenith requires terms_absent_acknowledged: true because no terms of use were found");
    }
    const maxListings = Number(source.max_listings ?? 10);
    const maxPages = Number(source.max_pages ?? 1);
    if (!Number.isInteger(maxListings) || maxListings < 1 || maxListings > MAX_LISTINGS_CAP) throw new ProviderConfigError("zenith max_listings must be an integer from 1 to 25");
    if (!Number.isInteger(maxPages) || maxPages < 1 || maxPages > MAX_PAGES_CAP) throw new ProviderConfigError("zenith max_pages must be an integer from 1 to 5");
    if (Number(source.min_interval_ms ?? 0) < MIN_INTERVAL_MS) throw new ProviderConfigError("zenith requires min_interval_ms of at least 5000");
    if (Number(source.max_retries ?? 1) > 1) throw new ProviderConfigError("zenith allows at most one retry");
    const base = categoryUrl(source.url);
    const listings = [];
    const seen = new Set();
    for (let page = 1; page <= maxPages && listings.length < maxListings; page += 1) {
      const pageUrl = new URL(base.href);
      if (page > 1) pageUrl.searchParams.set("pagina", String(page));
      for (const listing of parseZenithCategory(await context.fetchText(pageUrl.href, { accept: "text/html", cache: false }), source, context.now, pageUrl.href)) {
        if (!seen.has(listing.external_id) && listings.length < maxListings) { seen.add(listing.external_id); listings.push(listing); }
      }
    }
    return { listings };
  }
};
