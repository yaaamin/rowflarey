// Release measurements against the opt-in Worker benchmark endpoint. The CLI
// retains timings and counters, never the token, response bodies or origin.
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

const workloads = ["noop", "grid_first", "grid_adjacent", "grid_filter", "grid_sort", "grid_group", "grid_formula", "grid_edit"];
class BenchmarkError extends Error {}
const requireValue = (valid, reason) => { if (!valid) throw new BenchmarkError(reason); };
const round = value => Math.round(value * 100) / 100;

export function percentile(values, p = 95) {
  if (!values.length) return null;
  const ordered = [...values].sort((a, b) => a - b);
  return round(ordered[Math.ceil(ordered.length * p / 100) - 1]);
}

function options(mode, env) {
  requireValue(["smoke", "matrix", "projection"].includes(mode), "Expected smoke, matrix or projection");
  const origin = new URL(env.BENCH_URL);
  requireValue(origin.href === `${origin.origin}/` && (origin.protocol === "https:" || (origin.protocol === "http:" && ["127.0.0.1", "[::1]"].includes(origin.hostname))), "Use an HTTPS origin or HTTP loopback");
  requireValue(env.BENCH_TOKEN?.length >= 16, "Set BENCH_TOKEN on an isolated Worker and the operator host");
  requireValue(["cloudflare", "selfhost"].includes(env.BENCH_PROFILE), "Set BENCH_PROFILE to cloudflare or selfhost");
  const sizes = mode === "smoke" ? [1000] : (env.BENCH_SIZES || "50000").split(",").map(Number);
  const clients = mode === "matrix" ? (env.BENCH_CLIENTS || "1").split(",").map(Number) : [1];
  const trials = mode === "smoke" ? 2 : Number(env.BENCH_TRIALS || 20);
  requireValue(sizes.every(n => [1000, 50000, 125000, 1000000].includes(n)) && new Set(sizes).size === sizes.length, "Invalid or repeated BENCH_SIZES");
  requireValue(clients.every(n => n === 1 || n === 100) && new Set(clients).size === clients.length, "Invalid or repeated BENCH_CLIENTS");
  requireValue(Number.isInteger(trials) && trials > 0 && trials <= 100, "BENCH_TRIALS must be 1 through 100");
  requireValue(mode === "smoke" || (env.BENCH_RUNTIME && env.BENCH_RESOURCES && /^[a-f0-9]{40}$/.test(env.BENCH_REVISION)), "Set BENCH_RUNTIME, BENCH_RESOURCES and BENCH_REVISION for qualification runs");
  return { mode, sizes, clients, trials, profile: env.BENCH_PROFILE, runtime: env.BENCH_RUNTIME, resources: env.BENCH_RESOURCES, revision: env.BENCH_REVISION, node: process.version };
}

function transport(env) {
  return async (base, action) => {
    const body = JSON.stringify({ base, action });
    const start = performance.now();
    const res = await fetch(new URL("/api/_bench/suite", env.BENCH_URL), {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(120000), body,
      headers: { "content-type": "application/json", "x-bench-token": env.BENCH_TOKEN },
    });
    const bytes = await res.arrayBuffer();
    const clientMs = performance.now() - start;
    requireValue(res.ok, `HTTP ${res.status} for ${action.cmd}`);
    const data = JSON.parse(new TextDecoder().decode(bytes));
    if (action.cmd === "dispose") {
      requireValue(data.disposed === true, "Cleanup not confirmed");
      return;
    }
    requireValue(Number.isFinite(data.op_ms) && data.op_ms >= 0, "Missing Worker timing");
    const metrics = { clientMs, workerMs: data.op_ms, requestBytes: Buffer.byteLength(body), responseBytes: bytes.byteLength,
      colo: /^[A-Z]{3}$/.test(data.colo) ? data.colo : undefined };
    if (action.cmd === "suite_stats") {
      const out = {};
      for (const key of ["tasks", "projects", "task_fields", "avg_row_bytes", "db_bytes", "pending_jobs", "projected"]) {
        const value = data.out[key];
        requireValue(Number.isSafeInteger(value) && value >= 0, "Invalid fixture counters");
        out[key] = value;
      }
      return { out, metrics };
    }
    return { out: data.out, metrics };
  };
}

