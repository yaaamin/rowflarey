// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { afterEach, expect, it, vi } from "vitest";
import { routeTree } from "../../src/web/router";
import type { WorkspaceInfo } from "../../src/shared/workspaces";
import { get } from "../../src/web/api";
import "../../src/web/pages/Home";

const workspace: WorkspaceInfo = { id: "ws1", name: "Design", role: "viewer" };
let cleanup: (() => Promise<void>) | undefined;

afterEach(async () => {
  await cleanup?.();
  cleanup = undefined;
  localStorage.clear();
  vi.unstubAllGlobals();
});

async function showHome(workspaces: WorkspaceInfo[], bases: () => Response, path = "/") {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", async (url: string) => {
    if (url === "/api/auth/me") return Response.json({ user: { id: "user", name: "Sam", email: "sam@example.org" }, workspaces });
    if (url === "/api/config") return Response.json({ templates: [] });
    if (url.endsWith("/usage")) return Response.json({ usage: [] });
    if (url.endsWith("/bases")) return bases();
    throw new Error(`Unexpected request: ${url}`);
  });
  const router = createRouter({ routeTree, history: createMemoryHistory({ initialEntries: [path] }), isServer: false });
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  cleanup = async () => { await act(async () => root.unmount()); container.remove(); };
  await act(async () => {
    await router.load();
    root.render(createElement(RouterProvider, { router }));
  });
  return container;
}

it("keeps account settings available without a workspace", async () => {
  const bases = vi.fn(() => Response.json([]));
  const page = await showHome([], bases);
  expect(page.textContent).toContain("No workspace access");
  expect(page.querySelector('a[href="/settings/account"]')).not.toBeNull();
  expect(bases).not.toHaveBeenCalled();
});

it("does not fall back to another workspace for an inaccessible link", async () => {
  const bases = vi.fn(() => Response.json([]));
  const page = await showHome([workspace], bases, "/?ws=removed");
  expect(page.textContent).toContain("Workspace unavailable");
  expect(bases).not.toHaveBeenCalled();
});

it("distinguishes a failed read from an empty workspace after retry", async () => {
  const page = await showHome([workspace], vi.fn(() => Response.json([])).mockImplementationOnce(() =>
    Response.json({ error: "Read failed" }, { status: 500, headers: { "x-request-id": "abc" } })));
  expect(page.textContent).not.toContain("No bases yet");
  expect(page.querySelector('[role="alert"]')?.textContent).toContain("abc");
  await act(async () => { page.querySelector<HTMLButtonElement>('[role="alert"] button')!.click(); });
  expect(page.textContent).toContain("No bases yet");
  expect(page.textContent).not.toContain("New base");
});

it("renders direct links without edit controls for a viewer", async () => {
  const page = await showHome([workspace], () => Response.json([{ id: "b1", name: "Launch", color: "#fde2c8", created_at: 1 }]));
  expect(page.querySelector('a[href="/base/b1"]')?.textContent).toContain("Launch");
  expect(page.querySelector('[aria-label="Options for Launch"]')).toBeNull();
  expect(page.querySelector('[aria-label="Search bases"]')).not.toBeNull();
});

it("decodes structured errors without dropping request context", async () => {
  vi.stubGlobal("fetch", async () => Response.json({ error: { message: "Changed", code: "CONFLICT", requestId: "req" } }, { status: 409 }));
  await expect(get("/api/workspaces")).rejects.toMatchObject({ status: 409, message: "Changed", code: "CONFLICT", requestId: "req" });
});
