import { DateTime } from "luxon";
import type { RealtimeFeedStatus } from "../../realtime-feed";

// Path segments keep the characters GTFS ids commonly use readable.
function segment(id: string): string {
  return encodeURIComponent(id).replace(/%3A/gi, ":").replace(/%40/g, "@");
}

export function siteUrls(origin: string) {
  const agency = (agencyId: string) => `${origin}/a/${segment(agencyId)}`;
  return {
    llms: `${origin}/llms.txt`,
    agency,
    stop: (agencyId: string, stopId: string) =>
      `${agency(agencyId)}/s/${segment(stopId)}`,
    route: (agencyId: string, routeId: string) =>
      `${agency(agencyId)}/r/${segment(routeId)}`,
    trip: (agencyId: string, tripId: string) =>
      `${agency(agencyId)}/t/${segment(tripId)}`,
    searchTemplate: `${origin}/search.md`,
    search: (params: Record<string, string>) =>
      `${origin}/search.md?${new URLSearchParams(params)}`,
  };
}

export type SiteUrls = ReturnType<typeof siteUrls>;

export const paths = siteUrls("");

// Page metadata that advertises a page's Markdown twin while keeping the
// root layout's sitemap link (child alternates replace the layout's).
export function markdownAlternates(markdownPath: string) {
  return {
    types: {
      "application/xml": "/sitemap.xml",
      "text/markdown": markdownPath,
    },
  };
}

export function withQuery(url: string, params: Record<string, string>) {
  const query = new URLSearchParams(params).toString();
  return query ? `${url}?${query}` : url;
}

export function link(text: string, url: string): string {
  return `[${text.replace(/[[\]\\]/g, "\\$&")}](${url})`;
}

function cell(value: string | number | null | undefined): string {
  return String(value ?? "")
    .replace(/\s+/g, " ")
    .replace(/[|`]/g, "\\$&")
    .trim();
}

export function table(
  headers: string[],
  rows: (string | number | null | undefined)[][],
): string {
  return [
    `| ${headers.join(" | ")} |`,
    `| ${headers.map(() => "---").join(" | ")} |`,
    ...rows.map((row) => `| ${row.map(cell).join(" | ")} |`),
  ].join("\n");
}

export function asOf(now: DateTime): string {
  return `${now.toFormat("h:mm a ZZZZ 'on' ccc, LLL d, yyyy")} (${now.startOf("second").toISO({ suppressMilliseconds: true })})`;
}

export function realtimeSummary(
  realtime: RealtimeFeedStatus,
  timezone: string,
): string | null {
  if (realtime.status === "not_requested") return null;
  if (realtime.status === "available") {
    const updated = realtime.sourceUpdatedAt
      ? DateTime.fromISO(realtime.sourceUpdatedAt).setZone(timezone)
      : null;
    return updated?.isValid
      ? `Live predictions: available (feed updated ${updated.toFormat("h:mm:ss a")}).`
      : "Live predictions: available.";
  }
  return "Live predictions: unavailable right now, so all times are scheduled.";
}

export function realtimeLabel(
  status: string | null,
  delay: number | null,
): string {
  if (status === "CANCELED") return "Canceled";
  if (status === "SKIPPED") return "Stop skipped";
  if (delay == null) return "Scheduled";
  const minutes = Math.round(delay / 60);
  if (minutes > 0) return `Live, ${minutes} min late`;
  if (minutes < 0) return `Live, ${-minutes} min early`;
  return "Live, on time";
}

export function minutesAway(seconds: number, currentSeconds: number): string {
  const minutes = Math.round((seconds - currentSeconds) / 60);
  return minutes <= 0 ? "now" : `${minutes} min`;
}