export function checkGrid(name, result, size, salt, projects = 0) {
  if (name === "noop") return requireValue(result === 0, "Bad no-op response");
  const { fields: f } = result;
  const checkFormula = row => {
    const weighted = Number(row.cells[f.Amount]) * Number(row.cells[f.Priority]);
    requireValue(Number.isFinite(row.cells[f.Formula]) && Math.abs(row.cells[f.Formula] - weighted) < 0.0051, "Incorrect formula");
    if (projects) {
      const links = row.cells[f.Project], lookup = row.cells[f.Lookup];
      requireValue(Array.isArray(links) && links.length === 1 && links[0].id >= 1 && links[0].id <= projects &&
        Array.isArray(lookup) && lookup.length === 1 && lookup[0] === links[0].t &&
        lookup[0].startsWith(`Project ${links[0].id} `), "Project lookup mismatch");
    }
  };
  if (name === "grid_edit") {
    const { row, amount, previousRevision } = result;
    requireValue(row.id === salt + 1 && row.revision > previousRevision && row.cells[f.Amount] === amount, "Missing edit or revision");
    return checkFormula(row);
  }
  const { rows, ids } = result;
  requireValue(rows.length === 100 && ids.length === 100 && new Set(ids).size === 100, "Wrong window size or duplicate IDs");
  for (const [index, row] of rows.entries()) {
    requireValue(row.id === ids[index] && row.id >= 1 && row.id <= size, "Mismatched record ID");
    if (name === "grid_first" || name === "grid_adjacent") {
      requireValue(row.id === index + (name === "grid_first" ? 1 : 101), "Missing or reordered row");
    }
    if (name === "grid_filter") requireValue(row.cells[f.Priority] >= 4, "Filter mismatch");
    if (name === "grid_sort" || name === "grid_formula") {
      const field = name === "grid_sort" ? f.Score : f.Formula;
      if (index) requireValue(rows[index - 1].cells[field] >= row.cells[field], "Sort order mismatch");
    }
    checkFormula(row);
  }
  if (name === "grid_group") {
    let total = 0;
    const seen = new Set();
    for (const { keys: [status], count } of result.outline) {
      requireValue(typeof status === "string" && !seen.has(status) && Number.isInteger(count) && count > 0, "Invalid group");
      seen.add(status);
      for (const row of rows.slice(total, total + count)) {
        requireValue(row.cells[f.Status] === status, "Group boundary mismatch");
      }
      total += count;
    }
    requireValue(total === size, "Grouped total mismatch");
  }
}

async function prepare(call, base, size, projects, computed) {
  const started = performance.now();
  for (let offset = 0; offset < size; offset += 1000) {
    const n = Math.min(1000, size - offset);
    const { out } = await call(base, { cmd: "suite_seed", n, offset, nprojects: projects });
    requireValue(out.tasks === offset + n, "Seed count mismatch");
  }
  const seedMs = performance.now() - started;
  if (computed) {
    let batches = 0;
    do {
      requireValue(++batches <= size / 100 + 100, "Computation did not finish");
    } while ((await call(base, { cmd: "compute_batch" })).out.more);
  }
  const computeMs = performance.now() - started - seedMs;
  const { out } = await call(base, { cmd: "suite_stats" });
  requireValue(out.tasks === size && out.projects === projects && out.pending_jobs === 0, "Fixture is incomplete");
  return { ...out, seedMs: round(seedMs), computeMs: round(computeMs) };
}

