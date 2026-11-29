import type { MetadataRoute } from "next";

// Crawlers that add load without sending riders. The zone firewall also
// blocks these by user agent; robots.txt stays reachable so they can comply.
export const BLOCKED_CRAWLERS = [
  "AhrefsBot",
  "Baiduspider",
  "DotBot",
  "ElevenlabsCrawler",
  "ExaSearchBot",
  "MJ12bot",
  "SERankingBacklinksBot",
  "SemrushBot",
];

export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      {
        userAgent: "*",
        allow: "/",
        // Trip ids change with every schedule import and each trip links to
        // a variant per stop, so these pages only waste crawl budget.
        disallow: ["/a/*/t/", "/api/"],
      },
      { userAgent: BLOCKED_CRAWLERS, disallow: "/" },
    ],
    sitemap: "https://transit.directory/sitemap.xml",
  };
}
