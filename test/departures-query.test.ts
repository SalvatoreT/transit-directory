import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import {
  TRIP_STOPS_LIMIT,
  buildDeparturesQuery,
  buildTripStopsQuery,
} from "../src/db-queries";

const baseFilter = {
  feed_version_id: 7,
  currentSeconds: 36000,
  endSeconds: 43200,
  todayNoon: 1750000000,
  todayColumn: "monday",
};

describe("buildDeparturesQuery", () => {
  it("reads only static schedule data, with the feed version bound first", () => {
    const { sql, params } = buildDeparturesQuery(baseFilter);
    expect(sql).not.toContain("trip_updates");
    expect(params[0]).toBe(7);
  });

  it("selects the trip direction for direction-specific route pages", () => {
    const { sql } = buildDeparturesQuery({ ...baseFilter, route_pk: 9 });
    expect(sql).toContain("t.direction_id,");
  });

  it("binds exactly one param per placeholder for every filter shape", () => {
    const filters = [
      baseFilter,
      { ...baseFilter, stopPks: [1, 2, 3] },
      { ...baseFilter, route_pk: 9 },
      { ...baseFilter, stopPks: [4], route_pk: 9, limit: 50 },
    ];
    for (const filter of filters) {
      const { sql, params } = buildDeparturesQuery(filter);
      const placeholders = (sql.match(/\?/g) || []).length;
      expect(placeholders).toBe(params.length);
    }
  });

  it("assembles stop and route conditions with params in order", () => {
    const { sql, params } = buildDeparturesQuery({
      ...baseFilter,
      stopPks: [11, 22],
      route_pk: 33,
    });
    expect(sql).toContain("s.stop_pk IN (?,?)");
    expect(sql).toContain("r.route_pk = ?");
    expect(params).toEqual([
      7, 11, 22, 33, 36000, 43200, 1750000000, 1750000000, 1750000000,
      1750000000,
    ]);
  });

  it("adds LIMIT only when requested", () => {
    expect(buildDeparturesQuery(baseFilter).sql).not.toContain("LIMIT");
    const limited = buildDeparturesQuery({ ...baseFilter, limit: 25 });
    expect(limited.sql).toContain("LIMIT ?");
    expect(limited.params[limited.params.length - 1]).toBe(25);
  });

  it("omits stops where riders cannot board", () => {
    const db = new DatabaseSync(":memory:");
    try {
      db.exec(
        readFileSync(
          new URL("../migrations/0001_initial_schema.sql", import.meta.url),
          "utf8",
        ),
      );
      db.exec(`
        INSERT INTO feed_source(source_name) VALUES ('test');
        INSERT INTO feed_version(feed_version_id, feed_source_id) VALUES (7, 1);
        INSERT INTO routes(route_pk, feed_version_id, route_id, route_type)
          VALUES (1, 7, '51B', 3);
        INSERT INTO stops(stop_pk, feed_version_id, stop_id, stop_name, stop_lat, stop_lon)
          VALUES (1, 7, '51188', 'Rockridge', 0, 0);
        INSERT INTO calendar(feed_version_id, service_id, monday, tuesday, wednesday,
          thursday, friday, saturday, sunday, start_date, end_date)
          VALUES (7, 'wk', 1, 1, 1, 1, 1, 0, 0, 0, 9999999999);
        INSERT INTO trips(trip_pk, feed_version_id, trip_id, route_pk, service_id)
          VALUES (1, 7, 'ends-here', 1, 'wk'), (2, 7, 'boards', 1, 'wk'),
                 (3, 7, 'unset', 1, 'wk'), (4, 7, 'call-ahead', 1, 'wk');
        INSERT INTO stop_times(trip_pk, stop_pk, stop_sequence, departure_time, pickup_type)
          VALUES (1, 1, 30, 37000, 1), (2, 1, 1, 37500, 0),
                 (3, 1, 1, 38000, NULL), (4, 1, 1, 38500, 2);
      `);
      const { sql, params } = buildDeparturesQuery({
        ...baseFilter,
        stopPks: [1],
      });
      const rows = db.prepare(sql).all(...(params as number[]));
      expect(rows.map((r) => r.trip_id)).toEqual([
        "boards",
        "unset",
        "call-ahead",
      ]);
    } finally {
      db.close();
    }
  });

  it("rejects day columns outside the calendar schema", () => {
    expect(() =>
      buildDeparturesQuery({
        ...baseFilter,
        todayColumn: "monday = 1 OR 1=1 --",
      }),
    ).toThrow(/Invalid calendar day column/);
  });
});

describe("buildTripStopsQuery", () => {
  it("reads only static schedule data and caps the row count", () => {
    const { sql, params } = buildTripStopsQuery(42);
    expect(sql).not.toContain("trip_updates");
    expect(params).toEqual([42]);
    expect(sql).toContain(`LIMIT ${TRIP_STOPS_LIMIT}`);
  });
});
