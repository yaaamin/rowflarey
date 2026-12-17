import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const vite = fileURLToPath(new URL("../node_modules/vite/bin/vite.js", import.meta.url));
const wrangler = fileURLToPath(new URL("../node_modules/wrangler/bin/wrangler.js", import.meta.url));
const children = new Set();
let stopping = false;

function stop(code) {
  if (stopping) return;
  stopping = true;
  process.exitCode = code;
  for (const child of children) {
    if (!child.pid) continue;
    if (process.platform === "win32") {
      // Kill Wrangler's subprocesses too, without invoking cmd.exe.
      const killer = spawn("taskkill.exe", ["/pid", String(child.pid), "/T", "/F"], {
        shell: false,
        stdio: "ignore",
      });
      killer.on("error", () => child.kill());
    } else {
      try {
        process.kill(-child.pid, "SIGTERM");
      } catch (error) {
        if (error.code !== "ESRCH") child.kill();
      }
    }
  }
}

process.on("SIGINT", () => stop(130));
process.on("SIGTERM", () => stop(143));

function run(name, entry, args = [], isVite = false) {
  const env = { ...process.env };
  // Vite probes mapped drives via exec("net use"). Replace the inherited key
  // in place so Windows spawn cannot pick COMSPEC over a second ComSpec key.
  if (isVite && process.platform === "win32") {
    const key = Object.keys(env).find(key => key.toUpperCase() === "COMSPEC");
    env[key ?? "COMSPEC"] = "NUL";
  }
  console.log(`[${name}] Starting ${entry} ${args.join(" ")}`);
  const child = spawn(process.execPath, [entry, ...args], {
    cwd: root,
    env,
    shell: false,
    // Keep the servers from sharing terminal input or clearing each other's output.
    stdio: ["ignore", "pipe", "pipe"],
    detached: process.platform !== "win32",
  });
  for (const [stream, output] of [[child.stdout, process.stdout], [child.stderr, process.stderr]]) {
    createInterface({ input: stream }).on("line", line => output.write(`[${name}] ${line}\n`));
  }
  children.add(child);
  const pending = name === "build" ? setTimeout(() => {
    console.log(`[build] Process is still running after 15 seconds. PID ${child.pid}.`);
  }, 15_000).unref() : undefined;
  return new Promise(resolve => {
    child.once("error", error => {
      clearTimeout(pending);
      children.delete(child);
      console.error(`[${name}] ${error.message}`);
      stop(1);
      resolve(1);
    });
    child.once("exit", (code, signal) => {
      clearTimeout(pending);
      children.delete(child);
      console.log(`[${name}] Exited with ${signal ? `signal ${signal}` : `code ${code}`}.`);
      resolve(code ?? 1);
    });
  });
}

/** `bun dev --port 5174` (or `--port=5174`) moves the Vite server; the Worker stays on 8787. */
function webPort(args) {
  for (const [i, arg] of args.entries()) {
    const value = arg === "--port" ? args[i + 1] : arg.startsWith("--port=") ? arg.slice(7) : undefined;
    if (value === undefined) continue;
    const port = Number(value);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      console.error(`[dev] Invalid --port value: ${value}`);
      process.exit(1);
    }
    return port;
  }
  return undefined;
}

const port = webPort(process.argv.slice(2));
const buildCode = await run("build", vite, ["build"], true);
if (!stopping && buildCode !== 0) stop(buildCode);
if (!stopping) {
  // Stop the other server whenever either server exits.
  void run("worker", wrangler, ["dev"]).then(stop);
  void run("web", vite, port ? ["--port", String(port)] : [], true).then(stop);
}
