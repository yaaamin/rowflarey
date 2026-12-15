// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import type { Row, ServerMessage } from "../../src/shared/types";
import { BaseClient, useBase, useRecords } from "../../src/web/base/client";
import { PendingEdits, RecordWindows } from "../../src/web/base/clientState";
import { GridWindows } from "../../src/web/base/gridWindows";
import { FieldValueEditor } from "../../src/web/base/editors";

function client() {
  return new BaseClient({
    base: { id: "b", workspace_id: "w", name: "Base", color: "" },
    me: { id: "u", email: "", name: "User" }, members: [], role: "owner", writable: true,
    schema: {
      baseId: "b", version: 1, fields: [], dashboards: [], jobs: [],
      tables: [{ id: "t", name: "Table", primaryFieldId: "f", ord: "a" }],
      views: [{ id: "v", tableId: "t", name: "Grid", type: "grid", config: {}, ord: "a" }],
    },
  });
}

const row = (id: number, revision = 1): Row => ({
  id, revision, ord: "a", createdAt: 0, createdBy: null, updatedAt: 0, updatedBy: null, cells: { f: "é" },
});
const page = (id: number) => Response.json({ ids: [id], rows: [row(id)], total: 1 });

function transport() {
  const calls: { signal: AbortSignal; respond: (response: Response) => void }[] = [];
  // Deliberately return responses even after cancellation.
  vi.stubGlobal("fetch", (path: string, init: RequestInit) => new Promise<Response>(respond => {
    // Creating a client reads the instance configuration. It is not a query.
    if (path === "/api/config") return respond(Response.json({}));
    calls.push({ signal: init.signal!, respond });
  }));
  return calls;
}

afterEach(() => vi.unstubAllGlobals());

it("shares an active query and ignores late results after a search change or close", async () => {
  const calls = transport();
  const base = client();
  const first = base.queryView("v", "old");
  expect(base.queryView("v", "old")).toBe(first);
  const second = base.queryView("v", "new");
  expect(calls).toHaveLength(2);
  expect(calls[0].signal.aborted).toBe(true);
  calls[1].respond(page(2));
  await second;
  calls[0].respond(page(1));
  await first;
  expect(base.viewState("v")?.ids).toEqual([2]);
  expect(base.row("t", 1)).toBeUndefined();
  const last = base.queryView("v");
  base.close();
  calls[2].respond(page(3));
  await last;
  expect(base.viewState("v")).toBeUndefined();
  expect(base.diagnostics().bytes).toBe(0);
});

it("does not apply a deferred count to a different search", async () => {
  const calls = transport();
  const base = client();
  const old = base.queryView("v");
  calls[0].respond(Response.json({ ids: [1], rows: [], nextCursor: "more", countPending: true }));
  await vi.waitFor(() => expect(calls).toHaveLength(2));
  const current = base.queryView("v", "new");
  calls[2].respond(page(2));
  await current;
  calls[1].respond(Response.json({ total: 800 }));
  await old;
  expect(base.viewState("v")?.total).toBe(1);
  base.close();
});

it("jumps directly to a distant page and resolves ranges across eviction", async () => {
  const controller = new AbortController();
  const page = (offset: number) => Array.from({ length: 200 }, (_, i) => offset + i + 1);
  const load = vi.fn(async (offset: number) => page(offset));
  const windows = new GridWindows(page(0), 7, controller.signal, load, () => {});
  await Promise.all([windows.resolve([124999]), windows.resolve([124998])]);
  expect(load.mock.calls).toEqual([[124800]]);
  expect(windows.indexOf(125000)).toBe(124999);
  const indices = Array.from({ length: 2000 }, (_, i) => 199 + i);
  expect(await windows.resolve(indices)).toEqual(indices.map(i => i + 1));
  expect(windows.peek(124999)).toBeUndefined();
  await expect(windows.resolve([...indices, 2199])).rejects.toThrow(/2,000/);
  controller.abort();
  await expect(windows.resolve([2198])).rejects.toThrow();
});

