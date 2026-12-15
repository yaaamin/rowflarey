import { env, runInDurableObject } from "cloudflare:test";
import { expect, it } from "vitest";
import type { BaseDO } from "../../src/worker/base-do";
import type { BaseStore } from "../../src/worker/base/store";
import { ACTIVITY_MS, activitySource, summarize } from "../../src/worker/base/activity";
import type { Field } from "../../src/shared/types";

const actor = { userId: "tester", name: "Tester" };

function withStore(name: string, run: (store: BaseStore) => void) {
  const stub = env.BASE.get(env.BASE.idFromName(name));
  return runInDurableObject(stub, (instance: BaseDO) => {
    instance.store.init(name);
    run(instance.store);
  });
}

const kinds = (s: BaseStore, tableId: string, id: number) => s.activity.list(tableId, id).entries.map(e => `${e.kind}:${e.source}`).reverse();

it("records create, update, delete and restore with old and new values", () => withStore("activity-lifecycle", s => {
  const { tableId } = s.createTable(actor, { name: "Items", emptyRows: 0 });
  const [name] = s.fieldsOf(tableId);
  const row = s.createRows(actor, tableId, [{ cells: { [name.id]: "first" } }]).changes[0].rows[0];
  s.updateRows(actor, tableId, [{ id: row.id, cells: { [name.id]: "second" } }]);
  const revision = s.getRow(tableId, row.id)!.revision!;
  s.deleteRows(actor, tableId, [row.id]);
  s.createRows(actor, tableId, [{ id: row.id, restoreRevision: revision }]);

  expect(kinds(s, tableId, row.id)).toEqual(["create:user", "update:user", "delete:user", "restore:user"]);
  const update = s.activity.list(tableId, row.id).entries.find(e => e.kind === "update")!;
  expect(update).toMatchObject({ actor: "tester", actorName: "Tester", fields: { [name.id]: { from: "first", to: "second" } } });
  expect(s.activity.list(tableId, row.id).entries.find(e => e.kind === "create")!.fields).toBeUndefined();
}));

it("skips computed fields, unchanged values, moves and maintenance writes", () => withStore("activity-skips", s => {
  const { tableId } = s.createTable(actor, { name: "Items", emptyRows: 0 });
  const [name] = s.fieldsOf(tableId);
  const formula = s.createField(tableId, { name: "Copy", type: "formula", options: { formula: `{${name.id}}` } }).fieldId;
  const [a, b] = s.createRows(actor, tableId, [{ cells: { [name.id]: "a" } }, { cells: { [name.id]: "b" } }]).changes[0].rows;
  s.updateRows(actor, tableId, [{ id: a.id, cells: { [name.id]: "a" } }]);
  s.moveRow(actor, tableId, a.id, b.id, null);
  s.updateRows(actor, tableId, [{ id: a.id, cells: { [name.id]: "changed" } }]);

  const entries = s.activity.list(tableId, a.id).entries;
  expect(entries.map(e => e.kind)).toEqual(["update", "create"]);
  expect(Object.keys(entries[0].fields!)).toEqual([name.id]);
  expect(entries[0].fields![formula]).toBeUndefined();
}));

it("records link changes on both records but not title refreshes", () => withStore("activity-links", s => {
  const { tableId: projects } = s.createTable(actor, { name: "Projects", emptyRows: 0 });
  const { tableId: tasks } = s.createTable(actor, { name: "Tasks", emptyRows: 0 });
  const [projectName] = s.fieldsOf(projects);
  const link = s.createField(tasks, { name: "Project", type: "link", options: { linkedTableId: projects } }).fieldId;
  const project = s.createRows(actor, projects, [{ cells: { [projectName.id]: "Apollo" } }]).changes[0].rows[0];
  const task = s.createRows(actor, tasks, [{}]).changes[0].rows[0];
  s.updateRows(actor, tasks, [{ id: task.id, cells: { [link]: [{ id: project.id }] } }]);

  expect(kinds(s, tasks, task.id)).toEqual(["create:user", "update:user"]);
  expect(s.activity.list(tasks, task.id).entries[0].fields![link]).toEqual({ from: null, to: [{ id: project.id, t: "Apollo" }] });
  expect(kinds(s, projects, project.id)).toEqual(["create:user", "update:user"]);

  s.updateRows(actor, projects, [{ id: project.id, cells: { [projectName.id]: "Artemis" } }]);
  expect(kinds(s, tasks, task.id)).toEqual(["create:user", "update:user"]);
}));

