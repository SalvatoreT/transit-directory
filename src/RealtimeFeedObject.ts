import { DurableObject } from "cloudflare:workers";
import { transit_realtime } from "./gtfs-realtime";
import {
  getRealtimeSnapshot,
  type RealtimeFeedStatus,
  type SnapshotStore,
} from "./realtime-feed";
import type { RealtimeEntry } from "./realtime-utils";

export interface RealtimeSlice {
  entries: Record<string, RealtimeEntry>;
  realtime: RealtimeFeedStatus;
}

interface StoredResponse {
  headers: [string, string][];
  body: ArrayBuffer;
}

const { StopTimeUpdate } = transit_realtime.TripUpdate;

function storageStore(storage: DurableObjectStorage): SnapshotStore {
  return {
    async match(key) {
      const saved = await storage.get<StoredResponse>(key.url);
      return saved && new Response(saved.body, { headers: saved.headers });
    },
    async put(key, value) {
      const body = await value.arrayBuffer();
      await storage.put(key.url, { headers: [...value.headers], body });
    },
  };
}

// RPC only carries plain data. toObject keeps field presence, which the merge
// relies on to tell an unknown delay from an explicit zero.
function plainEntry(entry: RealtimeEntry): RealtimeEntry {
  return {
    ...entry,
    stops: entry.stops.map((stop) =>
      StopTimeUpdate.toObject(
        stop as transit_realtime.TripUpdate.StopTimeUpdate,
        {
          longs: Number,
        },
      ),
    ),
  };
}

// One instance per agency feed fetches and decodes it for every data center,
// so renders receive only the trips they display.
export class RealtimeFeedObject extends DurableObject<Env> {
  #store = storageStore(this.ctx.storage);
  #pending = new Map<string, ReturnType<typeof getRealtimeSnapshot>>();

  async lookup(agencyId: string, keys: string[]): Promise<RealtimeSlice> {
    let pending = this.#pending.get(agencyId);
    if (!pending) {
      pending = getRealtimeSnapshot(agencyId, async () => this.#store).finally(
        () => this.#pending.delete(agencyId),
      );
      this.#pending.set(agencyId, pending);
    }
    const { updates, realtime } = await pending;
    const entries: Record<string, RealtimeEntry> = {};
    for (const key of keys) {
      const entry = updates.get(key);
      if (entry) entries[key] = plainEntry(entry);
    }
    return { entries, realtime: { ...realtime } };
  }
}
