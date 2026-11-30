import { DateTime } from "luxon";
import {
  getAgencies,
  getAgency,
  getDeparturesWithRealtime,
  getRoute,
  getRouteByPk,
  getRouteStops,
  getRoutes,
  getStop,
  getStops,
  getTrip,
  getTripStops,
  searchStops,
  type DeparturesData,
  type RoutesData,
  type StopService,
} from "../../db";
import { distanceMeters } from "../../db-queries";
import { getServiceDay, type ServiceDay } from "../../service-day";
import {
  DEFAULT_SEARCH_RADIUS_METERS,
  DEFAULT_STOP_WINDOW_MINUTES,
  MAX_SEARCH_RADIUS_METERS,
  MAX_STOP_WINDOW_MINUTES,
} from "./limits";
import {
  asOf,
  link,
  minutesAway,
  realtimeLabel,
  realtimeSummary,
  siteUrls,
  table,
  withQuery,
  type SiteUrls,
} from "./markdown";

export interface AgentPage {
  status: number;
  body: string;
}

type Agency = NonNullable<Awaited<ReturnType<typeof getAgency>>>;

const MAX_STOP_ROWS = 100;
const ROUTE_WINDOW_SECONDS = 4 * 60 * 60;
const ROUTE_TIMES_PER_STOP = 3;
const AGENCY_STOP_LIST_MAX = 150;
const SEARCH_RESULTS = 20;
const SERVES_MAX_ROUTES = 6;
const SERVES_MAX_HEADSIGNS = 3;

function page(sections: (string | null | undefined)[], status = 200) {
  return { status, body: sections.filter(Boolean).join("\n\n") + "\n" };
}

function routeName(route: {
  route_id: string;
  route_short_name: string | null;
  route_long_name: string | null;
}): string {
  return route.route_short_name || route.route_long_name || route.route_id;
}

function findHelp(urls: SiteUrls): string {
  return `Find stops with \`${urls.searchTemplate}?q={stop name or code}\` or browse agencies at ${urls.llms}.`;
}

function agencyNotFound(urls: SiteUrls, agencyId: string): AgentPage {
  return page(
    [
      "# Agency not found",
      `No active agency has the id \`${agencyId}\`. Agency ids are listed at ${urls.llms}.`,
    ],
    404,
  );
}

function disrupted(dep: { realtime_status: string | null }): boolean {
  return (
    dep.realtime_status === "CANCELED" || dep.realtime_status === "SKIPPED"
  );
}

function predictedSeconds(dep: DeparturesData): number {
  return disrupted(dep)
    ? dep.departure_time
    : dep.departure_time + (dep.delay ?? 0);
}

// "5:42 PM (in 7 min, live, on time)" for compact per-stop listings.
function briefDeparture(
  dep: DeparturesData,
  serviceDay: ServiceDay,
  timezone: string,
): string {
  const seconds = predictedSeconds(dep);
  const clock = serviceDay.formatTime(seconds, timezone);
  if (disrupted(dep)) {
    return `${clock} ${realtimeLabel(dep.realtime_status, null).toLowerCase()}`;
  }
  const away = minutesAway(seconds, serviceDay.currentSeconds);
  const live =
    dep.delay == null
      ? ""
      : `, ${realtimeLabel(dep.realtime_status, dep.delay).toLowerCase()}`;
  return `${clock} (${away === "now" ? "now" : `in ${away}`}${live})`;
}

// Matches a route by id, then by short or long name, case-insensitively.
async function findRoute(
  agency: Agency,
  routeParam: string,
): Promise<RoutesData | null> {
  const exact = await getRoute(routeParam, agency.feed_version_id);
  if (exact) return exact;
  const wanted = routeParam.toLowerCase();
  const routes = await getRoutes({
    feed_version_id: agency.feed_version_id,
    agency_pk: agency.agency_pk,
  });
  return (
    routes.find((route) =>
      [route.route_id, route.route_short_name, route.route_long_name].some(
        (name) => name?.toLowerCase() === wanted,
      ),
    ) ?? null
  );
}

