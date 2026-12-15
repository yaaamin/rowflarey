// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { FormResponse } from "../../src/web/pages/PublicForm";

let container: HTMLDivElement;
let root: Root;
const form = {
  title: "RSVP", description: "", submitText: "Send", successText: "Response recorded",
  fields: ["First", "Second"].map(name => ({ id: name, name, type: "checkbox" as const, options: {}, help: "", required: true })),
};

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

async function click(name: string) {
  const button = [...container.querySelectorAll("button")].find(b => b.textContent?.trim() === name);
  await act(async () => button!.click());
}

it("shows all questions and the original footer by default", async () => {
  await act(async () => root.render(createElement(FormResponse, { form, context: () => ({}) })));
  expect(container.querySelectorAll('[role="group"]')).toHaveLength(2);
  expect(container.textContent).toContain("Powered by Rowflarey");
});

it("slides on Enter only after the current text answer passes validation", async () => {
  const fields = form.fields.map(field => ({ ...field, type: "text" as const }));
  await act(async () => root.render(createElement(FormResponse, {
    form: { ...form, fields, layout: "steps" }, context: () => ({}),
  })));
  const stage = container.querySelector<HTMLElement>(".pf-stage")!;
  const first = stage.querySelector("input")!;
  const enter = async () => act(async () => {
    first.focus();
    first.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  });
  await enter();
  expect(stage.dataset.direction).toBeUndefined();
  expect(stage.querySelector('[role="alert"]')).not.toBeNull();
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(first, "Alex");
    first.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await enter();
  expect(stage.dataset.direction).toBe("next");
  expect(stage.querySelector("[inert] input")).toBe(first);
  expect(stage.querySelector(".pf-field:not([inert]) .pf-label")?.textContent).toContain("Second");
  await click("Back");
  expect(stage.dataset.direction).toBe("back");
  expect(stage.querySelector<HTMLInputElement>(".pf-field:not([inert]) input")?.value).toBe("Alex");
});

it("shows guidance between questions without collecting an answer for it", async () => {
  const onSubmit = vi.fn(async () => {});
  const blocks = [{ kind: "text" as const, id: "info", heading: "Before you continue", body: "Read the terms.", position: 1 }];
  await act(async () => root.render(createElement(FormResponse, {
    form: { ...form, layout: "steps", blocks }, context: () => ({}), onSubmit,
  })));
  await act(async () => container.querySelector("input")!.click());
  const pointerClick = async (label: string) => {
    const button = [...container.querySelectorAll("button")].find(b => b.textContent?.trim() === label)!;
    await act(async () => { button.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 })); });
  };
  await pointerClick("Next");
  expect(container.querySelector(".pf-stage")?.getAttribute("data-direction")).toBe("next");
  expect(container.querySelector("[inert] input")).not.toBeNull();
  expect(container.textContent).toContain("Step 2 of 3");
  expect(container.querySelector("h2")?.textContent).toBe("Before you continue");
  await pointerClick("Back");
  expect(container.querySelector(".pf-stage")?.getAttribute("data-direction")).toBe("back");
  expect(container.querySelector("input")!.checked).toBe(true);
  await click("Next");
  await click("Continue");
  await act(async () => container.querySelector("input")!.click());
  await click("Send");
  expect(onSubmit).toHaveBeenCalledWith({ First: true, Second: true });
});

it("advances on a letter choice but waits for explicit submission on the last question", async () => {
  const onSubmit = vi.fn(async () => {});
  const choices = [{ id: "a", name: "Apple", color: "" }, { id: "b", name: "Berry", color: "" }];
  const fields = form.fields.map(field => ({ ...field, type: "singleSelect" as const, options: { choices } }));
  await act(async () => root.render(createElement(FormResponse, {
    form: { ...form, fields, layout: "steps" }, context: () => ({}), onSubmit,
  })));
  const choose = async (key: string) => {
    const option = container.querySelector<HTMLButtonElement>(".pf-choice")!;
    await act(async () => {
      option.focus();
      option.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
    });
  };
  await choose("b");
  expect(container.querySelector<HTMLElement>(".pf-stage")?.dataset.direction).toBe("next");
  expect(container.textContent).toContain("Question 2 of 2");
  expect(container.querySelector('[role="progressbar"]')?.getAttribute("aria-valuenow")).toBe("1");
  await choose("a");
  expect(onSubmit).not.toHaveBeenCalled();
  expect(container.querySelector<HTMLButtonElement>('[aria-label="Next step"]')?.disabled).toBe(true);
  await click("Send");
  expect(onSubmit).toHaveBeenCalledWith({ First: "b", Second: "a" });
});

it("validates each step, keeps answers on Back and resets after submission", async () => {
  const onSubmit = vi.fn(async () => {});
  await act(async () => root.render(createElement(FormResponse, {
    form: { ...form, layout: "steps", hideBranding: true, companyName: "Example" },
    context: () => ({}), onSubmit,
  })));
  const input = () => container.querySelector("input")!;
  expect(container.querySelectorAll('[role="group"]')).toHaveLength(1);
  expect(container.textContent).toContain("Example");
  expect(container.textContent).not.toContain("Rowflare");
  await click("Next");
  expect(container.querySelector('[role="alert"]')?.textContent).toContain("required");
  await act(async () => input().click());
  await click("Next");
  expect(container.textContent).toContain("Question 2 of 2");
  await act(async () => input().click());
  await click("Back");
  expect(input().checked).toBe(true);
  await click("Next");
  expect(input().checked).toBe(true);
  expect(onSubmit).not.toHaveBeenCalled();
  await click("Send");
  expect(onSubmit).toHaveBeenCalledWith({ First: true, Second: true });
  expect(container.textContent).toContain("Response recorded");
  await click("Submit another response");
  expect(container.textContent).toContain("Question 1 of 2");
  expect(input().checked).toBe(false);
});
