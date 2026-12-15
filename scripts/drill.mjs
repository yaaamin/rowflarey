// Records cross-profile restore and failover trials for issue 14. The log keeps
// sequence numbers, timestamps, HTTP statuses and delivery keys. It never keeps
// tokens, origins, record contents or delivery bodies.
import { createHash, randomUUID } from "node:crypto";
import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";

export const checks = {
  "recovery-cloudflare-to-selfhost": "restore",
  "recovery-selfhost-to-cloudflare": "restore",
  "failover-node-loss": "failover",
  "failover-partition": "failover",
  "failover-concurrent-start": "failover",
};
const profiles = ["cloudflare", "selfhost", "helm"];
const text = value => typeof value === "string" && value.length > 0 && value.length <= 500 && !/[\r\n]/.test(value);
const noteFields = {
  check: value => Object.hasOwn(checks, value),
  revision: value => /^[a-f0-9]{40}$/.test(value),
  operator: value => text(value) && value.length <= 100 && !value.includes("|"),
  source: value => profiles.includes(value),
  target: value => profiles.includes(value),
  captureId: value => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value),
  digest: value => /^[a-f0-9]{64}$/.test(value),
  oldOwner: text,
  fencing: text,
  generation: value => /^(0|[1-9]\d*)$/.test(value),
  newOwner: text,
  stale: value => /^(refused|accepted)( .{1,400})?$/.test(value),
};
const required = {
  restore: ["check", "revision", "operator", "source", "target", "captureId", "digest"],
  failover: ["check", "revision", "operator", "target", "oldOwner", "fencing", "generation", "newOwner", "stale"],
};
const files = { trial: "trial.json", write: "writes.jsonl", probe: "probe.jsonl", sink: "deliveries.jsonl", note: "notes.jsonl" };
const usage = "Usage: drill <start|write|probe|sink|note|report> DIRECTORY [...]";

function fail(message) { throw new Error(message); }

function origin(value) {
  const url = new URL(value ?? fail("Set DRILL_URL"));
  if ((url.protocol !== "https:" && !(url.protocol === "http:" && ["127.0.0.1", "[::1]"].includes(url.hostname))) ||
    url.username || url.password || url.href !== `${url.origin}/`) fail("Use an HTTPS origin or loopback HTTP");
  return url;
}

function number(env, name, fallback, min, max) {
  const value = env[name] === undefined || env[name] === "" ? fallback : Number(env[name]);
  if (!Number.isInteger(value) || value < min || value > max) fail(`${name} must be an integer from ${min} to ${max}`);
  return value;
}

/** A REST client limited to one text field of one table. */
export function client(env) {
  const url = origin(env.DRILL_URL);
  const { DRILL_TOKEN: token, DRILL_BASE: base, DRILL_TABLE: table, DRILL_FIELD: field } = env;
  if (!token || /\s/.test(token)) fail("Set DRILL_TOKEN to a write-scoped personal access token for this base");
  if (!/^app[A-Za-z0-9]+$/.test(base ?? "") || !table || !field || /[{}]/.test(field)) fail("Set DRILL_BASE, DRILL_TABLE and a DRILL_FIELD without braces");
  const timeout = number(env, "DRILL_TIMEOUT_MS", 10000, 100, 120000);
  const records = new URL(`/api/v1/${base}/${encodeURIComponent(table)}`, url);
  const call = (target, init = {}) => fetch(target, {
    ...init, redirect: "error", signal: AbortSignal.timeout(timeout),
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
  });
  return {
    async create(value) {
      const response = await call(records, { method: "POST", body: JSON.stringify({ fields: { [field]: value } }) });
      const body = response.ok ? await response.json() : (await response.body?.cancel(), undefined);
      return { status: response.status, ok: response.ok && Number.isSafeInteger(body?.id) };
    },
    async list(prefix) {
      const values = [];
      let offset;
      do {
        const page = new URL(records);
        page.searchParams.set("pageSize", "100");
        page.searchParams.set("filterByFormula", `LEFT({${field}}, ${prefix.length}) = "${prefix}"`);
        page.searchParams.append("fields[]", field);
        if (offset) page.searchParams.set("offset", offset);
        const response = await call(page);
        if (!response.ok) {
          await response.body?.cancel();
          return { status: response.status };
        }
        const body = await response.json();
        if (!Array.isArray(body.records)) fail("Unexpected list response");
        for (const record of body.records) values.push(record.fields?.[field]);
        offset = body.offset;
      } while (offset);
      return { status: 200, values };
    },
  };
}