export async function llmsTxt(origin: string): Promise<AgentPage> {
  const urls = siteUrls(origin);
  const agencies = (await getAgencies()).toSorted((a, b) =>
    a.agency_name.localeCompare(b.agency_name),
  );
  const example = agencies[0]?.agency_id ?? "{agency_id}";
  return page([
    "# Transit Directory",
    "> Live departure times for San Francisco Bay Area public transit. Schedules come from 511.org GTFS feeds and are merged with live GTFS-Realtime predictions when they are available.",
    [
      'Every HTML page has a Markdown version at the same URL plus `.md`. To answer "when is the next bus or train":',
      "",
      `1. Find the stop: \`${urls.searchTemplate}?q={stop name, cross streets, or stop code}\`. Add \`&agency={agency_id}\` to search one agency, or pass \`lat\` and \`lon\` (with or without \`q\`) for the stops nearest a point. Each result lists the routes and destinations it serves, so pick the stop whose destinations match the direction of travel.`,
      `2. Get departures: \`${origin}/a/{agency_id}/s/{stop_id}.md\`. Add \`?route={route name or id}\` to keep one route and \`?minutes={1-${MAX_STOP_WINDOW_MINUTES}}\` to change the ${DEFAULT_STOP_WINDOW_MINUTES}-minute window.`,
      `3. To see when a vehicle reaches later stops, follow a departure's trip link: \`${origin}/a/{agency_id}/t/{trip_id}.md\`.`,
      "",
      "Times are local to each agency and every page states its time zone. Departure, route and trip pages are at most about a minute old.",
      "",
      "In a browser, every HTML page also registers these lookups as WebMCP tools (`list_agencies`, `search_stops`, `get_stop_departures`, `list_routes`, `get_route`, `get_trip`).",
    ].join("\n"),
    [
      "## Agencies",
      "",
      ...agencies.map(
        (agency) =>
          `- ${link(agency.agency_name, `${urls.agency(agency.agency_id)}.md`)}: agency_id \`${agency.agency_id}\`, routes and stops`,
      ),
    ].join("\n"),
    [
      "## Lookups",
      "",
      `- ${link("Stop search", urls.search({ q: "embarcadero" }))}: stops by name or stop code (\`q\`), optionally within one agency (\`agency\`) or near a point (\`lat\`, \`lon\`, \`radius\` in meters up to ${MAX_SEARCH_RADIUS_METERS})`,
      `- ${link("Agency", `${urls.agency(example)}.md`)}: \`/a/{agency_id}.md\` lists an agency's routes (and stops when there are few)`,
      "- Stop departures: `/a/{agency_id}/s/{stop_id}.md` lists upcoming departures with live status, soonest first",
      "- Route: `/a/{agency_id}/r/{route_id}.md` lists each direction's stops with their next departures",
      "- Trip: `/a/{agency_id}/t/{trip_id}.md` lists one vehicle's stops with arrival and departure times",
    ].join("\n"),
    [
      "## Optional",
      "",
      `- ${link("Sitemap", `${origin}/sitemap.xml`)}: HTML agency and route pages`,
      `- ${link("Source code", "https://github.com/SalvatoreT/transit-directory")}: how schedules and predictions are imported`,
    ].join("\n"),
  ]);
}

export async function agencyPage(
  origin: string,
  agencyId: string,
): Promise<AgentPage> {
  const urls = siteUrls(origin);
  const agency = await getAgency(agencyId);
  if (!agency) return agencyNotFound(urls, agencyId);
  const { agency_id, agency_name, agency_pk, feed_version_id } = agency;

  const [routes, stops] = await Promise.all([
    getRoutes({ feed_version_id, agency_pk }),
    getStops({ feed_version_id, is_parent: true }),
  ]);
  stops.sort((a, b) => a.stop_name.localeCompare(b.stop_name));

  const stopSection =
    stops.length <= AGENCY_STOP_LIST_MAX
      ? [
          `## Stops (${stops.length})`,
          table(
            ["Stop", "Stop ID", "Departures"],
            stops.map((stop) => [
              stop.stop_name,
              stop.stop_id,
              link("departures", `${urls.stop(agency_id, stop.stop_id)}.md`),
            ]),
          ),
        ].join("\n\n")
      : `## Stops\n\n${agency_name} has ${stops.length} stops. Search them with \`${urls.searchTemplate}?agency=${agency_id}&q={stop name or code}\`.`;

  return page([
    `# ${agency_name} (${agency_id})`,
    `Time zone: ${agency.agency_timezone}. HTML page: ${urls.agency(agency_id)}`,
    `Find a stop with \`${urls.searchTemplate}?agency=${agency_id}&q={stop name or code}\`, then get its departures at \`${urls.agency(agency_id)}/s/{stop_id}.md\`.`,
    `## Routes (${routes.length})`,
    table(
      ["Route", "Name", "Route ID", "Details"],
      routes.map((route) => [
        route.route_short_name,
        route.route_long_name,
        route.route_id,
        link("stops and times", `${urls.route(agency_id, route.route_id)}.md`),
      ]),
    ),
    stopSection,
  ]);
}

