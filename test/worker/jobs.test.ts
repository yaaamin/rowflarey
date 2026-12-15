import { env, runInDurableObject } from "cloudflare:test";
import { expect, it } from "vitest";
import type { BaseDO } from "../../src/worker/base-do";
import { BaseStore } from "../../src/worker/base/store";
import type { BulkRequest } from "../../src/worker/base/jobs";
import { flushTriggers } from "../../src/worker/auto/triggers";
import { NO_QUOTA } from "../../src/worker/auto/repo";
import { jobRole } from "../../src/worker/modules/workspaces/socket-access";
import { ownerWithBase } from "./helpers";

const actor = { userId: "u1", name: "Tester" };
const allowed = async () => true;
function withBase(name: string, fn: (base: BaseDO) => Promise<void>) {
  return runInDurableObject(env.BASE.get(env.BASE.idFromName(name)), async (base: BaseDO) => {
    base.store.init(name);
    await fn(base);
  });
}
function setup(s: BaseStore, count = 105) {
  const { tableId } = s.createTable(actor, { name: "Tasks", fields: [{ name: "Name", type: "text" }, { name: "Hours", type: "number" }] });
  const [name, hours] = s.fieldsOf(tableId);
  const cells = { [name.id]: "open", [hours.id]: 1 };
  const ids = s.createRows(actor, tableId, Array.from({ length: count }, () => ({ cells }))).created!;
  const request: BulkRequest = { requestId: "change-hours", tableId, filters: { conjunction: "and", conditions: [{ fieldId: name.id, op: "eq", value: "open" }] }, cells: { [hours.id]: 2 } };
  return { tableId, name, hours, ids, cells, request };
}

it("checks the submitting session against current authority and scopes request IDs to the base", async () => {
  const { c, baseId, wsId } = await ownerWithBase("bulk-session");
  const base = (await c.req("GET", `/api/bases/${baseId}`)).json;
  const user = base.me.id;
  const session = await env.DB.prepare("SELECT id FROM sessions WHERE user_id=?").bind(user).first<string>("id");
  expect(await jobRole(env, wsId, baseId, user, session!)).toBe("owner");
  const table = base.schema.tables[0];
  const path = `/api/bases/${baseId}/jobs/bulk`;
  const request = { requestId: "session-job", tableId: table.id, cells: { [table.primaryFieldId]: "changed" },
    filters: { conjunction: "and", conditions: [{ fieldId: table.primaryFieldId, op: "eq", value: "no such company" }] } };
  const first = await c.req("POST", path, request);
  expect(first.status).toBe(202);
  expect(first.json).toMatchObject({ status: "completed", total: 0 });
  expect((await c.req("POST", path, request)).json.id).toBe(first.json.id);
  expect((await c.req("POST", path, { ...request, cells: { [table.primaryFieldId]: "other" } })).status).toBe(409);
  expect((await c.req("GET", `${path}/${first.json.id}`)).json).toEqual(first.json);
  await c.req("POST", "/api/auth/logout");
  expect(await jobRole(env, wsId, baseId, user, session!)).toBeUndefined();
});

it("resumes an exact snapshot and never rewrites a committed batch or a later match", () => withBase("bulk-resume", async base => {
  const s = base.store;
  const { tableId, hours, ids, cells, request } = setup(s);
  const job = s.queue.submit(actor, "session", request)!;
  await s.queue.step(allowed);
  expect(s.queue.status(actor.userId, job.id)).toMatchObject({ done: 100, total: 105 });
  const revision = s.getRow(tableId, ids[0])!.revision;
  s.updateRows(actor, tableId, [{ id: ids[100], cells: { [hours.id]: 9 } }]);
  s.deleteRows(actor, tableId, [ids[101]]);
  const later = s.createRows(actor, tableId, [{ cells }]).created![0];
  const resumed = new BaseStore(s.storage);
  expect(resumed.queue.submit(actor, "session", request)?.id).toBe(job.id);
  expect(resumed.queue.submit(actor, "session", { ...request, cells })).toBeNull();
  await resumed.queue.step(allowed);
  await resumed.queue.step(allowed);
  expect(resumed.queue.status(actor.userId, job.id)).toMatchObject({ done: 105, skipped: 1, conflicts: 1, status: "completed" });
  expect(resumed.getRow(tableId, ids[0])!.revision).toBe(revision);
  expect(resumed.getRow(tableId, ids[100])!.cells[hours.id]).toBe(9);
  expect(resumed.getRow(tableId, ids[104])!.cells[hours.id]).toBe(2);
  expect(resumed.getRow(tableId, later)!.cells[hours.id]).toBe(1);
}));