it("labels undo, bulk, import and non-human writers", () => withStore("activity-sources", s => {
  const { tableId } = s.createTable(actor, { name: "Items", emptyRows: 0 });
  const [name] = s.fieldsOf(tableId);
  const row = s.createRows(actor, tableId, [{}]).changes[0].rows[0];
  const set = (who: { userId: string; name: string }, value: string) => s.updateRows(who, tableId, [{ id: row.id, cells: { [name.id]: value } }]);
  s.withActivitySource("undo", () => set(actor, "undone"));
  s.withActivitySource("bulk", () => set(actor, "bulk"));
  set({ userId: "ai", name: "AI" }, "ai");
  set({ userId: "auto:a1", name: "Automation: Tidy" }, "automation");
  set({ userId: "svc_1", name: "Sync" }, "service");
  s.updateRows(actor, tableId, [{ id: row.id, cells: { [name.id]: "imported" } }], { noTriggers: true });
  const form = s.createRows({ userId: "", name: "Form" }, tableId, [{}]).changes[0].rows[0];
  const imported = s.createRows(actor, tableId, [{ cells: { [name.id]: "x" } }], { noTriggers: true }).changes[0].rows[0];

  expect(kinds(s, tableId, row.id)).toEqual(["create:user", "update:undo", "update:bulk", "update:ai", "update:automation", "update:service"]);
  expect(s.activity.list(tableId, row.id).entries[0].actorName).toBe("Sync");
  expect(kinds(s, tableId, form.id)).toEqual(["create:form"]);
  expect(kinds(s, tableId, imported.id)).toEqual(["create:import"]);
  expect(s.activity.list(tableId, imported.id).entries[0].fields).toBeUndefined();
}));

it("pages newest first", () => withStore("activity-pages", s => {
  const { tableId } = s.createTable(actor, { name: "Items", emptyRows: 0 });
  const [name] = s.fieldsOf(tableId);
  const row = s.createRows(actor, tableId, [{}]).changes[0].rows[0];
  for (let i = 0; i < 5; i++) s.updateRows(actor, tableId, [{ id: row.id, cells: { [name.id]: `v${i}` } }]);
  const first = s.activity.list(tableId, row.id, undefined, 4);
  expect(first.entries.map(e => e.fields?.[name.id]?.to)).toEqual(["v4", "v3", "v2", "v1"]);
  const second = s.activity.list(tableId, row.id, first.next!, 4);
  expect(second.entries.map(e => e.kind)).toEqual(["update", "create"]);
  expect(second.next).toBeNull();
}));

it("expires old activity and comments of purged records, and drops a deleted table's entries", () => withStore("activity-expiry", s => {
  const { tableId } = s.createTable(actor, { name: "Items", emptyRows: 0 });
  const { tableId: other } = s.createTable(actor, { name: "Other", emptyRows: 0 });
  const [kept, purged] = s.createRows(actor, tableId, [{}, {}]).changes[0].rows;
  const elsewhere = s.createRows(actor, other, [{}]).changes[0].rows[0];
  const comment = (table: string, id: number) => s.sql.exec("INSERT INTO _comments (table_id,row_id,author,author_name,body,created_at) VALUES (?,?,?,?,?,?)", table, id, "tester", "Tester", "hi", Date.now());
  comment(tableId, kept.id);
  comment(tableId, purged.id);
  comment(other, elsewhere.id);
  s.deleteRows(actor, tableId, [purged.id]);

  const later = Date.now() + ACTIVITY_MS + 1;
  s.activity.expire(later);
  expect(s.activity.list(tableId, kept.id).entries).toEqual([]);
  expect(s.all("SELECT row_id FROM _comments WHERE table_id=? ORDER BY row_id", tableId)).toEqual([{ row_id: kept.id }]);

  s.deleteTable(other);
  expect(s.one("SELECT 1 x FROM _comments WHERE table_id=?", other)).toBeUndefined();
}));

it("derives sources and bounds stored values", () => {
  expect(activitySource({ userId: "", name: "" }, undefined, false)).toBe("system");
  expect(activitySource({ userId: "u1", name: "Ann" }, "undo", false)).toBe("undo");
  const field = (type: Field["type"]) => ({ id: "f", name: "F", type, options: {} }) as Field;
  expect(summarize(field("longText"), "x".repeat(1200))).toHaveLength(1001);
  expect(summarize(field("attachment"), [{ key: "secret/key", name: "a.png", size: 1 }])).toEqual([{ name: "a.png" }]);
  const links = Array.from({ length: 25 }, (_, i) => ({ id: i + 1, t: `R${i}` }));
  expect(summarize(field("link"), links)).toMatchObject({ more: 5 });
  expect(summarize(field("text"), "")).toBeNull();
});
