import documented from "../../docs/openapi.json";
import { productName } from "../shared/product";
import { COMPUTED_TYPES, type Field, type Schema } from "../shared/types";

export type FieldKeys = "names" | "ids";
export type JsonSchema = { [key: string]: unknown };
type Parameter = { name: string; in: string; required?: boolean; description?: string; schema: JsonSchema; style?: string; explode?: boolean; example?: unknown };
type Operation = { [key: string]: unknown };
type PathItem = { parameters?: Parameter[]; get: Operation; post?: Operation; patch?: Operation; put?: Operation; delete?: Operation };
const str = { type: "string" };
const num = { type: "number" };
const integer = { type: "integer" };
const array = (items: JsonSchema): JsonSchema => ({ type: "array", items });
const object = (properties: Record<string, JsonSchema>, required: string[] = []): JsonSchema => ({ type: "object", properties, additionalProperties: false, ...(required.length ? { required } : {}) });
const ref = (key: string): JsonSchema => ({ $ref: `#/components/schemas/${key}` });
const nullable = (schema: JsonSchema): JsonSchema => ({ anyOf: [schema, { type: "null" }] });
const choice = (values: string[]): JsonSchema => values.length ? { type: "string", enum: [...new Set(values)] } : { not: {} };
const query = (name: string, schema: JsonSchema, description?: string): Parameter => ({ name, in: "query", schema, ...(description ? { description } : {}) });
const jsonContent = (schema: JsonSchema) => ({ "application/json": { schema } });

/** REST wire values, not internal cells. Unknown computed results deliberately stay open. */
export function readFieldSchema(field: Field): JsonSchema {
  switch (field.type) {
    case "text": case "longText": case "email": case "url": case "phone": return str;
    case "number": case "autonumber": return num;
    case "checkbox": return { type: "boolean" };
    case "date": return { type: "string", format: field.options.includeTime ? "date-time" : "date" };
    case "createdTime": case "modifiedTime": return { type: "string", format: "date-time" };
    case "singleSelect": return choice(field.options.choices?.map(c => c.name) ?? []);
    case "multiSelect": return array(choice(field.options.choices?.map(c => c.name) ?? []));
    case "link": case "pathLookup": return array(integer);
    case "user": {
      const user = object({ id: str, email: str, name: str }, ["id"]);
      return field.options.multiple ? array(user) : user;
    }
    case "attachment": return array(object({ id: str, filename: str, size: num, type: str, url: str }, ["id", "filename", "size", "type", "url"]));
    case "lookup": return array({});
    case "formula": case "rollup": {
      // Formula errors are strings. Date computed values are not necessarily ISO strings.
      switch (field.options.resultType) {
        case "number": return { anyOf: [num, str] };
        case "boolean": return { anyOf: [{ type: "boolean" }, str] };
        case "text": return str;
        case "array": return { anyOf: [array({}), str] };
        case "date": return { anyOf: [num, str] };
        default: return { description: "Computed value; result type is not known from schema metadata." };
      }
    }
    case "button": return { description: "Action field; normally absent from REST record fields." };
    default: { const exhaustive: never = field.type; return exhaustive; }
  }
}

/** Canonical write shapes plus commonly useful normalizer inputs. Null always clears. */
export function writeFieldSchema(field: Field, typecast = false): JsonSchema {
  let value: JsonSchema;
  switch (field.type) {
    case "singleSelect":
      value = typecast ? str : { anyOf: [choice(field.options.choices?.flatMap(c => [c.name, c.id]) ?? []), { const: "" }] };
      break;
    case "multiSelect": {
      const item = typecast ? str : choice(field.options.choices?.flatMap(c => [c.name, c.id]) ?? []);
      value = { anyOf: [array(item), { type: "string", description: "Comma-separated choice names. Unknown choices are ignored unless typecast is true." }] };
      break;
    }
    case "number": value = { anyOf: [num, { type: "string", description: "Numeric text is normalized even without typecast; invalid text clears the cell." }] }; break;
    case "date": value = { anyOf: [str, num], description: "ISO/common date string or epoch milliseconds. Parsed even without typecast; invalid dates clear the cell." }; break;
    case "link": value = array({ anyOf: [integer, { type: "string", description: "Record ID or primary-field value. With typecast, missing primary values create linked records." }, object({ id: { anyOf: [integer, str] } }, ["id"])] }); break;
    case "user": {
      const user = { anyOf: [str, { oneOf: [object({ id: str }, ["id"]), object({ email: str }, ["email"])] }] };
      value = field.options.multiple ? { anyOf: [array({ anyOf: [str, object({ id: str }, ["id"])] }), str] } : user;
      break;
    }
    case "attachment":
      // coerceCell accepts existing internal attachment metadata, not uploads or {url} objects.
      value = array(object({ id: str, key: str, name: str, size: num, type: str }, ["id", "key"]));
      break;
    default: value = readFieldSchema(field);
  }
  return nullable(value);
}

