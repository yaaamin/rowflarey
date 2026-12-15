import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
// @ts-expect-error Standalone Node operator script.
import { benchmark, checkGrid, percentile } from "../../scripts/benchmark.mjs";

const env = {
  BENCH_URL: "https://private.invalid", BENCH_PROFILE: "selfhost", BENCH_TOKEN: "private-test-token",
  BENCH_SIZES: "1000", BENCH_RUNTIME: "test", BENCH_RESOURCES: "local", BENCH_REVISION: "a".repeat(40), BENCH_TRIALS: "2",
};
let dir: string;
beforeEach(async () => { dir = path.join(await mkdtemp(path.join(tmpdir(), "bench-")), "results"); });
afterEach(async () => {
  vi.unstubAllGlobals();
  await rm(path.dirname(dir), { recursive: true, force: true });
});

it("uses nearest-rank p95 and distinguishes empty series", () => {
  expect(percentile(Array.from({ length: 20 }, (_, i) => 20 - i))).toBe(19);
  expect(percentile([])).toBeNull();
});

it("rejects broken group boundaries, duplicate IDs and stale formulas", () => {
  const ids = Array.from({ length: 100 }, (_, i) => i + 1);
  const fields = { Amount: "a", Priority: "p", Formula: "f", Status: "s" };
  const rows = ids.map(id => ({ id, cells: { a: 2, p: 3, f: 6, s: id <= 40 ? "x" : "y" } }));
  const outline = [{ keys: ["x"], count: 40 }, { keys: ["y"], count: 60 }];
  const check = () => checkGrid("grid_group", { rows, ids, fields, outline }, 100, 0);
  check();
  outline.reverse();
  expect(check).toThrow("boundary");
  outline.reverse();
  rows[0].cells.f++;
  expect(check).toThrow("formula");
  ids[0] = ids[1];
  expect(check).toThrow("duplicate");
});

function mockSuite(fail = false) {
  const disposed: string[] = [];
  const ids = Array.from({ length: 101 }, (_, i) => i + 1);
  vi.stubGlobal("fetch", async (_url: URL, init: RequestInit) => {
    const { base, action } = JSON.parse(String(init.body));
    if (action.cmd === "dispose") {
      disposed.push(base);
      return Response.json({ disposed: true });
    }
    const reply = (out: unknown) => Response.json({ op_ms: 3, out });
    if (action.cmd === "suite_seed") return reply({ tasks: 1000 });
    if (action.cmd === "suite_stats") return reply({
      tasks: 1000, projects: 1000, task_fields: 13, avg_row_bytes: 800, pending_jobs: 0,
      projected: 1000, db_bytes: 10000, ignored: env.BENCH_TOKEN,
    });
    if (action.cmd === "project_batch") return reply({ rowsWritten: 2000 });
    if (fail) throw new Error(env.BENCH_TOKEN);
    if (action.name === "noop") return reply(0);
    if (action.name.startsWith("window")) return reply({ ids, rowsRead: 101, bytes: 10000 });
    return reply({ id: 1 + (action.salt * 7919) % 1000, score: 10, bytes: 10000, extraRowsWritten: base.endsWith("typed") ? 2 : 0 });
  });
  return disposed;
}

it("reports paired projections without warmups or response data in samples", async () => {
  const disposed = mockSuite();
  const { runs: [run] } = await benchmark(dir, "projection", env);
  expect(disposed).toEqual(run.objects);
  expect(run.series).toHaveLength(8);
  expect(run.series[0].samples).toHaveLength(2);
  expect(await readFile(path.join(dir, "report.md"), "utf8")).toContain("edit_typed | 1 | 2 | 0");
  expect(await readFile(path.join(dir, "samples.json"), "utf8")).not.toMatch(/private|ignored/);
});

it("records failed warmups and cleans up both fixtures without exposing transport errors", async () => {
  const disposed = mockSuite(true);
  await expect(benchmark(dir, "projection", env)).rejects.toThrow("Benchmark stopped");
  expect(new Set(disposed).size).toBe(2);
  const report = await readFile(path.join(dir, "report.md"), "utf8");
  expect(report).toContain("warmup failed) | 1 | 0 | 1");
  expect(report).not.toContain(env.BENCH_TOKEN);
  expect(await readFile(path.join(dir, "samples.json"), "utf8")).not.toContain(env.BENCH_TOKEN);
});
