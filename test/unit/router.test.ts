// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, createElement, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { routeTree } from "../../src/web/router";
import { authSearch, settingsSearch, workspaceSearch } from "../../src/web/route-search";
import { useWorkspaceUrl } from "../../src/web/base/useWorkspaceUrl";

const lifecycle = vi.hoisted(() => ({ opened: [] as string[], closed: [] as string[] }));
vi.mock("../../src/web/base/BasePage", () => ({ default: (props: { baseId: string; tableId?: string; viewId?: string; dashboardId?: string; automations?: boolean; automationId?: string }) => {
  // Exercise the same URL normalization as BaseShell, not just the layout.
  useWorkspaceUrl({
    baseId: props.baseId, tableParam: props.tableId, viewParam: props.viewId,
    tableId: props.tableId ?? "table", viewId: props.viewId ?? "view",
    dashboardId: props.dashboardId, dashboardExists: true, automations: props.automations,
  });
  useEffect(() => {
    lifecycle.opened.push(props.baseId);
    return () => { lifecycle.closed.push(props.baseId); };
  }, [props.baseId]);
  return createElement("div", { "data-workspace": true }, JSON.stringify(props));
} }));
vi.mock("../../src/web/pages/Home", () => ({ default: () => createElement("div", null, "Home fallback") }));

function makeRouter(path: string) {
  return createRouter({ routeTree, history: createMemoryHistory({ initialEntries: [path] }), notFoundMode: "root", isServer: false });
}

describe("route resolution", () => {
  it.each([
    ["/", "/"], ["/setup", "/setup"], ["/login", "/login"], ["/signup", "/signup"], ["/forgot", "/forgot"], ["/reset", "/reset"], ["/verify", "/verify"],
    ["/invite/i", "/invite/$inviteId"], ["/settings", "/settings/"], ["/settings/billing", "/settings/$tab"],
    ["/workspace/w/settings/members", "/workspace/$workspaceId/settings/$tab"],
    ["/base/b", "/base/$baseId/"], ["/base/b/t", "/base/$baseId/$tableId"], ["/base/b/t/v", "/base/$baseId/$tableId/$viewId"],
    ["/base/b/dash/d", "/base/$baseId/dash/$dashId"], ["/base/b/automations", "/base/$baseId/automations"],
    ["/base/b/automations/a", "/base/$baseId/automations/$autoId"], ["/form/f", "/form/$shareId"], ["/share/s", "/share/$shareId"],
  ])("resolves %s", (path, id) => {
    const matches = makeRouter(path).matchRoutes(path);
    expect(matches.at(-1)?.routeId).toBe(id);
  });

  it("decodes route parameters", () => {
    expect(makeRouter("/invite/a%20b").matchRoutes("/invite/a%20b").at(-1)?.params).toMatchObject({ inviteId: "a b" });
  });
});

describe("search validation", () => {
  it("preserves safe return paths and rejects external or malformed values", () => {
    const next = "/base/b/t/v?record=42&import=airtable";
    expect(authSearch({ next, token: "abc", error: "denied" })).toEqual({ next, token: "abc", error: "denied" });
    for (const next of ["https://evil.test", "//evil.test", { path: "/" }, ["/settings"], 42]) {
      expect(authSearch({ next }).next).toBe("/");
    }
    expect(authSearch({ token: ["abc"], error: {} })).toMatchObject({ token: undefined, error: undefined });
  });
  it("validates workspace and record/import selections", () => {
    expect(settingsSearch({ ws: "w" })).toEqual({ ws: "w" });
    expect(settingsSearch({ ws: ["w"] })).toEqual({ ws: undefined });
    expect(workspaceSearch({ record: "42", import: "airtable" })).toEqual({ record: 42, import: "airtable" });
    for (const record of ["bad", 0, -1, 1.5, Infinity, [], {}, Number.MAX_SAFE_INTEGER + 1]) {
      expect(workspaceSearch({ record, import: "unknown" })).toEqual({ record: undefined, import: undefined });
    }
  });
});

let cleanup: (() => Promise<void>) | undefined;
afterEach(async () => { await cleanup?.(); cleanup = undefined; lifecycle.opened.length = 0; lifecycle.closed.length = 0; });
it("keeps one workspace mounted through child transitions and history, and disposes it on exit", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const router = makeRouter("/base/one/table/view");
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  cleanup = async () => { await act(async () => root.unmount()); container.remove(); };
  await act(async () => {
    await router.load();
    root.render(createElement(RouterProvider, { router }));
  });
  expect(lifecycle.opened).toEqual(["one"]);
  for (const href of ["/base/one/table/new-view", "/base/one/other/view", "/base/one/dash/d", "/base/one/automations", "/base/one/automations/a"]) {
    await act(async () => { void router.navigate({ href }); await new Promise(resolve => setTimeout(resolve, 20)); });
    expect(router.state.location.pathname).toBe(href);
    expect(lifecycle.opened).toEqual(["one"]);
    expect(lifecycle.closed).toEqual([]);
    if (href === "/base/one/table/new-view") expect(container.textContent).toContain('"viewId":"new-view"');
    if (href === "/base/one/automations") expect(container.textContent).toContain('"automations":true');
  }
  expect(container.textContent).toContain('"automationId":"a"');
  await act(async () => { router.history.back(); await new Promise(resolve => setTimeout(resolve, 20)); });
  expect(router.state.location.pathname).toBe("/base/one/automations");
  expect(lifecycle.closed).toEqual([]);
  await act(async () => { void router.navigate({ to: "/base/$baseId", params: { baseId: "two" } }); await new Promise(resolve => setTimeout(resolve, 20)); });
  expect(lifecycle.opened).toEqual(["one", "two"]);
  expect(lifecycle.closed).toEqual(["one"]);
  await act(async () => { void router.navigate({ href: "/base/two/unknown/table/extra" }); await new Promise(resolve => setTimeout(resolve, 20)); });
  expect(container.textContent).toContain("Home fallback");
  expect(lifecycle.closed).toEqual(["one", "two"]);
});
