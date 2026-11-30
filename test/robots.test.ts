import { describe, expect, it } from "vitest";
import robots, { BLOCKED_CRAWLERS } from "../app/robots";

describe("robots", () => {
  const { rules } = robots();
  const groups = Array.isArray(rules) ? rules : [rules];

  it("keeps stop and route pages crawlable but not trips or the API", () => {
    const everyone = groups.find((g) => g.userAgent === "*");
    expect(everyone?.allow).toEqual(["/", "/a/*/t/*.md$"]);
    expect(everyone?.disallow).toEqual(["/a/*/t/", "/api/"]);
  });

  it("asks SEO and data-collection crawlers to stay away entirely", () => {
    const blocked = groups.find((g) => g.userAgent === BLOCKED_CRAWLERS);
    expect(blocked?.disallow).toBe("/");
    expect(BLOCKED_CRAWLERS).toEqual(
      expect.arrayContaining([
        "Baiduspider",
        "ElevenlabsCrawler",
        "SemrushBot",
      ]),
    );
    expect(BLOCKED_CRAWLERS).not.toContain("Googlebot");
  });
});
