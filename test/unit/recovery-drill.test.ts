import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
// @ts-expect-error The standalone operator script is plain Node.js.
import { drill, summarize } from "../../scripts/drill.mjs";

const env = { DRILL_URL: "https://drill.invalid", DRILL_TOKEN: "rf_token", DRILL_BASE: "appDrill", DRILL_TABLE: "Tasks", DRILL_FIELD: "Name", DRILL_INTERVAL_MS: "0" };
const id = "11111111-2222-4333-8444-555555555555";
const trial = { id, started: 0 };
let dir: string;
beforeEach(async () => { dir = path.join(await mkdtemp(path.join(tmpdir(), "drill-")), "trial"); });
afterEach(async () => {
  vi.unstubAllGlobals();
  await rm(path.dirname(dir), { recursive: true, force: true });
});

const restoreNotes = [
  ["check", "recovery-cloudflare-to-selfhost"], ["revision", "a".repeat(40)], ["operator", "drill operator"],
  ["source", "cloudflare"], ["target", "selfhost"], ["captureId", id], ["digest", "b".repeat(64)],
].map(([field, value]) => ({ type: "note", field, value }));
const acks = (...seqs: number[]) => seqs.map(seq => ({ type: "ack", seq, at: seq * 1000 }));

it("measures data loss from the last recovered acknowledged write and outage until the first safe write", () => {
  const writes = [...acks(1, 2, 3), { type: "uncertain", seq: 4, at: 4000 }, { type: "rejected", seq: 5, at: 5000, status: 503 }];
  const probes = [{ type: "recovered", at: 9000, seqs: [1, 2, 4] }, { type: "safe", at: 64000 }];
  const s = summarize({ trial, writes, probes, deliveries: [], notes: restoreNotes });
  expect(s.missing).toEqual([3]);
  expect(s.dataLossMs).toBe(1000);
  expect(s.uncertain).toEqual({ total: 1, recovered: 1 });
  expect(s.outageStart).toBe(new Date(4000).toISOString());
  expect(s.outageMs).toBe(60000);
  expect(s.result).toBe("pass");
});

it("fails on duplicate deliveries, recovered rejections, exceeded objectives and an accepted stale owner", () => {
  const failover = [
    ["check", "failover-partition"], ["revision", "a".repeat(40)], ["operator", "op"], ["target", "helm"], ["oldOwner", "node-a"],
    ["fencing", "volume detached"], ["generation", "1"], ["newOwner", "node-b"], ["stale", "accepted it started"],
  ].map(([field, value]) => ({ type: "note", field, value }));
  const s = summarize({
    trial, notes: failover,
    writes: [...acks(1), { type: "rejected", seq: 2, at: 2000, status: 500 }],
    probes: [{ type: "recovered", at: 3000, seqs: [2] }, { type: "safe", at: 3 * 3600000 }],
    deliveries: [{ key: "run-1" }, { key: "run-1" }, { key: "run-2" }],
  }, { DRILL_RPO_MINUTES: "0", DRILL_RTO_MINUTES: "60" });
  expect(s.result).toBe("fail");
  expect(s.duplicates).toEqual([{ key: "run-1", count: 2 }]);
  expect(s.problems).toEqual(expect.arrayContaining([
    "Data loss exceeds 0 minutes", "Outage exceeds 60 minutes", "Rejected writes were recovered", "Duplicate deliveries", "The stale owner was accepted",
  ]));
});

it("reports incomplete trials without notes or a safe write", () => {
  const s = summarize({ trial, writes: acks(1), probes: [], deliveries: [], notes: [] });
  expect(s.result).toBe("incomplete");
  expect(s.problems).toContain("No recovered read and safe write");
  expect(summarize({ trial, writes: acks(1), probes: [{ type: "recovered", at: 2, seqs: [1] }, { type: "safe", at: 3 }], deliveries: [],
    notes: restoreNotes.map(n => n.field === "target" ? { ...n, value: "cloudflare" } : n) }).problems).toContain("Source and target must be different profiles");
});

it("records writes and probes without storing tokens or record contents, then writes evidence", async () => {
  let accepting = 2;
  let trialId = "";
  const stored: string[] = [];
  vi.stubGlobal("fetch", async (url: URL, init: RequestInit) => {
    expect(new Headers(init.headers).get("authorization")).toBe("Bearer rf_token");
    expect(init.redirect).toBe("error");
    if (init.method === "POST") {
      if (accepting-- <= 0 && !JSON.parse(String(init.body)).fields.Name.endsWith(":safe")) return new Response(null, { status: 503 });
      stored.push(JSON.parse(String(init.body)).fields.Name);
      return Response.json({ id: stored.length, fields: {} });
    }
    expect(url.searchParams.get("filterByFormula")).toBe(`LEFT({Name}, ${`drill:${trialId}:`.length}) = "drill:${trialId}:"`);
    return Response.json({ records: stored.map((Name, i) => ({ id: i + 1, fields: { Name } })) });
  });
  let clock = 0;
  const now = () => (clock += 1000);
  trialId = (await drill("start", dir, [], env, { now })).id;
  await drill("write", dir, [], { ...env, DRILL_STOP_AFTER: "2" }, { now });
  const writes = await readFile(path.join(dir, "writes.jsonl"), "utf8");
  expect(writes).not.toContain("rf_token");
  expect(writes.trim().split("\n").map(line => JSON.parse(line).type)).toEqual(["ack", "ack", "rejected", "rejected"]);
  await drill("probe", dir, [], env, { now });
  for (const [field, value] of restoreNotes.map(n => [n.field, n.value])) await drill("note", dir, [field, ...value.split(" ")], env, { now });
  await expect(drill("note", dir, ["stale", "maybe"], env)).rejects.toThrow(/Invalid note/);
  const evidence = path.join(path.dirname(dir), "evidence");
  const summary = await drill("report", dir, [evidence], env);
  expect(summary).toMatchObject({ result: "pass", acknowledged: 2, missing: [] });
  const [file] = await readdir(evidence);
  expect(JSON.parse(await readFile(path.join(evidence, file), "utf8"))).toMatchObject({ check: "recovery-cloudflare-to-selfhost", commit: "a".repeat(40), result: "pass", profile: "selfhost" });
});

it("refuses plaintext remote origins and malformed table settings", async () => {
  await drill("start", dir, [], env);
  await expect(drill("write", dir, [], { ...env, DRILL_URL: "http://drill.invalid" })).rejects.toThrow(/HTTPS/);
  await expect(drill("write", dir, [], { ...env, DRILL_FIELD: "{Name}" })).rejects.toThrow(/braces/);
});

it("counts repeated deliveries by explicit key or body hash", async () => {
  await drill("start", dir, [], env);
  const controller = new AbortController();
  const server: Server = await drill("sink", dir, [], { DRILL_SINK_PORT: "0" }, { signal: controller.signal });
  const { port } = server.address() as AddressInfo;
  const send = (body: string, headers = {}) => fetch(`http://127.0.0.1:${port}/`, { method: "POST", body, headers });
  try {
    for (const response of await Promise.all([send("{}", { "x-drill-delivery": "a" }), send(JSON.stringify({ delivery: "a" })), send("secret contents")])) expect(response.status).toBe(204);
  } finally {
    controller.abort();
  }
  const log = await readFile(path.join(dir, "deliveries.jsonl"), "utf8");
  expect(log).not.toContain("secret contents");
  const keys = log.trim().split("\n").map(line => JSON.parse(line).key);
  expect(keys.filter(key => key === "a")).toHaveLength(2);
});
