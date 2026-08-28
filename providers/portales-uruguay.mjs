import { parse } from "parse5";
import { ProviderConfigError, ProviderParseError } from "./_errors.mjs";
import { assertPublicHttpsUrl } from "./_http.mjs";
import { validateCompliance } from "./_compliance.mjs";

const HOST = "www.portalesdeluruguay.com.uy";
const MIN_INTERVAL_MS = 5_000;
const MAX_LISTINGS_CAP = 25;
const MAX_PAGES_CAP = 2;
const OPERATIONS = { venta: "sale", "alquiler-mensual": "rent" };
const PROPERTY_TYPES = {
  apartamento: "apartment",
  apartamentos: "apartment",
  casa: "house",
  casas: "house",
  cabana: "house",
  cabanas: "house",
  terreno: "land",
  terrenos: "land",
  local: "commercial",
  locales: "commercial"
};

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
  return children(node).map(nodeText).join("");
}

function textOf(node) {
  return nodeText(node).replace(/\s+/g, " ").trim() || null;
}

function normalized(value) {
  return String(value ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}

function sourceUrl(value) {
  const url = assertPublicHttpsUrl(value);
  if (url.hostname !== HOST || url.hash) {
    throw new ProviderConfigError(`portales-uruguay source must use https://${HOST}`);
  }
  for (const key of url.searchParams.keys()) {
    if (!["seed", "page"].includes(key)) {
      throw new ProviderConfigError(`portales-uruguay source only permits seed and page query parameters, found ${key}`);
    }
  }
  if (!/^\/es\/s\/propiedades\/[a-z0-9-]+\/[a-z0-9-]+\/(venta|alquiler-mensual)$/.test(url.pathname)) {
    throw new ProviderConfigError("portales-uruguay requires a public filtered property-search URL");
  }
  return url;
}

function detailUrl(value) {
  const url = assertPublicHttpsUrl(new URL(value, `https://${HOST}`).href);
  if (url.hostname !== HOST || url.search || url.hash
    || !/^\/es\/propiedades\/[A-Za-z0-9-]+\/[A-Za-z0-9-]+$/.test(url.pathname)) {
    throw new ProviderParseError("Portales del Uruguay card has an unexpected detail URL");
  }
  return url;
}

function requestedTaxonomy(url) {
  const segments = url.pathname.split("/").filter(Boolean);
  return { operation: OPERATIONS[segments.at(-1)], typeGroup: segments.at(-2) };
}

function typeFromUrl(url) {
  const slug = normalized(url.pathname.split("/").filter(Boolean).at(-2));
  return PROPERTY_TYPES[slug] ?? (slug ? "other" : "unknown");
}

function cardAncestor(anchor, operation) {
  const label = operation === "sale" ? "venta" : "alquiler mensual";
  let node = anchor.parentNode;
  while (node?.tagName && node.tagName !== "article") {
    const value = normalized(textOf(node));
    if (value.includes(label) && collect(node, (child) => child.tagName === "a").length >= 1) return node;
    node = node.parentNode;
  }
  return null;
}

function cardPrice(card, operation) {
  const text = textOf(card) ?? "";
  const label = operation === "sale" ? "venta" : "alquiler mensual";
  const match = normalized(text).match(new RegExp(
    `${label}\\s*(?:(us\\$?|usd|u\\$s|\\$u|uyu)\\s*)?([\\d.,]+|consultar)`
  ));
  if (!match || match[2] === "consultar") return { price: null, currency: null };
  const raw = match[2];
  const price = Number(raw.replace(/\.(?=\d{3}(?:\D|$))/g, "").replace(",", "."));
  const currency = ["$u", "uyu"].includes(match[1]) ? "UYU" : match[1] ? "USD" : null;
  return Number.isFinite(price) ? { price, currency } : { price: null, currency: null };
}

export function parsePortalesUruguayPage(html, source, now, pageUrl) {
  const searchUrl = sourceUrl(pageUrl);
  const { operation } = requestedTaxonomy(searchUrl);
  const document = parse(html);
  const anchors = collect(document, (node) => {
    if (node.tagName !== "a") return false;
    const href = attribute(node, "href");
    return href && /^\/es\/propiedades\/[A-Za-z0-9-]+\/[A-Za-z0-9-]+$/.test(new URL(href, `https://${HOST}`).pathname)
      && Boolean(textOf(node));
  });
  const listings = [];
  const seen = new Set();
  for (const anchor of anchors) {
    const url = detailUrl(attribute(anchor, "href"));
    if (seen.has(url.href)) continue;
    const card = cardAncestor(anchor, operation);
    if (!card) continue;
    const title = textOf(anchor);
    if (!title || /^(?:ver|abrir)\s+(?:detalle|galer[ií]a)/i.test(title)) continue;
    seen.add(url.href);
    const propertyType = typeFromUrl(url);
    const { price, currency } = cardPrice(card, operation);
    listings.push({
      external_id: url.pathname,
      url: url.href,
      published_at: null,
      operation,
      property_type: propertyType,
      title,
      description: null,
      country_code: source.defaults?.country_code ?? null,
      admin_area: source.defaults?.admin_area ?? null,
      city: source.defaults?.city ?? null,
      neighborhood: null,
      address: null,
      price,
      currency,
      _provider_payload: { path: url.pathname, title, price, currency, search_url: searchUrl.href },
      _home_ops_inferred_fields: [
        "property.operation",
        propertyType !== "unknown" ? "property.property_type" : null,
        source.defaults?.country_code ? "property.location.country_code" : null,
        source.defaults?.admin_area ? "property.location.admin_area" : null,
        source.defaults?.city ? "property.location.city" : null
      ].filter(Boolean),
      _home_ops_source: { provider: source.provider ?? "portales-uruguay", retrieved_at: now }
    });
  }
  if (listings.length === 0) throw new ProviderParseError("Portales del Uruguay rendered page contains no usable property cards");
  return listings;
}

export default {
  id: "portales-uruguay",
  detect(source) {
    return typeof source.url === "string" && source.url.includes(`${HOST}/es/s/propiedades/`);
  },
  async fetch(source, context) {
    if (!source.url) throw new ProviderConfigError("portales-uruguay requires a filtered search url");
    validateCompliance(source, context.now);
    if (!["ambiguous", "absent"].includes(source.compliance?.terms_status)) {
      throw new ProviderConfigError("portales-uruguay requires its reviewed ambiguous or absent terms classification");
    }
    const maxListings = Number(source.max_listings ?? 10);
    const maxPages = Number(source.max_pages ?? 1);
    const minInterval = Number(source.min_interval_ms ?? 0);
    if (!Number.isInteger(maxListings) || maxListings < 1 || maxListings > MAX_LISTINGS_CAP) {
      throw new ProviderConfigError(`portales-uruguay max_listings must be an integer from 1 to ${MAX_LISTINGS_CAP}`);
    }
    if (!Number.isInteger(maxPages) || maxPages < 1 || maxPages > MAX_PAGES_CAP) {
      throw new ProviderConfigError(`portales-uruguay max_pages must be an integer from 1 to ${MAX_PAGES_CAP}`);
    }
    if (!Number.isFinite(minInterval) || minInterval < MIN_INTERVAL_MS) {
      throw new ProviderConfigError(`portales-uruguay min_interval_ms must be at least ${MIN_INTERVAL_MS}`);
    }
    if (Number(source.max_retries ?? 0) !== 0) {
      throw new ProviderConfigError("portales-uruguay does not retry browser navigation");
    }

    const base = sourceUrl(source.url);
    const listings = [];
    const seen = new Set();
    for (let page = 1; page <= maxPages && listings.length < maxListings; page += 1) {
      const pageUrl = new URL(base.href);
      if (page > 1) pageUrl.searchParams.set("page", String(page));
      else pageUrl.searchParams.delete("page");
      const html = await context.renderPage(pageUrl.href);
      for (const listing of parsePortalesUruguayPage(html, source, context.now, pageUrl.href)) {
        if (seen.has(listing.external_id) || listings.length >= maxListings) continue;
        seen.add(listing.external_id);
        listings.push(listing);
      }
    }
    return { listings };
  }
};
