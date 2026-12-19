import { ProviderConfigError, ProviderParseError } from "./_errors.mjs";
import { assertPublicHttpsUrl } from "./_http.mjs";
import { validateCompliance } from "./_compliance.mjs";

const API_ORIGIN = "https://api.casasweb.com";
const API_PATH = "/propiedades";
const MAX_LISTINGS_CAP = 25;
const MAX_RESPONSE_ITEMS = 50;
const MIN_INTERVAL_MS = 5_000;
const QUERY_KEYS = new Set([
  "contrato", "tipo", "depto", "region", "zona", "dorm", "banos",
  "desde", "hasta", "privado", "garaje", "proyecto"
]);
const INTEGER_QUERY_KEYS = new Set(["region", "zona", "dorm", "banos", "desde", "hasta", "garaje"]);
const FLAG_QUERY_KEYS = new Set(["privado", "proyecto"]);
const PROPERTY_TYPES = { a: "apartment", c: "house" };

function plainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
}

function casaswebUrl(value) {
  const url = assertPublicHttpsUrl(value);
  if (url.origin !== API_ORIGIN || url.pathname !== API_PATH || url.hash) {
    throw new ProviderConfigError(`casasweb url must use ${API_ORIGIN}${API_PATH} without a fragment`);
  }

  const seen = new Set();
  for (const [key, queryValue] of url.searchParams) {
    if (!QUERY_KEYS.has(key)) throw new ProviderConfigError(`casasweb query parameter is not allowed: ${key}`);
    if (seen.has(key)) throw new ProviderConfigError(`casasweb query parameter must not be repeated: ${key}`);
    seen.add(key);
    if (INTEGER_QUERY_KEYS.has(key) && !/^(?:0|[1-9]\d*)$/.test(queryValue)) {
      throw new ProviderConfigError(`casasweb query parameter ${key} must be a non-negative integer`);
    }
    if (FLAG_QUERY_KEYS.has(key) && !/^[01]$/.test(queryValue)) {
      throw new ProviderConfigError(`casasweb query parameter ${key} must be 0 or 1`);
    }
  }
  if (url.searchParams.get("contrato") !== "A") {
    throw new ProviderConfigError("casasweb requires contrato=A");
  }
  if (!PROPERTY_TYPES[url.searchParams.get("tipo")]) {
    throw new ProviderConfigError("casasweb requires tipo=a or tipo=c");
  }
  if (url.searchParams.get("depto") !== "1") {
    throw new ProviderConfigError("casasweb requires depto=1");
  }
  return url;
}

function optionalText(record, key) {
  const value = record[key];
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") throw new ProviderParseError(`Casasweb record ${key} must be a string or null`);
  return value.replace(/\s+/g, " ").trim() || null;
}

function optionalNumber(record, key, { integer = false, positive = false } = {}) {
  const value = record[key];
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "number" && typeof value !== "string") {
    throw new ProviderParseError(`Casasweb record ${key} must be numeric or null`);
  }
  if (typeof value === "string" && !/^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(value)) {
    throw new ProviderParseError(`Casasweb record ${key} is malformed`);
  }
  const number = Number(value);
  if (!Number.isFinite(number) || (integer && !Number.isInteger(number))) {
    throw new ProviderParseError(`Casasweb record ${key} is malformed`);
  }
  if (positive ? number <= 0 : number < 0) return null;
  return number;
}

function currency(value) {
  const symbol = String(value ?? "").toUpperCase().replace(/\s/g, "");
  if (["$", "$U", "UYU"].includes(symbol)) return "UYU";
  if (["USD", "U$S", "US$"].includes(symbol)) return "USD";
  return null;
}

function safeTitle(value) {
  if (!value) return null;
  if (/(?:https?:\/\/|www\.|[\w.+-]+@[\w.-]+\.[a-z]{2,}|\b(?:whats?app|tel(?:efono)?|cel(?:ular)?|contacto)\b)/i.test(value)) return null;
  const phoneLike = value.match(/(?:\+?\d[\s().-]*){7,}/g) ?? [];
  return phoneLike.some((match) => match.replace(/\D/g, "").length >= 7) ? null : value;
}

function parking(record) {
  const vehicles = optionalNumber(record, "cantVehiculos", { integer: true });
  if (vehicles !== null) return vehicles;
  const value = record.garaje;
  if (value === undefined || value === null || value === "") return null;
  if (typeof value === "boolean") return value ? 1 : 0;
  if (typeof value === "string" && /^(?:si|sí)$/i.test(value.trim())) return 1;
  if (typeof value === "string" && /^no$/i.test(value.trim())) return 0;
  return optionalNumber(record, "garaje", { integer: true });
}