function parseWindowMinutes(value: string | null): number {
  const minutes = Number.parseInt(value ?? "", 10);
  if (!Number.isFinite(minutes) || minutes < 1) {
    return DEFAULT_STOP_WINDOW_MINUTES;
  }
  return Math.min(minutes, MAX_STOP_WINDOW_MINUTES);
}

export async function stopPage(
  origin: string,
  agencyId: string,
  stopId: string,
  params: URLSearchParams,
): Promise<AgentPage> {
  const urls = siteUrls(origin);
  const agency = await getAgency(agencyId);
  if (!agency) return agencyNotFound(urls, agencyId);
  const { agency_id, agency_name, feed_version_id, agency_timezone } = agency;

  const stop = await getStop(stopId, feed_version_id);
  if (!stop) {
    return page(
      [
        "# Stop not found",
        `${agency_name} has no stop with the id \`${stopId}\`. Search by name or stop code: ${urls.search({ agency: agency_id, q: stopId })}`,
      ],
      404,
    );
  }

  const routeParam = params.get("route")?.trim();
  const route = routeParam ? await findRoute(agency, routeParam) : null;
  if (routeParam && !route) {
    return page(
      [
        "# Route not found",
        `${agency_name} has no route named \`${routeParam}\`. Departures for every route: ${urls.stop(agency_id, stop.stop_id)}.md. Routes: ${urls.agency(agency_id)}.md`,
      ],
      404,
    );
  }

  const children = await getStops({
    feed_version_id,
    parent_station_pk: stop.stop_pk,
  });
  const targets = children.length > 0 ? children : [stop];
  const stopsByPk = new Map(targets.map((s) => [s.stop_pk, s]));

  const now = DateTime.now().setZone(agency_timezone);
  const serviceDay = getServiceDay(now);
  const { currentSeconds, todayNoon, todayColumn } = serviceDay;
  const windowMinutes = parseWindowMinutes(params.get("minutes"));

  const { departures, realtime } = await getDeparturesWithRealtime(
    {
      feed_version_id,
      stopPks: [...stopsByPk.keys()],
      route_pk: route?.route_pk,
      currentSeconds,
      endSeconds: currentSeconds + windowMinutes * 60,
      todayNoon,
      todayColumn,
      limit: 300,
    },
    agency.source_name,
  );
  const ordered = departures.toSorted(
    (a, b) => predictedSeconds(a) - predictedSeconds(b),
  );
  const shown = ordered.slice(0, MAX_STOP_ROWS);
  // Platforms often repeat the station's name; only label rows when the
  // labels tell the stops apart.
  const stopLabels = new Map(
    targets.map((s) => [
      s.stop_pk,
      s.platform_code ? `Platform ${s.platform_code}` : s.stop_name,
    ]),
  );
  const showStop = new Set(stopLabels.values()).size > 1;

  const rows = shown.map((dep) => {
    const departureStop = stopsByPk.get(dep.stop_pk);
    const timezone = departureStop?.stop_timezone || agency_timezone;
    const seconds = predictedSeconds(dep);
    return [
      serviceDay.formatTime(seconds, timezone),
      disrupted(dep) ? "-" : minutesAway(seconds, currentSeconds),
      link(routeName(dep), `${urls.route(agency_id, dep.route_id)}.md`),
      dep.trip_headsign,
      realtimeLabel(dep.realtime_status, dep.delay),
      ...(showStop ? [stopLabels.get(dep.stop_pk) ?? dep.stop_id] : []),
      link("trip", `${urls.trip(agency_id, dep.trip_id)}.md`),
    ];
  });

  const servingRoutes = new Map(
    ordered.map((dep) => [dep.route_id, routeName(dep)]),
  );
  const stopMd = `${urls.stop(agency_id, stop.stop_id)}.md`;
  const scope = route ? ` for route ${routeName(route)}` : "";

  return page([
    `# Departures: ${stop.stop_name}`,
    `${agency_name} (\`${agency_id}\`), stop ID \`${stop.stop_id}\`${stop.stop_code ? `, stop code \`${stop.stop_code}\`` : ""}. HTML page: ${urls.stop(agency_id, stop.stop_id)}`,
    [
      `As of ${asOf(now)}. Times are local (${agency_timezone}).`,
      realtimeSummary(realtime, agency_timezone),
    ]
      .filter(Boolean)
      .join(" "),
    ordered.length > 0
      ? `Departures in the next ${windowMinutes} minutes${scope}, soonest first:`
      : `No departures in the next ${windowMinutes} minutes${scope}.${windowMinutes < MAX_STOP_WINDOW_MINUTES ? ` Try a longer window: ${withQuery(stopMd, { ...(route ? { route: route.route_id } : {}), minutes: String(MAX_STOP_WINDOW_MINUTES) })}` : ""}`,
    rows.length > 0
      ? table(
          [
            "Departs",
            "In",
            "Route",
            "To",
            "Status",
            ...(showStop ? ["Stop"] : []),
            "Trip",
          ],
          rows,
        )
      : null,
    ordered.length > shown.length
      ? `${ordered.length - shown.length} later departures are not shown. Narrow with \`?route=\` or \`?minutes=\`.`
      : null,
    servingRoutes.size > 1 && !route
      ? [
          "## Filter by route",
          "",
          ...[...servingRoutes].map(
            ([routeId, name]) =>
              `- ${link(name, withQuery(stopMd, { route: routeId }))}`,
          ),
        ].join("\n")
      : null,
  ]);
}

