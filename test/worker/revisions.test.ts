import { env, runInDurableObject, SELF } from "cloudflare:test";
import { expect, it } from "vitest";
import type { BaseDO } from "../../src/worker/base-do";
import type { BaseStore } from "../../src/worker/base/store";
import { migrateHistory, RecordConflict } from "../../src/worker/base/history";
import type { ServerMessage } from "../../src/shared/types";
import { ownerWithBase } from "./helpers";

const actor = { userId: "tester", name: "Tester" };

function withStore(name: string, run: (store: BaseStore) => void) {
  const stub = env.BASE.get(env.BASE.idFromName(name));
  return runInDurableObject(stub, (instance: BaseDO) => {
    instance.store.init(name);
    run(instance.store);
  });
}

it("resumes the storage upgrade with one table already migrated", () => withStore("migration", s => {
  const { tableId } = s.createTable(actor, { name: "Ready" });
  const revision = s.getRow(tableId, 1)!.revision;
  s.setMeta("storageVersion", "1");
  s.sql.exec("CREATE TABLE t_99 (id INTEGER PRIMARY KEY, data TEXT)");
  s.sql.exec("INSERT INTO t_99 VALUES (1, '{}')");
  s.sql.exec("INSERT INTO _tables VALUES ('old', 'Old', 'a1', 'name', 't_99')");
  migrateHistory(s.storage);
  migrateHistory(s.storage);
  expect(s.meta("storageVersion")).toBe("3");
  expect(s.one("SELECT count(*) n FROM sqlite_master WHERE name IN ('_comments', '_activity')")).toMatchObject({ n: 2 });
  expect(s.one("SELECT * FROM t_99")).toMatchObject({ revision: 0, versions: "{}", data: "{}" });
  expect(s.getRow(tableId, 1)!.revision).toBe(revision);
}));

it("merges disjoint edits and rejects stale batches and undo even after a value changes back", () => withStore("clocks", s => {
  const { tableId } = s.createTable(actor, { name: "Items" });
  const [name, note] = s.fieldsOf(tableId);
  const { id, revision } = s.getRow(tableId, 1)!;
  const edit = (field: string, value: unknown, expected = revision) => s.updateRows(actor, tableId, [{ id, revision: expected, cells: { [field]: value } }]);
  const first = edit(name.id, "one").sequence!;
  edit(note.id, "another field");
  expect(s.getRow(tableId, id)!.cells).toMatchObject({ [name.id]: "one", [note.id]: "another field" });
  edit(name.id, "two", first);
  edit(name.id, "one", s.history.head);
  const head = s.history.head;
  expect(() => edit(name.id, null, first)).toThrow(RecordConflict);
  expect(() => s.updateRows(actor, tableId, [
    { id: 2, revision, cells: { [name.id]: "rolled back" } },
    { id, revision, cells: { [name.id]: "stale" } },
  ])).toThrow(RecordConflict);
  expect(s.getRow(tableId, 2)!.cells).toEqual({});
  expect(s.history.head).toBe(head);
  expect(() => s.deleteRows(actor, tableId, [id], { [id]: first })).toThrow(RecordConflict);
  expect(() => s.moveRow(actor, tableId, id, 2, null, first)).toThrow(RecordConflict);
}));

it("rolls back the event and revision if the transaction fails after flush", () => withStore("atomic", s => {
  const { tableId } = s.createTable(actor, { name: "Items" });
  const head = s.history.head;
  const before = s.getRow(tableId, 1)!;
  s.onWrite = () => { throw new Error("abort write"); };
  expect(() => s.updateRows(actor, tableId, [{ id: 1, cells: { [s.fieldsOf(tableId)[0].id]: "failed" } }])).toThrow("abort write");
  expect(s.history.head).toBe(head);
  expect(s.getRow(tableId, 1)).toEqual(before);
}));