async function trial(dir) {
  const value = JSON.parse(await readFile(path.join(dir, files.trial), "utf8"));
  if (!noteFields.captureId(value.id) || !Number.isSafeInteger(value.started)) fail("Invalid trial.json");
  return value;
}

async function events(dir, name) {
  let raw = "";
  try { raw = await readFile(path.join(dir, files[name]), "utf8"); }
  catch (error) { if (error.code !== "ENOENT") throw error; }
  return raw.split("\n").filter(Boolean).map(line => JSON.parse(line));
}

const log = (dir, name) => event => appendFile(path.join(dir, files[name]), `${JSON.stringify(event)}\n`, { mode: 0o600 });

/** Writes numbered markers until the target stops acknowledging them. */
async function write(dir, env, { signal, now = Date.now } = {}) {
  const { id } = await trial(dir);
  if ((await events(dir, "write")).length) fail("This trial already has a write log. Start a new trial.");
  const api = client(env);
  const interval = number(env, "DRILL_INTERVAL_MS", 1000, 0, 600000);
  const stopAfter = number(env, "DRILL_STOP_AFTER", 10, 1, 100000);
  const limit = number(env, "DRILL_LIMIT", Number.MAX_SAFE_INTEGER, 1, Number.MAX_SAFE_INTEGER);
  const record = log(dir, "write");
  let misses = 0, seq = 0;
  while (!signal?.aborted && misses < stopAfter && seq < limit) {
    seq++;
    const at = now();
    try {
      const { status, ok } = await api.create(`drill:${id}:${seq}`);
      // The record was committed when the server answered 2xx. Malformed
      // success bodies remain uncertain because the write may have landed.
      await record(ok ? { type: "ack", seq, at, ms: now() - at } : status >= 200 && status < 300 ? { type: "uncertain", seq, at, status } : { type: "rejected", seq, at, status });
      misses = ok ? 0 : misses + 1;
    } catch {
      await record({ type: "uncertain", seq, at });
      misses++;
    }
    if (interval) await delay(interval, undefined, { signal }).catch(() => {});
  }
  return { attempts: seq };
}

/** Polls the promoted target, records the recovered markers and the first safe write. */
async function probe(dir, env, { signal, now = Date.now } = {}) {
  const { id } = await trial(dir);
  if ((await events(dir, "probe")).some(event => event.type === "safe")) fail("This trial already has a safe write");
  const api = client(env);
  const interval = number(env, "DRILL_INTERVAL_MS", 1000, 0, 600000);
  const deadline = now() + number(env, "DRILL_PROBE_TIMEOUT_MS", 4 * 3600000, 1, 7 * 86400000);
  const record = log(dir, "probe");
  const prefix = `drill:${id}:`;
  while (!signal?.aborted && now() < deadline) {
    const at = now();
    try {
      const read = await api.list(prefix);
      if (read.values) {
        const seqs = [...new Set(read.values.filter(v => typeof v === "string" && /^\d+$/.test(v.slice(prefix.length))).map(v => Number(v.slice(prefix.length))))].sort((a, b) => a - b);
        await record({ type: "recovered", at, seqs });
        const written = await api.create(`${prefix}safe`);
        if (written.ok) {
          await record({ type: "safe", at: now() });
          return { recovered: seqs.length };
        }
        await record({ type: "unavailable", at: now(), status: written.status, step: "write" });
      } else {
        await record({ type: "unavailable", at, status: read.status, step: "read" });
      }
    } catch {
      await record({ type: "unavailable", at, step: "network" });
    }
    if (interval) await delay(interval, undefined, { signal }).catch(() => {});
  }
  fail("No safe write before the probe stopped");
}

/** A harmless delivery sink. Automations name a delivery with x-drill-delivery or a JSON delivery field. */
export async function sink(dir, env, { signal } = {}) {
  await trial(dir);
  const record = log(dir, "sink");
  const server = createServer((req, res) => {
    const chunks = [];
    let size = 0;
    req.on("data", chunk => {
      size += chunk.length;
      if (size > 1 << 20) req.destroy();
      else chunks.push(chunk);
    });
    req.on("end", () => {
      const body = Buffer.concat(chunks);
      let key = req.headers["x-drill-delivery"];
      if (typeof key !== "string" || !text(key)) {
        try { key = JSON.parse(body.toString("utf8")).delivery; } catch { key = undefined; }
      }
      // Without an explicit key, only a body hash identifies repeats.
      const named = text(key);
      record({ type: "delivery", at: Date.now(), key: named ? key : createHash("sha256").update(body).digest("hex"), named })
        .then(() => res.writeHead(204).end(), () => res.writeHead(500).end());
    });
  });
  const port = number(env, "DRILL_SINK_PORT", 8788, 0, 65535);
  await new Promise((resolve, reject) => server.once("error", reject).listen(port, env.DRILL_SINK_HOST || "127.0.0.1", resolve));
  signal?.addEventListener("abort", () => {
    server.close();
    server.closeAllConnections();
  }, { once: true });
  return server;
}