export async function routePage(
  origin: string,
  agencyId: string,
  routeId: string,
): Promise<AgentPage> {
  const urls = siteUrls(origin);
  const agency = await getAgency(agencyId);
  if (!agency) return agencyNotFound(urls, agencyId);
  const { agency_id, agency_name, feed_version_id, agency_timezone } = agency;

  const route = await findRoute(agency, routeId);
  if (!route) {
    return page(
      [
        "# Route not found",
        `${agency_name} has no route \`${routeId}\`. Its routes are listed at ${urls.agency(agency_id)}.md`,
      ],
      404,
    );
  }

  const now = DateTime.now().setZone(agency_timezone);
  const serviceDay = getServiceDay(now);
  const { currentSeconds, todayNoon, todayColumn } = serviceDay;
  const [routeStops, { departures, realtime }] = await Promise.all([
    getRouteStops(route.route_pk),
    getDeparturesWithRealtime(
      {
        feed_version_id,
        route_pk: route.route_pk,
        currentSeconds,
        endSeconds: currentSeconds + ROUTE_WINDOW_SECONDS,
        todayNoon,
        todayColumn,
        limit: 1000,
      },
      agency.source_name,
    ),
  ]);

  const stopsByDirection = Map.groupBy(routeStops, (stop) => stop.direction_id);
  const departuresByDirection = Map.groupBy(
    departures,
    (dep) => dep.direction_id,
  );
  const directions = [...stopsByDirection.keys()].sort().map((directionId) => {
    const stops = stopsByDirection.get(directionId)!;
    const departuresByStop = Map.groupBy(
      departuresByDirection.get(directionId) ?? [],
      (dep) => dep.stop_id,
    );
    const headsign =
      stops[0].trip_headsign ||
      (directionId == null ? "Unknown direction" : `Direction ${directionId}`);
    return [
      `## To ${headsign}`,
      table(
        ["Stop", "Stop ID", "Next departures"],
        stops.map((stop) => {
          const times = (departuresByStop.get(stop.stop_id) ?? [])
            .toSorted((a, b) => predictedSeconds(a) - predictedSeconds(b))
            .slice(0, ROUTE_TIMES_PER_STOP)
            .map((dep) =>
              briefDeparture(
                dep,
                serviceDay,
                stop.stop_timezone || agency_timezone,
              ),
            );
          return [
            link(
              stop.stop_name,
              withQuery(`${urls.stop(agency_id, stop.stop_id)}.md`, {
                route: route.route_id,
              }),
            ),
            stop.stop_id,
            times.length > 0 ? times.join("; ") : "none in the next 4 hours",
          ];
        }),
      ),
    ].join("\n\n");
  });

  const title = [route.route_short_name, route.route_long_name]
    .filter(Boolean)
    .join(": ");
  return page([
    `# Route ${title || route.route_id}`,
    [
      `${agency_name} (\`${agency_id}\`), route ID \`${route.route_id}\`. HTML page: ${urls.route(agency_id, route.route_id)}`,
      route.route_url ? `Official route page: ${route.route_url}` : null,
    ]
      .filter(Boolean)
      .join("\n"),
    route.route_desc,
    [
      `As of ${asOf(now)}. Times are local (${agency_timezone}). Each stop lists up to ${ROUTE_TIMES_PER_STOP} departures in the next 4 hours; a stop's link lists all of this route's departures there.`,
      realtimeSummary(realtime, agency_timezone),
    ]
      .filter(Boolean)
      .join(" "),
    ...(directions.length > 0
      ? directions
      : ["No stops found for this route."]),
  ]);
}

