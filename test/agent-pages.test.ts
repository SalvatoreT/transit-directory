import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  getAgencies,
  getAgency,
  getDeparturesWithRealtime,
  getRoute,
  getRouteByPk,
  getRoutes,
  getStop,
  getStopServices,
  getStops,
  getTrip,
  getTripStops,
  searchStops,
  type DeparturesData,
  type RoutesData,
  type StopSearchResult,
  type StopServiceData,
  type StopsData,
  type TripStopData,
} from "../src/db";
import { handleAgentRequest } from "../src/lib/agent/handler";

vi.mock("../src/db", () => ({
  getAgencies: vi.fn(),
  getAgency: vi.fn(),
  getDeparturesWithRealtime: vi.fn(),
  getRoute: vi.fn(),
  getRouteByPk: vi.fn(),
  getRouteStops: vi.fn(),
  getRoutes: vi.fn(),
  getStop: vi.fn(),
  getStopServices: vi.fn(),
  getStops: vi.fn(),
  getTrip: vi.fn(),
  getTripStops: vi.fn(),
  searchStops: vi.fn(),
}));

// 5:00 PM Pacific, 61200 seconds into the service day.
const NOW = 17 * 3600;

async function get(path: string, method = "GET") {
  const response = await handleAgentRequest(
    new Request(`https://transit.example${path}`, { method }),
  );
  return {
    response,
    status: response?.status,
    body: (await response?.text()) ?? "",
  };
}

function stop(stop_pk: number, stop_id: string, stop_name: string) {
  return { stop_pk, stop_id, stop_name, stop_timezone: null } as StopsData;
}

function departure(
  trip_id: string,
  route_short_name: string,
  departure_time: number,
  extra: Partial<DeparturesData> = {},
): DeparturesData {
  return {
    stop_pk: 11,
    stop_id: "EMBR_1",
    route_id: route_short_name.toUpperCase(),
    trip_id,
    route_short_name,
    route_long_name: null,
    trip_headsign: "Somewhere",
    departure_time,
    delay: null,
    realtime_status: null,
    ...extra,
  } as DeparturesData;
}

function service(
  stop_pk: number,
  route_id: string,
  route_short_name: string,
  trip_headsign: string,
): StopServiceData {
  return {
    stop_pk,
    route_id,
    route_short_name,
    route_long_name: null,
    route_sort_order: null,
    trip_headsign,
  };
}

