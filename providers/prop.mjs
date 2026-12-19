import { parse, parseFragment } from "parse5";
import { ProviderAccessError, ProviderAuthError, ProviderConfigError, ProviderParseError, ProviderRateLimitError, sanitizeErrorMessage } from "./_errors.mjs";
import { assertPublicHttpsUrl } from "./_http.mjs";
import { validateCompliance } from "./_compliance.mjs";

const HOST = "prop.com.uy";
const MAX_LISTINGS_CAP = 25;
const MAX_PAGES_CAP = 3;
const MIN_INTERVAL_MS = 5_000;

const OPERATIONS = { alquilar: "rent", comprar: "sale" };
const PROPERTY_TYPES = {
  apartamento: "apartment",
  casa: "house",
  terreno: "land",
  chacra: "land",
  campo: "land",
  local: "commercial",
  oficina: "commercial",
  galpon: "commercial",
  edificio: "commercial"
};
const FEATURES = { dormitorios: "bedrooms", banos: "bathrooms", garajes: "parking_spaces" };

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

function classes(node) {
  return String(attribute(node, "class") ?? "").split(/\s+/).filter(Boolean);
}

function nodeText(node) {
  if (node?.nodeName === "#text") return node.value ?? "";
  return children(node).map(nodeText).join("");
}

function textOf(node) {
  const value = nodeText(node).replace(/\s+/g, " ").trim();
  return value || null;
}

