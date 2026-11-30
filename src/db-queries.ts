// Pure SQL builders, realtime-merge helpers, and constants shared by
// src/db.ts.
//
// This module must not import "cloudflare:workers" (directly or transitively)
// so it stays loadable in vitest for unit tests.

export {
  buildRealtimeMap,
  mergeDeparturesRealtime,
  mergeTripStopsRealtime,
  realtimeLookupKeys,
  type RealtimeEntry,
} from "./realtime-utils";

// Hard caps so a single page view cannot scan unbounded result sets. The
// queries are ordered, so caps only ever drop the furthest-out rows, which
// the UIs never render anyway.
export const TRIP_STOPS_LIMIT = 500;
export const ROUTE_STOPS_LIMIT = 1000;

// Explicit column lists matching the exported interfaces in src/db.ts.
// Projecting columns (instead of SELECT *) keeps row width stable as
// migrations add columns and trims rows-read transfer/CPU.
export const AGENCY_COLUMNS = [
  "agency_pk",
  "agency_id",
  "agency_name",
  "agency_timezone",
  "feed_version_id",
] as const;

export const STOP_COLUMNS = [
  "stop_pk",
  "stop_id",
  "stop_code",
  "stop_name",
  "stop_desc",
  "stop_lat",
  "stop_lon",
  "zone_id",
  "stop_url",
  "location_type",
  "parent_station",
  "stop_timezone",
  "wheelchair_boarding",
  "level_id",
  "platform_code",
  "feed_version_id",
] as const;

export const ROUTE_COLUMNS = [
  "route_pk",
  "route_id",
  "agency_pk",
  "feed_version_id",
  "route_short_name",
  "route_long_name",
  "route_desc",
  "route_type",
  "route_url",
  "route_color",
  "route_text_color",
  "route_sort_order",
] as const;

export const TRIP_COLUMNS = [
  "trip_pk",
  "feed_version_id",
  "trip_id",
  "route_pk",
  "service_id",
  "trip_headsign",
  "trip_short_name",
  "direction_id",
  "block_id",
  "shape_id",
  "wheelchair_accessible",
  "bikes_allowed",
] as const;

export function columnList(columns: readonly string[], alias?: string): string {
  return columns.map((c) => (alias ? `${alias}.${c}` : c)).join(", ");
}

// calendar weekday columns, Sunday first; todayColumn is interpolated into
// SQL, so it must come from this list.
export const DAY_COLUMNS = [
  "sunday",
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
] as const;

export interface DeparturesFilter {
  feed_version_id: number;
  stopPks?: number[];
  route_pk?: number;
  currentSeconds: number;
  endSeconds: number;
  todayNoon: number;
  todayColumn: string;
  limit?: number;
}

export interface SqlQuery {
  sql: string;
  params: unknown[];
}

export function buildDeparturesQuery(filter: DeparturesFilter): SqlQuery {
  const {
    feed_version_id,
    stopPks,
    route_pk,
    currentSeconds,
    endSeconds,
    todayNoon,
    todayColumn,
    limit,
  } = filter;

  if (!DAY_COLUMNS.includes(todayColumn as (typeof DAY_COLUMNS)[number])) {
    throw new Error(`Invalid calendar day column: ${todayColumn}`);
  }

  const conditions: string[] = ["s.feed_version_id = ?"];
  const params: unknown[] = [feed_version_id];

  if (stopPks && stopPks.length > 0) {
    const placeholders = stopPks.map(() => "?").join(",");
    conditions.push(`s.stop_pk IN (${placeholders})`);
    params.push(...stopPks);
  }

  if (route_pk !== undefined) {
    conditions.push("r.route_pk = ?");
    params.push(route_pk);
  }

  params.push(currentSeconds, endSeconds);
  params.push(todayNoon, todayNoon, todayNoon, todayNoon);

  // Realtime delay/status are merged in JS afterward (see
  // mergeDeparturesRealtime); this query is a pure static-schedule read.
  let sql = `
    SELECT
        s.stop_pk,
        s.stop_id,
        r.route_id,
        t.trip_id,
        t.direction_id,
        r.route_short_name,
        r.route_long_name,
        r.route_color,
        r.route_text_color,
        t.trip_headsign,
        st.arrival_time,
        st.departure_time,
        st.stop_sequence
    FROM stop_times st
    JOIN stops s ON st.stop_pk = s.stop_pk
    JOIN trips t ON st.trip_pk = t.trip_pk
    JOIN routes r ON t.route_pk = r.route_pk
    WHERE ${conditions.join(" AND ")}
      AND st.departure_time >= ?
      AND st.departure_time <= ?
      AND (
        EXISTS (
            SELECT 1 FROM calendar c
            WHERE c.feed_version_id = s.feed_version_id
              AND c.service_id = t.service_id
              AND c.start_date <= ?
              AND c.end_date >= ?
              AND c.${todayColumn} = 1
        )
        OR EXISTS (
            SELECT 1 FROM calendar_dates cd
            WHERE cd.feed_version_id = s.feed_version_id
              AND cd.service_id = t.service_id
              AND cd.date = ?
              AND cd.exception_type = 1
        )
      )
      AND NOT EXISTS (
        SELECT 1 FROM calendar_dates cd
        WHERE cd.feed_version_id = s.feed_version_id
          AND cd.service_id = t.service_id
          AND cd.date = ?
          AND cd.exception_type = 2
      )
    ORDER BY st.departure_time ASC
  `;

  if (limit !== undefined) {
    sql += "    LIMIT ?\n";
    params.push(limit);
  }

  return { sql, params };
}

