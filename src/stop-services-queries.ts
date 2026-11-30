// Pure SQL for the stop_services index (migration 0019). Kept free of
// "cloudflare:workers" imports so it is testable with node:sqlite.

// ?1 binds feed_version_id. Platforms roll up to their parent station, the
// stop search returns.
export const INDEX_STOP_SERVICES_SQL = `
  INSERT INTO stop_services (feed_version_id, stop_pk, route_pk, trip_headsign)
  SELECT DISTINCT t.feed_version_id, COALESCE(s.parent_station, s.stop_pk), t.route_pk, t.trip_headsign
  FROM trips t
  JOIN stop_times st ON st.trip_pk = t.trip_pk
  JOIN stops s ON s.stop_pk = st.stop_pk
  WHERE t.feed_version_id = ?1
`;

export const HAS_STOP_SERVICES_SQL =
  "SELECT 1 AS indexed FROM stop_services WHERE feed_version_id = ? LIMIT 1";