async function measure(run, name, clients, trials, sample) {
  const series = { name, clients, samples: [], failures: 0 };
  run.series.push(series);
  // A separate warmup keeps first-touch costs out of warm-request percentiles.
  try {
    series.warmup = await sample(0);
  } catch (error) {
    series.warmupFailed = true;
    series.failures++;
    throw error;
  }
  const start = performance.now();
  for (let wave = 0; wave < trials; wave++) {
    const results = await Promise.allSettled(Array.from({ length: clients }, (_, i) => sample(1 + wave * clients + i)));
    for (const result of results) {
      if (result.status === "fulfilled") series.samples.push(result.value);
      else series.failures++;
    }
    const failure = results.find(r => r.status === "rejected");
    if (failure) {
      series.elapsedMs = round(performance.now() - start);
      throw failure.reason;
    }
  }
  series.elapsedMs = round(performance.now() - start);
  series.clientP95 = percentile(series.samples.map(s => s.clientMs));
  series.workerP95 = percentile(series.samples.map(s => s.workerMs));
}

async function grid(run, call, config) {
  const base = `${run.id}-json`;
  run.objects.push(base);
  run.fixture = await prepare(call, base, run.size, run.projects, true);
  for (const clients of config.clients) {
    for (const name of workloads) {
      await measure(run, name, clients, config.trials, async index => {
        const salt = (index * 7919) % run.size;
        const { out, metrics } = await call(base, { cmd: "op", name, salt });
        checkGrid(name, out, run.size, salt, run.projects);
        return metrics;
      });
    }
  }
  run.after = (await call(base, { cmd: "suite_stats" })).out;
  requireValue(run.after.tasks === run.size && run.after.pending_jobs === 0, "Final state mismatch");
}

async function projection(run, call, config) {
  const json = `${run.id}-json`, typed = `${run.id}-typed`;
  run.objects.push(json, typed);
  run.fixture = await prepare(call, json, run.size, run.projects, false);
  run.before = await prepare(call, typed, run.size, run.projects, false);
  const start = performance.now();
  let rowsWritten = 0;
  for (let offset = 0; offset < run.size; offset += 5000) {
    const { out } = await call(typed, { cmd: "project_batch", offset, n: Math.min(5000, run.size - offset) });
    requireValue(Number.isSafeInteger(out.rowsWritten) && out.rowsWritten > 0, "Invalid index write count");
    rowsWritten += out.rowsWritten;
  }
  run.buildMs = round(performance.now() - start);
  run.after = (await call(typed, { cmd: "suite_stats" })).out;
  requireValue(run.after.projected === run.size, "Projection did not copy every row");
  run.index = { rowsWritten, extraBytes: run.after.db_bytes - run.before.db_bytes };
  for (const phase of ["noop", "before", "edit", "after"]) {
    const expected = [];
    for (const variant of ["json", "typed"]) {
      const name = phase === "noop" ? "noop" : `${phase === "edit" ? "edit" : "window"}_${variant}`;
      await measure(run, `${phase}_${variant}`, 1, config.trials, async salt => {
        const { out, metrics } = await call(variant === "json" ? json : typed, { cmd: "op", name, salt });
        if (phase === "noop") {
          requireValue(out === 0, "Bad no-op response");
          return metrics;
        }
        if (phase !== "edit") {
          requireValue(out.ids.length === 101 && new Set(out.ids).size === 101 &&
            out.ids.every(id => Number.isInteger(id) && id > 0 && id <= run.size) &&
            Number.isFinite(out.rowsRead), "Incomplete projected window");
          if (variant === "json") expected[salt] = out.ids.join(",");
          else requireValue(expected[salt] === out.ids.join(","), "Projection order mismatch");
        } else {
          requireValue(out.id === 1 + (salt * 7919) % run.size && Number.isFinite(out.score) &&
            (variant === "typed" ? out.extraRowsWritten > 0 : out.extraRowsWritten === 0), "Invalid projection edit");
          if (variant === "json") expected[salt] = [out.id, out.score];
          else requireValue(out.id === expected[salt][0] && out.score === expected[salt][1], "Projection edit mismatch");
        }
        requireValue(Number.isSafeInteger(out.bytes) && out.bytes >= 0, "Invalid storage counter");
        return phase === "edit"
          ? { ...metrics, bytes: out.bytes, extraRowsWritten: Number(out.extraRowsWritten) }
          : { ...metrics, bytes: out.bytes, rowsRead: out.rowsRead };
      });
    }
  }
}

