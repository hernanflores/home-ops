import { parse } from "parse5";
import { ProviderConfigError, ProviderParseError } from "./_errors.mjs";
import { assertPublicHttpsUrl } from "./_http.mjs";
import { validateCompliance } from "./_compliance.mjs";

const HOST = "www.buscandocasa.com";
const PATH = "/bc/0_promocion.asp";
const MAX_LISTINGS_CAP = 25;
const MAX_RESPONSE_ITEMS = 50;
const MIN_INTERVAL_MS = 5_000;
const SOURCE_URLS = new Set([
  `https://${HOST}${PATH}?promo=1`,
  `https://${HOST}${PATH}?promo=2`
]);
const TAXONOMY = {
  "1": { operation: "rent", propertyType: "apartment", typeLabel: "apartamento" },
  "2": { operation: "rent", propertyType: "house", typeLabel: "casa" }
};
const CONTACT = /(?:\b(?:e-?mail|whats?app)\b|[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}|(?:\+?\d[\s().-]*){8,})/i;

function children(node) {
  return node?.childNodes ?? [];
}

function collect(node, predicate, found = []) {
  if (predicate(node)) found.push(node);
  for (const child of children(node)) collect(child, predicate, found);
  return found;
}

function attribute(node, name) {
  return node?.attrs?.find((item) => item.name === name)?.value ?? null;
}

function nodeText(node) {
  if (node?.nodeName === "#text") return node.value ?? "";
  return children(node).map(nodeText).join(" ");
}

function textOf(node) {
  return nodeText(node).replace(/\s+/g, " ").trim() || null;
}

