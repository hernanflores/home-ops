import { parse } from "parse5";
import { ProviderConfigError, ProviderParseError } from "./_errors.mjs";
import { assertPublicHttpsUrl } from "./_http.mjs";
import { validateCompliance } from "./_compliance.mjs";

const HOST = "montevideo.estate";
const MAX_LISTINGS_CAP = 25;
const MAX_PAGES_CAP = 3;
const MIN_INTERVAL_MS = 5_000;
const TYPES = { apartamentos: "apartment", casas: "house", terreno: "land", "locales-comerciales": "commercial", oficina: "commercial", "chacras-o-campos": "land", garaje: "commercial", "negocio-especial": "commercial", edificios: "commercial" };
const OPERATIONS = { venta: "sale", alquiler: "rent" };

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

function sourceUrl(value, page = null) {
  const url = assertPublicHttpsUrl(value);
  if (url.hostname !== HOST || url.hash || url.search) throw new ProviderConfigError("montevideo.estate source URL must use the exact HTTPS host without query or fragment");
  if (!/^\/es\/montevideo\/(venta|alquiler)\/(apartamentos|casas|terreno|locales-comerciales|oficina|chacras-o-campos|garaje|negocio-especial|edificios)(?:\/\d+)?$/.test(url.pathname)) {
    throw new ProviderConfigError(`montevideo.estate category path is not allowed: ${url.pathname}`);
  }
  const match = url.pathname.match(/^\/es\/montevideo\/(venta|alquiler)\/([^/]+)(?:\/(\d+))?$/);
  if (page !== null) {
    url.pathname = `/es/montevideo/${match[1]}/${match[2]}${page === 1 ? "" : `/${page}`}`;
  }
  return url;
}

