import documented from "../../docs/openapi.json";
import { productName } from "../shared/product";

type Route = { method: string; path: string };
type PathItem = Record<string, unknown>;
const pathShape = (path: string) => path.replace(/\{[^}]+\}/g, "{}");

/** Preserve the hand-written REST schemas and discover other registered Hono endpoints. */
export function buildOpenApi(routes: readonly Route[]) {
  const paths: Record<string, PathItem> = structuredClone(documented.paths);
  for (const route of routes) {
    const method = route.method.toLowerCase();
    // ALL entries are middleware, not endpoints.
    if (!["get", "post", "put", "patch", "delete", "head", "options"].includes(method)) continue;
    if (!route.path.startsWith("/api/") && route.path !== "/mcp" && route.path !== "/mcp/") continue;
    const discoveredPath = route.path.replace(/:([\w]+)/g, "{$1}").replace(/\*/g, "{wildcard}");
    // Hono and the hand-written spec may use different names for the same parameters.
    const path = Object.keys(paths).find(p => pathShape(p) === pathShape(discoveredPath)) ?? discoveredPath;
    const item = paths[path] ??= {};
    if (item[method]) continue;
    const parameters = [...path.matchAll(/\{([^}]+)\}/g)].map(([, name]) => ({
      name, in: "path", required: true, schema: { type: "string" },
      ...(name === "wildcard" ? { description: "Remaining path, including slash-separated segments." } : {}),
    }));
    item[method] = {
      tags: [path.startsWith("/mcp") ? "MCP" : "Application API"],
      summary: `${route.method.toUpperCase()} ${route.path}`,
      description: "Discovered from the application's registered routes. Request and response schemas are not yet documented. Authentication is endpoint-specific: app routes generally use a session cookie or API token; public routes use their own credentials. Cookie-authenticated writes require the x-rf: 1 header. WebSocket endpoints require an upgrade and cannot be tried as ordinary HTTP requests.",
      // Do not inherit the REST API's blanket bearer-token requirement for public/session routes.
      security: [],
      ...(parameters.length ? { parameters } : {}),
      responses: { default: { description: "Endpoint-specific response." } },
    };
  }
  return {
    ...documented,
    info: { ...documented.info, title: `${productName} API` },
    // Relative to the document, so Try It targets this instance (also behind a reverse proxy).
    servers: [{ url: "/", description: `This ${productName} instance` }],
    tags: [...documented.tags,
      { name: "Application API", description: "Registered application routes; schemas are not yet documented." },
      { name: "MCP", description: "Model Context Protocol transport." },
    ],
    paths,
  };
}

export { scalarHtml } from "./api-docs-ui";
