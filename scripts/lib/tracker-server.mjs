import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { buildLiveTrackerView, runTrackerDiscard } from "../tracker.mjs";
import { TrackerConflictError, TrackerNotFoundError, TrackerValidationError } from "./tracker.mjs";
import { renderTrackerView } from "./tracker-view.mjs";

const HOST = "127.0.0.1";
const BODY_LIMIT = 8192;
const LISTING_ID = "lst_[a-f0-9]{16}";

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function privateHeaders(contentType, nonce = null) {
  const script = nonce ? `'nonce-${nonce}'` : "'none'";
  return {
    "Cache-Control": "no-store",
    "Content-Type": contentType,
    "Content-Security-Policy": `default-src 'none'; script-src ${script}; style-src 'unsafe-inline'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`,
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY"
  };
}

function sendJson(response, status, value, extra = {}) {
  response.writeHead(status, { ...privateHeaders("application/json; charset=utf-8"), ...extra });
  response.end(`${JSON.stringify(value)}\n`);
}

function oneHeader(request, name) {
  const values = [];
  for (let index = 0; index < request.rawHeaders.length; index += 2) {
    if (request.rawHeaders[index].toLowerCase() === name) values.push(request.rawHeaders[index + 1]);
  }
  return values.length === 1 ? values[0] : null;
}

function validToken(actual, expected) {
  if (typeof actual !== "string") return false;
  const left = Buffer.from(actual);
  const right = Buffer.from(expected);
  return left.length === right.length && timingSafeEqual(left, right);
}

async function readJson(request) {
  const contentType = oneHeader(request, "content-type");
  if (!contentType || !/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(contentType)) {
    throw new HttpError(415, "Content-Type must be application/json");
  }
  const declared = oneHeader(request, "content-length");
  if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > BODY_LIMIT)) throw new HttpError(413, "Request body is too large");
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > BODY_LIMIT) throw new HttpError(413, "Request body is too large");
    chunks.push(chunk);
  }
  let text;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks));
  } catch {
    throw new HttpError(400, "Request body must be valid UTF-8");
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new HttpError(400, "Request body must be valid JSON");
  }
}

function validateDiscardBody(body, csrfToken) {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new HttpError(400, "Request body must be a JSON object");
  const keys = Object.keys(body);
  if (keys.some((key) => !["csrf_token", "expected_updated_at", "reason"].includes(key))) throw new HttpError(400, "Request body contains an unsupported field");
  if (!validToken(body.csrf_token, csrfToken)) throw new HttpError(403, "Invalid CSRF token");
  if (typeof body.expected_updated_at !== "string") throw new HttpError(400, "expected_updated_at is required");
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(body.expected_updated_at)
      || Number.isNaN(new Date(body.expected_updated_at).valueOf())) {
    throw new HttpError(400, "expected_updated_at must be an RFC 3339 timestamp");
  }
  if (body.reason !== undefined && (typeof body.reason !== "string" || body.reason.trim() === "")) {
    throw new HttpError(400, "reason must contain non-whitespace text");
  }
  return body;
}

function parsePort(value) {
  const port = value === undefined ? 0 : Number(value);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error("--port must be an integer from 0 through 65535");
  return port;
}

export async function startTrackerServer(options = {}) {
  const csrfToken = randomBytes(32).toString("hex");
  let origin;
  const server = createServer(async (request, response) => {
    try {
      if (oneHeader(request, "host") !== origin.slice("http://".length)) throw new HttpError(400, "Invalid Host header");
      const target = new URL(request.url, origin);
      if (target.origin !== origin) throw new HttpError(400, "Invalid request target");
      if (target.search) throw new HttpError(404, "Not found");
      const detail = new RegExp(`^/listings/(${LISTING_ID})$`).exec(target.pathname);
      const discard = new RegExp(`^/api/listings/(${LISTING_ID})/discard$`).exec(target.pathname);

      if ((target.pathname === "/" || detail) && request.method !== "GET") {
        throw new HttpError(405, "Method not allowed");
      }
      if (discard && request.method !== "POST") throw new HttpError(405, "Method not allowed");
      if (request.method === "GET" && (target.pathname === "/" || detail)) {
        const view = await buildLiveTrackerView(options);
        if (detail && !view.listings.some((listing) => listing.id === detail[1])) throw new HttpError(404, "Listing not found");
        const nonce = randomBytes(24).toString("base64url");
        const html = renderTrackerView(view, {
          mode: "interactive",
          csrfToken,
          nonce,
          initialListingId: detail?.[1]
        });
        response.writeHead(200, privateHeaders("text/html; charset=utf-8", nonce));
        response.end(html);
        return;
      }
      if (request.method === "POST" && discard) {
        if (oneHeader(request, "origin") !== origin) throw new HttpError(403, "Invalid Origin header");
        const body = validateDiscardBody(await readJson(request), csrfToken);
        const result = await runTrackerDiscard({
          tracker: options.tracker,
          inventory: options.inventory,
          listing: discard[1],
          expectedUpdatedAt: body.expected_updated_at,
          reason: body.reason,
          now: options.now
        });
        sendJson(response, 200, {
          listing_id: result.record.listing_id,
          state: result.record.state,
          updated_at: result.record.updated_at,
          events: result.events
        });
        return;
      }
      throw new HttpError(404, "Not found");
    } catch (error) {
      if (response.headersSent) return response.destroy();
      if (error instanceof TrackerNotFoundError) return sendJson(response, 404, { error: error.message });
      if (error instanceof TrackerConflictError) return sendJson(response, 409, { error: error.message });
      if (error instanceof TrackerValidationError) return sendJson(response, 400, { error: error.message });
      if (error instanceof HttpError) {
        const extra = error.status === 405 ? { Allow: request.url?.startsWith("/api/") ? "POST" : "GET" } : {};
        return sendJson(response, error.status, { error: error.message }, extra);
      }
      return sendJson(response, 500, { error: "Internal server error" });
    }
  });
  server.requestTimeout = 10_000;
  server.headersTimeout = 5_000;
  server.maxHeadersCount = 32;

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(parsePort(options.port), HOST, () => {
      server.off("error", reject);
      resolve();
    });
  });
  const address = server.address();
  origin = `http://${HOST}:${address.port}`;
  return {
    server,
    host: HOST,
    port: address.port,
    url: `${origin}/`,
    csrfToken,
    close: () => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))
  };
}
