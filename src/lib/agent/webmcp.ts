import {
  DEFAULT_SEARCH_RADIUS_METERS,
  DEFAULT_STOP_WINDOW_MINUTES,
  MAX_SEARCH_RADIUS_METERS,
  MAX_STOP_WINDOW_MINUTES,
} from "./limits";

// WebMCP (https://github.com/webmachinelearning/webmcp): the page registers
// tools that a browser's AI agent can call. Each tool returns the same
// Markdown that /llms.txt points crawlers and fetchers to.

type ToolInput = Record<string, unknown>;

export interface WebMcpTool {
  name: string;
  title: string;
  description: string;
  inputSchema: object;
  annotations: { readOnlyHint: boolean };
  execute: (
    input: ToolInput,
    options?: { signal?: AbortSignal },
  ) => Promise<{ content: { type: "text"; text: string }[]; isError?: true }>;
}

export interface ModelContext {
  registerTool(tool: WebMcpTool, options?: { signal?: AbortSignal }): unknown;
  // Early implementations unregister by name instead of by signal.
  unregisterTool?(name: string): unknown;
}

// The draft spec exposes document.modelContext; early Chrome builds used
// navigator.modelContext.
export function getModelContext(): ModelContext | undefined {
  const doc = globalThis.document as
    | (Document & { modelContext?: ModelContext })
    | undefined;
  const nav = globalThis.navigator as
    | (Navigator & { modelContext?: ModelContext })
    | undefined;
  return doc?.modelContext ?? nav?.modelContext;
}

function text(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return "";
}

function segment(value: unknown): string {
  return encodeURIComponent(text(value));
}

function withQuery(path: string, params: Record<string, unknown>): string {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (text(value)) query.set(key, text(value));
  }
  const search = query.toString();
  return search ? `${path}?${search}` : path;
}

const agencyIdProperty = {
  type: "string",
  description:
    "Agency id from list_agencies or search_stops, e.g. 'BA' for BART.",
};

interface ToolSpec {
  name: string;
  title: string;
  description: string;
  inputSchema: object;
  url: (input: ToolInput) => string;
}

export const TRANSIT_TOOLS: ToolSpec[] = [
  {
    name: "list_agencies",
    title: "List transit agencies",
    description:
      "Lists every transit agency on this site with its agency_id and explains how to look up departures.",
    inputSchema: { type: "object", properties: {} },
    url: () => "/llms.txt",
  },
  {
    name: "search_stops",
    title: "Search stops",
    description:
      "Finds stops and stations by name, cross streets or stop code, optionally within one agency, or the stops nearest a latitude and longitude. Returns the agency_id and stop_id that get_stop_departures needs, plus the routes and destinations each stop serves, which tells apart same-named stops on opposite sides of a street. Pass query, or latitude and longitude, or both.",
    inputSchema: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description:
            "Stop or station name, cross streets, or the stop code posted at the stop, e.g. 'Embarcadero', 'Market & 4th', '15731'. Leave out agency names and use agency_id instead.",
        },
        agency_id: {
          type: "string",
          description: "Only return stops of this agency, e.g. 'BA'.",
        },
        latitude: {
          type: "number",
          description: "Return the stops nearest this point (decimal degrees).",
        },
        longitude: {
          type: "number",
          description: "Return the stops nearest this point (decimal degrees).",
        },
        radius_meters: {
          type: "number",
          minimum: 50,
          maximum: MAX_SEARCH_RADIUS_METERS,
          description: `Search radius around the point. Default ${DEFAULT_SEARCH_RADIUS_METERS}.`,
        },
      },
    },
    url: (input) =>
      withQuery("/search.md", {
        q: input.query,
        agency: input.agency_id,
        lat: input.latitude,
        lon: input.longitude,
        radius: input.radius_meters,
      }),
  },
  {
    name: "get_stop_departures",
    title: "Get stop departures",
    description:
      "Upcoming departures from a stop, soonest first: local time, minutes away, route, destination, and live status (on time, minutes late or early, canceled) when predictions are available. Each row links a trip for get_trip.",
    inputSchema: {
      type: "object",
      properties: {
        agency_id: agencyIdProperty,
        stop_id: {
          type: "string",
          description: "Stop id from search_stops, e.g. 'EMBR'.",
        },
        route: {
          type: "string",
          description:
            "Only show this route, by name (e.g. '51B', 'N') or route_id.",
        },
        minutes: {
          type: "integer",
          minimum: 1,
          maximum: MAX_STOP_WINDOW_MINUTES,
          description: `How far ahead to look. Default ${DEFAULT_STOP_WINDOW_MINUTES}.`,
        },
      },
      required: ["agency_id", "stop_id"],
    },
    url: (input) =>
      withQuery(
        `/a/${segment(input.agency_id)}/s/${segment(input.stop_id)}.md`,
        {
          route: input.route,
          minutes: input.minutes,
        },
      ),
  },
  {
    name: "list_routes",
    title: "List an agency's routes",
    description:
      "Lists an agency's routes with their route_id values, and its stops when it has only a few.",
    inputSchema: {
      type: "object",
      properties: { agency_id: agencyIdProperty },
      required: ["agency_id"],
    },
    url: (input) => `/a/${segment(input.agency_id)}.md`,
  },
  {
    name: "get_route",
    title: "Get route",
    description:
      "Lists a route's stops in each direction with each stop's next departures.",
    inputSchema: {
      type: "object",
      properties: {
        agency_id: agencyIdProperty,
        route: {
          type: "string",
          description: "Route name (e.g. '51B') or route_id.",
        },
      },
      required: ["agency_id", "route"],
    },
    url: (input) =>
      `/a/${segment(input.agency_id)}/r/${segment(input.route)}.md`,
  },
  {
    name: "get_trip",
    title: "Get trip",
    description:
      "Lists every stop of one vehicle's trip with arrival and departure times, live when available. Use it to tell when a bus or train reaches a later stop.",
    inputSchema: {
      type: "object",
      properties: {
        agency_id: agencyIdProperty,
        trip_id: {
          type: "string",
          description: "Trip id from a get_stop_departures row.",
        },
      },
      required: ["agency_id", "trip_id"],
    },
    url: (input) =>
      `/a/${segment(input.agency_id)}/t/${segment(input.trip_id)}.md`,
  },
];

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

export function registerTransitTools(
  modelContext: ModelContext,
  signal: AbortSignal,
  fetcher: Fetch = (url, init) => fetch(url, init),
): void {
  for (const spec of TRANSIT_TOOLS) {
    const tool: WebMcpTool = {
      name: spec.name,
      title: spec.title,
      description: spec.description,
      inputSchema: spec.inputSchema,
      annotations: { readOnlyHint: true },
      async execute(input, options) {
        const response = await fetcher(spec.url(input ?? {}), {
          signal: options?.signal,
        });
        const body = await response.text();
        return {
          content: [{ type: "text", text: body }],
          ...(response.ok ? {} : { isError: true as const }),
        };
      },
    };
    try {
      Promise.resolve(modelContext.registerTool(tool, { signal })).catch(
        () => {},
      );
    } catch {
      // A browser that refuses a tool (permissions, duplicates) still
      // leaves the page usable.
    }
  }

  signal.addEventListener(
    "abort",
    () => {
      for (const spec of TRANSIT_TOOLS) {
        try {
          Promise.resolve(modelContext.unregisterTool?.(spec.name)).catch(
            () => {},
          );
        } catch {}
      }
    },
    { once: true },
  );
}