function fieldDescription(field: Field, schema: Schema, primary: boolean) {
  const targetId = field.options.linkedTableId ?? field.options.targetTableId;
  const target = targetId ? schema.tables.find(t => t.id === targetId) : undefined;
  return [field.name, `Field ID: ${field.id}. Type: ${field.type}.`, primary ? "Primary field." : "", field.description ?? "", targetId ? `Linked/target table: ${target?.name ?? ""} (${targetId}).` : "", field.type === "attachment" ? "No file uploads via REST. Writes accept existing internal attachment metadata (key, id, name, size, type), not returned attachment objects or URL imports." : "", COMPUTED_TYPES.has(field.type) ? "Computed; cannot be written." : "Null clears this cell."].filter(Boolean).join(" ");
}

/** Pure, permission-scoped document generator. Never reads records, members, or credentials. */
export function buildBaseOpenApi(base: { id: string; name: string }, schema: Schema, writable: boolean, fieldKeys: FieldKeys = "names") {
  const schemas: Record<string, JsonSchema> = {};
  const paths: Record<string, PathItem> = {};
  const tags: { name: string; description: string }[] = [];
  const errors = Object.fromEntries([
    ["400", "Bad request"], ["401", "Authentication required"], ["402", "Plan limit reached"], ["403", "Permission denied"], ["404", "Resource not found"], ["422", "Invalid field or value"],
  ].map(([status, description]) => [status, { description, content: jsonContent(object({ error: str, limit: { type: "object", additionalProperties: true } }, ["error"])) }]));
  const success = (value: JsonSchema) => ({ "200": { description: "Success", content: jsonContent(value) }, ...errors });

  for (const table of schema.tables) {
    // Preserve readable IDs; escape punctuation injectively (including underscores).
    const componentId = (id: string) => Array.from(id, c => /^[a-z0-9]$/i.test(c) ? c : `_${c.codePointAt(0)!.toString(16)}_`).join("");
    const key = `B_${componentId(base.id)}_T_${componentId(table.id)}`;
    const tag = `${table.name} (${table.id})`;
    const fields = schema.fields.filter(f => f.tableId === table.id);
    const duplicates = fields.some((f, i) => fields.findIndex(other => other.name === f.name) !== i);
    const useIds = fieldKeys === "ids" || duplicates;
    const fieldKey = (f: Field) => useIds ? f.id : f.name;
    const writableFields = fields.filter(f => !COMPUTED_TYPES.has(f.type));
    const props = (list: Field[], kind: "read" | "write" | "typecast") => Object.fromEntries(list.map(f => [fieldKey(f), {
      ...(kind === "read" ? readFieldSchema(f) : writeFieldSchema(f, kind === "typecast")),
      title: f.name,
      description: fieldDescription(f, schema, table.primaryFieldId === f.id),
      "x-rowflare-field-id": f.id,
      "x-rowflare-field-type": f.type,
      ...(kind === "read" && COMPUTED_TYPES.has(f.type) ? { readOnly: true } : {}),
    }]));
    schemas[`${key}_Fields`] = object(props(fields, "read"));
    const example = Object.fromEntries(writableFields.flatMap<[string, unknown]>(f => {
      switch (f.type) {
        case "text": case "longText": return [[fieldKey(f), "Example value"]];
        case "email": return [[fieldKey(f), "person@example.com"]];
        case "url": return [[fieldKey(f), "https://example.com"]];
        case "phone": return [[fieldKey(f), "+1 202 555 0100"]];
        case "number": return [[fieldKey(f), 1]];
        case "checkbox": return [[fieldKey(f), true]];
        case "date": return [[fieldKey(f), f.options.includeTime ? "2026-01-01T12:00:00.000Z" : "2026-01-01"]];
        case "singleSelect": case "multiSelect": {
          const name = f.options.choices?.[0]?.name;
          return name ? [[fieldKey(f), f.type === "multiSelect" ? [name] : name]] : [];
        }
        default: return [];
      }
    }));
    schemas[`${key}_WritableFields`] = { ...object(props(writableFields, "write")), examples: [example] };
    schemas[`${key}_TypecastFields`] = { ...object(props(writableFields, "typecast")), examples: [example] };
    const extraPaths = Object.fromEntries(fields.filter(f => f.type === "pathLookup").map(f => [fieldKey(f), object({ total: integer, incomplete: { type: "boolean" } }, ["total"])]));
    const matches = Object.fromEntries(fields.filter(f => f.options.match).map(f => [fieldKey(f), array(integer)]));
    schemas[`${key}_Record`] = object({ id: integer, createdTime: { type: "string", format: "date-time" }, fields: ref(`${key}_Fields`), paths: object(extraPaths), matches: object(matches) }, ["id", "createdTime", "fields"]);
    schemas[`${key}_Page`] = object({ records: array(ref(`${key}_Record`)), offset: str }, ["records"]);
    const record = ref(`${key}_Record`);
    const batchResponse = object({ records: array(record) }, ["records"]);
    const makeBody = (batch: boolean, update: boolean) => ({ oneOf: [false, true].map(typecast => {
      const row = object({ ...(update && batch ? { id: { anyOf: [integer, str] } } : {}), fields: ref(`${key}_${typecast ? "TypecastFields" : "WritableFields"}`) }, [...(update && batch ? ["id"] : []), "fields"]);
      return { ...object({ ...(batch ? { records: { ...array(row), minItems: 1, maxItems: 1000 } } : { fields: ref(`${key}_${typecast ? "TypecastFields" : "WritableFields"}`) }), typecast: typecast ? { const: true } : { const: false, default: false } }, [batch ? "records" : "fields", ...(typecast ? ["typecast"] : [])]), title: `${batch ? "Batch" : "Single record"}${typecast ? " (typecast)" : ""}` };
    }) });
    schemas[`${key}_Create`] = { oneOf: [makeBody(false, false), makeBody(true, false)] };
    schemas[`${key}_Update`] = makeBody(false, true);
    schemas[`${key}_BatchUpdate`] = makeBody(true, true);
    for (const [suffix, label] of Object.entries({ Fields: "returned fields", WritableFields: "writable fields", TypecastFields: "writable fields (typecast)", Record: "record", Page: "record page", Create: "create body", Update: "update body", BatchUpdate: "batch update body" })) {
      schemas[`${key}_${suffix}`].title = `${table.name} — ${label}`;
    }
    const tablePath = `/api/v1/${encodeURIComponent(base.id)}/${encodeURIComponent(table.id)}`;
    const recordPath = `${tablePath}/{recordId}`;
    const fieldChoices = [...new Set(fields.flatMap(f => [f.name, f.id]))];
    const description = `Base: ${base.name} (${base.id}). Table: ${table.name} (${table.id}). Primary field: ${table.primaryFieldId}. Tables can also be addressed by URL-encoded name. Fields accept names or IDs. Empty cells are omitted. This document uses ${useIds ? "field IDs; keep returnFieldsByFieldId=true" : "field names; keep returnFieldsByFieldId=false"} in responses.${duplicates ? " Duplicate field names detected: this table falls back to IDs." : ""}`;
    tags.push({ name: tag, description });
    const byId = query("returnFieldsByFieldId", { type: "boolean", default: useIds }, "Controls response keys only. Request fields may always use names or IDs.");
    const op = (action: string, result: JsonSchema, parameters: Parameter[] = [], body?: JsonSchema, notes = ""): Operation => ({
      tags: [tag], operationId: `${key}_${action}`, summary: `${action.replace(/([A-Z])/g, " $1")} — ${table.name}`, description: `${description} ${notes}`.trim(),
      parameters: [byId, ...parameters], responses: success(result),
      ...(body ? { requestBody: { required: true, content: jsonContent(body) } } : {}),
    });
    const listParameters: Parameter[] = [
      query("pageSize", { type: "integer", minimum: 1, maximum: 100, default: 100 }),
      query("offset", str, "Offset returned by the previous page."),
      query("maxRecords", integer),
      query("view", choice(schema.views.filter(v => v.tableId === table.id).flatMap(v => [v.id, v.name])), "View ID or name; applies its filters and sorts."),
      { ...query("fields[]", array(choice(fieldChoices)), "Only return selected fields; repeat for multiple fields."), style: "form", explode: true },
      query("filterByFormula", str, "Formula evaluated across the table/view. Path lookup fields cannot be used."),
      // Literal bracketed names avoid unreliable deepObject serialization in API clients.
      ...[0, 1].flatMap(i => [query(`sort[${i}][field]`, choice(fieldChoices)), query(`sort[${i}][direction]`, { type: "string", enum: ["asc", "desc"], default: "asc" })]),
    ];
    paths[tablePath] = { get: op("listRecords", ref(`${key}_Page`), listParameters, undefined, "Add sort[2][field], sort[2][direction], etc. for further sort levels.") };
    const recordParam: Parameter = { name: "recordId", in: "path", required: true, schema: integer };
    paths[recordPath] = { parameters: [recordParam], get: op("getRecord", record) };
    const lookupFields = fields.filter(f => f.type === "pathLookup");
    if (lookupFields.length) {
      const hop = object({ table: str, id: integer, title: str, via: str, match: { type: "boolean" } }, ["table", "id", "title"]);
      paths[`${recordPath}/paths`] = { parameters: [recordParam], get: op("explainPath", object({ path: array(hop) }, ["path"]), [
        { ...query("fieldId", choice(lookupFields.flatMap(f => [f.id, f.name])), "Path lookup field ID or name. The alias 'field' is also accepted."), required: true },
        { ...query("target", integer, "Target record ID among this field's results; otherwise 404."), required: true },
      ]) };
    }
    if (writable) {
      paths[tablePath].post = op("createRecords", { oneOf: [record, batchResponse] }, [], ref(`${key}_Create`), "A single fields body returns a record; a records body returns { records }. Nothing runs automatically.");
      for (const method of ["patch", "put"] as const) {
        const note = method === "put" ? "Replaces writable cells: omitted writable fields are cleared." : "Only provided fields change; omitted fields are unchanged.";
        paths[tablePath][method] = op(`${method}Records`, batchResponse, [], ref(`${key}_BatchUpdate`), note);
        paths[recordPath][method] = op(`${method}Record`, record, [], ref(`${key}_Update`), note);
      }
      const deleted = object({ id: integer, deleted: { type: "boolean" } }, ["id", "deleted"]);
      paths[tablePath].delete = op("deleteRecords", object({ records: array(deleted) }, ["records"]), [{ ...query("records[]", { ...array(integer), minItems: 1, maxItems: 1000 }, "Repeat for each record ID."), required: true, style: "form", explode: true }]);
      paths[recordPath].delete = op("deleteRecord", deleted);
    }
  }
  return {
    openapi: "3.1.0",
    info: { title: `${base.name} | ${productName} API`, version: documented.info.version, description: `Live schema reference for base ${base.id}, schema version ${schema.version}. ${writable ? "Read and write" : "Read-only"} access. Refresh after schema changes. Field shapes describe canonical inputs; the API also normalizes permissive inputs (invalid values can clear cells). Computed fields cannot be written. Session-authenticated writes require x-rf: 1. Permissions are checked on every request.` },
    servers: [{ url: "/", description: `This ${productName} instance` }],
    security: [{ bearerAuth: [] }, { sessionAuth: [] }],
    tags, paths,
    components: { securitySchemes: { bearerAuth: { type: "http", scheme: "bearer", description: "Personal access token from Settings → API tokens" }, sessionAuth: { type: "apiKey", in: "cookie", name: "rf_session", description: "Existing browser session; do not copy cookie values. Writes require x-rf: 1." } }, schemas },
    "x-rowflare-base-id": base.id,
    "x-rowflare-schema-version": schema.version,
    "x-rowflare-field-keys": fieldKeys,
  };
}
