import { expect, it } from "vitest";
import { decodeMentions, encodeMentions } from "../../src/web/base/mentions";

const members = [{ id: "usr1", name: "Ann" }, { id: "usr2", name: "Ann Lee" }, { id: "usr3", name: "José (Ops)" }];

it("round-trips mentions between stored tokens and names", () => {
  const stored = "Hi @[usr2] and @[usr1], ask @[usr3]. Gone: @[usr9]";
  const { text, names } = decodeMentions(members, stored);
  expect(text).toBe("Hi @Ann Lee and @Ann, ask @José (Ops). Gone: @[usr9]");
  expect(encodeMentions(text, names)).toBe(stored);
});

it("encodes only picked names, at word ends", () => {
  const names = new Map([["Ann", "usr1"]]);
  expect(encodeMentions("@Ann Lee and @Annie and email@Ann", names)).toBe("@[usr1] Lee and @Annie and email@Ann");
  expect(encodeMentions("@Bob", names)).toBe("@Bob");
});
