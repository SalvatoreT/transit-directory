import { afterEach, describe, expect, it, vi } from "vitest";
import {
  TRANSIT_TOOLS,
  getModelContext,
  registerTransitTools,
  type ModelContext,
  type WebMcpTool,
} from "../src/lib/agent/webmcp";

function fakeContext() {
  const tools = new Map<string, WebMcpTool>();
  const signals: (AbortSignal | undefined)[] = [];
  const context = {
    registerTool: vi.fn(async (tool: WebMcpTool, options) => {
      tools.set(tool.name, tool);
      signals.push(options?.signal);
    }),
    unregisterTool: vi.fn((name: string) => tools.delete(name)),
  } satisfies ModelContext;
  return { context, tools, signals };
}

function register(body = "# ok", status = 200) {
  const fake = fakeContext();
  const controller = new AbortController();
  const fetcher = vi.fn(async () => new Response(body, { status }));
  registerTransitTools(fake.context, controller.signal, fetcher);
  return { ...fake, controller, fetcher };
}

afterEach(() => vi.unstubAllGlobals());

describe("registerTransitTools", () => {
  it("registers every lookup as a read-only tool tied to the page's signal", () => {
    const { tools, signals, controller } = register();
    expect([...tools.keys()]).toEqual([
      "list_agencies",
      "search_stops",
      "get_stop_departures",
      "list_routes",
      "get_route",
      "get_trip",
    ]);
    for (const tool of tools.values()) {
      expect(tool.name).toMatch(/^[A-Za-z0-9_.-]{1,128}$/);
      expect(tool.annotations).toEqual({ readOnlyHint: true });
      expect(tool.description.length).toBeGreaterThan(20);
    }
    expect(signals.every((signal) => signal === controller.signal)).toBe(true);
  });

  it("fetches the Markdown pages and returns them as text content", async () => {
    const { tools, fetcher } = register();
    const departures = tools.get("get_stop_departures")!;
    const result = await departures.execute({
      agency_id: "BA",
      stop_id: "EMBR",
      route: "Yellow-S",
      minutes: 60,
    });
    expect(fetcher).toHaveBeenCalledWith(
      "/a/BA/s/EMBR.md?route=Yellow-S&minutes=60",
      { signal: undefined },
    );
    expect(result).toEqual({ content: [{ type: "text", text: "# ok" }] });

    await tools.get("search_stops")!.execute({
      query: " Market & 4th ",
      latitude: 37.78,
      longitude: -122.4,
      agency_id: "",
    });
    expect(fetcher).toHaveBeenLastCalledWith(
      "/search.md?q=Market+%26+4th&lat=37.78&lon=-122.4",
      { signal: undefined },
    );

    await tools.get("get_trip")!.execute({ agency_id: "SF", trip_id: "a/b" });
    expect(fetcher).toHaveBeenLastCalledWith("/a/SF/t/a%2Fb.md", {
      signal: undefined,
    });
  });

  it("flags errors so the agent can try another lookup", async () => {
    const { tools } = register("# Stop not found", 404);
    const result = await tools.get("get_stop_departures")!.execute({
      agency_id: "BA",
      stop_id: "NOPE",
    });
    expect(result).toEqual({
      content: [{ type: "text", text: "# Stop not found" }],
      isError: true,
    });
  });

  it("unregisters by name for implementations without signal support", () => {
    const { context, tools, controller } = register();
    controller.abort();
    expect(context.unregisterTool).toHaveBeenCalledTimes(TRANSIT_TOOLS.length);
    expect(tools.size).toBe(0);
  });

  it("keeps the page working when the browser refuses tools", () => {
    const refusing: ModelContext = {
      registerTool: () =>
        Promise.reject(new DOMException("", "NotAllowedError")),
    };
    expect(() =>
      registerTransitTools(refusing, new AbortController().signal),
    ).not.toThrow();
  });
});

describe("getModelContext", () => {
  it("prefers document.modelContext and falls back to navigator", () => {
    const fromDocument = fakeContext().context;
    const fromNavigator = fakeContext().context;
    vi.stubGlobal("navigator", { modelContext: fromNavigator });
    expect(getModelContext()).toBe(fromNavigator);
    vi.stubGlobal("document", { modelContext: fromDocument });
    expect(getModelContext()).toBe(fromDocument);
  });

  it("is undefined where WebMCP is unavailable", () => {
    vi.stubGlobal("navigator", {});
    expect(getModelContext()).toBeUndefined();
  });
});