/** Summarizes one trial. Pure, so tests can check every boundary. */
export function summarize({ trial: info, writes, probes, deliveries, notes }, env = {}) {
  const facts = {};
  for (const { field, value } of notes) facts[field] = value;
  const kind = checks[facts.check];
  const acks = writes.filter(e => e.type === "ack");
  const uncertain = writes.filter(e => e.type === "uncertain");
  const rejected = writes.filter(e => e.type === "rejected");
  const recovered = probes.filter(e => e.type === "recovered").at(-1);
  const safe = probes.find(e => e.type === "safe");
  const found = new Set(recovered?.seqs ?? []);
  const lastAck = acks.at(-1);
  const lastRecovered = acks.filter(e => found.has(e.seq)).at(-1);
  const missing = acks.filter(e => !found.has(e.seq)).map(e => e.seq);
  const unexpected = rejected.filter(e => found.has(e.seq)).map(e => e.seq);
  const failure = lastAck ? writes.find(e => e.type !== "ack" && e.seq > lastAck.seq) : undefined;
  const outageStart = failure?.at ?? lastAck?.at;
  const keys = new Map();
  for (const { key } of deliveries) keys.set(key, (keys.get(key) ?? 0) + 1);
  const duplicates = [...keys].filter(([, count]) => count > 1).map(([key, count]) => ({ key, count }));
  const summary = {
    trial: info.id,
    check: facts.check ?? null,
    acknowledged: acks.length,
    lastAcknowledged: lastAck ? { seq: lastAck.seq, at: new Date(lastAck.at).toISOString() } : null,
    lastRecovered: lastRecovered ? { seq: lastRecovered.seq, at: new Date(lastRecovered.at).toISOString() } : null,
    missing,
    uncertain: { total: uncertain.length, recovered: uncertain.filter(e => found.has(e.seq)).length },
    unexpected,
    dataLossMs: lastAck && missing.length ? lastAck.at - (lastRecovered?.at ?? info.started) : 0,
    outageStart: outageStart ? new Date(outageStart).toISOString() : null,
    firstSafeWrite: safe ? new Date(safe.at).toISOString() : null,
    outageMs: safe && outageStart ? safe.at - outageStart : null,
    deliveries: deliveries.length,
    duplicates,
    notes: facts,
  };
  const rpo = number(env, "DRILL_RPO_MINUTES", 1440, 0, 525600) * 60000;
  const rto = number(env, "DRILL_RTO_MINUTES", 240, 1, 525600) * 60000;
  const absent = kind ? required[kind].filter(field => !(field in facts)) : ["check"];
  const problems = [];
  if (absent.length) problems.push(`Missing notes: ${absent.join(", ")}`);
  if (!acks.length) problems.push("No acknowledged writes");
  if (!recovered || !safe) problems.push("No recovered read and safe write");
  if (kind === "restore" && facts.source === facts.target) problems.push("Source and target must be different profiles");
  if (!problems.length) {
    if (summary.dataLossMs > rpo) problems.push(`Data loss exceeds ${rpo / 60000} minutes`);
    if (summary.outageMs > rto) problems.push(`Outage exceeds ${rto / 60000} minutes`);
    if (unexpected.length) problems.push("Rejected writes were recovered");
    if (duplicates.length) problems.push("Duplicate deliveries");
    if (kind === "failover" && !facts.stale.startsWith("refused")) problems.push("The stale owner was accepted");
    summary.result = problems.length ? "fail" : "pass";
  } else summary.result = "incomplete";
  summary.problems = problems;
  summary.objectives = { rpoMinutes: rpo / 60000, rtoMinutes: rto / 60000 };
  return summary;
}

