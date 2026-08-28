import {
  ProviderAccessError,
  ProviderConfigError,
  ProviderNetworkError,
  ProviderParseError,
  ProviderRateLimitError
} from "./_errors.mjs";
import { assertPublicHttpsUrl } from "./_http.mjs";

const USER_AGENT = "home-ops/0.2 local-first-property-scanner Playwright";

export function createBrowserTransport(options) {
  const source = options.source;
  const sleep = options.sleep ?? ((milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)));
  const timeoutMs = Number(source.timeout_ms ?? 30_000);
  const maxResponseBytes = Number(source.max_response_bytes ?? 5_000_000);
  const minIntervalMs = Number(source.min_interval_ms ?? 5_000);
  const stats = { browser_requests: 0 };
  let browser = null;
  let context = null;
  let lastRequestAt = null;

  if (![timeoutMs, maxResponseBytes, minIntervalMs].every((value) => Number.isFinite(value) && value >= 0)) {
    throw new ProviderConfigError("Browser timeout, response limit and interval must be non-negative numbers");
  }

  async function ensureBrowser() {
    if (browser) return;
    let playwright;
    try {
      playwright = await import("playwright");
    } catch (error) {
      throw new ProviderConfigError(
        "This source requires optional Playwright support; install playwright and its Chromium browser",
        { cause: error }
      );
    }
    try {
      browser = await playwright.chromium.launch({ headless: true });
      context = await browser.newContext({
        userAgent: USER_AGENT,
        serviceWorkers: "block",
        javaScriptEnabled: true
      });
    } catch (error) {
      throw new ProviderConfigError("Playwright could not launch Chromium", { cause: error });
    }
  }

  async function renderPage(value, renderOptions = {}) {
    const url = assertPublicHttpsUrl(value);
    await ensureBrowser();
    if (lastRequestAt !== null) {
      const elapsed = Date.now() - lastRequestAt;
      if (elapsed < minIntervalMs) await sleep(minIntervalMs - elapsed);
    }
    const page = await context.newPage();
    let resistance = null;
    try {
      await page.route("**/*", async (route) => {
        const request = route.request();
        const requestUrl = new URL(request.url());
        const resourceType = request.resourceType();
        const privateRoute = /^\/api\/v1\/(?:auth|contact)/.test(requestUrl.pathname)
          || /\/(?:contacto|mensajes|favoritos)(?:\/|$)/.test(requestUrl.pathname);
        if (requestUrl.origin !== url.origin
          || privateRoute
          || ["image", "media", "font"].includes(resourceType)
          || /google-analytics|analytics\.google|googletagmanager/.test(requestUrl.hostname)) {
          await route.abort("blockedbyclient");
          return;
        }
        await route.continue();
      });
      page.on("response", (response) => {
        if (response.status() === 403) resistance ??= new ProviderAccessError("Playwright encountered HTTP 403 Forbidden", { status: 403 });
        if (response.status() === 429) resistance ??= new ProviderRateLimitError("Playwright encountered HTTP 429 Too Many Requests", { status: 429 });
      });
      stats.browser_requests += 1;
      lastRequestAt = Date.now();
      const response = await page.goto(url.href, { waitUntil: "domcontentloaded", timeout: timeoutMs });
      if (!response) throw new ProviderNetworkError("Playwright navigation returned no response");
      if (response.status() === 403) throw new ProviderAccessError("HTTP 403 Forbidden", { status: 403 });
      if (response.status() === 429) throw new ProviderRateLimitError("HTTP 429 Too Many Requests", { status: 429 });
      if (response.status() >= 400) throw new ProviderNetworkError(`HTTP ${response.status()}`, { status: response.status() });
      await page.waitForSelector(renderOptions.waitFor ?? 'a[href^="/es/propiedades/"]', { timeout: timeoutMs });
      if (resistance) throw resistance;
      const html = await page.content();
      if (Buffer.byteLength(html, "utf8") > maxResponseBytes) {
        throw new ProviderParseError(`Rendered page exceeds max_response_bytes (${maxResponseBytes})`);
      }
      return html;
    } catch (error) {
      if (error?.name === "TimeoutError") {
        throw new ProviderNetworkError("Playwright navigation timed out", { code: "timeout", cause: error });
      }
      throw error;
    } finally {
      await page.close();
    }
  }

  async function close() {
    await context?.close().catch(() => {});
    await browser?.close().catch(() => {});
    context = null;
    browser = null;
  }

  return { renderPage, close, stats };
}
