import { env, runInDurableObject } from "cloudflare:test";
import { expect, it, vi } from "vitest";
import type { BaseDO } from "../../src/worker/base-do";
import { alarmTelemetry } from "../../src/worker/telemetry";

it("counts paused work and deferred triggers without logging payloads or changing the queue", async () => {
  const stub = env.BASE.get(env.BASE.idFromName("telemetry"));
  await runInDurableObject(stub, (base: BaseDO) => {
    const s = base.store;
    s.init("telemetry");
    s.enqueueJob("touch", "private label", { value: "private data" }, 1);
    s.sql.exec("INSERT INTO _job_retry(id,attempts,retryAt,error) VALUES (1,4,NULL,'private error')");
    s.sql.exec("INSERT INTO _trigger_wait(automation,payload) VALUES ('private id','private payload')");
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      alarmTelemetry(s, Date.now(), false, 2);
      expect(JSON.parse(log.mock.calls[0][0])).toEqual({
        event: "alarm", sockets: 2, failed: false, durationMs: expect.any(Number),
        counts: { computation: 1, paused: 1, bulk: 0, triggers: 1, automations: 0, ai: 0 },
      });
      expect(s.hasJobs()).toBe(true);
      expect(s.one("SELECT payload FROM _trigger_wait")).toEqual({ payload: "private payload" });
    } finally {
      log.mockRestore();
    }
  });
});