function parseRecord(record, source, now, queryUrl) {
  if (!plainObject(record)) throw new ProviderParseError("Casasweb response records must be objects");
  if (typeof record.ref !== "string" || !/^(?:CW(?:TKA)?|TKA)\d+$/.test(record.ref)) {
    throw new ProviderParseError("Casasweb record ref must match a supported CW reference");
  }

  const title = safeTitle(optionalText(record, "titulo"));
  const adminArea = optionalText(record, "Departamento");
  const responseType = optionalText(record, "tipo");
  const expectedType = queryUrl.searchParams.get("tipo") === "a" ? "apartamento" : "casa";
  if (normalizedText(adminArea) !== "montevideo" || normalizedText(responseType) !== expectedType) {
    throw new ProviderParseError("Casasweb record taxonomy does not match the declared source query");
  }
  const neighborhood = optionalText(record, "Zona");
  const rawCurrency = optionalText(record, "MonA");
  const mappedCurrency = currency(rawCurrency);
  const rawPrice = optionalNumber(record, "precioA");
  const price = rawPrice !== null && mappedCurrency ? rawPrice : null;
  const priceCurrency = price === null ? null : mappedCurrency;
  const expenses = optionalNumber(record, "expensas");
  const bedrooms = optionalNumber(record, "dorms", { integer: true });
  const bathrooms = optionalNumber(record, "banos", { integer: true });
  const parkingSpaces = parking(record);
  const coveredArea = optionalNumber(record, "areaEdificada", { positive: true });
  const modifiedAt = optionalText(record, "fechaMod");
  const operation = "rent";
  const propertyType = PROPERTY_TYPES[queryUrl.searchParams.get("tipo")];
  const countryCode = source.defaults?.country_code ?? null;
  const city = source.defaults?.city ?? null;

  return {
    external_id: record.ref,
    url: `https://casasweb.com/${record.ref}`,
    // fechaMod is a modification marker, not evidence of publication time.
    published_at: null,
    operation,
    property_type: propertyType,
    title,
    description: null,
    country_code: countryCode,
    admin_area: adminArea,
    city,
    neighborhood,
    address: null,
    price,
    currency: priceCurrency,
    expenses,
    bedrooms,
    bathrooms,
    parking_spaces: parkingSpaces,
    area_covered_m2: coveredArea,
    _provider_payload: {
      ref: record.ref,
      fecha_mod: modifiedAt,
      title,
      admin_area: adminArea,
      neighborhood,
      price,
      currency: priceCurrency,
      expenses,
      bedrooms,
      bathrooms,
      parking_spaces: parkingSpaces,
      area_covered_m2: coveredArea
    },
    _home_ops_inferred_fields: [
      "property.operation",
      "property.property_type",
      countryCode ? "property.location.country_code" : null,
      city ? "property.location.city" : null
    ].filter(Boolean),
    _home_ops_source: {
      provider: source.provider ?? "casasweb",
      retrieved_at: now
    }
  };
}

function normalizedText(value) {
  return String(value ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
}

export function parseCasaswebResponse(response, source, now, sourceUrl = source.url, warnings = null) {
  const queryUrl = casaswebUrl(sourceUrl);
  if (!Array.isArray(response)) throw new ProviderParseError("Casasweb response must be an array");
  if (response.length > MAX_RESPONSE_ITEMS) {
    throw new ProviderParseError(`Casasweb response cannot contain more than ${MAX_RESPONSE_ITEMS} records`);
  }
  const parsed = [];
  let firstFailure = null;
  for (const [index, record] of response.entries()) {
    try {
      parsed.push(parseRecord(record, source, now, queryUrl));
    } catch (error) {
      // Without a warnings sink parsing stays strict. A taxonomy mismatch means
      // the query was not honored, so it always fails the whole source.
      if (!warnings || !(error instanceof ProviderParseError) || /taxonomy/.test(error.message)) throw error;
      firstFailure ??= error;
      warnings.push(`Skipped record ${index + 1}: ${error.message}`);
    }
  }
  if (firstFailure && parsed.length === 0) throw firstFailure;
  const seen = new Set();
  return parsed.filter((listing) => {
    if (seen.has(listing.external_id)) return false;
    seen.add(listing.external_id);
    return true;
  });
}

export default {
  id: "casasweb",
  detect(source) {
    return typeof source.url === "string" && source.url.startsWith(`${API_ORIGIN}${API_PATH}`);
  },
  async fetch(source, context) {
    if (!source.url) throw new ProviderConfigError("casasweb requires its API url");
    validateCompliance(source, context.now);
    if (source.compliance?.terms_status !== "ambiguous") {
      throw new ProviderConfigError("casasweb requires compliance.terms_status: ambiguous");
    }

    const maxListings = Number(source.max_listings ?? 10);
    const minInterval = Number(source.min_interval_ms ?? 0);
    const maxRetries = Number(source.max_retries ?? 1);
    if (!Number.isInteger(maxListings) || maxListings < 1 || maxListings > MAX_LISTINGS_CAP) {
      throw new ProviderConfigError(`casasweb max_listings must be an integer from 1 to ${MAX_LISTINGS_CAP}`);
    }
    if (!Number.isFinite(minInterval) || minInterval < MIN_INTERVAL_MS) {
      throw new ProviderConfigError(`casasweb min_interval_ms must be at least ${MIN_INTERVAL_MS}`);
    }
    if (!Number.isInteger(maxRetries) || maxRetries < 0 || maxRetries > 1) {
      throw new ProviderConfigError("casasweb max_retries must be an integer from 0 to 1");
    }

    const url = casaswebUrl(source.url);
    const response = await context.fetchJson(url.href, { cache: false });
    const warnings = [];
    const listings = parseCasaswebResponse(response, source, context.now, url.href, warnings).slice(0, maxListings);
    return { listings, warnings };
  }
};
