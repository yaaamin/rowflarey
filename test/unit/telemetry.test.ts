import { Hono } from "hono";
import { afterEach, expect, it, vi } from "vitest";
import type { Vars } from "../../src/worker/access";
import type { Env } from "../../src/worker/env";
import { observeQuery, requestTelemetry } from "../../src/worker/telemetry";

const app = new Hono<{ Bindings: Env; Variables: Vars }>();
app.use("*", requestTelemetry);
app.onError((_error, c) => c.json({ error: "Internal error" }, 500));
app.post("/api/bases/:base/query", async c => {
  const page = await observeQuery(c, "window", async () => {
    if (c.req.query("fail")) throw new Error("private exception text");
    return { rows: [{ value: "private record value" }] };
  });
  return c.json(page);
});
app.get("/api/files/:key", () => new Response("file body"));

function query(enabled: boolean, fail = false) {
  return app.request(`/api/bases/private-id/query?search=private-search${fail ? "&fail=1" : ""}`, {
    method: "POST", headers: { "x-request-id": "private-id", authorization: "Bearer private-token" }, body: "private body",
  }, { OPERATION_LOGS: String(enabled) } as Env);
}

afterEach(() => { vi.restoreAllMocks(); });

it("correlates query and request metrics without copying untrusted data", async () => {
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  const response = await query(true);
  const requestId = response.headers.get("x-request-id");
  expect(requestId).toMatch(/^[a-f0-9-]{36}$/);
  expect(log.mock.calls.map(([line]) => JSON.parse(line))).toEqual([
    { event: "query", requestId, kind: "window", durationMs: expect.any(Number), rows: 1, failed: false },
    { event: "http", requestId, method: "POST", route: "/api/bases/:base/query", durationMs: expect.any(Number), status: 200 },
  ]);
  expect(JSON.stringify(log.mock.calls)).not.toContain("private");
});

it("keeps request IDs on direct responses with operation logs off", async () => {
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  const first = await query(false);
  const file = await app.request("/api/files/private", {}, {} as Env);
  expect(await file.text()).toBe("file body");
  expect(file.headers.get("x-request-id")).toBeTruthy();
  expect(file.headers.get("x-request-id")).not.toBe(first.headers.get("x-request-id"));
  expect(log).not.toHaveBeenCalled();
});

it.each([false, true])("reports a failed request without exception text when logs are %s", async enabled => {
  const errors = vi.spyOn(console, "error").mockImplementation(() => {});
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  const response = await query(enabled, true);
  expect(response.status).toBe(500);
  expect(JSON.parse(errors.mock.calls[0][0])).toMatchObject({ event: "http", status: 500, requestId: response.headers.get("x-request-id") });
  expect(JSON.stringify([...errors.mock.calls, ...log.mock.calls])).not.toContain("private");
  if (enabled) expect(JSON.parse(log.mock.calls[0][0])).toMatchObject({ event: "query", failed: true });
});
