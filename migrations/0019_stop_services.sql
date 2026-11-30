-- Migration number: 0019 	 2026-11-30T00:00:00.000Z

-- Distinct route and headsign pairs served at each top-level stop (a parent
-- station or a standalone stop), so stop search can show where a stop's
-- vehicles go without scanning its stop_times on every request. The import
-- workflow fills it for each feed version (see INDEX_STOP_SERVICES_SQL).
CREATE TABLE IF NOT EXISTS stop_services (
    feed_version_id INTEGER NOT NULL REFERENCES feed_version(feed_version_id),
    stop_pk         INTEGER NOT NULL REFERENCES stops(stop_pk),
    route_pk        INTEGER NOT NULL REFERENCES routes(route_pk),
    trip_headsign   TEXT
);

CREATE INDEX IF NOT EXISTS idx_stop_services_stop
    ON stop_services(stop_pk);

CREATE INDEX IF NOT EXISTS idx_stop_services_feed_version
    ON stop_services(feed_version_id);