export async function tripPage(
  origin: string,
  agencyId: string,
  tripId: string,
): Promise<AgentPage> {
  const urls = siteUrls(origin);
  const agency = await getAgency(agencyId);
  if (!agency) return agencyNotFound(urls, agencyId);
  const { agency_id, agency_name, feed_version_id, agency_timezone } = agency;

  const trip = await getTrip(tripId, feed_version_id);
  if (!trip) {
    return page(
      [
        "# Trip not found",
        `${agency_name} has no trip \`${tripId}\` in its current schedule. Trip ids change when schedules are updated, so start again from a stop's departures. ${findHelp(urls)}`,
      ],
      404,
    );
  }

  const now = DateTime.now().setZone(agency_timezone);
  const serviceDay = getServiceDay(now);
  const [route, stops] = await Promise.all([
    getRouteByPk(trip.route_pk),
    getTripStops(
      trip.trip_pk,
      trip.trip_id,
      agency.source_name,
      serviceDay.todayNoon,
    ),
  ]);

  const format = (seconds: number | null, delay: number | null) =>
    seconds == null
      ? ""
      : serviceDay.formatTime(seconds + (delay ?? 0), agency_timezone);
  const rows = stops.map((stop) => {
    const delay =
      stop.departure_time == null ? stop.delay : stop.departure_delay;
    const time = stop.departure_time ?? stop.arrival_time;
    const passed =
      time != null && time + (delay ?? 0) < serviceDay.currentSeconds;
    return [
      stop.stop_sequence,
      link(stop.stop_name, `${urls.stop(agency_id, stop.stop_id)}.md`),
      format(stop.arrival_time, stop.delay),
      format(stop.departure_time, stop.departure_delay),
      passed && !disrupted(stop)
        ? "Departed"
        : realtimeLabel(stop.realtime_status, delay),
    ];
  });

  const headsign = trip.trip_headsign || trip.trip_short_name || trip.trip_id;
  return page([
    `# Trip to ${headsign}`,
    [
      `${agency_name} (\`${agency_id}\`)`,
      route
        ? `route ${link(routeName(route), `${urls.route(agency_id, route.route_id)}.md`)}`
        : null,
      `trip ID \`${trip.trip_id}\``,
    ]
      .filter(Boolean)
      .join(", ") + `. HTML page: ${urls.trip(agency_id, trip.trip_id)}`,
    `As of ${asOf(now)}. Times are local (${agency_timezone}) for today's service.`,
    rows.length > 0
      ? table(["#", "Stop", "Arrives", "Departs", "Status"], rows)
      : "No stops found for this trip.",
  ]);
}

function parseCoordinate(value: string | null, limit: number) {
  if (value == null || value.trim() === "") return undefined;
  const number = Number(value);
  return Number.isFinite(number) && Math.abs(number) <= limit ? number : NaN;
}

function formatDistance(meters: number): string {
  return meters < 1000
    ? `${Math.round(meters / 10) * 10} m`
    : `${(meters / 1000).toFixed(1)} km`;
}

// "N to Ocean Beach; 30 to Chestnut St or Fishermans Wharf"
function servesSummary(services: StopService[]): string {
  const text = (a: string | null, b: string | null) =>
    (a ?? "").localeCompare(b ?? "", "en", { numeric: true });
  const sorted = services.toSorted(
    (a, b) =>
      (a.route_sort_order ?? -Infinity) - (b.route_sort_order ?? -Infinity) ||
      text(a.route_short_name, b.route_short_name) ||
      text(a.route_id, b.route_id) ||
      text(a.trip_headsign, b.trip_headsign),
  );
  const byRoute = Map.groupBy(sorted, (row) => row.route_id);
  const routes = [...byRoute.values()].map((rows) => {
    const headsigns = [
      ...new Set(rows.map((row) => row.trip_headsign).filter(Boolean)),
    ];
    const shown = headsigns.slice(0, SERVES_MAX_HEADSIGNS).join(" or ");
    const more =
      headsigns.length > SERVES_MAX_HEADSIGNS
        ? ` (+${headsigns.length - SERVES_MAX_HEADSIGNS} more)`
        : "";
    return shown
      ? `${routeName(rows[0])} to ${shown}${more}`
      : routeName(rows[0]);
  });
  const extra = routes.length - SERVES_MAX_ROUTES;
  return (
    routes.slice(0, SERVES_MAX_ROUTES).join("; ") +
    (extra > 0 ? `; +${extra} more routes` : "")
  );
}