export function markdown(report) {
  const { config } = report;
  const lines = ["# Worker benchmark", "", `${config.profile}, ${config.mode}, ${report.started}`, "",
    "These are synthetic HTTP clients, not browser editors. Worker time includes the Durable Object call. Client time includes the response body. No-op timing is separate. Neither measures CPU or paint.", ""];
  if (config.revision) lines.push(`Revision: ${config.revision}. Runtime: ${config.runtime}. Resources: ${config.resources}.`, "");
  for (const run of report.runs) {
    lines.push(`## ${run.size} tasks, ${run.projects} projects`, "", `Status: ${run.status}. Cleanup: ${run.cleanup}.`, "");
    if (run.error) lines.push(`Failure: ${run.error}`, "");
    if (run.fixture) lines.push(`Initial storage: ${run.fixture.db_bytes} bytes. Compute time: ${run.fixture.computeMs} ms.`, "");
    if (run.index) lines.push(`Projection: ${run.index.extraBytes} extra bytes, ${run.index.rowsWritten} rows written, ${run.buildMs} ms to build.`, "");
    lines.push("| Operation | Clients | Samples | Failures | Client p95 ms | Worker p95 ms | Rows read p95 | Extra writes p95 |", "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |");
    for (const s of run.series) {
      const p95 = key => percentile(s.samples.map(sample => sample[key]).filter(Number.isFinite)) ?? "n/a";
      lines.push(`| ${s.name}${s.warmupFailed ? " (warmup failed)" : ""} | ${s.clients} | ${s.samples.length} | ${s.failures} | ${s.clientP95 ?? "n/a"} | ${s.workerP95 ?? "n/a"} | ${p95("rowsRead")} | ${p95("extraRowsWritten")} |`);
    }
    lines.push("");
  }
  return lines.join("\n");
}

export async function benchmark(dir, mode = "smoke", env = process.env) {
  if (!dir) throw new Error("Usage: benchmark DIRECTORY [smoke|matrix|projection]");
  const config = options(mode, env);
  const call = transport(env);
  const report = { started: new Date().toISOString(), config, runs: [] };
  await mkdir(dir, { mode: 0o700 });
  const save = async () => {
    await writeFile(path.join(dir, "samples.json"), JSON.stringify(report, null, 2));
    await writeFile(path.join(dir, "report.md"), markdown(report));
  };
  for (const size of config.sizes) {
    for (const projects of mode === "matrix" ? [0, 2000] : [Math.min(size, 2000)]) {
      const run = { id: `rc-${randomUUID().replaceAll("-", "")}`, size, projects, series: [], objects: [], status: "incomplete", cleanup: "pending" };
      report.runs.push(run);
      await save();
      try {
        await (mode === "projection" ? projection : grid)(run, call, config);
        run.status = "completed";
      } catch (error) {
        run.status = "failed";
        run.error = error instanceof BenchmarkError ? error.message : "Request failed or invalid benchmark response";
      } finally {
        const cleanup = await Promise.allSettled(run.objects.map(base => call(base, { cmd: "dispose" })));
        run.cleanup = cleanup.every(r => r.status === "fulfilled") ? "completed" : "failed";
        await save();
      }
      if (run.status !== "completed" || run.cleanup !== "completed") throw new Error(`Benchmark stopped. See ${path.join(dir, "report.md")}`);
    }
  }
  return report;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  benchmark(process.argv[2], process.argv[3]).then(report => console.log(markdown(report))).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