export function buildTripStopsQuery(tripPk: number): SqlQuery {
  // Realtime delay is merged in JS afterward (see mergeTripStopsRealtime).
  const sql = `
    SELECT
        ${columnList(STOP_COLUMNS, "s")},
        st.arrival_time,
        st.departure_time,
        st.stop_sequence,
        st.timepoint,
        st.pickup_type,
        st.drop_off_type
    FROM stops s
    JOIN stop_times st ON s.stop_pk = st.stop_pk
    WHERE st.trip_pk = ?
    ORDER BY st.stop_sequence ASC
    LIMIT ${TRIP_STOPS_LIMIT}
  `;
  return {
    sql,
    params: [tripPk],
  };
}

export const STOP_SEARCH_LIMIT = 20;
const MAX_SEARCH_TOKENS = 6;
const METERS_PER_DEGREE_LAT = 111_320;
// Words riders add that stop names rarely contain.
const SEARCH_STOPWORDS = new Set(["and", "at", "of", "the", "station", "stop"]);

// Lowercased, de-duplicated words that must appear in a stop name. Single
// letters are dropped unless they are digits ("3rd" stays, "s" goes).
export function stopSearchTokens(query: string): string[] {
  const words = query
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => (w.length > 1 || /\d/.test(w)) && !SEARCH_STOPWORDS.has(w));
  return [...new Set(words)].slice(0, MAX_SEARCH_TOKENS);
}