const yellow = {
  route_pk: 7,
  route_id: "YELLOW-S",
  route_short_name: "Yellow-S",
  route_long_name: "Antioch to SFO/Millbrae",
} as RoutesData;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-11-29T17:00:00-08:00"));
  vi.mocked(getAgency).mockImplementation(async (agencyId) =>
    agencyId === "BA"
      ? {
          agency_id: "BA",
          agency_name: "Bay Area Rapid Transit",
          agency_pk: 1,
          agency_timezone: "America/Los_Angeles",
          feed_version_id: 2,
          source_name: "BA",
        }
      : null,
  );
  vi.mocked(getStop).mockImplementation(async (stopId) =>
    stopId === "EMBR" ? stop(10, "EMBR", "Embarcadero") : null,
  );
  vi.mocked(getStops).mockResolvedValue([
    stop(11, "EMBR_1", "Embarcadero Platform 1"),
    stop(12, "EMBR_2", "Embarcadero Platform 2"),
  ]);
  vi.mocked(getStopServices).mockResolvedValue([]);
  vi.mocked(getRoute).mockResolvedValue(null);
  vi.mocked(getRoutes).mockResolvedValue([yellow]);
  vi.mocked(getDeparturesWithRealtime).mockResolvedValue({
    departures: [
      departure("T3", "Red-N", NOW + 300, { realtime_status: "CANCELED" }),
      departure("T1", "Yellow-S", NOW + 600, {
        delay: 120,
        trip_headsign: "SFO / Millbrae",
      }),
      departure("T2", "Red-N", NOW + 420, {
        stop_pk: 12,
        trip_headsign: "Richmond",
      }),
    ],
    realtime: {
      status: "available",
      sourceUpdatedAt: "2026-11-30T00:59:30Z",
      httpStatus: 200,
    },
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("handleAgentRequest", () => {
  it("leaves HTML pages and non-GET requests to the app", async () => {
    expect((await get("/a/BA/s/EMBR")).response).toBeNull();
    expect((await get("/a/BA/s/EMBR.md", "POST")).response).toBeNull();
  });

  it("rejects malformed path encoding", async () => {
    expect((await get("/a/%E0%A4%A/s/EMBR.md")).status).toBe(400);
  });

  it("serves llms.txt as plain text with agencies and the lookup recipe", async () => {
    vi.mocked(getAgencies).mockResolvedValue([
      { agency_id: "SF", agency_name: "San Francisco Muni" },
      { agency_id: "BA", agency_name: "Bay Area Rapid Transit" },
    ] as Awaited<ReturnType<typeof getAgencies>>);
    const { response, body } = await get("/llms.txt");
    expect(response?.headers.get("Content-Type")).toBe(
      "text/plain; charset=utf-8",
    );
    expect(response?.headers.has("X-Robots-Tag")).toBe(false);
    expect(body).toMatch(/^# Transit Directory\n\n> /);
    expect(body).toContain(
      "https://transit.example/search.md?q={stop name, cross streets, or stop code}",
    );
    expect(body.indexOf("/a/BA.md")).toBeLessThan(body.indexOf("/a/SF.md"));
    expect(body).toContain(
      "- [Bay Area Rapid Transit](https://transit.example/a/BA.md): agency_id `BA`",
    );
  });
});

describe("stop departures", () => {
  it("lists departures soonest first with live status and platforms", async () => {
    const { response, status, body } = await get("/a/BA/s/EMBR.md");
    expect(status).toBe(200);
    expect(response?.headers.get("Content-Type")).toBe(
      "text/markdown; charset=utf-8",
    );
    expect(response?.headers.get("X-Robots-Tag")).toBe("noindex");
    expect(body).toContain("# Departures: Embarcadero");
    expect(body).toContain("As of 5:00 PM PST on Sun, Nov 29, 2026");
    expect(body).toContain(
      "Live predictions: available (feed updated 4:59:30 PM).",
    );
    const rows = body.split("\n").filter((line) => line.startsWith("| "));
    expect(rows[0]).toBe(
      "| Departs | In | Route | To | Status | Stop | Trip |",
    );
    expect(rows.slice(2)).toEqual([
      "| 5:05 PM | - | [Red-N](https://transit.example/a/BA/r/RED-N.md) | Somewhere | Canceled | Embarcadero Platform 1 | [trip](https://transit.example/a/BA/t/T3.md) |",
      "| 5:07 PM | 7 min | [Red-N](https://transit.example/a/BA/r/RED-N.md) | Richmond | Scheduled | Embarcadero Platform 2 | [trip](https://transit.example/a/BA/t/T2.md) |",
      "| 5:12 PM | 12 min | [Yellow-S](https://transit.example/a/BA/r/YELLOW-S.md) | SFO / Millbrae | Live, 2 min late | Embarcadero Platform 1 | [trip](https://transit.example/a/BA/t/T1.md) |",
    ]);
    expect(body).toContain(
      "- [Yellow-S](https://transit.example/a/BA/s/EMBR.md?route=YELLOW-S)",
    );
    expect(getDeparturesWithRealtime).toHaveBeenCalledWith(
      expect.objectContaining({
        stopPks: [11, 12],
        route_pk: undefined,
        currentSeconds: NOW,
        endSeconds: NOW + 120 * 60,
      }),
      "BA",
    );
  });

  it("labels platforms by code and drops the column when labels repeat", async () => {
    vi.mocked(getStops).mockResolvedValue([
      stop(11, "EMBR_1", "Embarcadero"),
      stop(12, "EMBR_2", "Embarcadero"),
    ]);
    const repeated = await get("/a/BA/s/EMBR.md");
    expect(repeated.body).toContain(
      "| Departs | In | Route | To | Status | Trip |",
    );

    vi.mocked(getStops).mockResolvedValue([
      { ...stop(11, "EMBR_1", "Embarcadero"), platform_code: "1" },
      { ...stop(12, "EMBR_2", "Embarcadero"), platform_code: "2" },
    ]);
    const coded = await get("/a/BA/s/EMBR.md");
    expect(coded.body).toContain(
      "| Live, 2 min late | Platform 1 | [trip](https://transit.example/a/BA/t/T1.md) |",
    );
  });

  it("filters to a route by name and widens the window on request", async () => {
    const { status, body } = await get(
      "/a/BA/s/EMBR.md?route=yellow-s&minutes=999",
    );
    expect(status).toBe(200);
    expect(body).toContain(
      "Departures in the next 240 minutes for route Yellow-S",
    );
    expect(body).not.toContain("## Filter by route");
    expect(getDeparturesWithRealtime).toHaveBeenCalledWith(
      expect.objectContaining({ route_pk: 7, endSeconds: NOW + 240 * 60 }),
      "BA",
    );
  });

  it("points to search when the stop, route or agency is unknown", async () => {
    const missingStop = await get("/a/BA/s/NOPE.md");
    expect(missingStop.status).toBe(404);
    expect(missingStop.body).toContain(
      "https://transit.example/search.md?agency=BA&q=NOPE",
    );
    expect((await get("/a/BA/s/EMBR.md?route=99")).status).toBe(404);
    const missingAgency = await get("/a/ZZ/s/EMBR.md");
    expect(missingAgency.status).toBe(404);
    expect(missingAgency.body).toContain("https://transit.example/llms.txt");
  });
});

describe("trip", () => {
  it("marks stops the vehicle already left", async () => {
    vi.mocked(getTrip).mockResolvedValue({
      trip_pk: 5,
      trip_id: "T1",
      route_pk: 7,
      trip_headsign: "SFO / Millbrae",
    } as Awaited<ReturnType<typeof getTrip>>);
    vi.mocked(getRouteByPk).mockResolvedValue(yellow);
    vi.mocked(getTripStops).mockResolvedValue([
      {
        stop_id: "MONT_1",
        stop_name: "Montgomery St",
        stop_sequence: 1,
        arrival_time: NOW - 120,
        departure_time: NOW - 60,
        delay: null,
        departure_delay: null,
        realtime_status: null,
      },
      {
        stop_id: "EMBR_1",
        stop_name: "Embarcadero",
        stop_sequence: 2,
        arrival_time: NOW + 600,
        departure_time: NOW + 630,
        delay: 120,
        departure_delay: 120,
        realtime_status: null,
      },
    ] as TripStopData[]);
    const { body } = await get("/a/BA/t/T1.md");
    expect(body).toContain("# Trip to SFO / Millbrae");
    expect(body).toContain(
      "| 1 | [Montgomery St](https://transit.example/a/BA/s/MONT_1.md) | 4:58 PM | 4:59 PM | Departed |",
    );
    expect(body).toContain("| 5:12 PM | 5:12 PM | Live, 2 min late |");
  });
});

describe("stop search", () => {
  const embarcadero = {
    agency_id: "BA",
    agency_name: "Bay Area Rapid Transit",
    stop_pk: 10,
    stop_id: "EMBR",
    stop_code: null,
    stop_name: "Embarcadero",
    stop_lat: 37.7929,
    stop_lon: -122.3971,
    score: 102,
  } satisfies StopSearchResult;

  it("explains usage without a query or location", async () => {
    const { status, body } = await get("/search.md");
    expect(status).toBe(400);
    expect(body).toContain(
      "https://transit.example/search.md?q=16th+st+mission",
    );
    expect((await get("/search.md?lat=37.7&lon=abc")).status).toBe(400);
    expect(searchStops).not.toHaveBeenCalled();
  });

  it("links each match to its departures and lists what it serves", async () => {
    vi.mocked(searchStops).mockResolvedValue([embarcadero]);
    vi.mocked(getStopServices).mockResolvedValue([
      service(10, "YELLOW-S", "Yellow-S", "Antioch"),
      service(10, "YELLOW-S", "Yellow-S", "SFO / Millbrae"),
      service(10, "RED-N", "Red-N", "Richmond"),
    ]);
    const { body } = await get("/search.md?q=Embarcadero&agency_id=BA");
    expect(searchStops).toHaveBeenCalledWith({
      query: "Embarcadero",
      agencyId: "BA",
      near: undefined,
      limit: 20,
    });
    expect(body).toContain(
      '1 stop matched "Embarcadero" in agency `BA`, best match first.',
    );
    expect(body).toContain(
      "| Embarcadero | Bay Area Rapid Transit (BA) | EMBR |  | Yellow-S to Antioch or SFO / Millbrae; Red-N to Richmond | [departures](https://transit.example/a/BA/s/EMBR.md) |",
    );
  });

  it("reports distance and drops stops outside the radius", async () => {
    vi.mocked(searchStops).mockResolvedValue([
      embarcadero,
      {
        ...embarcadero,
        stop_pk: 16,
        stop_id: "16TH",
        stop_lat: 37.765,
        stop_lon: -122.4196,
      },
    ]);
    const { body } = await get(
      "/search.md?lat=37.7935&lon=-122.3965&radius=500",
    );
    expect(searchStops).toHaveBeenCalledWith(
      expect.objectContaining({
        near: { lat: 37.7935, lon: -122.3965, radiusMeters: 500 },
      }),
    );
    expect(body).toContain(
      "| Embarcadero | Bay Area Rapid Transit (BA) | EMBR |  | no scheduled trips | 90 m |",
    );
    expect(body).not.toContain("16TH");
    expect(getStopServices).toHaveBeenCalledWith([10]);
  });

  it("tells apart same-named stops by direction and caps long lists", async () => {
    const muni = {
      ...embarcadero,
      agency_id: "SF",
      agency_name: "Muni",
      stop_name: "The Embarcadero & Bay St",
    };
    vi.mocked(searchStops).mockResolvedValue([
      { ...muni, stop_pk: 1, stop_id: "14501" },
      { ...muni, stop_pk: 2, stop_id: "14502" },
      { ...muni, stop_pk: 3, stop_id: "99999" },
    ]);
    vi.mocked(getStopServices).mockResolvedValue([
      service(1, "F", "F", "Castro"),
      service(2, "F", "F", "Fisherman`s Wharf"),
      service(2, "FBUS", "FBUS", "Fisherman`s Wharf"),
      ...["A", "B", "C", "D", "E", "G", "H"].map((route) =>
        service(3, route, route, "Downtown"),
      ),
      ...["W", "X", "Y", "Z"].map((sign) => service(3, "E", "E", sign)),
    ]);
    const { body } = await get("/search.md?q=embarcadero+bay");
    expect(body).toContain("| 14501 |  | F to Castro |");
    // Muni writes apostrophes as backticks; unescaped pairs would render as
    // a code span.
    expect(body).toContain(
      "| 14502 |  | F to Fisherman\\`s Wharf; FBUS to Fisherman\\`s Wharf |",
    );
    expect(body).toContain(
      "| A to Downtown; B to Downtown; C to Downtown; D to Downtown; E to Downtown or W or X (+2 more); G to Downtown; +1 more routes |",
    );
  });

  it("offers tips when nothing matches", async () => {
    vi.mocked(searchStops).mockResolvedValue([]);
    const { status, body } = await get("/search.md?q=atlantis");
    expect(status).toBe(200);
    expect(body).toContain('No stops matched "atlantis".');
  });
});
