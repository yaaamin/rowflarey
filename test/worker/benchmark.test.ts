import { SELF } from "cloudflare:test";
import { expect, it } from "vitest";

const fixture = () => `rc-${crypto.randomUUID().replaceAll("-", "")}-json`;
const request = (base: string, action: object, token = "vitest-only-benchmark") =>
  SELF.fetch("https://example.com/api/_bench/suite", {
    method: "POST", headers: { "content-type": "application/json", "x-bench-token": token },
    body: JSON.stringify({ base, action }),
  });

async function call(base: string, action: object) {
  const response = await request(base, action);
  expect(response.status).toBe(200);
  const body = await response.json<{ out: {
    more: boolean; tasks: number; projects: number; pending_jobs: number; ids: number[];
    fields: Record<string, string>; row: { revision: number; cells: Record<string, unknown> };
    previousRevision: number; amount: number; score: number; extraRowsWritten: number;
  }; op_ms: number }>();
  expect(body.op_ms).toBeGreaterThanOrEqual(0);
  return body.out;
}
const op = (base: string, name: string) => call(base, { cmd: "op", name, salt: 0 });
const seed = (base: string, nprojects: number) => call(base, { cmd: "suite_seed", n: 300, offset: 0, nprojects });

it("requires the benchmark binding and limits names, operations and batch sizes", async () => {
  const base = fixture();
  expect((await request(base, { cmd: "dispose" }, "wrong")).status).toBe(404);
  expect((await request("app123", { cmd: "dispose" })).status).toBe(400);
  expect((await request(base, { cmd: "op", name: "other", salt: 0 })).status).toBe(400);
  expect((await request(base, { cmd: "suite_seed", n: 1001, offset: 0, nprojects: 0 })).status).toBe(400);
});

it("keeps linked and single-table computations isolated and returns revised cells", async () => {
  const single = fixture(), linked = fixture();
  await seed(single, 0);
  await seed(linked, 10);
  for (const base of [single, linked]) {
    for (let i = 0; i < 10; i++) {
      if (!(await call(base, { cmd: "compute_batch" })).more) break;
    }
    expect(await call(base, { cmd: "suite_stats" })).toMatchObject({ tasks: 300, projects: base === single ? 0 : 10, pending_jobs: 0 });
    expect((await op(base, "grid_first")).ids).toEqual(Array.from({ length: 100 }, (_, i) => i + 1));
    expect((await op(base, "grid_adjacent")).ids[0]).toBe(101);
    const { row, fields, previousRevision, amount } = await op(base, "grid_edit");
    expect(row.revision).toBeGreaterThan(previousRevision);
    expect(row.cells[fields.Formula]).toBeCloseTo(amount * Number(row.cells[fields.Priority]), 2);
    if (base === linked) expect(row.cells[fields.Lookup]).toEqual([expect.stringMatching(/^Project /)]);
    expect(await (await request(base, { cmd: "dispose" })).json()).toEqual({ disposed: true });
  }
});

it("preserves score ordering across incremental projection builds and edits", async () => {
  const json = fixture(), typed = json.replace(/json$/, "typed");
  await seed(json, 0);
  await seed(typed, 0);
  for (const offset of [0, 150]) await call(typed, { cmd: "project_batch", n: 150, offset });
  const compare = async () => {
    const { ids } = await op(json, "window_json");
    expect(ids).toHaveLength(101);
    expect((await op(typed, "window_typed")).ids).toEqual(ids);
  };
  await compare();
  const edit = await op(json, "edit_json");
  const projected = await op(typed, "edit_typed");
  expect(projected.score).toBe(edit.score);
  expect(projected.extraRowsWritten).toBeGreaterThan(0);
  await compare();
  for (const base of [json, typed]) expect((await request(base, { cmd: "dispose" })).status).toBe(200);
});