function parsePrice(value) {
  const match = String(value ?? "").replace(/\s+/g, " ").trim().match(/^(U\$S|US\$|USD|\$U?|\$)\s*([\d'.,]+)$/i);
  if (!match) return { price: null, currency: null };
  const symbol = match[1].toUpperCase();
  const currency = ["U$S", "US$", "USD"].includes(symbol) ? "USD" : "UYU";
  const price = Number(match[2].replace(/[',]/g, ""));
  return Number.isFinite(price) && price >= 0 ? { price, currency } : { price: null, currency: null };
}

function numberFrom(value) {
  const match = String(value ?? "").match(/\d+(?:[.,]\d+)?/);
  if (!match) return null;
  const number = Number(match[0].replace(",", "."));
  return Number.isFinite(number) && number >= 0 ? number : null;
}

export function parseMontevideoEstateCategory(html, source, now, categoryUrl) {
  const url = sourceUrl(categoryUrl);
  const match = url.pathname.match(/^\/es\/montevideo\/(venta|alquiler)\/([^/]+)/);
  const operation = OPERATIONS[match[1]];
  const propertyType = TYPES[match[2]] ?? "unknown";
  const document = parse(html);
  const cards = collect(document, (node) => classes(node).includes("listing-style7"));
  if (cards.length === 0) throw new ProviderParseError("Montevideo Estate response contains no property cards");
  const listings = [];
  const seen = new Set();
  for (const card of cards) {
    const titleNode = collect(card, (node) => classes(node).includes("list-title"))[0];
    const anchor = collect(titleNode, (node) => node.tagName === "a" && attribute(node, "href"))[0];
    const href = attribute(anchor, "href");
    const id = href?.match(/-(\d+)$/)?.[1];
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const listingUrl = new URL(href, url.origin);
    if (listingUrl.hostname !== HOST || !/^\/es\/montevideo\/[^/]+-\d+$/.test(listingUrl.pathname) || listingUrl.search || listingUrl.hash) continue;
    const priceNode = collect(card, (node) => classes(node).includes("list-price"))[0];
    const priceText = collect(priceNode, (node) => node.tagName === "span" && !classes(node).includes("list-market")).map(textOf)[0];
    const { price, currency } = parsePrice(priceText);
    const kind = collect(card, (node) => classes(node).includes("list-kind"))[0];
    const place = textOf(collect(card, (node) => classes(node).includes("list-place"))[0]);
    // "Neighborhood, Montevideo"; a lone city name carries no neighborhood.
    const placeParts = (place ?? "").split(",").map((part) => part.trim()).filter(Boolean);
    const neighborhood = placeParts.length > 1 ? placeParts[0] : null;
    const thumbnail = collect(card, (node) => classes(node).includes("list-thumb-img"))[0];
    const title = attribute(thumbnail, "aria-label") ?? textOf(kind);
    const featureValues = {};
    const facts = collect(card, (node) => classes(node).includes("list-facts"))[0];
    for (const fact of collect(facts, (node) => node.tagName === "span" && attribute(node, "aria-label"))) {
      const iconClasses = classes(collect(fact, (node) => node.tagName === "i")[0]).join(" ");
      const field = iconClasses.includes("bed") ? "bedrooms"
        : iconClasses.includes("shower") ? "bathrooms"
          : iconClasses.includes("expand") ? "area_total_m2" : null;
      if (field) featureValues[field] = numberFrom(attribute(fact, "aria-label"));
    }
    listings.push({
      external_id: id,
      url: listingUrl.href,
      published_at: null,
      operation,
      property_type: propertyType,
      title,
      description: null,
      country_code: source.defaults?.country_code ?? "UY",
      admin_area: "Montevideo",
      city: "Montevideo",
      neighborhood,
      address: null,
      price,
      currency,
      bedrooms: featureValues.bedrooms,
      bathrooms: featureValues.bathrooms,
      area_total_m2: featureValues.area_total_m2,
      parking_spaces: null,
      _provider_payload: { external_id: id, category_url: url.href, title, operation, property_type: propertyType, neighborhood, price, currency, ...featureValues },
      _home_ops_inferred_fields: ["property.operation", "property.property_type", "property.location.country_code", "property.location.admin_area", "property.location.city"],
      _home_ops_source: { provider: source.provider ?? "montevideo-estate", retrieved_at: now }
    });
  }
  if (listings.length === 0) throw new ProviderParseError("Montevideo Estate response contains no usable property cards");
  return listings;
}

export default {
  id: "montevideo-estate",
  detect(source) { return typeof source.url === "string" && source.url.includes(`${HOST}/`); },
  async fetch(source, context) {
    validateCompliance(source, context.now);
    if (source.compliance?.mode !== "personal-use" || source.compliance?.authorization_acknowledged !== true) throw new ProviderConfigError("montevideo-estate requires personal-use authorization acknowledgement");
    const maxListings = Number(source.max_listings ?? 10);
    const maxPages = Number(source.max_pages ?? 1);
    if (!Number.isInteger(maxListings) || maxListings < 1 || maxListings > MAX_LISTINGS_CAP) throw new ProviderConfigError("montevideo-estate max_listings must be an integer from 1 to 25");
    if (!Number.isInteger(maxPages) || maxPages < 1 || maxPages > MAX_PAGES_CAP) throw new ProviderConfigError("montevideo-estate max_pages must be an integer from 1 to 3");
    if (Number(source.min_interval_ms ?? 0) < MIN_INTERVAL_MS) throw new ProviderConfigError("montevideo-estate requires min_interval_ms of at least 5000");
    if (Number(source.max_retries ?? 1) > 1) throw new ProviderConfigError("montevideo-estate allows at most one retry");
    const base = sourceUrl(source.url);
    const listings = [];
    const seen = new Set();
    for (let page = 1; page <= maxPages && listings.length < maxListings; page += 1) {
      const html = await context.fetchText(sourceUrl(base.href, page).href, { accept: "text/html", cache: false });
      for (const listing of parseMontevideoEstateCategory(html, source, context.now, base.href)) {
        if (!seen.has(listing.external_id) && listings.length < maxListings) { seen.add(listing.external_id); listings.push(listing); }
      }
    }
    return { listings };
  }
};
