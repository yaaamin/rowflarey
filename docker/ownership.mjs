import { spawnSync } from "node:child_process";
import { closeSync, fsyncSync, openSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

// flock locks the open file description shared with the parent, not a PID
// stored in a file. Keep the descriptor open for the launcher's lifetime.
// This is local exclusion. A storage controller must fence a lost node.
export function claimVolume(directory, expected = "0") {
  if (process.platform !== "linux") {
    if (expected !== "0") throw new Error("Volume generations require the Linux launcher");
    console.warn("No Linux volume lock. Use this launcher for local development only.");
    return;
  }
  const fd = openSync(path.join(directory, ".rowflare.lock"), "a+", 0o600);
  const result = spawnSync("flock", ["--exclusive", "--nonblock", "3"], { stdio: ["ignore", "ignore", "inherit", fd] });
  if (result.error || result.status !== 0) {
    closeSync(fd);
    throw new Error("Cannot obtain exclusive DATA_DIR lock. Check flock and the current owner.");
  }
  const file = path.join(directory, ".rowflare-generation");
  let generation = "0";
  try { generation = readFileSync(file, "utf8").trim(); }
  catch (error) { if (error.code !== "ENOENT") throw error; }
  if (!/^(0|[1-9]\d*)$/.test(generation) || expected !== generation) {
    closeSync(fd);
    throw new Error("Storage generation mismatch. Refusing stale or unapproved owner.");
  }
  return file;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { DATA_DIR, STORAGE_GENERATION } = process.env;
  if (!DATA_DIR || !STORAGE_GENERATION || process.platform !== "linux" || process.argv[2] !== "advance" || process.argv[3] !== "--fenced") {
    throw new Error("Set DATA_DIR and STORAGE_GENERATION. After external fencing: node docker/ownership.mjs advance --fenced");
  }
  const file = claimVolume(DATA_DIR, STORAGE_GENERATION);
  const next = String(BigInt(STORAGE_GENERATION) + 1n);
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, next, { mode: 0o600, flag: "wx", flush: true });
  renameSync(temp, file);
  const directory = openSync(DATA_DIR, "r");
  fsyncSync(directory);
  closeSync(directory);
  console.log(JSON.stringify({ generation: next, advancedAt: new Date().toISOString() }));
}
