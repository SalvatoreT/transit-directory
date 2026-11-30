import { describe, expect, it } from "vitest";
import {
  BROWSER_TTL_SECONDS,
  PAGE_TTL_SECONDS,
  STATIC_TTL_SECONDS,
  cacheRuleFor,
  shouldBypassCache,
  withCacheHeaders,
  withPrivateHeaders,
} from "../worker/cache";

describe("cacheRuleFor", () => {
  it("reuses static directories and metadata for an hour", () => {
    expect(cacheRuleFor("/")).toEqual({ ttlSeconds: STATIC_TTL_SECONDS });
    expect(cacheRuleFor("/a/BA")).toEqual({ ttlSeconds: STATIC_TTL_SECONDS });
    expect(cacheRuleFor("/sitemap.xml")).toEqual({
      ttlSeconds: STATIC_TTL_SECONDS,
    });
    expect(cacheRuleFor("/robots.txt")).toEqual({
      ttlSeconds: STATIC_TTL_SECONDS,
    });
  });

  it("caches agent Markdown like the matching HTML pages", () => {
    for (const path of ["/llms.txt", "/search.md", "/a/BA.md"]) {
      expect(cacheRuleFor(path)).toEqual({ ttlSeconds: STATIC_TTL_SECONDS });
    }
    for (const path of ["/a/BA/s/EMBR.md", "/a/BA/r/RED.md", "/a/BA/t/T1.md"]) {
      expect(cacheRuleFor(path)).toEqual({ ttlSeconds: PAGE_TTL_SECONDS });
    }
  });

  it("keeps live stop, route and trip pages briefly", () => {
    expect(cacheRuleFor("/a/BA/s/STOP1")).toEqual({
      ttlSeconds: PAGE_TTL_SECONDS,
    });
    expect(cacheRuleFor("/a/BA/r/ROUTE1")).toEqual({
      ttlSeconds: PAGE_TTL_SECONDS,
    });
    expect(cacheRuleFor("/a/BA/t/TRIP1")).toEqual({
      ttlSeconds: PAGE_TTL_SECONDS,
    });
  });

  it("never caches API routes (TRMNL devices need fresh data)", () => {
    expect(cacheRuleFor("/api/trmnl/data")).toBeNull();
    expect(cacheRuleFor("/api/trmnl/markup")).toBeNull();
    expect(cacheRuleFor("/api/trmnl/preview/full")).toBeNull();
  });

  it("leaves unknown paths uncached", () => {
    expect(cacheRuleFor("/favicon.svg")).toBeNull();
    expect(cacheRuleFor("/admin")).toBeNull();
    expect(cacheRuleFor("/a/BA/private")).toBeNull();
  });
});

describe("shouldBypassCache", () => {
  const url = "https://transit.directory/a/BA";

  it("allows plain GET requests", () => {
    expect(shouldBypassCache(new Request(url))).toBe(false);
  });

  it("bypasses non-GET methods", () => {
    expect(shouldBypassCache(new Request(url, { method: "POST" }))).toBe(true);
    expect(shouldBypassCache(new Request(url, { method: "HEAD" }))).toBe(true);
  });

  it("bypasses requests carrying cookies or authorization", () => {
    expect(
      shouldBypassCache(new Request(url, { headers: { cookie: "sid=1" } })),
    ).toBe(true);
    expect(
      shouldBypassCache(
        new Request(url, { headers: { authorization: "Bearer x" } }),
      ),
    ).toBe(true);
  });

  it("bypasses RSC negotiation requests so flight payloads never cache", () => {
    expect(shouldBypassCache(new Request(url, { headers: { rsc: "1" } }))).toBe(
      true,
    );
    expect(
      shouldBypassCache(
        new Request(url, { headers: { "next-router-state-tree": "x" } }),
      ),
    ).toBe(true);
    expect(
      shouldBypassCache(
        new Request(url, { headers: { "next-router-prefetch": "1" } }),
      ),
    ).toBe(true);
  });
});

describe("withCacheHeaders", () => {
  it("sets shared and browser cache lifetimes with background refresh", () => {
    const result = withCacheHeaders(new Response("ok"), PAGE_TTL_SECONDS);
    expect(result.headers.get("cache-control")).toBe(
      `public, max-age=${BROWSER_TTL_SECONDS}, s-maxage=30, stale-while-revalidate=30`,
    );
  });

  it("distinguishes anonymous HTML from personalized and router requests", () => {
    const result = withCacheHeaders(new Response("ok"), 60);
    const vary = (result.headers.get("vary") || "").toLowerCase();
    expect(vary).toContain("rsc");
    expect(vary).toContain("next-router-state-tree");
    expect(vary).toContain("next-router-prefetch");
    expect(vary).toContain("cookie");
    expect(vary).toContain("authorization");
  });

  it("does not split HTML entries by each client's Accept header", () => {
    const framework = new Response("ok", {
      headers: { Vary: "RSC, Accept, Accept-Encoding" },
    });
    const result = withCacheHeaders(framework, 60);
    const vary = (result.headers.get("vary") || "").toLowerCase().split(", ");
    expect(vary).not.toContain("accept");
    expect(vary).toEqual(
      expect.arrayContaining(["rsc", "accept-encoding", "cookie"]),
    );
  });

  it.each([
    ["Content-Type", "text/x-component; charset=utf-8"],
    ["Set-Cookie", "sid=1"],
  ])("keeps responses with %s private", (name, value) => {
    const response = new Response("body", { headers: { [name]: value } });
    expect(withCacheHeaders(response, 60).headers.get("cache-control")).toBe(
      "private, no-store",
    );
  });

  it("retains a framework wildcard that opts out of shared reuse", () => {
    const response = new Response("body", { headers: { Vary: "*" } });
    expect(withCacheHeaders(response, 60).headers.get("vary")).toBe("*");
  });

  it("keeps a Vary the framework already set", () => {
    const result = withCacheHeaders(
      new Response("ok", { headers: { Vary: "Accept-Encoding" } }),
      60,
    );
    const vary = (result.headers.get("vary") || "").toLowerCase();
    expect(vary).toContain("accept-encoding");
    expect(vary).toContain("rsc");
  });

  it("preserves the response body and status", async () => {
    const result = withCacheHeaders(
      new Response("body", { status: 200, headers: { "x-keep": "1" } }),
      30,
    );
    expect(result.status).toBe(200);
    expect(result.headers.get("x-keep")).toBe("1");
    expect(await result.text()).toBe("body");
  });
});

describe("withPrivateHeaders", () => {
  it("marks the response uncacheable in the shared cache", () => {
    const result = withPrivateHeaders(new Response("ok"));
    expect(result.headers.get("cache-control")).toBe("private, no-store");
  });

  it("preserves the response body and status", async () => {
    const result = withPrivateHeaders(
      new Response("body", { status: 200, headers: { "x-keep": "1" } }),
    );
    expect(result.status).toBe(200);
    expect(result.headers.get("x-keep")).toBe("1");
    expect(await result.text()).toBe("body");
  });
});
