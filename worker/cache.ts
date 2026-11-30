// Edge-cache policy for the worker fetch handler. Kept free of
// "cloudflare:workers" imports so the policy logic is unit-testable.
//
// The worker relies on Workers Caching (wrangler.jsonc `cache.enabled`): the
// runtime checks its cache before invoking the worker and, on a miss, stores
// any response whose Cache-Control marks it cacheable. Instead of driving the
// Cache API by hand we express intent through headers here.
// See https://developers.cloudflare.com/workers/cache/.
//
// Stop, route, and trip pages (and their .md twins) display live predictions.
// The directories, stop search, sitemap, robots and llms.txt only depend on
// static schedules or application code.
// Every cached response may also be served stale for one more TTL while the
// Worker refreshes it in the background, so a live page is at most a minute
// old and a busy page usually much less.
export const PAGE_TTL_SECONDS = 30;
export const STATIC_TTL_SECONDS = 3600;
// Browsers revalidate quickly so a user refresh picks up new departures.
export const BROWSER_TTL_SECONDS = 15;

export interface CacheRule {
  ttlSeconds: number;
}

// Allowlist; anything not matched here (notably all /api/* routes, which
// TRMNL devices poll for fresh data) is served uncached.
export function cacheRuleFor(pathname: string): CacheRule | null {
  if (
    pathname === "/" ||
    pathname === "/sitemap.xml" ||
    pathname === "/robots.txt" ||
    pathname === "/llms.txt" ||
    pathname === "/search.md" ||
    /^\/a\/[^/]+\/?$/.test(pathname)
  ) {
    return { ttlSeconds: STATIC_TTL_SECONDS };
  }
  if (/^\/a\/[^/]+\/[rst]\/[^/]+\/?$/.test(pathname)) {
    return { ttlSeconds: PAGE_TTL_SECONDS };
  }
  return null;
}

// Headers used by React Server Component / Next router negotiation; those
// responses must never be cached under the page's HTML URL.
const RSC_NEGOTIATION_HEADERS = [
  "rsc",
  "next-router-state-tree",
  "next-router-prefetch",
];

export function shouldBypassCache(request: Request): boolean {
  if (request.method !== "GET") return true;
  if (request.headers.has("cookie") || request.headers.has("authorization")) {
    return true;
  }
  for (const header of RSC_NEGOTIATION_HEADERS) {
    if (request.headers.has(header)) return true;
  }
  return false;
}

// Merge additional field names into an existing Vary header without dropping
// what the framework already set (e.g. Accept-Encoding) or duplicating names.
// Fields in `without` are removed from the framework's list.
function appendVary(
  headers: Headers,
  fields: string[],
  without: string[] = [],
): void {
  const dropped = new Set(without.map((f) => f.toLowerCase()));
  const existing = (headers.get("Vary") || "")
    .split(",")
    .map((f) => f.trim())
    .filter((f) => f && !dropped.has(f.toLowerCase()));
  const seen = new Set(existing.map((f) => f.toLowerCase()));
  if (seen.has("*")) return;
  for (const field of fields) {
    if (!seen.has(field.toLowerCase())) {
      existing.push(field);
      seen.add(field.toLowerCase());
    }
  }
  headers.set("Vary", existing.join(", "));
}

// Mark a response cacheable in the shared edge cache for `ttlSeconds`, plus
// the same again as stale-while-revalidate.
export function withCacheHeaders(
  response: Response,
  ttlSeconds: number,
): Response {
  // vinext negotiates Flight via either the .rsc suffix or Accept. Inspect
  // the final representation so both forms honor the framework's no-store.
  if (
    response.headers.has("Set-Cookie") ||
    response.headers.get("Content-Type")?.startsWith("text/x-component")
  ) {
    return withPrivateHeaders(response);
  }
  const result = new Response(response.body, response);
  result.headers.set(
    "Cache-Control",
    `public, max-age=${BROWSER_TTL_SECONDS}, s-maxage=${ttlSeconds}, stale-while-revalidate=${ttlSeconds}`,
  );
  // A hit is served before our request-side bypass can run, so match only the
  // anonymous representation. vinext's client requests flight payloads at
  // `.rsc` URLs, which have their own cache keys, so the framework's Accept is
  // dropped: the cache matches Vary values exactly and every crawler sends a
  // different one.
  appendVary(
    result.headers,
    ["Cookie", "Authorization", ...RSC_NEGOTIATION_HEADERS],
    ["Accept"],
  );
  return result;
}

// Keep a response out of the shared edge cache. Used for RSC/authenticated
// requests and for always-fresh routes like /api/* so Workers Caching never
// stores them even if the framework set a cacheable header.
export function withPrivateHeaders(response: Response): Response {
  const result = new Response(response.body, response);
  result.headers.set("Cache-Control", "private, no-store");
  return result;
}