export async function searchPage(
  origin: string,
  params: URLSearchParams,
): Promise<AgentPage> {
  const urls = siteUrls(origin);
  const query = (params.get("q") ?? "").trim().slice(0, 100);
  const agencyId =
    (params.get("agency") ?? params.get("agency_id"))?.trim() || undefined;
  const lat = parseCoordinate(params.get("lat"), 90);
  const lon = parseCoordinate(params.get("lon"), 180);
  const radiusParam = Number(params.get("radius"));
  const radiusMeters =
    Number.isFinite(radiusParam) && radiusParam > 0
      ? Math.min(Math.max(radiusParam, 50), MAX_SEARCH_RADIUS_METERS)
      : DEFAULT_SEARCH_RADIUS_METERS;

  const usage = [
    "Usage:",
    "",
    `- By name or stop code: ${urls.search({ q: "16th st mission" })}`,
    `- Within one agency: \`${urls.searchTemplate}?agency={agency_id}&q={stop name}\``,
    `- Nearest to a point: ${urls.search({ lat: "37.7793", lon: "-122.4193" })} (optional \`radius\` in meters, up to ${MAX_SEARCH_RADIUS_METERS}, and \`q\` to filter by name)`,
    "",
    `Agency ids are listed at ${urls.llms}.`,
  ].join("\n");

  const hasPoint = lat !== undefined || lon !== undefined;
  if (
    hasPoint &&
    (lat === undefined || lon === undefined || isNaN(lat) || isNaN(lon))
  ) {
    return page(
      [
        "# Invalid location",
        "`lat` and `lon` must both be decimal degrees.",
        usage,
      ],
      400,
    );
  }
  const near =
    lat !== undefined && lon !== undefined
      ? { lat, lon, radiusMeters }
      : undefined;
  if (!query && !near) {
    return page(["# Stop search", "Pass `q` or `lat` and `lon`.", usage], 400);
  }

  const rows = await searchStops({
    query: query || undefined,
    agencyId,
    near,
    limit: near ? SEARCH_RESULTS * 3 : SEARCH_RESULTS,
  });
  const results = (
    near
      ? rows
          .map((row) => ({
            ...row,
            distance: distanceMeters(lat!, lon!, row.stop_lat, row.stop_lon),
          }))
          .filter((row) => row.distance <= radiusMeters)
      : rows.map((row) => ({ ...row, distance: null }))
  ).slice(0, SEARCH_RESULTS);

  const described = [
    query ? `"${query}"` : null,
    near ? `within ${formatDistance(radiusMeters)} of ${lat}, ${lon}` : null,
    agencyId ? `in agency \`${agencyId}\`` : null,
  ]
    .filter(Boolean)
    .join(" ");

  if (results.length === 0) {
    return page([
      "# Stop search",
      `No stops matched ${described}.`,
      [
        "Tips:",
        "",
        "- Use the stop or station name as signs show it, or a single distinctive word (for example a street name).",
        "- Leave out agency names in `q`; pass `agency={agency_id}` instead.",
        near
          ? `- Widen the area with \`radius\` (up to ${MAX_SEARCH_RADIUS_METERS} meters).`
          : "- If you know the location, search by `lat` and `lon`.",
      ].join("\n"),
      usage,
    ]);
  }

  return page([
    "# Stop search",
    `${results.length} ${results.length === 1 ? "stop" : "stops"} matched ${described}${near ? ", nearest first" : ", best match first"}. "Serves" lists each stop's routes and destinations, which tells apart same-named stops on opposite sides of a street. Open a stop's departures link for its upcoming times.`,
    table(
      [
        "Stop",
        "Agency",
        "Stop ID",
        "Stop code",
        "Serves",
        ...(near ? ["Distance"] : []),
        "Departures",
      ],
      results.map((row) => [
        row.stop_name,
        `${row.agency_name} (${row.agency_id})`,
        row.stop_id,
        row.stop_code,
        servesSummary(row.services) || "no scheduled trips",
        ...(near ? [formatDistance(row.distance!)] : []),
        link("departures", `${urls.stop(row.agency_id, row.stop_id)}.md`),
      ]),
    ),
  ]);
}