const duration = ms => ms === null ? "n/a" : `${(ms / 1000).toFixed(1)} s`;
export function markdown(s) {
  const lines = [`# Recovery drill ${s.trial}`, "", `Check: ${s.check ?? "unspecified"}. Result: **${s.result}**.`, ""];
  if (s.problems.length) lines.push(...s.problems.map(p => `- ${p}`), "");
  lines.push("| Measure | Value |", "| --- | --- |",
    `| Last acknowledged write | ${s.lastAcknowledged ? `#${s.lastAcknowledged.seq} at ${s.lastAcknowledged.at}` : "none"} |`,
    `| Last recovered write | ${s.lastRecovered ? `#${s.lastRecovered.seq} at ${s.lastRecovered.at}` : "none"} |`,
    `| Missing acknowledged writes | ${s.missing.length ? s.missing.join(", ") : "none"} |`,
    `| Uncertain writes recovered | ${s.uncertain.recovered} of ${s.uncertain.total} |`,
    `| Data loss interval | ${duration(s.dataLossMs)} (objective ${s.objectives.rpoMinutes} min) |`,
    `| Outage start | ${s.outageStart ?? "unknown"} |`,
    `| First safe write | ${s.firstSafeWrite ?? "none"} |`,
    `| Outage until safe write | ${duration(s.outageMs)} (objective ${s.objectives.rtoMinutes} min) |`,
    `| Deliveries | ${s.deliveries}, ${s.duplicates.length} duplicated keys |`, "",
    "| Note | Value |", "| --- | --- |", ...Object.entries(s.notes).map(([k, v]) => `| ${k} | ${String(v).replaceAll("|", "\\|")} |`), "",
    "Times come from the operator host clock. The CLI timings are not a substitute for the runbook record.");
  return lines.join("\n");
}

async function report(dir, env, evidenceDir) {
  const info = await trial(dir);
  const summary = summarize({ trial: info, writes: await events(dir, "write"), probes: await events(dir, "probe"), deliveries: await events(dir, "sink"), notes: await events(dir, "note") }, env);
  await writeFile(path.join(dir, "report.md"), markdown(summary), { mode: 0o600 });
  await writeFile(path.join(dir, "summary.json"), JSON.stringify(summary, null, 2), { mode: 0o600 });
  if (evidenceDir) {
    if (summary.result === "incomplete") fail("Incomplete trials cannot become qualification evidence");
    await mkdir(evidenceDir, { recursive: true, mode: 0o700 });
    const evidence = { check: summary.check, commit: summary.notes.revision, date: summary.firstSafeWrite, operator: summary.notes.operator, result: summary.result, profile: summary.notes.target, notes: `Drill ${info.id}: data loss ${duration(summary.dataLossMs)}, outage ${duration(summary.outageMs)}, ${summary.duplicates.length} duplicated deliveries` };
    await writeFile(path.join(evidenceDir, `${summary.check}-${info.id}.json`), JSON.stringify(evidence, null, 2), { mode: 0o600, flag: "wx" });
  }
  return summary;
}

export async function drill(command, dir, args = [], env = process.env, options = {}) {
  if (!dir) fail(usage);
  if (command === "start") {
    await mkdir(dir, { mode: 0o700 });
    const value = { id: randomUUID(), started: (options.now ?? Date.now)() };
    await writeFile(path.join(dir, files.trial), JSON.stringify(value), { mode: 0o600, flag: "wx" });
    return value;
  }
  if (command === "write") return write(dir, env, options);
  if (command === "probe") return probe(dir, env, options);
  if (command === "sink") return sink(dir, env, options);
  if (command === "note") {
    await trial(dir);
    const [field, ...rest] = args;
    const value = rest.join(" ");
    if (!Object.hasOwn(noteFields, field) || !noteFields[field](value)) fail(`Invalid note. Fields: ${Object.keys(noteFields).join(", ")}`);
    await log(dir, "note")({ type: "note", field, value, at: (options.now ?? Date.now)() });
    return { field, value };
  }
  if (command === "report") return report(dir, env, args[0]);
  fail(usage);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [command, dir, ...args] = process.argv.slice(2);
  const controller = new AbortController();
  process.once("SIGINT", () => controller.abort());
  process.once("SIGTERM", () => controller.abort());
  drill(command, dir, args, process.env, { signal: controller.signal }).then(result => {
    if (command === "sink") console.error(`Recording deliveries on port ${result.address().port}. Stop with Ctrl-C.`);
    else console.log(command === "report" ? markdown(result) : JSON.stringify(result));
  }).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
