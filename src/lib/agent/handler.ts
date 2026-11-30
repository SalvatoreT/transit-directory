import {
  agencyPage,
  llmsTxt,
  routePage,
  searchPage,
  stopPage,
  tripPage,
  type AgentPage,
} from "./pages";

type Render = (
  origin: string,
  ids: string[],
  params: URLSearchParams,
) => Promise<AgentPage>;

// Markdown twins of the HTML pages, at the same path plus ".md".
const MARKDOWN_ROUTES: [RegExp, Render][] = [
  [/^\/search\.md$/, (origin, _, params) => searchPage(origin, params)],
  [/^\/a\/([^/]+)\.md$/, (origin, [agency]) => agencyPage(origin, agency)],
  [
    /^\/a\/([^/]+)\/s\/([^/]+)\.md$/,
    (origin, [agency, stop], params) => stopPage(origin, agency, stop, params),
  ],
  [
    /^\/a\/([^/]+)\/r\/([^/]+)\.md$/,
    (origin, [agency, route]) => routePage(origin, agency, route),
  ],
  [
    /^\/a\/([^/]+)\/t\/([^/]+)\.md$/,
    (origin, [agency, trip]) => tripPage(origin, agency, trip),
  ],
];

function respond(page: AgentPage, contentType: string, noindex: boolean) {
  const headers = new Headers({ "Content-Type": contentType });
  // The HTML page is the canonical result for search engines.
  if (noindex) headers.set("X-Robots-Tag", "noindex");
  return new Response(page.body, { status: page.status, headers });
}

// Serves /llms.txt and the Markdown pages, or returns null so the request
// falls through to the app.
export async function handleAgentRequest(
  request: Request,
): Promise<Response | null> {
  if (request.method !== "GET" && request.method !== "HEAD") return null;
  const url = new URL(request.url);

  if (url.pathname === "/llms.txt") {
    return respond(
      await llmsTxt(url.origin),
      "text/plain; charset=utf-8",
      false,
    );
  }

  for (const [pattern, render] of MARKDOWN_ROUTES) {
    const match = pattern.exec(url.pathname);
    if (!match) continue;
    let ids: string[];
    try {
      ids = match.slice(1).map(decodeURIComponent);
    } catch {
      ids = [];
    }
    const page =
      ids.length === match.length - 1
        ? await render(url.origin, ids, url.searchParams)
        : { status: 400, body: "# Bad request\n\nMalformed URL.\n" };
    return respond(page, "text/markdown; charset=utf-8", true);
  }
  return null;
}
