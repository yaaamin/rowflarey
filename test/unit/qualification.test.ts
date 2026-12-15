import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
// @ts-expect-error The standalone operator script is plain Node.js.
import { checks, claims, markdown, qualification, qualify, validate } from "../../scripts/qualification.mjs";

const revision = "c".repeat(40);
const entry = (check: string, result = "pass", commit = revision) => ({ check, commit, date: "2026-12-01T10:00:00.000Z", operator: "release operator", result });
let dir: string;
beforeEach(async () => { dir = await mkdtemp(path.join(tmpdir(), "qualification-")); });
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

it("qualifies a profile only when every dependency passed on the same commit", () => {
  const docker = claims.Docker.map((check: string) => entry(check));
  const result = qualify([...docker, entry("cloudflare-staging", "pass", "d".repeat(40))], revision);
  expect(result.profiles.Docker).toEqual({ status: "qualified", blocking: [] });
  expect(result.profiles["Native Cloudflare"].blocking).toEqual(["cloudflare-staging", "workloads-cloudflare"]);
  expect(result.checks["cloudflare-staging"]).toMatchObject({ status: "missing", otherRevisions: 1 });
  expect(result.profiles["Helm single replica"].status).toBe("unqualified");
});

it("keeps a failure on the commit even after a later pass, and never qualifies high availability", () => {
  const all = Object.keys(checks).map(check => entry(check));
  const result = qualify([...all, { ...entry("telemetry", "fail"), date: "2026-11-30T10:00:00.000Z" }], revision);
  expect(result.checks.telemetry.status).toBe("fail");
  expect(result.profiles.Docker.blocking).toEqual(["telemetry"]);
  expect(qualify(all, revision).profiles["High availability"].status).toBe("eligible for review");
  expect(markdown(result)).toContain("| telemetry | ");
  expect(markdown(result)).toContain("**Fail**");
});

it("rejects malformed evidence", () => {
  expect(() => validate({ ...entry("browser"), commit: "abc" })).toThrow(/commit/);
  expect(() => validate({ ...entry("browser"), url: "http://ci.invalid/run" })).toThrow(/HTTPS/);
  expect(() => validate({ ...entry("browser"), notes: "a | b" })).toThrow(/notes/);
  expect(() => validate({ ...entry("browser"), token: "secret" })).toThrow(/unknown field/);
  expect(() => validate({ ...entry("unknown") })).toThrow(/unknown check/);
  expect(() => validate({ ...entry("browser"), date: "yesterday" })).toThrow(/date/);
});

it("records evidence files and reports unmet required claims", async () => {
  const env = { QUALIFY_COMMIT: revision, QUALIFY_OPERATOR: "release operator" };
  const now = () => new Date("2026-12-02T09:00:00.000Z");
  await qualification("record", dir, ["docker-amd64", "pass", "https://ci.invalid/runs/1", `sha256:${"e".repeat(64)}`], env, now);
  await expect(qualification("record", dir, ["docker-amd64", "pass"], env, now)).rejects.toThrow();
  await expect(qualification("record", dir, ["docker-arm64", "maybe"], env, now)).rejects.toThrow(/result/);
  const [name] = await readdir(dir);
  expect(JSON.parse(await readFile(path.join(dir, name), "utf8"))).toMatchObject({ check: "docker-amd64", digest: `sha256:${"e".repeat(64)}` });
  await writeFile(path.join(dir, "notes.txt"), "ignored");
  const result = await qualification("report", dir, [revision, "--require", "Docker"]);
  expect(result.unmet).toEqual(["Docker"]);
  expect(markdown(result)).toContain(`sha256:${"e".repeat(64)}`);
  await expect(qualification("report", dir, [revision, "--require", "Everything"])).rejects.toThrow(/Unknown claim/);
});
