import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it } from "vitest";

it.skipIf(process.platform !== "linux")("refuses concurrent volume owners and stale generations", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "storage-owner-"));
  try {
    const attempt = (generation: string, args: string[]) => spawnSync(process.execPath, args, {
      env: { ...process.env, DATA_DIR: dir, STORAGE_GENERATION: generation }, encoding: "utf8",
    });
    const owner = ["--input-type=module", "-e", `import { claimVolume } from './docker/ownership.mjs';
      claimVolume(process.env.DATA_DIR, process.env.STORAGE_GENERATION);`];
    const nested = [...owner];
    nested[2] += `import { spawnSync } from 'node:child_process';
      const result = spawnSync(process.execPath, ['docker/ownership.mjs','advance','--fenced'], {encoding:'utf8'});
      if (!result.stderr.includes('exclusive DATA_DIR lock')) process.exit(1);`;
    expect(attempt("0", nested).status).toBe(0);
    expect(attempt("0", ["docker/ownership.mjs", "advance", "--fenced"]).status).toBe(0);
    expect(attempt("0", owner).stderr).toContain("generation mismatch");
    expect(attempt("1", owner).status).toBe(0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
