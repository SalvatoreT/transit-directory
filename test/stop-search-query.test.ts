import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { afterAll, describe, expect, it } from "vitest";
import {
  buildStopSearchQuery,
  distanceMeters,
  stopSearchTokens,
  type StopSearchOptions,
} from "../src/db-queries";
import { INDEX_STOP_SERVICES_SQL } from "../src/stop-services-queries";

const db = new DatabaseSync(":memory:");
for (const migration of ["0001_initial_schema.sql", "0019_stop_services.sql"]) {
  db.exec(
    readFileSync(
      new URL(`../migrations/${migration}`, import.meta.url),
      "utf8",
    ),
  );
}
db.exec(`
  INSERT INTO feed_source(feed_source_id, source_name) VALUES (1, 'BA'), (2, 'SF'), (3, 'XX');
  INSERT INTO feed_version(feed_version_id, feed_source_id, version_label, is_active)
    VALUES (1, 1, 'old', 0), (2, 1, 'new', 1), (3, 2, 'v', 1), (4, 3, 'v', 1);
  INSERT INTO agency(agency_pk, feed_version_id, agency_id, agency_name, agency_url, agency_timezone)
    VALUES (1, 1, 'BA', 'Bay Area Rapid Transit', 'u', 'America/Los_Angeles'),
           (2, 2, 'BA', 'Bay Area Rapid Transit', 'u', 'America/Los_Angeles'),
           (3, 3, 'SF', 'San Francisco Municipal Transportation Agency', 'u', 'America/Los_Angeles'),
           (4, 4, 'X1', 'First Shared Operator', 'u', 'America/Los_Angeles'),
           (5, 4, 'X2', 'Second Shared Operator', 'u', 'America/Los_Angeles');
  INSERT INTO stops(stop_pk, feed_version_id, stop_id, stop_code, stop_name, stop_lat, stop_lon, parent_station)
    VALUES (1, 1, 'EMBR', NULL, 'Embarcadero', 37.7929, -122.3971, NULL),
           (2, 2, 'EMBR', NULL, 'Embarcadero', 37.7929, -122.3971, NULL),
           (3, 2, 'EMBR_1', NULL, 'Embarcadero Platform 1', 37.7929, -122.3971, 2),
           (4, 2, '16TH', NULL, '16th St Mission', 37.7650, -122.4196, NULL),
           (5, 3, '15731', '15731', 'Embarcadero Station', 37.7930, -122.3968, NULL),
           (6, 3, '13311', '13311', 'Market St & 4th St', 37.7853, -122.4056, NULL),
           (7, 3, '17111', '17111', 'The Embarcadero & Folsom St', 37.7905, -122.3897, NULL),
           (8, 3, '99999', '99999', '50%_Off St', 37.0, -122.0, NULL),
           (9, 4, 'SH1', NULL, 'Shared Terminal', 38.0, -122.5, NULL);
`);
afterAll(() => db.close());

function search(options: StopSearchOptions) {
  const { sql, params } = buildStopSearchQuery(options);
  return db
    .prepare(sql)
    .all(...(params as (string | number)[]))
    .map((row) => `${row.agency_id}/${row.stop_id}`);
}

describe("stopSearchTokens", () => {
  it("drops filler words and single letters but keeps numbers", () => {
    expect(stopSearchTokens("Market St. & 4th St station")).toEqual([
      "market",
      "st",
      "4th",
    ]);
    expect(stopSearchTokens("St. Mary's at the 3 stop")).toEqual([
      "st",
      "mary",
      "3",
    ]);
  });
});

describe("buildStopSearchQuery", () => {
  it("searches parent stations in active feeds and ranks the closest name first", () => {
    expect(search({ query: "embarcadero" })).toEqual([
      "BA/EMBR",
      "SF/15731",
      "SF/17111",
    ]);
  });

  it("ranks stops matching more words first and ignores agency names in q", () => {
    expect(search({ query: "Embarcadero & Folsom" })[0]).toBe("SF/17111");
    expect(search({ query: "Embarcadero BART" })[0]).toBe("BA/EMBR");
  });

  it("matches a stop code exactly", () => {
    expect(search({ query: "13311" })).toEqual(["SF/13311"]);
  });

  it("filters by agency id, case-insensitively", () => {
    expect(search({ query: "embarcadero", agencyId: "sf" })).toEqual([
      "SF/15731",
      "SF/17111",
    ]);
    expect(search({ query: "shared", agencyId: "X2" })).toEqual(["X2/SH1"]);
  });

  it("attributes a multi-agency feed's stops to one agency", () => {
    expect(search({ query: "shared" })).toEqual(["X1/SH1"]);
  });

  it("treats LIKE wildcards in the query literally", () => {
    expect(search({ query: "50%_off" })).toEqual(["SF/99999"]);
    expect(search({ query: "%%" })).toEqual([]);
  });

  it("orders stops near a point by distance and can filter them by name", () => {
    const near = { lat: 37.7929, lon: -122.3971, radiusMeters: 1500 };
    expect(search({ near })).toEqual([
      "BA/EMBR",
      "SF/15731",
      "SF/17111",
      "SF/13311",
    ]);
    expect(search({ near, query: "market" })).toEqual(["SF/13311"]);
    expect(search({ near, limit: 2 })).toHaveLength(2);
  });
});

describe("stop services", () => {
  it("indexes routes and headsigns per station and returns them with each match", () => {
    db.exec(`
      INSERT INTO routes(route_pk, feed_version_id, route_id, route_short_name, route_type, route_sort_order)
        VALUES (1, 2, 'YL', 'Yellow', 1, 2), (2, 2, 'RD', 'Red', 1, 1), (3, 3, 'N', 'N', 0, NULL);
      INSERT INTO trips(trip_pk, feed_version_id, trip_id, route_pk, service_id, trip_headsign)
        VALUES (1, 2, 'y1', 1, 'wk', 'SFO'), (2, 2, 'y2', 1, 'wk', 'SFO'),
               (3, 2, 'r1', 2, 'wk', 'Richmond'), (4, 3, 'n1', 3, 'wk', 'Ocean Beach');
      INSERT INTO stop_times(trip_pk, stop_pk, stop_sequence)
        VALUES (1, 3, 1), (2, 3, 1), (3, 3, 1), (1, 4, 2), (4, 5, 1);
    `);
    for (const version of [2, 3]) {
      db.prepare(INDEX_STOP_SERVICES_SQL).run(version);
    }

    const { sql, params } = buildStopSearchQuery({ query: "embarcadero" });
    const rows = db.prepare(sql).all(...(params as (string | number)[]));
    const served = rows.map((row) => [
      row.stop_id,
      (JSON.parse(String(row.services)) as Record<string, unknown>[])
        .map((s) => `${s.route_id}>${s.trip_headsign}`)
        .sort(),
    ]);
    expect(served).toEqual([
      ["EMBR", ["RD>Richmond", "YL>SFO"]],
      ["15731", ["N>Ocean Beach"]],
      ["17111", []],
    ]);
  });
});

describe("distanceMeters", () => {
  it("measures short distances on the ground", () => {
    const meters = distanceMeters(37.7929, -122.3971, 37.765, -122.4196);
    expect(meters).toBeGreaterThan(3500);
    expect(meters).toBeLessThan(3800);
  });
});