function normalized(value) {
  return String(value ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
}

function marker(node) {
  return normalized(`${attribute(node, "id") ?? ""} ${attribute(node, "class") ?? ""}`);
}

function sourceUrl(value) {
  const url = assertPublicHttpsUrl(value);
  if (!SOURCE_URLS.has(String(value)) || !SOURCE_URLS.has(url.href)) {
    throw new ProviderConfigError(
      `buscando-casa source must be exactly https://${HOST}${PATH}?promo=1 or promo=2`
    );
  }
  return url;
}

function listingUrl(value) {
  let url;
  try {
    url = assertPublicHttpsUrl(value);
  } catch (error) {
    throw new ProviderParseError(`BuscandoCasa card has an invalid listing URL: ${error.message}`, { cause: error });
  }
  const match = url.hostname.match(/^([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)\.ver\.uy$/);
  if (!match || url.port || url.pathname !== "/" || url.search || url.hash || url.username || url.password) {
    throw new ProviderParseError("BuscandoCasa card listing URL must be an HTTPS root on one valid label under ver.uy");
  }
  return { url, externalId: match[1].toLowerCase() };
}

function candidateLines(card) {
  return collect(card, (node) => node?.tagName && children(node).some(
    (child) => child.nodeName === "#text" && String(child.value ?? "").trim()
  ))
    .map((node) => ({ node, text: textOf(node), marker: marker(node) }))
    .filter((item) => item.text);
}

function selectedLine(lines, names, fallback) {
  return lines.find((item) => names.some((name) => item.marker.includes(name)))?.text
    ?? lines.find((item) => fallback(item.text))?.text
    ?? null;
}

function parseNumber(value) {
  const number = Number(String(value).replace(/\.(?=\d{3}(?:\D|$))/g, "").replace(",", "."));
  return Number.isFinite(number) && number >= 0 ? number : null;
}

export function parseBuscandoCasaPrice(value) {
  const match = String(value ?? "").trim().match(/^(USD|US\s*\$|U\s*\$\s*S|U\s*\$|\$)\s*([\d.,]+)$/i);
  if (!match) return { price: null, currency: null };
  const price = parseNumber(match[2]);
  if (price === null) return { price: null, currency: null };
  return { price, currency: match[1] === "$" ? "UYU" : "USD" };
}

function parseDate(value) {
  const match = String(value ?? "").match(/\b(\d{2})\/(\d{2})\/(\d{4})\b/);
  if (!match) return null;
  const iso = `${match[3]}-${match[2]}-${match[1]}T00:00:00.000Z`;
  const date = new Date(iso);
  return Number.isFinite(date.valueOf()) && date.toISOString() === iso ? iso : null;
}

function parseCount(value, names) {
  const words = names.join("|");
  const before = String(value ?? "").match(new RegExp(`(\\d+)\\s*(?:${words})`, "i"));
  const after = String(value ?? "").match(new RegExp(`(?:${words})\\s*:?\\s*(\\d+)`, "i"));
  const number = Number(before?.[1] ?? after?.[1]);
  return Number.isInteger(number) && number >= 0 ? number : undefined;
}

function parseAreas(value) {
  const text = normalized(value);
  const amount = "([\\d.,]+)";
  const covered = text.match(new RegExp(`${amount}\\s*m(?:2|²)\\s*(?:cubiertos?|edificados?|construidos?)`))
    ?? text.match(new RegExp(`(?:cubiertos?|superficie cubierta|edificados?|construidos?)\\s*:?\\s*${amount}\\s*m(?:2|²)?`));
  const total = text.match(new RegExp(`${amount}\\s*m(?:2|²)\\s*totales?`))
    ?? text.match(new RegExp(`(?:total(?:es)?|superficie total)\\s*:?\\s*${amount}\\s*m(?:2|²)?`));
  const all = [...text.matchAll(new RegExp(`${amount}\\s*m(?:2|²)`, "g"))];
  const coveredValue = parseNumber(covered?.[1] ?? (all.length > 0 ? all[0][1] : null));
  const totalValue = parseNumber(total?.[1] ?? (all.length > 1 ? all[1][1] : null));
  return {
    areaCovered: coveredValue !== null && coveredValue > 0 ? coveredValue : undefined,
    areaTotal: totalValue !== null && totalValue > 0 ? totalValue : undefined
  };
}

function hasExpectedTaxonomy(value, taxonomy) {
  const text = normalized(value);
  const hasRent = /\b(?:alquiler|alquila|renta)\b/.test(text);
  const hasType = new RegExp(`\\b${taxonomy.typeLabel}s?\\b`).test(text);
  const wrongType = taxonomy.propertyType === "apartment" ? /\bcasas?\b/.test(text) : /\bapartamentos?\b/.test(text);
  return hasRent && hasType && !/\bventa\b/.test(text) && !wrongType;
}

export function parseBuscandoCasaPage(html, source, now, expectedUrl = source.url) {
  const pageUrl = sourceUrl(expectedUrl);
  const taxonomy = TAXONOMY[pageUrl.searchParams.get("promo")];
  const document = parse(html);
  const cards = collect(document, (node) => node.tagName === "div" && attribute(node, "id") === "div_inmuebles");
  if (cards.length === 0) throw new ProviderParseError("BuscandoCasa response contains no property cards");
  if (cards.length > MAX_RESPONSE_ITEMS) {
    throw new ProviderParseError(`BuscandoCasa response cannot contain more than ${MAX_RESPONSE_ITEMS} cards`);
  }

  const listings = [];
  const seen = new Set();
  for (const card of cards) {
    const anchor = collect(card, (node) => node.tagName === "a" && attribute(node, "href"))[0];
    if (!anchor) continue;
    const { url, externalId } = listingUrl(attribute(anchor, "href"));
    if (seen.has(externalId)) continue;
    const lines = candidateLines(card);
    const taxonomyLines = lines.filter((item) => ["operacion", "tipo", "categoria"].some((name) => item.marker.includes(name)));
    const taxonomyText = taxonomyLines.map((item) => item.text).join(" ")
      || selectedLine(lines, [], (text) => hasExpectedTaxonomy(text, taxonomy));
    if (!taxonomyText || !hasExpectedTaxonomy(taxonomyText, taxonomy)) continue;

    const priceText = selectedLine(lines, ["precio", "price"],
      (text) => /^(?:USD|US\s*\$|U\s*\$\s*S|U\s*\$|\$)\s*[\d.,]+$/i.test(text));
    const locationText = selectedLine(lines, ["ubicacion", "localidad", "location"], (text) => {
      const parts = text.split("|").map((part) => part.trim()).filter(Boolean);
      return parts.length === 2 && !hasExpectedTaxonomy(text, taxonomy);
    });
    const location = String(locationText ?? "").split("|").map((part) => part.trim()).filter(Boolean);
    if (location.length !== 2) continue;

    const titleText = selectedLine(lines, ["resumen", "titulo", "title", "summary"], (text) => {
      return text !== taxonomyText && text !== priceText && text !== locationText
        && !/dormitorios?|dorm\.?|ba(?:n|ñ)os?|[\d.,]+\s*m(?:2|²)|\b\d{2}\/\d{2}\/\d{4}\b/i.test(normalized(text));
    });
    const featureLines = lines.filter((item) => [
      "datos", "comodidades", "caracteristicas", "features", "dormitorio", "bano", "baño"
    ].some((name) => item.marker.includes(name)));
    const featureText = featureLines.map((item) => item.text).join(" ")
      || selectedLine(lines, [], (text) => /dormitorios?|dorm\.?|ba(?:n|ñ)os?/.test(normalized(text)));
    const areaLines = lines.filter((item) => ["superficie", "area", "metros"].some((name) => item.marker.includes(name)));
    const areaText = areaLines.map((item) => item.text).join(" ")
      || selectedLine(lines, [], (text) => /[\d.,]+\s*m(?:2|²)/i.test(text));
    const dateText = selectedLine(lines, ["fecha", "publicado", "date"], (text) => /\b\d{2}\/\d{2}\/\d{4}\b/.test(text));
    const { price, currency } = parseBuscandoCasaPrice(priceText);
    const bedrooms = parseCount(featureText, ["dormitorios?", "dorm\\.?"]);
    const bathrooms = parseCount(featureText, ["ba(?:n|ñ)os?"]);
    const { areaCovered, areaTotal } = parseAreas(areaText);
    const title = titleText && !CONTACT.test(titleText) ? titleText : null;

    seen.add(externalId);
    listings.push({
      external_id: externalId,
      url: url.href,
      published_at: parseDate(dateText),
      operation: taxonomy.operation,
      property_type: taxonomy.propertyType,
      title,
      description: null,
      country_code: source.defaults?.country_code ?? null,
      admin_area: null,
      city: location[1],
      neighborhood: location[0],
      address: null,
      price,
      currency,
      bedrooms,
      bathrooms,
      area_covered_m2: areaCovered,
      area_total_m2: areaTotal,
      _provider_payload: {
        external_id: externalId,
        title,
        price,
        currency,
        neighborhood: location[0],
        city: location[1],
        bedrooms: bedrooms ?? null,
        bathrooms: bathrooms ?? null,
        area_covered_m2: areaCovered ?? null,
        area_total_m2: areaTotal ?? null,
        published_at: parseDate(dateText)
      },
      _home_ops_inferred_fields: [
        "property.operation",
        "property.property_type",
        source.defaults?.country_code ? "property.location.country_code" : null
      ].filter(Boolean),
      _home_ops_source: { provider: source.provider ?? "buscando-casa", retrieved_at: now }
    });
  }
  if (listings.length === 0) throw new ProviderParseError("BuscandoCasa response contains no usable property records");
  return listings;
}

export default {
  id: "buscando-casa",
  detect(source) {
    return typeof source.url === "string" && source.url.startsWith(`https://${HOST}${PATH}?promo=`);
  },
  async fetch(source, context) {
    if (!source.url) throw new ProviderConfigError("buscando-casa requires a promotion url");
    validateCompliance(source, context.now);
    if (source.compliance?.terms_status !== "absent"
      || source.compliance?.mode !== "personal-use"
      || source.compliance?.risk_acknowledged !== true) {
      throw new ProviderConfigError("buscando-casa requires absent terms with personal-use mode and risk acknowledgement");
    }
    const maxListings = Number(source.max_listings ?? 10);
    const minInterval = Number(source.min_interval_ms ?? 0);
    if (!Number.isInteger(maxListings) || maxListings < 1 || maxListings > MAX_LISTINGS_CAP) {
      throw new ProviderConfigError(`buscando-casa max_listings must be an integer from 1 to ${MAX_LISTINGS_CAP}`);
    }
    if (!Number.isFinite(minInterval) || minInterval < MIN_INTERVAL_MS) {
      throw new ProviderConfigError(`buscando-casa min_interval_ms must be at least ${MIN_INTERVAL_MS}`);
    }
    const maxRetries = Number(source.max_retries ?? 1);
    if (!Number.isInteger(maxRetries) || maxRetries < 0 || maxRetries > 1) {
      throw new ProviderConfigError("buscando-casa max_retries must be an integer from 0 to 1");
    }
    const url = sourceUrl(source.url).href;
    const html = await context.fetchText(url, { cache: false, encoding: "windows-1252" });
    return { listings: parseBuscandoCasaPage(html, source, context.now, url).slice(0, maxListings) };
  }
};
