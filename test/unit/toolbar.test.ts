// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ViewToolbar } from "../../src/web/base/Toolbar";
import type { BaseClient } from "../../src/web/base/client";
import type { View } from "../../src/shared/types";

const view: View = { id: "v", tableId: "t", name: "Grid", type: "grid", config: {}, ord: "a" };
const client = {
  baseId: "b", writable: true, canEditSchema: true, info: { me: { id: "u" } },
  viewChannel: () => ({ subscribe: () => () => {}, snapshot: () => 0 }),
  viewState: () => ({ total: 0, ids: [] }),
  table: () => ({ name: "Table", primaryFieldId: "name" }),
  orderedFields: () => [], fields: () => [{ id: "name", type: "text", name: "Name", options: {} }], updateViewConfig: vi.fn(),
} as unknown as BaseClient;
let container: HTMLDivElement;
let root: Root;
let onAddRecord: ReturnType<typeof vi.fn<() => void>>;

beforeEach(async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  localStorage.clear();
  vi.mocked(client.updateViewConfig).mockClear();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  onAddRecord = vi.fn();
  await act(async () => root.render(createElement(ViewToolbar, { client, view, search: "", setSearch: vi.fn(), onAddRecord })));
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); });

async function click(label: string) {
  const button = [...container.querySelectorAll("button")].find(b => b.textContent?.trim() === label || b.getAttribute("aria-label") === label);
  expect(button).toBeDefined();
  await act(async () => {
    button!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    button!.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    button!.click();
  });
  // Popover registers its outside-mousedown handler on the next tick.
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 5)); });
}
const panel = () => document.querySelector(".popover");

it("switches toolbar panels with one click, even when another panel is open", async () => {
  await click("Hide fields");
  expect(panel()?.querySelector('input[placeholder="Find a field"]')).not.toBeNull();
  await click("Filter");
  expect(panel()?.textContent).toContain("No filters applied to this view.");
  await click("Sort");
  expect(panel()?.textContent).toContain("Records are in manual order.");
  await click("Group");
  expect(panel()?.textContent).toContain("Group records by up to 3 fields.");
  await click("Row height on this device");
  expect(panel()?.textContent).toContain("Short");
  await click("Hide fields");
  expect(panel()?.querySelector('input[placeholder="Find a field"]')).not.toBeNull();
  expect(document.querySelectorAll(".popover")).toHaveLength(1);
});

it("toggles the active panel and dismisses on Escape or an outside click", async () => {
  await click("Hide fields");
  await click("Hide fields");
  expect(panel()).toBeNull();
  await click("Filter");
  await act(async () => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
  expect(panel()).toBeNull();
  await click("Sort");
  await act(async () => { document.body.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })); });
  expect(panel()).toBeNull();
});

async function choose(label: string) {
  const button = [...panel()!.querySelectorAll("button")].find(b => b.textContent?.trim() === label);
  expect(button).toBeDefined();
  await act(async () => button!.click());
}

it("keeps row height local to this user and view", async () => {
  await click("Row height on this device");
  await choose("Tall");
  expect(localStorage.getItem("rf:display:u:b:v:height")).toBe("tall");
  expect(client.updateViewConfig).not.toHaveBeenCalled();
});

it("discards a filter draft on Escape and returns focus to the toolbar", async () => {
  await click("Filter");
  await choose("Add condition");
  await act(async () => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
  expect(panel()).toBeNull();
  expect(document.activeElement?.textContent?.trim()).toBe("Filter");
  expect(client.updateViewConfig).not.toHaveBeenCalled();
});

it("discards canceled sorts and writes only after explicit save", async () => {
  await click("Sort");
  await choose("Add sort");
  await choose("Cancel");
  expect(client.updateViewConfig).not.toHaveBeenCalled();
  await click("Sort");
  expect(panel()?.textContent).toContain("manual order");
  await choose("Add sort");
  await choose("Save to shared view");
  expect(client.updateViewConfig).toHaveBeenCalledTimes(1);
  expect(client.updateViewConfig).toHaveBeenCalledWith("v", { sorts: [{ fieldId: "name", dir: "asc" }] });
});

it("runs the Record action with a single click while a panel is open", async () => {
  await click("Hide fields");
  await click("Record");
  expect(onAddRecord).toHaveBeenCalledTimes(1);
  expect(panel()).toBeNull();
});
