import { describe, expect, it } from "vitest";
import type { Field } from "../../src/shared/types";
import { gridLayout, groupCells, headerLabel, pathOf, summaryText } from "../../src/web/base/gridGroups";

const field = (id: string, type: Field["type"], options: Field["options"] = {}): Field => ({ id, tableId: "tbl", name: id, type, options, ord: "a0" });
const status = field("fStatus", "singleSelect", { choices: [{ id: "selA", name: "Todo", color: "#eee" }, { id: "selB", name: "Done", color: "#eee" }] });
const tags = field("fTags", "multiSelect", { choices: [{ id: "selX", name: "Red", color: "#eee" }, { id: "selY", name: "Blue", color: "#eee" }] });
const outline = [["a", "x"], ["a", "y"], ["b", "x"], [null, null]].map(keys => ({ keys, count: 1 }));
function shape(collapsed: string[]) {
  const layout = gridLayout(4, outline, new Set(collapsed));
  return Array.from({ length: layout.length }, (_, y) => {
    const h = layout.at(y)?.header;
    return h ? `H${h.level}:${h.keys.join("/")}:${h.count}` : `R${layout.position(y)! + 1}`;
  });
}

describe("gridLayout", () => {
  it("interleaves headers at each level with counts", () => {
    expect(shape([])).toEqual([
      "H0:a:2", "H1:a/x:1", "R1", "H1:a/y:1", "R2",
      "H0:b:1", "H1:b/x:1", "R3",
      "H0::1", "H1:/:1", "R4",
    ]);
  });

  it("collapsing a parent hides nested headers and records", () => {
    expect(shape([pathOf(["a"])])).toEqual(["H0:a:2", "H0:b:1", "H1:b/x:1", "R3", "H0::1", "H1:/:1", "R4"]);
  });

  it("collapsing a nested group hides only its records", () => {
    expect(shape([pathOf(["a", "x"])])).toEqual(["H0:a:2", "H1:a/x:1", "H1:a/y:1", "R2", "H0:b:1", "H1:b/x:1", "R3", "H0::1", "H1:/:1", "R4"]);
  });

  it("maps a distant row to its collapsed header", () => {
    const layout = gridLayout(125000, [{ keys: ["a"], count: 120000 }, { keys: ["b"], count: 5000 }], new Set([pathOf(["a"])]));
    expect(layout.displayIndex(119999)).toBe(0);
    expect(layout.offsets(0, 4)).toEqual([120000, 120001]);
    expect(layout.position(layout.displayIndex(124999))).toBe(124999);
  });

  it("handles missing keys and an empty list", () => {
    expect(gridLayout(2, undefined, new Set()).offsets(0, 4)).toEqual([0, 1]);
    expect(gridLayout(0, [], new Set()).length).toBe(0);
  });
});

describe("labels and cells", () => {
  it("renders group keys as the field shows them", () => {
    const names = (id: string) => (id === "u1" ? "Ada" : id);
    expect(headerLabel(status, "selB", names)).toBe("Done");
    expect(headerLabel(status, null, names)).toBe("(Empty)");
    expect(headerLabel(tags, '["selX","selY"]', names)).toBe("Red, Blue");
    expect(headerLabel(field("fChk", "checkbox"), "1", names)).toBe("Checked");
    expect(headerLabel(field("fChk", "checkbox"), "0", names)).toBe("Unchecked");
    expect(headerLabel(field("fUser", "user"), "u1", names)).toBe("Ada");
    expect(headerLabel(field("fNum", "number", { precision: 0 }), "1234", names)).toBe("1,234");
    expect(headerLabel(field("fLink", "link"), '[{"id":7,"t":"Apollo"}]', names)).toBe("Apollo");
  });

  it("builds the cells a new record needs to join a group", () => {
    const fields = [status, tags, field("fNum", "number"), field("fChk", "checkbox"), field("fF", "formula", { resultType: "number" })];
    expect(groupCells(fields, ["selA", '["selX"]', "5", "1", "10"])).toEqual({ fStatus: "selA", fTags: ["selX"], fNum: 5, fChk: true });
    expect(groupCells(fields, [null, null, null, null, null])).toEqual({});
  });

  it("formats summaries", () => {
    const num = field("fNum", "number", { precision: 2 });
    expect(summaryText(num, "sum", 1234.5)).toBe("Sum 1,234.50");
    expect(summaryText(num, "countFilled", 3)).toBe("Filled 3");
    expect(summaryText(num, "avg", null)).toBe("");
    expect(summaryText(field("fD", "date"), "min", "2026-03-01")).toMatch(/^Min /);
  });
});

describe("summary settings", () => {
  it("drops summaries for missing fields or functions the field type no longer supports", async () => {
    const { validSummaries } = await import("../../src/web/base/gridGroups");
    const num = field("fNum", "number");
    const txt = field("fTxt", "text");
    const date = field("fDate", "date");
    expect(validSummaries([num, txt, date], { fNum: "sum", fTxt: "sum", fDate: "max", fGone: "avg" })).toEqual({ fNum: "sum", fDate: "max" });
    expect(validSummaries([txt], { fTxt: "countUnique" })).toEqual({ fTxt: "countUnique" });
  });
});

describe("collapsed groups and day keys", () => {
  it("keeps only collapsed paths that still exist", () => {
    const collapsed = new Set([pathOf(["A"]), pathOf(["Gone"]), pathOf(["A", "x"]), pathOf(["A", "old"])]);
    const layout = gridLayout(2, [{ keys: ["A", "x"], count: 1 }, { keys: ["B", "y"], count: 1 }], collapsed);
    expect([...collapsed].filter(p => layout.paths.has(p))).toEqual([pathOf(["A"]), pathOf(["A", "x"])]);
  });
  it("labels day groups of fields with a time as dates", () => {
    const created = { id: "c", tableId: "t", name: "Created", type: "createdTime", options: {}, ord: "" } as Field;
    expect(headerLabel(created, "2026-03-01", x => x)).toBe(headerLabel({ ...created, type: "date" }, "2026-03-01", x => x));
    expect(headerLabel(created, "2026-03-01", x => x)).not.toContain("NaN");
  });
});