it("protects deleted attachments until restore or expiry and rejects prior incarnations", () => withStore("recover", s => {
  const { tableId } = s.createTable(actor, { name: "Items", fields: [{ name: "Name", type: "text" }, { name: "Files", type: "attachment" }] });
  const [name, files] = s.fieldsOf(tableId);
  const now = Date.now(), day = 86400000;
  s.noteFile("photo", 12, now);
  const cells = { [files.id]: [{ id: "file", key: "photo", name: "photo", type: "image/png", size: 12 }] };
  const row = s.createRows(actor, tableId, [{ cells }]).changes[0].rows[0];
  const { id, revision } = row;
  s.deleteRows(actor, tableId, [id]);
  s.storageScan(now);
  expect(s.storageScan(now + 10 * day).sweep).not.toContain("photo");
  const restore = () => s.createRows(actor, tableId, [{ id, restoreRevision: revision }]);
  restore();
  expect(s.getRow(tableId, id)).toMatchObject({ cells, ord: row.ord });
  expect(() => s.updateRows(actor, tableId, [{ id, revision, cells: { [name.id]: "stale" } }])).toThrow(RecordConflict);
  const latest = s.getRow(tableId, id)!.revision;
  s.deleteRows(actor, tableId, [id]);
  expect(restore).toThrow(RecordConflict);
  s.storageScan(now + 31 * day);
  expect(() => s.createRows(actor, tableId, [{ id, restoreRevision: latest }])).toThrow(RecordConflict);
  expect(s.storageScan(now + 39 * day).sweep).toContain("photo");
}));

it("bounds replay, rejects gaps and resets when authority changes", () => withStore("retention", s => {
  s.storage.transactionSync(() => {
    for (let i = 1; i <= 1025; i++) s.history.append(i, [i % 2 ? "a" : "b"]);
  });
  expect(s.history.resume(0, true).reset).toBe(true);
  expect(s.history.resume(1, true)).toEqual({ seq: 1025, tables: ["b", "a"], reset: false });
  expect(s.history.resume(1024, false)).toEqual({ seq: 1025, tables: [], reset: true });
  s.sql.exec("DELETE FROM _changes WHERE seq=1024");
  expect(s.history.resume(1023, true).reset).toBe(true);
}));

it("resumes a disconnected socket and reports a structured conflict over HTTP", async () => {
  const { c, baseId } = await ownerWithBase("revisions");
  const base = `/api/bases/${baseId}`;
  const { schema, me, role } = (await c.req("GET", base)).json;
  const { id: tableId, primaryFieldId } = schema.tables[0];
  const params = new URLSearchParams({ sync: "1", version: String(schema.version), user: me.id, role });
  async function connect() {
    const res = await SELF.fetch(`https://app.test${base}/ws?${params}`, { headers: { Cookie: c.cookie, Upgrade: "websocket" } });
    expect(res.status).toBe(101);
    const ws = res.webSocket!;
    const message = new Promise<Extract<ServerMessage, { type: "sync" }>>(resolve => {
      ws.addEventListener("message", e => {
        const msg = JSON.parse(String(e.data));
        if (msg.type === "sync") resolve(msg);
      });
    });
    ws.accept();
    const sync = await message;
    ws.close();
    return sync;
  }
  const first = await connect();
  const { id, revision } = (await c.req("POST", `${base}/query`, { tableId, limit: 1 })).json.rows[0];
  const edit = (value: string) => c.req("POST", `${base}/rows`, { clientId: "browser", op: "update", tableId, updates: [{ id, revision, cells: { [primaryFieldId]: value } }] });
  expect((await edit("Updated")).status).toBe(200);
  const conflict = await edit("Stale");
  expect(conflict.status).toBe(409);
  expect(conflict.json.error).toMatchObject({ code: "record_conflict", details: { tableId, id, fields: [primaryFieldId] } });
  params.set("after", String(first.seq));
  expect(await connect()).toMatchObject({ reset: false, tables: expect.arrayContaining([tableId]) });
  params.set("role", "viewer");
  expect(await connect()).toMatchObject({ reset: true, authorityChanged: true, tables: [] });
  params.set("role", role);
  const cookie = c.cookie;
  await c.req("POST", "/api/auth/logout");
  const denied = await SELF.fetch(`https://app.test${base}/ws?${params}`, { headers: { Cookie: cookie, Upgrade: "websocket" } });
  expect(denied.status).toBe(401);
  expect(denied.webSocket).toBeNull();
});
