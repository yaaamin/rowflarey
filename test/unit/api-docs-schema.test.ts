import { describe, expect, it } from "vitest";
import { Validator } from "@cfworker/json-schema";
import { buildBaseOpenApi, readFieldSchema, writeFieldSchema } from "../../src/worker/api-docs-schema";
import { COMPUTED_TYPES, FIELD_TYPES, type Field, type Schema } from "../../src/shared/types";

const fields: Field[] = FIELD_TYPES.map(({ type }, i) => ({ id: `fld${i}`, name: `Field ${type}`, type, tableId: "tblTasks", ord: String(i), options: { choices: [{ id: "optDone", name: "Done", color: "blue" }], linkedTableId: "tblOther", resultType: type === "formula" ? "number" : undefined } }));
const schema: Schema = { baseId: "appTest", version: 7, tables: [{ id: "tblTasks", name: "Tasks / 日本語", primaryFieldId: fields[0].id, ord: "a" }, { id: "tblOther", name: "Other", primaryFieldId: "", ord: "b" }], fields, views: [{ id: "viw1", name: "Open tasks", tableId: "tblTasks", type: "grid", config: {}, ord: "a" }], dashboards: [], jobs: [] };
const base = { id: schema.baseId, name: "Actual base" };
const tablePath = `/api/v1/${base.id}/tblTasks`;
const generate = (write = true, keys: "names" | "ids" = "names", source = schema) => buildBaseOpenApi(base, source, write, keys);
const component = (spec: ReturnType<typeof generate>, suffix: string) => Object.entries(spec.components.schemas).find(([key]) => key.endsWith(suffix))![1] as any;
const validate = (spec: ReturnType<typeof generate>, subSchema: any, data: unknown) => new Validator({ ...subSchema, components: spec.components }, "2020-12").validate(data);

// Check every reference and path parameter, in addition to validating actual bodies as JSON Schema.
function checkReferences(spec: ReturnType<typeof generate>) {
  const visit = (value: any) => {
    if (!value || typeof value !== "object") return;
    if (value.$ref) {
      expect(value.$ref).toMatch(/^#\//);
      let target: any = spec;
      for (const part of value.$ref.slice(2).split("/")) target = target?.[part];
      expect(target, value.$ref).toBeDefined();
    }
    Object.values(value).forEach(visit);
  };
  visit(spec);
  const ids = new Set();
  for (const [path, item] of Object.entries(spec.paths)) {
    for (const [method, operation] of Object.entries(item)) {
      if (method === "parameters") continue;
      const op = operation as any;
      expect(ids.has(op.operationId)).toBe(false);
      ids.add(op.operationId);
      for (const match of path.matchAll(/\{([^}]+)\}/g)) {
        expect([...(item.parameters as any[] ?? []), ...op.parameters]).toContainEqual(expect.objectContaining({ name: match[1], in: "path", required: true }));
      }
    }
  }
}