function normalized(value) {
  return String(value ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
}

function parsePositiveNumber(value) {
  const text = String(value ?? "").trim();
  if (!/^\d{1,3}(?:[.]\d{3})*(?:,\d+)?$|^\d+(?:[.,]\d+)?$/.test(text)) return null;
  const number = Number(text.includes(",") ? text.replaceAll(".", "").replace(",", ".") : text.replace(/\.(?=\d{3}(?:\D|$))/g, ""));
  return Number.isFinite(number) && number > 0 ? number : null;
}

const TOTAL_AREA = /(?:superficie|area|metros?)\s*(?:total|total\s*construida|total\s*de\s*la\s*propiedad)|total\s*(?:de\s*)?(?:superficie|area|metros?)/;
const COVERED_AREA = /(?:superficie|area|metros?)\s*(?:cubierta|cubiertos?|construida|construidos?|interior|edificada|edificados?)/;
const EXCLUDED_AREA = /(?:lote|terreno|parcela|terraza|balcon|patio|jardin|comun|amenidad)/;
const AREA_VALUE = /(\d{1,3}(?:[.]\d{3})*(?:,\d+)?|\d+(?:[.,]\d+)?)\s*(?:m2|m²|metros?\s*cuadrados?)/;

export function parsePropAreaFacts(value) {
  const text = normalized(value).replace(/\s+/g, " ").trim();
  if (!text || /\d[\d.,]*\s*[-–]\s*\d/.test(text) || EXCLUDED_AREA.test(text) || (TOTAL_AREA.test(text) && COVERED_AREA.test(text))) {
    return { area_total_m2: null, area_covered_m2: null, evidence: null };
  }
  const match = text.match(AREA_VALUE);
  if (!match) return { area_total_m2: null, area_covered_m2: null, evidence: null };
  const number = parsePositiveNumber(match[1]);
  if (number === null) return { area_total_m2: null, area_covered_m2: null, evidence: null };
  const label = text.replace(AREA_VALUE, "").replace(/[:|-]+/g, " ").replace(/\s+/g, " ").trim();
  const fact = { source_label: label.slice(0, 80), value_m2: number };
  if (TOTAL_AREA.test(text) && !COVERED_AREA.test(text)) return { area_total_m2: number, area_covered_m2: null, evidence: fact };
  if (COVERED_AREA.test(text) && !TOTAL_AREA.test(text)) return { area_total_m2: null, area_covered_m2: number, evidence: fact };
  return { area_total_m2: null, area_covered_m2: null, evidence: null };
}

const PET_NEGATIVE = /(?:no\s*(?:se\s*)?admit(?:en|e)?|no\s*(?:se\s*)?acept(?:an|a)?|prohibid(?:o|a)s?|sin\s*mascotas?|mascotas?\s*(?:no|prohibid))/;
const PET_CONDITIONAL = /(?:sujeto\s*a\s*aprobacion|previa\s*aprobacion|consultar\s*(?:por|condiciones)|con\s*condiciones|segun\s*(?:tamano|raza|especie)|deposito\s*por\s*mascotas?|reglamento\s*del\s*edificio)/;
const PET_POSITIVE = /(?:se\s*admit(?:en|e)|se\s*acept(?:an|a)|admite[n]?\s*mascotas?|acepta[n]?\s*mascotas?|pet[s]?\s*allowed|pets?\s*permitted)/;

export function parsePropPetPolicy(value) {
  const text = normalized(value).replace(/\s+/g, " ").trim();
  if (!text || !/\b(?:mascota|mascotas|pet|pets)\b/.test(text)) return { pet_policy: "unknown", evidence: null };
  const negative = PET_NEGATIVE.test(text);
  const conditional = PET_CONDITIONAL.test(text);
  const positive = PET_POSITIVE.test(text.replace(PET_NEGATIVE, ""));
  const matches = [negative ? "not_allowed" : null, conditional ? "conditional" : null, positive ? "allowed" : null].filter(Boolean);
  const policy = new Set(matches).size === 1 ? matches[0] : "unknown";
  return { pet_policy: policy, evidence: policy === "unknown" ? null : { source_label: text.slice(0, 80) } };
}

function detailFactTexts(document) {
  const candidates = collect(document, (node) => {
    const text = textOf(node);
    const nodeChildren = children(node);
    const leaf = nodeChildren.every((child) => child.nodeName === "#text");
    const elementChildren = nodeChildren.filter((child) => child.nodeName !== "#text");
    const simpleRow = elementChildren.length <= 2 && elementChildren.length > 0
      && elementChildren
        .every((child) => children(child).every((grandchild) => grandchild.nodeName === "#text"));
    return text && text.length <= 160 && (leaf || simpleRow)
      && (AREA_VALUE.test(normalized(text)) || /\b(?:superficie|area|metros?|mascotas?|pets?)\b/i.test(text));
  });
  return [...new Set(candidates.map(textOf).filter(Boolean))];
}

// Listing pages state areas as <dt>Superficie</dt><dd>N m² interiores<small>N m² totales, ...</small></dd>.
function factListAreas(document) {
  const facts = [];
  for (const term of collect(document, (node) => node.tagName === "dt")) {
    const heading = children(term).filter((node) => node.nodeName === "#text").map((node) => node.value).join("");
    if (normalized(heading) !== "superficie") continue;
    for (const value of collect(term.parentNode, (node) => node.tagName === "dd")) {
      for (const node of children(value)) {
        const match = normalized(textOf(node)).match(/^(\d+(?:[.,]\d+)*)\s*(?:m2|m²)\s*(interiores|totales)\b/);
        const number = match ? parsePositiveNumber(match[1]) : null;
        if (number === null) continue;
        const total = match[2] === "totales";
        facts.push({
          area_total_m2: total ? number : null,
          area_covered_m2: total ? null : number,
          evidence: { source_label: `superficie ${match[2]}`, value_m2: number }
        });
      }
    }
  }
  return facts;
}

export function parsePropDetail(html) {
  const document = parse(html);
  const areaFacts = [...factListAreas(document), ...detailFactTexts(document).map(parsePropAreaFacts).filter((fact) => fact.evidence)];
  const petFacts = detailFactTexts(document).map(parsePropPetPolicy).filter((fact) => fact.evidence);
  const areas = [...new Map(areaFacts.map((fact) => [JSON.stringify(fact.evidence), fact])).values()];
  const pets = [...new Map(petFacts.map((fact) => [JSON.stringify(fact.evidence), fact])).values()];
  const total = new Set(areas.map((fact) => fact.area_total_m2).filter((value) => value !== null));
  const covered = new Set(areas.map((fact) => fact.area_covered_m2).filter((value) => value !== null));
  const policies = new Set(pets.map((fact) => fact.pet_policy));
  const evidence = (items) => items.length === 0 ? null : items.length === 1 ? items[0].evidence : items.map((fact) => fact.evidence);
  return {
    area_total_m2: total.size === 1 ? [...total][0] : null,
    area_covered_m2: covered.size === 1 ? [...covered][0] : null,
    pet_policy: policies.size === 1 ? [...policies][0] : "unknown",
    _provider_facts: {
      area: evidence(areas),
      pet_policy: evidence(pets)
    }
  };
}

function propUrl(value, kind) {
  const url = assertPublicHttpsUrl(value);
  if (url.hostname !== HOST || url.hash) {
    throw new ProviderConfigError(`prop ${kind} must use https://${HOST} without a fragment`);
  }
  if (kind === "listing") {
    if (url.search) throw new ProviderConfigError("prop listing url must not carry query parameters");
    if (!/^\/propiedades\/[a-z0-9-]+-p\d+$/.test(url.pathname)) {
      throw new ProviderConfigError(`prop listing path is not allowed: ${url.pathname}`);
    }
    return url;
  }
  // Only the pagination parameter is permitted; robots.txt disallows tracking
  // query strings and the /search_list route.
  for (const key of url.searchParams.keys()) {
    if (key !== "page") throw new ProviderConfigError(`prop category url may only use the page parameter, found ${key}`);
  }
  if (!/^\/propiedades\/(alquilar|comprar)(\/[a-z0-9-]+)*$/.test(url.pathname)) {
    throw new ProviderConfigError(`prop category path is not allowed: ${url.pathname}`);
  }
  return url;
}

export function parsePropPrice(value) {
  const text = String(value ?? "").replace(/\s+/g, " ").trim();
  if (!text) return { price: null, currency: null };
  const match = text.match(/^(UYU|USD|U\$S|US\$|\$U?)\s*([\d.,]+)$/i);
  if (!match) return { price: null, currency: null };
  const symbol = match[1].toUpperCase();
  const currency = symbol === "UYU" || symbol === "$" || symbol === "$U"
    ? "UYU"
    : ["USD", "U$S", "US$"].includes(symbol) ? "USD" : null;
  // Uruguayan formatting uses "." for thousands and "," for decimals.
  const digits = match[2].replace(/\.(?=\d{3}(\D|$))/g, "").replace(",", ".");
  const price = Number(digits);
  return Number.isFinite(price) && price >= 0 ? { price, currency } : { price: null, currency: null };
}

function categoryTaxonomy(url) {
  const segments = url.pathname.split("/").filter(Boolean).slice(1);
  const operation = OPERATIONS[segments[0]] ?? "unknown";
  const type = segments.slice(1).map((segment) => PROPERTY_TYPES[segment]).find(Boolean);
  return { operation, propertyType: type ?? "unknown" };
}

function byClass(node, name) {
  return collect(node, (item) => classes(item).includes(name))[0];
}

function cardFeatures(card) {
  const values = {};
  for (const item of collect(byClass(card, "cp__specs"), (node) => node.tagName === "li")) {
    const labelNode = byClass(item, "visually-hidden");
    if (!labelNode) continue;
    const label = normalized(textOf(labelNode));
    const field = FEATURES[label] ?? FEATURES[`${label}s`] ?? (label === "bano" ? "bathrooms" : null);
    if (!field) continue;
    const valueNode = children(item).find((node) => node.tagName === "span" && node !== labelNode);
    const number = Number(textOf(valueNode) ?? NaN);
    if (Number.isInteger(number) && number >= 0) values[field] = number;
  }
  return values;
}

export function parsePropCategory(html, source, now, categoryUrl) {
  const url = propUrl(categoryUrl, "category");
  const { operation, propertyType } = categoryTaxonomy(url);
  const document = parse(html);
  const cards = collect(document, (node) => node.tagName === "a" && classes(node).includes("cp") && classes(node).includes("card"));
  if (cards.length === 0) throw new ProviderParseError("PROP response contains no property cards");

  const listings = [];
  for (const card of cards) {
    const listingUrl = propUrl(new URL(attribute(card, "href") ?? "", `https://${HOST}`).href, "listing");
    const externalId = listingUrl.pathname.match(/-(p\d+)$/)[1].toUpperCase();

    const title = attribute(card, "aria-label");
    // The price node also holds a "/ mes" suffix element; read its own text only.
    const priceText = children(byClass(card, "cp__price"))
      .filter((node) => node.nodeName === "#text").map((node) => node.value).join("").trim() || null;
    const { price, currency } = parsePropPrice(priceText);
    // "Neighborhood · Address", or the neighborhood alone.
    const locationText = textOf(byClass(card, "cp__place"));
    const [neighborhood = null, address = null] = (locationText ?? "").split("·").map((part) => part.trim()).filter(Boolean);
    const features = cardFeatures(card);
    const defaultCity = source.defaults?.city ?? null;

    listings.push({
      external_id: externalId,
      url: listingUrl.href,
       // Card markup carries no publication date or enrichment facts.
      published_at: null,
      operation,
      property_type: propertyType,
      title,
       // Free-form descriptions are never retained.
      description: null,
      country_code: source.defaults?.country_code ?? null,
      admin_area: source.defaults?.admin_area ?? null,
      city: defaultCity,
      neighborhood,
      address,
      price,
      currency,
      bedrooms: features.bedrooms,
      bathrooms: features.bathrooms,
      parking_spaces: features.parking_spaces,
      _provider_payload: {
        external_id: externalId,
        category_url: url.href,
        title,
        price_text: priceText,
        price,
        currency,
        address,
        location_text: locationText,
        neighborhood,
        bedrooms: features.bedrooms ?? null,
        bathrooms: features.bathrooms ?? null,
         parking_spaces: features.parking_spaces ?? null,
         area_total_m2: null,
         area_covered_m2: null,
         pet_policy: "unknown"
      },
      // Operation and property type come from the requested category filter
      // rather than from the listing card itself.
      _home_ops_inferred_fields: [
        operation !== "unknown" ? "property.operation" : null,
        propertyType !== "unknown" ? "property.property_type" : null,
        source.defaults?.country_code ? "property.location.country_code" : null,
        source.defaults?.admin_area ? "property.location.admin_area" : null,
        defaultCity ? "property.location.city" : null
      ].filter(Boolean),
      _home_ops_source: {
        provider: source.provider ?? "prop",
        retrieved_at: now
      }
    });
  }
  return listings;
}

export default {
  id: "prop",
  detect(source) {
    return typeof source.url === "string" && source.url.includes(`${HOST}/propiedades/`);
  },
  async fetch(source, context) {
    if (!source.url) throw new ProviderConfigError("prop requires a category url");
    validateCompliance(source, context.now);
    if (source.compliance?.mode !== "personal-use" || source.compliance?.automation_unspecified_acknowledged !== true) {
      throw new ProviderConfigError("prop requires explicit personal-use acknowledgement");
    }
    // PROP publishes a privacy policy but no terms of use, so the reuse scope is
    // undetermined rather than merely unspecified. That must be acknowledged
    // separately and cannot be inherited from another source's review.
    if (source.compliance?.terms_absent_acknowledged !== true) {
      throw new ProviderConfigError("prop requires terms_absent_acknowledged: true because the site publishes no terms of use");
    }
    const maxListings = Number(source.max_listings ?? 10);
    const maxPages = Number(source.max_pages ?? 1);
    const minInterval = Number(source.min_interval_ms ?? 0);
    if (!Number.isInteger(maxListings) || maxListings < 1 || maxListings > MAX_LISTINGS_CAP) {
      throw new ProviderConfigError(`prop max_listings must be an integer from 1 to ${MAX_LISTINGS_CAP}`);
    }
    if (!Number.isInteger(maxPages) || maxPages < 1 || maxPages > MAX_PAGES_CAP) {
      throw new ProviderConfigError(`prop max_pages must be an integer from 1 to ${MAX_PAGES_CAP}`);
    }
    if (!Number.isFinite(minInterval) || minInterval < MIN_INTERVAL_MS) {
      throw new ProviderConfigError(`prop min_interval_ms must be at least ${MIN_INTERVAL_MS}`);
    }
    if (Number(source.max_retries ?? 1) > 1) throw new ProviderConfigError("prop max_retries cannot exceed 1");

    const base = propUrl(source.url, "category");
    const listings = [];
    const seen = new Set();
    for (let page = 1; page <= maxPages && listings.length < maxListings; page += 1) {
      const pageUrl = new URL(base.href);
      if (page > 1) pageUrl.searchParams.set("page", String(page));
      const html = await context.fetchText(propUrl(pageUrl.href, "category").href, { accept: "text/html", cache: false });
      const parsed = parsePropCategory(html, source, context.now, pageUrl.href);
      for (const listing of parsed) {
        if (seen.has(listing.external_id) || listings.length >= maxListings) continue;
        seen.add(listing.external_id);
        listings.push(listing);
      }
      if (parsed.length === 0) break;
    }
    const warnings = [];
    for (const listing of listings) {
      try {
        const detailHtml = await context.fetchText(listing.url, { accept: "text/html", cache: false });
        const facts = parsePropDetail(detailHtml);
        if (facts.area_total_m2 !== null) {
          listing.area_total_m2 = facts.area_total_m2;
          listing._provider_payload.area_total_m2 = facts.area_total_m2;
        }
        if (facts.area_covered_m2 !== null) {
          listing.area_covered_m2 = facts.area_covered_m2;
          listing._provider_payload.area_covered_m2 = facts.area_covered_m2;
        }
        if (facts.pet_policy !== "unknown") {
          listing.pet_policy = facts.pet_policy;
          listing._provider_payload.pet_policy = facts.pet_policy;
        }
        if (facts._provider_facts.area || facts._provider_facts.pet_policy) {
          listing._provider_payload.enrichment = facts._provider_facts;
        }
      } catch (error) {
        if ([ProviderAccessError, ProviderAuthError, ProviderRateLimitError].some((type) => error instanceof type)) throw error;
        warnings.push(`Skipped detail enrichment for ${listing.external_id}: ${sanitizeErrorMessage(error.message)}`);
      }
    }
    return { listings, warnings };
  }
};
