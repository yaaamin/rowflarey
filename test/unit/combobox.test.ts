// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Combobox, type ComboboxProps } from "../../src/web/Combobox";
import { FieldValueEditor } from "../../src/web/base/editors";
import type { Field } from "../../src/shared/types";

let container: HTMLDivElement;
let root: Root;
const options = [{ value: "", label: "None" }, { value: "a", label: "Alpha" }, { value: 2, label: "Beta" }];

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});
async function render(props: Partial<ComboboxProps> = {}) {
  const onValueChange = vi.fn();
  await act(async () => root.render(createElement(Combobox, { options, value: "a", onValueChange, "aria-label": "Test choice", ...props })));
  return onValueChange;
}
async function open() {
  await act(async () => {
    (container.querySelector("button") as HTMLButtonElement).click();
  });
}

describe("Base UI combobox", () => {
  it("shows the selected label and preserves accessible labels", async () => {
    await render();
    const input = container.querySelector("input")!;
    expect(input.value).toBe("Alpha");
    expect(input.getAttribute("aria-label")).toBe("Test choice");
    expect(input.getAttribute("role")).toBe("combobox");
  });

  it("portals its options and commits empty-string choices", async () => {
    const change = await render();
    await open();
    const popup = document.querySelector("[data-combobox-popup]")!;
    expect(popup).not.toBeNull();
    expect(container.contains(popup)).toBe(false);
    await act(async () => (popup.querySelector('[role="option"]') as HTMLElement).click());
    expect(change).toHaveBeenCalledWith("");
  });

  it("normalizes numeric option values to strings", async () => {
    const change = await render();
    await open();
    const beta = Array.from(document.querySelectorAll<HTMLElement>('[role="option"]')).find(el => el.textContent === "Beta")!;
    await act(async () => beta.click());
    expect(change).toHaveBeenCalledWith("2");
  });

  it("does not open a disabled picker", async () => {
    await render({ disabled: true });
    expect(container.querySelector("input")!.disabled).toBe(true);
    await open();
    expect(document.querySelector("[data-combobox-popup]")).toBeNull();
  });

  it("filters options as the user types", async () => {
    await render();
    await open();
    await act(async () => {
      const input = container.querySelector("input")!;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "Bet");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(Array.from(document.querySelectorAll('[role="option"]')).map(el => el.textContent)).toEqual(["Beta"]);
  });

  it("keeps multi-select chips and commits toggled choices", async () => {
    const field: Field = { id: "f", tableId: "t", name: "Tags", ord: "a", type: "multiSelect", options: { choices: [
      { id: "a", name: "Alpha", color: "#fff" }, { id: "b", name: "Beta", color: "#fff" },
    ] } };
    const change = vi.fn();
    await act(async () => root.render(createElement(FieldValueEditor, { field, value: ["a"], onChange: change })));
    expect(container.querySelector('[role="combobox"]')).not.toBeNull();
    const beta = Array.from(container.querySelectorAll<HTMLElement>('[role="option"]')).find(el => el.textContent === "Beta")!;
    await act(async () => beta.click());
    expect(change).toHaveBeenCalledWith(["a", "b"]);
  });

  it("resets action pickers whose controlled value stays empty", async () => {
    const change = await render({ value: "" });
    await open();
    const alpha = Array.from(document.querySelectorAll<HTMLElement>('[role="option"]')).find(el => el.textContent === "Alpha")!;
    await act(async () => alpha.click());
    expect(change).toHaveBeenCalledWith("a");
    expect(container.querySelector("input")!.value).toBe("None");
  });

  it("updates the displayed label when the controlled value changes", async () => {
    await render();
    await render({ value: 2 });
    expect(container.querySelector("input")!.value).toBe("Beta");
  });
});
