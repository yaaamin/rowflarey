import { describe, expect, it } from "vitest";
import { formatHtml, formatJson, jsonProblem } from "../../src/web/auto/prettify";
import { matchVariables, openToken, tailLength } from "../../src/web/auto/suggest";
import type { Variable } from "../../src/web/auto/flow";

describe("formatJson", () => {
  it("indents objects and arrays", () => {
    expect(formatJson('{"a":1,"b":[1,2],"c":{}}')).toBe('{\n  "a": 1,\n  "b": [\n    1,\n    2\n  ],\n  "c": {}\n}');
  });
  it("keeps variables as bare values and inside strings", () => {
    expect(formatJson('{"n":{{steps.s1.count}},"name":"{{trigger.record.Name}}, hi"}')).toBe('{\n  "n": {{steps.s1.count}},\n  "name": "{{trigger.record.Name}}, hi"\n}');
  });
  it("keeps escaped quotes and punctuation inside strings", () => {
    expect(formatJson('{"a":"x\\",{y}"}')).toBe('{\n  "a": "x\\",{y}"\n}');
  });
  it("leaves text that is not JSON alone", () => {
    expect(formatJson("name={{x}}")).toBe("name={{x}}");
  });
  it("is stable when run twice", () => {
    const once = formatJson('{"a":[{"b":{{x}}}]}');
    expect(formatJson(once)).toBe(once);
  });
});

describe("jsonProblem", () => {
  it("accepts JSON with variables", () => {
    expect(jsonProblem('{"n": {{steps.s1.count}}, "s": "{{x}}"}')).toBeNull();
    expect(jsonProblem("")).toBeNull();
  });
  it("reports invalid JSON", () => {
    expect(jsonProblem('{"a": }')).toBeTruthy();
  });
});

describe("formatHtml", () => {
  it("indents block tags and keeps short elements on one line", () => {
    expect(formatHtml("<div><p>Hi <b>{{trigger.record.Name}}</b></p><table><tr><td></td></tr></table></div>")).toBe(
      "<div>\n  <p>Hi <b>{{trigger.record.Name}}</b></p>\n  <table>\n    <tr>\n      <td></td>\n    </tr>\n  </table>\n</div>",
    );
  });
  it("copies pre blocks as they are", () => {
    expect(formatHtml("<div><pre>  a\n   b</pre></div>")).toBe("<div>\n  <pre>  a\n   b</pre>\n</div>");
  });
  it("does not indent after void tags", () => {
    expect(formatHtml("<div><hr><p>x</p></div>")).toBe("<div>\n  <hr>\n  <p>x</p>\n</div>");
  });
});

describe("variable suggestions", () => {
  const vars: Variable[] = [
    { group: "Trigger", label: "Name", template: "{{trigger.record.Name}}" },
    { group: "General", label: "Now", template: "{{now}}" },
    { group: "General", label: "Link to the base", template: "{{base.url}}" },
  ];
  it("finds the open {{ before the caret", () => {
    expect(openToken("Hi {{trig", 9)).toEqual({ start: 3, query: "trig" });
    expect(openToken("Hi {{", 5)).toEqual({ start: 3, query: "" });
    expect(openToken("Hi {{x}} there", 14)).toBeNull();
    expect(openToken("Hi {\n{", 6)).toBeNull();
  });
  it("matches by path or label, path prefixes first", () => {
    expect(matchVariables(vars, "").length).toBe(3);
    expect(matchVariables(vars, "no").map(v => v.template)).toEqual(["{{now}}"]);
    expect(matchVariables(vars, "link").map(v => v.template)).toEqual(["{{base.url}}"]);
    expect(matchVariables(vars, "n").map(v => v.template)).toEqual(["{{now}}", "{{trigger.record.Name}}", "{{base.url}}"]);
  });
  it("replaces the rest of a variable being edited", () => {
    expect(tailLength("ord.Name}} hi")).toBe(10);
    expect(tailLength(" hi {{x}}")).toBe(0);
  });
});