it("checks the confirmed count and omits excluded IDs beyond the first grid page", () => withBase("grid-job", async base => {
  const s = base.store;
  const { tableId, ids, hours, request } = setup(s, 202);
  const { snapshot } = s.query(tableId, { grid: true, idsLimit: 1 });
  const selection = { snapshot: snapshot!, search: "open", exclude: [ids[201]], expected: 202 };
  const all = { ...request, filters: { conjunction: "and" as const, conditions: [] }, selection };
  expect(() => s.queue.submit(actor, "session", all)).toThrow(/selection changed/);
  selection.expected = 201;
  expect(s.queue.submit(actor, "session", all)?.total).toBe(201);
  for (let i = 0; i < 3; i++) await s.queue.step(allowed);
  expect(s.getRow(tableId, ids[200])!.cells[hours.id]).toBe(2);
  expect(s.getRow(tableId, ids[201])!.cells[hours.id]).toBe(1);
}));

it("stops on access loss and checks cancellation after the authority lookup", () => withBase("bulk-role", async base => {
  const s = base.store;
  const { tableId, ids, hours, request } = setup(s);
  const job = s.queue.submit(actor, "session", request)!;
  await s.queue.step(allowed);
  await s.queue.step(async (who, session) => {
    expect(who.userId).toBe(actor.userId);
    expect(session).toBe("session");
    return false;
  });
  expect(s.queue.status(actor.userId, job.id)).toMatchObject({ status: "denied", done: 100 });
  expect(s.getRow(tableId, ids[100])!.cells[hours.id]).toBe(1);
  const second = s.queue.submit(actor, "session", { ...request, requestId: "cancel-hours" })!;
  await s.queue.step(async () => {
    expect(s.queue.cancel("someone-else", second.id)).toBeUndefined();
    s.queue.cancel(actor.userId, second.id);
    return true;
  });
  expect(s.queue.status(actor.userId, second.id)).toMatchObject({ status: "cancelled", done: 0 });
}));

it("rolls back a failed batch and persists its retry deadline", () => withBase("bulk-failure", async base => {
  const s = base.store;
  const { request, tableId, ids, hours } = setup(s, 2);
  const job = s.queue.submit(actor, "session", request)!;
  const head = s.history.head;
  const hook = s.onWrite;
  s.onWrite = () => { throw new Error("interrupted"); };
  await s.queue.step(allowed);
  expect(s.queue.status(actor.userId, job.id)).toMatchObject({ attempts: 1, done: 0, status: "queued" });
  expect(s.queue.nextWake()).toBeGreaterThan(Date.now());
  expect(s.history.head).toBe(head);
  expect(s.getRow(tableId, ids[0])!.cells[hours.id]).toBe(1);
  s.onWrite = hook;
  s.sql.exec("UPDATE _bulk_jobs SET retryAt=0");
  await s.queue.step(allowed);
  expect(s.queue.status(actor.userId, job.id)).toMatchObject({ status: "completed", done: 2 });
  expect(s.history.head).toBe(head + 1);
}));

it("tracks dependent formulas, delays conditions and refuses a partial export", () => withBase("compute-delay", async base => {
  const s = base.store;
  const { tableId, ids, name } = setup(s, 501);
  const a = s.createField(tableId, { name: "Double", type: "formula", options: { formula: "{Hours} * 2" } }).fieldId;
  const b = s.createField(tableId, { name: "Plus", type: "formula", options: { formula: "{Double} + 1" } }).fieldId;
  const automation = base.automations.apply(actor, { op: "create", name: "Check", enabled: true, config: {
    trigger: { type: "recordUpdated", tableId, conditions: { conjunction: "and", conditions: [{ fieldId: b, op: "eq", value: 3 }] } }, steps: [],
  } }, Date.now()).id!;
  s.enqueueJob("recompute", "Computing Double", { tableId, fieldIds: [a], cursor: 0 }, ids.length);
  s.runJobStep();
  expect(s.jobs()[0]).toMatchObject({ done: 500, total: 501, staleFields: expect.arrayContaining([a, b]) });
  s.updateRows(actor, tableId, [{ id: ids[500], cells: { [name.id]: "updated" } }]);
  flushTriggers(s, base.automations, NO_QUOTA);
  expect(base.automations.runs(automation, { limit: 10 })).toHaveLength(0);
  expect(() => s.exportCsv(tableId)).toThrow(/background updates/);
  s.runJobStep();
  flushTriggers(s, base.automations, NO_QUOTA);
  flushTriggers(s, base.automations, NO_QUOTA);
  expect(base.automations.runs(automation, { limit: 10 })).toHaveLength(1);
  expect(s.exportCsv(tableId)).toContain("updated");
}));
