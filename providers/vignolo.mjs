import { XMLParser, XMLValidator } from "fast-xml-parser";
import { ProviderConfigError, ProviderParseError } from "./_errors.mjs";
import { assertPublicHttpsUrl } from "./_http.mjs";
import { validateCompliance } from "./_compliance.mjs";

const HOST = "www.inmobiliariavignolo.com";
const FEED_PATH = "/portal/rss.php";
const MAX_LISTINGS_CAP = 25;
const MIN_INTERVAL_MS = 5_000;

function array(value) {
  if (value === undefined || value === null) return [];
  return Array.isArray(value) ? value : [value];
}

function scalar(value) {
  if (value === undefined || value === null) return null;
  if (["string", "number"].includes(typeof value)) return String(value);
  return value["#text"] === undefined ? null : String(value["#text"]);
}

function text(value) {
  return scalar(value)?.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim() || null;
}

function vignoloFeedUrl(value) {
  const url = assertPublicHttpsUrl(value);
  if (url.hostname !== HOST || url.pathname !== FEED_PATH || url.search || url.hash) {
    throw new ProviderConfigError(`vignolo feed must be https://${HOST}${FEED_PATH}`);
  }
  return url;
}

function listingUrl(value) {
  const url = assertPublicHttpsUrl(value);
  const keys = [...url.searchParams.keys()];
  if (url.hostname !== HOST || url.pathname !== "/portal/viewlisting.php" || keys.length !== 1 || keys[0] !== "id") {
    throw new ProviderParseError("Vignolo item has an unexpected listing URL");
  }
  const id = url.searchParams.get("id");
  if (!/^\d+$/.test(id ?? "")) throw new ProviderParseError("Vignolo item has no numeric listing id");
  return { url, id };
}

function normalized(value) {
  return String(value ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}

function taxonomy(title) {
  const value = normalized(title);
  let operation = "unknown";
  if (/\balquiler|\balquila|\brenta\b/.test(value)) operation = "rent";
  if (/\bventa|\bvende\b/.test(value)) operation = "sale";
  let propertyType = "unknown";
  if (/\bapartamento|\bdepartamento|\bmonoambiente\b/.test(value)) propertyType = "apartment";
  else if (/\bcasa\b|\bcabana\b/.test(value)) propertyType = "house";
  else if (/\bchacra\b|\bterreno\b|\bcampo\b/.test(value)) propertyType = "land";
  else if (/\blocal\b|\boficina\b|\bgalpon\b/.test(value)) propertyType = "commercial";
  return { operation, propertyType };
}

export function parseVignoloPrice(title) {
  const match = String(title ?? "").match(/\((USD|U\$S|US\$|UYU|\$U)\s*([\d.,]+)\)\s*$/i);
  if (!match) return { price: null, currency: null };
  const currency = ["UYU", "$U"].includes(match[1].toUpperCase()) ? "UYU" : "USD";
  const price = Number(match[2].replace(/[.,](?=\d{3}(?:\D|$))/g, "").replace(",", "."));
  return Number.isFinite(price) && price >= 0 ? { price, currency } : { price: null, currency: null };
}

export function parseVignoloFeed(xml, source, now) {
  const validation = XMLValidator.validate(xml);
  if (validation !== true) throw new ProviderParseError(`Vignolo RSS is invalid XML at line ${validation.err.line}`);
  let document;
  try {
    document = new XMLParser({ ignoreAttributes: false, trimValues: true, processEntities: true }).parse(xml);
  } catch (error) {
    throw new ProviderParseError("Vignolo RSS is invalid XML", { cause: error });
  }
  const items = array(document?.rss?.channel?.item);
  const propertyItems = items.filter((item) => text(item.category) === "Latest Property Listings");
  if (propertyItems.length === 0) throw new ProviderParseError("Vignolo RSS contains no property listings");

  return propertyItems.map((item) => {
    const title = text(item.title);
    const link = text(item.link) ?? text(item.guid);
    const { url, id } = listingUrl(link);
    const { operation, propertyType } = taxonomy(title);
    const { price, currency } = parseVignoloPrice(title);
    return {
      external_id: id,
      url: url.href,
      // The feed regenerates one timestamp for every item, so it is not a publication date.
      published_at: null,
      operation,
      property_type: propertyType,
      title,
      // Feed prose and author branches may contain contact details.
      description: null,
      country_code: source.defaults?.country_code ?? null,
      admin_area: null,
      city: null,
      neighborhood: null,
      address: null,
      price,
      currency,
      _provider_payload: {
        id,
        title,
        category: "Latest Property Listings",
        price,
        currency
      },
      _home_ops_inferred_fields: [
        operation !== "unknown" ? "property.operation" : null,
        propertyType !== "unknown" ? "property.property_type" : null,
        source.defaults?.country_code ? "property.location.country_code" : null
      ].filter(Boolean),
      _home_ops_source: { provider: source.provider ?? "vignolo", retrieved_at: now }
    };
  });
}

export default {
  id: "vignolo",
  detect(source) {
    return typeof source.url === "string" && source.url.includes(`${HOST}${FEED_PATH}`);
  },
  async fetch(source, context) {
    if (!source.url) throw new ProviderConfigError("vignolo requires its RSS url");
    validateCompliance(source, context.now);
    const maxListings = Number(source.max_listings ?? 10);
    const minInterval = Number(source.min_interval_ms ?? 0);
    if (!Number.isInteger(maxListings) || maxListings < 1 || maxListings > MAX_LISTINGS_CAP) {
      throw new ProviderConfigError(`vignolo max_listings must be an integer from 1 to ${MAX_LISTINGS_CAP}`);
    }
    if (!Number.isFinite(minInterval) || minInterval < MIN_INTERVAL_MS) {
      throw new ProviderConfigError(`vignolo min_interval_ms must be at least ${MIN_INTERVAL_MS}`);
    }
    if (Number(source.max_retries ?? 1) > 1) throw new ProviderConfigError("vignolo max_retries cannot exceed 1");
    const xml = await context.fetchText(vignoloFeedUrl(source.url).href, {
      accept: "application/rss+xml, application/xml, text/xml",
      cache: false
    });
    return { listings: parseVignoloFeed(xml, source, context.now).slice(0, maxListings) };
  }
};