it("evicts cold windows, measures UTF-8 payloads and rejects older revisions", () => {
  const cache = new RecordWindows();
  cache.put("t", Array.from({ length: 2000 }, (_, n) => row(n)));
  cache.read("t", 0);
  cache.put("t", [row(2000, 3), row(2000, 1)]);
  expect(cache.stats().windows).toBe(10);
  expect(cache.read("t", 0)).toBeDefined();
  expect(cache.read("t", 200)).toBeUndefined();
  expect(cache.read("t", 2000)?.revision).toBe(3);
  const bytes = new TextEncoder().encode(JSON.stringify(row(1))).length;
  const small = new RecordWindows(bytes);
  small.put("t", [row(1), row(2)]);
  expect(small.stats()).toEqual({ windows: 1, rows: 1, bytes });
  expect(small.read("t", 1)).toBeUndefined();
});

it("settles overlapping optimistic edits independently of confirmed rows", () => {
  const pending = new PendingEdits();
  const first = pending.begin("t", [{ id: 1, cells: { f: "first" } }]);
  const second = pending.begin("t", [{ id: 1, cells: { f: "second" } }]);
  first();
  const confirmed = row(1, 2);
  expect(pending.overlay("t", confirmed).cells.f).toBe("second");
  second();
  expect(pending.overlay("t", confirmed)).toBe(confirmed);
  expect(confirmed.cells.f).toBe("é");
});

it("isolates metadata and table renders, then clears the base on permission loss", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  class Socket {
    static instance: Socket;
    constructor() { Socket.instance = this; }
    onmessage?: (event: { data: string }) => void;
    receive(msg: ServerMessage) { this.onmessage?.({ data: JSON.stringify(msg) }); }
    close() {}
  }
  vi.stubGlobal("WebSocket", Socket);
  const base = client();
  const root = createRoot(document.createElement("div"));
  function Metadata() { useBase(base); return null; }
  function Records() { useRecords(base, "t", "v"); return null; }
  await act(async () => root.render(createElement("div", {}, createElement(Metadata), createElement(Records))));
  base.sync.connect();
  const ws = Socket.instance;
  await act(async () => {
    ws.receive({ type: "presence", users: [{ sid: "s", userId: "u", name: "User", color: "" }] });
    ws.receive({ type: "rows", tableId: "other", rows: [row(1)] });
  });
  expect(base.diagnostics().renders).toEqual({ metadata: 1, "records:v": 1 });
  await act(async () => ws.receive({ type: "rows", tableId: "t", rows: [row(1)] }));
  expect(base.diagnostics().renders).toEqual({ metadata: 1, "records:v": 2 });
  base.history.push({ label: "Edit", undo: async () => {}, redo: async () => {} });
  base.pending.begin("t", [{ id: 1, cells: { f: "draft" } }]);
  const reload = vi.spyOn(window.location, "reload").mockImplementation(() => {});
  try {
    await act(async () => ws.receive({ type: "sync", seq: 3, tables: [], reset: true, authorityChanged: true }));
    expect(reload).toHaveBeenCalledOnce();
    expect(base.presence).toEqual([]);
    expect(base.pending.size).toBe(0);
    expect(base.history.canUndo).toBe(false);
    expect(base.schema.tables).toEqual([]);
    expect(base.diagnostics().rows).toBe(0);
  } finally {
    reload.mockRestore();
    await act(async () => root.unmount());
  }
});

it("keeps a dirty editor and its original revision callback when a refresh replaces the value", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  const root = createRoot(host);
  const original = vi.fn(), refreshed = vi.fn();
  const render = (value: string, onChange: typeof original) => act(async () => root.render(createElement(FieldValueEditor, {
    field: { id: "f", name: "Name", tableId: "t", type: "text", options: {}, ord: "a" }, value, onChange,
  })));
  await render("original", original);
  const input = host.querySelector("input")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "draft");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await render("remote", refreshed);
  expect(input.value).toBe("draft");
  await act(async () => { input.dispatchEvent(new FocusEvent("focusout", { bubbles: true })); });
  expect(original).toHaveBeenCalledWith("draft");
  expect(refreshed).not.toHaveBeenCalled();
  await act(async () => root.unmount());
});