describe("live base OpenAPI", () => {
  it("generates concrete paths, unique stable identifiers and no discovered app routes", () => {
    const spec = generate();
    expect(spec.info.title).toBe("Actual base | Rowflarey API");
    expect(spec.paths[tablePath].post).toBeDefined();
    expect(spec.paths[`${tablePath}/{recordId}/paths`].get).toBeDefined();
    expect(spec.paths["/api/v1/{baseId}/{table}"]).toBeUndefined();
    expect(spec.paths["/api/auth/me"]).toBeUndefined();
    expect(spec["x-rowflare-schema-version"]).toBe(7);
    checkReferences(spec);
    const changed = generate(true, "names", { ...schema, tables: schema.tables.map(t => ({ ...t, name: "Renamed" })) });
    expect(changed.paths[tablePath].get.operationId).toBe(spec.paths[tablePath].get.operationId);
    expect(Object.keys(changed.components.schemas)).toEqual(Object.keys(spec.components.schemas));
    expect(JSON.stringify(generate())).toBe(JSON.stringify(spec));
  });

  it("omits mutation operations for viewers", () => {
    for (const item of Object.values(generate(false).paths)) {
      expect(Object.keys(item).every(key => key === "get" || key === "parameters")).toBe(true);
    }
  });

  it("maps every field type and never allows computed fields in writes", () => {
    const spec = generate();
    const writable = component(spec, "_WritableFields");
    const read = component(spec, "_Fields");
    for (const field of fields) {
      expect(readFieldSchema(field)).toBeDefined();
      expect(read.properties[field.name]).toBeDefined();
      expect(!!writable.properties[field.name]).toBe(!COMPUTED_TYPES.has(field.type));
      if (!COMPUTED_TYPES.has(field.type)) expect(validate(spec, writeFieldSchema(field), null).valid).toBe(true);
    }
    expect(writable.required).toBeUndefined();
    expect(writable.additionalProperties).toBe(false);
    expect(validate(spec, writable, { "No such field": 1 }).valid).toBe(false);
    expect(validate(spec, writable, { "Field formula": 1 }).valid).toBe(false);
    expect(validate(spec, read, { "Field user": { id: "usr123" }, "Field link": [1, 2], "Field number": 12, "Field formula": "#ERROR!" }).valid).toBe(true);
  });

  it("validates concrete single/batch bodies and typecast choices", () => {
    const spec = generate();
    const create = component(spec, "_Create");
    const cases: [unknown, boolean][] = [
      [{ fields: { "Field text": "Example", "Field number": "12", "Field date": "1/1/2026" } }, true],
      [{ fields: { "Field singleSelect": "Done" } }, true],
      [{ fields: { "Field singleSelect": "New option" } }, false],
      [{ fields: { "Field singleSelect": "New option" }, typecast: true }, true],
      [{ records: [{ fields: { "Field checkbox": true } }] }, true],
      [{ records: [] }, false],
      [{ records: Array.from({ length: 1001 }, () => ({ fields: {} })) }, false],
      [{ fields: { "Field number": "anything", "Field singleSelect": null } }, true],
      [{ fields: {}, records: [{ fields: {} }] }, false],
    ];
    for (const [body, valid] of cases) expect(validate(spec, create, body).valid, JSON.stringify(body).slice(0, 200)).toBe(valid);
    const update = component(spec, "_BatchUpdate");
    expect(validate(spec, update, { records: [{ id: "17", fields: {} }] }).valid).toBe(true);
    expect(validate(spec, update, { records: [{ fields: {} }] }).valid).toBe(false);
    expect(spec.paths[tablePath].put!.description).toContain("omitted writable fields are cleared");
    expect(validate(spec, component(spec, "_WritableFields"), component(spec, "_WritableFields").examples[0]).valid).toBe(true);
  });

  it("supports IDs mode, query choices, and duplicate-name fallback", () => {
    const spec = generate(true, "ids");
    expect(component(spec, "_WritableFields").properties[fields[0].id]).toHaveProperty("title", fields[0].name);
    const params = spec.paths[tablePath].get.parameters as any[];
    expect(params.find(p => p.name === "returnFieldsByFieldId").schema.default).toBe(true);
    expect(params.find(p => p.name === "fields[]")).toMatchObject({ style: "form", explode: true });
    expect(params.find(p => p.name === "view").schema.enum).toEqual(["viw1", "Open tasks"]);
    expect(params.some(p => p.name === "sort[0][field]")).toBe(true);
    const dup = generate(true, "names", { ...schema, fields: fields.map(f => ({ ...f, name: "Same name" })) });
    expect(Object.keys(component(dup, "_Fields").properties)).toEqual(fields.map(f => f.id));
    expect(dup.tags[0].description).toContain("Duplicate field names");
  });

  it("handles hostile property names, empty bases, and absent select choices without invalid enums", () => {
    const hostile: Field = { ...fields[0], id: "fldHostile", name: "__proto__", description: '</script><img src=x onerror="alert(1)">' };
    const spec = generate(true, "names", { ...schema, fields: [hostile] });
    expect(Object.keys(component(spec, "_WritableFields").properties)).toEqual(["__proto__"]);
    checkReferences(spec);
    expect(generate(true, "names", { ...schema, tables: [], fields: [], views: [] }).paths).toEqual({});
    const emptySelect = { ...fields.find(f => f.type === "singleSelect")!, options: {} };
    expect(new Validator(writeFieldSchema(emptySelect), "2020-12").validate(null).valid).toBe(true);
    expect(JSON.stringify(readFieldSchema(emptySelect))).not.toContain('"enum":[]');
  });
});
