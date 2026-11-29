import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { transit_realtime } from "../src/gtfs-realtime";
import {
  buildRealtimeMap,
  mergeTripStopsRealtime,
  realtimeLookupKeys,
  type RealtimeEntry,
} from "../src/realtime-utils";

const { env } = vi.hoisted(() => ({ env: { API_KEY_511: "test-key" } }));
vi.mock("cloudflare:workers", () => ({
  env,
  DurableObject: class {
    constructor(
      public ctx: unknown,
      public env: unknown,
    ) {}
  },
}));

const start = Date.UTC(2026, 0, 1, 12, 0, 0);
const todayNoon = start / 1000;
const serviceStart = todayNoon - 43200;

const feed = {
  header: { gtfsRealtimeVersion: "2.0", timestamp: todayNoon },
  entity: [
    {
      id: "1",
      tripUpdate: {
        trip: { tripId: "BA:123", startDate: "20260101" },
        stopTimeUpdate: [
          {
            stopSequence: 2,
            arrival: { time: serviceStart + 3 * 3600 + 120 },
            departure: { delay: 0 },
          },
        ],
      },
    },
    { id: "2", tripUpdate: { trip: { tripId: "BA:456" }, delay: 300 } },
  ],
};

function feedResponse() {
  const bytes = transit_realtime.FeedMessage.encode(feed).finish();
  return new Response(new Uint8Array(bytes), {
    headers: { "RateLimit-Limit": "300" },
  });
}

function memoryStorage() {
  const values = new Map<string, unknown>();
  return {
    get: vi.fn(async (key: string) => structuredClone(values.get(key))),
    put: vi.fn(async (key: string, value: unknown) => {
      values.set(key, structuredClone(value));
    }),
  };
}

async function startObject(storage: ReturnType<typeof memoryStorage>) {
  vi.resetModules();
  const { RealtimeFeedObject } = await import("../src/RealtimeFeedObject");
  return new RealtimeFeedObject({ storage } as never, env as never);
}

const rows = [1, 2, 3].map((seq) => ({
  stop_id: String(seq),
  stop_sequence: seq,
  arrival_time: 3600 * (seq + 1),
  departure_time: 3600 * (seq + 1) + 30,
}));

describe("RealtimeFeedObject", () => {
  const fetchFeed = vi.fn<typeof fetch>();

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(start);
    vi.clearAllMocks();
    fetchFeed.mockImplementation(async () => feedResponse());
    vi.stubGlobal("fetch", fetchFeed);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("returns only the requested trips as plain data that merges like the full feed", async () => {
    const object = await startObject(memoryStorage());
    const keys = realtimeLookupKeys(["123", "123"], "BA", todayNoon);
    const { entries, realtime } = await object.lookup("RG", keys);

    expect(realtime.status).toBe("available");
    expect(Object.keys(entries)).toEqual(["20260101\0BA:123"]);
    const [stop] = entries["20260101\0BA:123"].stops;
    expect(Object.getPrototypeOf(stop)).toBe(Object.prototype);
    expect(typeof stop.arrival?.time).toBe("number");
    expect(Object.hasOwn(stop.departure!, "delay")).toBe(true);
    expect(Object.hasOwn(stop.arrival!, "delay")).toBe(false);

    const sliced = new Map(Object.entries(entries));
    const full = buildRealtimeMap(
      transit_realtime.FeedMessage.decode(
        transit_realtime.FeedMessage.encode(feed).finish(),
      ).entity,
    );
    const merge = (map: Map<string, RealtimeEntry>) =>
      mergeTripStopsRealtime(rows, "123", map, "BA", todayNoon);
    expect(merge(sliced)).toEqual(merge(full));
    expect(merge(sliced).map((r) => [r.delay, r.departure_delay])).toEqual([
      [null, null],
      [120, 0],
      [0, 0],
    ]);
  });

  it("reports feed status when a board has no trips", async () => {
    const object = await startObject(memoryStorage());
    const result = await object.lookup("RG", []);
    expect(result).toEqual({
      entries: {},
      realtime: expect.objectContaining({ status: "available" }),
    });
  });

  it("shares one upstream request between concurrent renders", async () => {
    const response = Promise.withResolvers<Response>();
    fetchFeed.mockImplementationOnce(() => response.promise);
    const object = await startObject(memoryStorage());
    const keys = realtimeLookupKeys(["456"], "BA", todayNoon);
    const first = object.lookup("RG", keys);
    const second = object.lookup("RG", keys);
    response.resolve(feedResponse());
    const results = await Promise.all([first, second]);
    expect(results.map((r) => Object.keys(r.entries))).toEqual([
      ["BA:456"],
      ["BA:456"],
    ]);
    expect(fetchFeed).toHaveBeenCalledTimes(1);
  });

  it("keeps the feed and its pacing deadline across restarts", async () => {
    const storage = memoryStorage();
    const keys = realtimeLookupKeys(["456"], "BA", todayNoon);
    await (await startObject(storage)).lookup("RG", keys);
    vi.setSystemTime(start + 14_000);
    const restarted = await startObject(storage);
    const { entries, realtime } = await restarted.lookup("RG", keys);
    expect(entries["BA:456"]?.delay).toBe(300);
    expect(realtime.nextCheckAt).toBe(new Date(start + 15_000).toISOString());
    expect(fetchFeed).toHaveBeenCalledTimes(1);
    expect([...storage.put.mock.calls[0][0]]).not.toContain("test-key");
    vi.setSystemTime(start + 15_000);
    await restarted.lookup("RG", keys);
    expect(fetchFeed).toHaveBeenCalledTimes(2);
  });
});