function likeContains(token: string): string {
  return `%${token.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

export interface StopSearchOptions {
  query?: string;
  agencyId?: string;
  near?: { lat: number; lon: number; radiusMeters: number };
  limit?: number;
}

// Searches parent stations and standalone stops in active feeds, by name
// words (any may match; more matches rank higher), exact stop code or id,
// and/or a bounding box around a point (nearest first). Each feed's stops
// are attributed to one agency so multi-agency feeds do not repeat rows.
export function buildStopSearchQuery(options: StopSearchOptions): SqlQuery {
  const { agencyId, near, limit = STOP_SEARCH_LIMIT } = options;
  const query = options.query?.trim() ?? "";
  const tokens = stopSearchTokens(query);
  const params: unknown[] = [];

  let agencyFilter = "";
  if (agencyId) {
    agencyFilter = " AND a.agency_id = ? COLLATE NOCASE";
    params.push(agencyId);
  }

  let score = "0";
  const conditions = ["s.parent_station IS NULL"];
  if (query) {
    const nameLike = tokens.map(() => "(s.stop_name LIKE ? ESCAPE '\\')");
    const agencyLike = tokens.map(() => "(a.agency_name LIKE ? ESCAPE '\\')");
    score = [
      "(CASE WHEN lower(s.stop_name) = lower(?) THEN 100 ELSE 0 END)",
      "(CASE WHEN s.stop_code = ? OR s.stop_id = ? THEN 50 ELSE 0 END)",
      ...nameLike.map((like) => `2 * ${like}`),
      ...agencyLike,
    ].join(" + ");
    params.push(query, query, query);
    for (const token of tokens) params.push(likeContains(token));
    for (const token of tokens) params.push(likeContains(token));
    conditions.push(
      `(${["s.stop_code = ?", "s.stop_id = ?", ...tokens.map(() => "s.stop_name LIKE ? ESCAPE '\\'")].join(" OR ")})`,
    );
    params.push(query, query, ...tokens.map(likeContains));
  }

  let order = "score DESC, length(s.stop_name), s.stop_name";
  if (near) {
    const latDelta = near.radiusMeters / METERS_PER_DEGREE_LAT;
    const lonScale = Math.cos((near.lat * Math.PI) / 180);
    const lonDelta = latDelta / Math.max(lonScale, 0.01);
    conditions.push("s.stop_lat BETWEEN ? AND ?", "s.stop_lon BETWEEN ? AND ?");
    params.push(
      near.lat - latDelta,
      near.lat + latDelta,
      near.lon - lonDelta,
      near.lon + lonDelta,
    );
    order =
      "((s.stop_lat - ?) * (s.stop_lat - ?) + (s.stop_lon - ?) * (s.stop_lon - ?) * ? * ?)";
    params.push(near.lat, near.lat, near.lon, near.lon, lonScale, lonScale);
  }
  params.push(limit);

  const sql = `
    WITH active AS (
      SELECT a.feed_version_id, MIN(a.agency_pk) AS agency_pk
      FROM agency a
      JOIN feed_version fv ON fv.feed_version_id = a.feed_version_id
      WHERE fv.is_active = 1 AND a.agency_id IS NOT NULL${agencyFilter}
      GROUP BY a.feed_version_id
    )
    SELECT
        a.agency_id,
        a.agency_name,
        s.stop_pk,
        s.stop_id,
        s.stop_code,
        s.stop_name,
        s.stop_lat,
        s.stop_lon,
        ${score} AS score
    FROM active
    JOIN agency a ON a.agency_pk = active.agency_pk
    JOIN stops s ON s.feed_version_id = active.feed_version_id
    WHERE ${conditions.join(" AND ")}
    ORDER BY ${order}
    LIMIT ?
  `;
  return { sql, params };
}

// Distinct route and headsign pairs served at each stop, counting a parent
// station's platforms, so riders can tell apart same-named stops on opposite
// sides of a street.
export function buildStopServicesQuery(stopPks: number[]): SqlQuery {
  const values = stopPks.map(() => "(?)").join(", ");
  const sql = `
    WITH targets(stop_pk) AS (VALUES ${values}),
    served AS (
      SELECT stop_pk AS result_pk, stop_pk FROM targets
      UNION ALL
      SELECT p.stop_pk, c.stop_pk
      FROM targets tg
      JOIN stops p ON p.stop_pk = tg.stop_pk
      JOIN stops c
        ON c.feed_version_id = p.feed_version_id AND c.parent_station = p.stop_pk
    )
    SELECT DISTINCT
        served.result_pk AS stop_pk,
        r.route_id,
        r.route_short_name,
        r.route_long_name,
        r.route_sort_order,
        t.trip_headsign
    FROM served
    JOIN stop_times st ON st.stop_pk = served.stop_pk
    JOIN trips t ON t.trip_pk = st.trip_pk
    JOIN routes r ON r.route_pk = t.route_pk
    ORDER BY served.result_pk, r.route_sort_order, r.route_short_name, r.route_id, t.trip_headsign
  `;
  return { sql, params: stopPks };
}

export function distanceMeters(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number,
): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * 6_371_000 * Math.asin(Math.sqrt(h));
}

// SQLite's single built-in MAX selects the bare trip_pk from a row with that
// maximum. Tied longest patterns can each represent the direction, as in the
// previous window ranking. Look up the headsign on the selected trip itself.
export const ROUTE_STOPS_SQL = `
  WITH BestTrips AS (
    SELECT t.trip_pk
    FROM trips t
    WHERE t.route_pk = ?
    GROUP BY t.direction_id
    HAVING MAX((SELECT COUNT(*) FROM stop_times st WHERE st.trip_pk = t.trip_pk)) > 0
  )
  SELECT
      ${columnList(STOP_COLUMNS, "s")},
      t.direction_id,
      t.trip_headsign,
      st.stop_sequence
  FROM BestTrips bt
  JOIN trips t ON t.trip_pk = bt.trip_pk
  JOIN stop_times st ON st.trip_pk = t.trip_pk
  JOIN stops s ON s.stop_pk = st.stop_pk
  ORDER BY t.direction_id, st.stop_sequence
  LIMIT ${ROUTE_STOPS_LIMIT}
`;
