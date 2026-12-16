import { env, runInDurableObject } from "cloudflare:test";
import { expect, it } from "vitest";
import type { BaseDO } from "../../src/worker/base-do";
import type { BaseStore } from "../../src/worker/base/store";
import { exportBase, restoreBase } from "../../src/worker/recovery/base";
import { seal, sha256, unseal } from "../../src/worker/recovery/crypto";

const actor = { userId: "user1", name: "Owner" };
async function keys() {
  const archiveKey = await crypto.subtle.importKey("raw", crypto.getRandomValues(new Uint8Array(32)), "AES-GCM", false, ["encrypt", "decrypt"]);
  return { keyId: "base-drill", archiveKey };
}

function inBase<T>(name: string, run: (s: BaseStore) => Promise<T>) {
  const stub = env.BASE.get(env.BASE.idFromName(name));
  return runInDurableObject(stub, (base: BaseDO) => run(base.store));
}

function linked(s: BaseStore) {
  const projects = s.createTable(actor, { name: "Projects", fields: [{ name: "Name", type: "text" }] }).tableId;
  const projectName = s.fieldsOf(projects)[0].id;
  const tasks = s.createTable(actor, { name: "Tasks", fields: [
    { name: "Name", type: "text", options: { match: { fieldId: projectName } } },
  ] }).tableId;
  const link = s.createField(tasks, { name: "Project", type: "link", options: { linkedTableId: projects } }).fieldId;
  const name = s.fieldsOf(tasks)[0].id;
  const [project] = s.createRows(actor, projects, [{ cells: { [s.fieldsOf(projects)[0].id]: "Apollo" } }]).created!;
  const [task, removed] = s.createRows(actor, tasks, [
    { cells: { [name]: "Plan", [link]: [project] } }, { cells: { [name]: "Removed" } },
  ]).created!;
  s.deleteRows(actor, tasks, [removed]);
  return { projects, tasks, name, link, project, task, removed };
}

it("restores links, high water marks, history and jobs without running hooks or retaining a session", async () => {
  const key = await keys();
  const id = "base-drill";
  const source = await inBase("source", async s => {
    s.init(id);
    const p = linked(s);
    s.createDashboard({ name: "Overview" });
    const job = s.queue.submit(actor, "live-session", {
      requestId: "bulk-drill", tableId: p.tasks, cells: { [p.name]: "Changed" },
      filters: { conjunction: "and", conditions: [{ fieldId: p.name, op: "eq", value: "Plan" }] },
    });
    expect(job?.status).toBe("queued");
    s.enqueueJob("touch", "Updating", { tableId: p.tasks, fieldId: p.name, cursor: 0 }, 1);
    const bytes = await exportBase(s, id, key);
    expect(s.one("SELECT session,status FROM _bulk_jobs")).toEqual({ session: "live-session", status: "queued" });
    return { bytes, p, head: s.history.head, row: s.getRow(p.tasks, p.task) };
  });
  await inBase("target", async s => {
    const { p, bytes } = source;
    s.onWrite = () => { throw new Error("Unexpected write hook"); };
    const report = await restoreBase(s, id, bytes, key);
    expect(report.counts).toMatchObject({ _tables: 2, _views: 2, _dashboards: 1, _deleted: 1, _jobs: 1, _bulk_rows: 0 });
    expect(s.history.head).toBe(source.head);
    expect(s.keyReady(p.name)).toBe(true);
    expect(s.all(`SELECT v,id FROM k_${p.name}`)).toEqual([{ v: "plan", id: p.task }]);
    expect(s.getRow(p.tasks, p.task)).toEqual(source.row);
    const inverse = s.field(p.link).options.inverseFieldId!;
    expect(s.getRow(p.projects, p.project)!.cells[inverse]).toEqual([{ id: p.task, t: "Plan" }]);
    expect(s.one("SELECT session,status FROM _bulk_jobs")).toEqual({ session: "", status: "denied" });
    expect(s.one("SELECT kind,done FROM _jobs")).toEqual({ kind: "touch", done: 0 });
    expect(await s.storage.getAlarm()).toBeNull();
    await expect(restoreBase(s, id, bytes, key)).rejects.toThrow(/target/);
    s.onWrite = undefined;
    const [next] = s.createRows(actor, p.tasks, [{ cells: { [p.name]: "Next" } }]).created!;
    expect(next).toBeGreaterThan(p.removed);
  });
});

it("refuses incomplete links and active import credentials", async () => {
  const key = await keys();
  await inBase("invalid-source", async s => {
    s.init("invalid-source");
    const { link } = linked(s);
    s.sql.exec(`DELETE FROM ${s.field(link).options.linkTable}`);
    await expect(exportBase(s, "invalid-source", key)).rejects.toThrow(/Link cells/);
    s.enqueueJob("airtable", "Import", { token: "private" }, 0);
    await expect(exportBase(s, "invalid-source", key)).rejects.toThrow(/Airtable/);
  });
});

it("rejects a different base and rolls back schema and rows on a late catalog failure", async () => {
  const id = "rollback-base";
  const key = await keys();
  const bytes = await inBase("rollback-source", async s => {
    s.init(id);
    linked(s);
    return exportBase(s, id, key);
  });
  // Re-sign an internally inconsistent fixture to exercise the transaction,
  // not just AES-GCM authentication.
  const context = `rowflare:base:1:${id}`;
  const data = JSON.parse(new TextDecoder().decode(await unseal(key.archiveKey, context, bytes)));
  data.sections.find((s: { name: string }) => s.name.startsWith("l_")).rows = [];
  const encoder = new TextEncoder();
  // Match the format 1 checksum order so restore reaches the catalog check.
  data.checksum = await sha256(encoder.encode(JSON.stringify(data.sections, ["name", "columns", "rows", "sequence"])));
  const broken = await seal(key.archiveKey, context, encoder.encode(JSON.stringify(data)));
  await inBase("rollback-target", async s => {
    await expect(restoreBase(s, "different", bytes, key)).rejects.toThrow();
    await expect(restoreBase(s, id, broken, key)).rejects.toThrow(/Link cells/);
    expect(s.initialized).toBe(false);
    expect(s.one("SELECT 1 FROM sqlite_master WHERE name='t_1'")).toBeUndefined();
    expect((await restoreBase(s, id, bytes, key)).baseId).toBe(id);
  });
});
