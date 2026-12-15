// Turns per-check evidence files into the release qualification record for one
// commit. A profile qualifies only when every check it depends on passed on
// that exact commit. Evidence for other commits never transfers.
import { readdir, readFile, writeFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const checks = {
  "clean-checkout": "Frozen install, typecheck, unit and workerd tests, browser build and Docker bundle",
  "license-source": "Attribution, AGPL-3.0-only license and matching corresponding source link",
  "cloudflare-staging": "Staging claim, writes, files, WebSocket reconnect, cron and Worker rollback",
  "docker-amd64": "Native linux/amd64 setup, restart persistence and index digest",
  "docker-arm64": "Native linux/arm64 setup, restart persistence and index digest",
  "helm": "Install, upgrade and rollback with the same PVC and key",
  "helm-cross-version": "Upgrade from the previous release with real data on a copy",
  "telemetry": "Request ID correlation, backlog, error and socket counts, redaction",
  "enterprise-storage": "OIDC MFA, restricted readers, credential rotation, R2 and S3 trials",
  "browser": "Theme and viewport comparisons, keyboard workflows, latency, memory and frames",
  "workloads-cloudflare": "Editor workload matrix on Cloudflare",
  "workloads-selfhost": "Editor workload matrix on the standard self-hosted profile",
  "recovery-cloudflare-to-selfhost": "Isolated restore from Cloudflare into self-hosted",
  "recovery-selfhost-to-cloudflare": "Isolated restore from self-hosted into Cloudflare",
  "failover-node-loss": "Fenced promotion after node loss with a stale owner return",
  "failover-partition": "Fenced promotion after network isolation with a stale owner return",
  "failover-concurrent-start": "Rejected concurrent startup on the same storage",
};
const common = ["clean-checkout", "license-source", "telemetry", "enterprise-storage", "browser"];
const docker = [...common, "docker-amd64", "docker-arm64", "workloads-selfhost"];
export const claims = {
  "Native Cloudflare": [...common, "cloudflare-staging", "workloads-cloudflare"],
  "Docker": docker,
  "Helm single replica": [...docker, "helm", "helm-cross-version"],
  "Portable recovery": ["recovery-cloudflare-to-selfhost", "recovery-selfhost-to-cloudflare"],
  "High availability": ["recovery-cloudflare-to-selfhost", "recovery-selfhost-to-cloudflare", "failover-node-loss", "failover-partition", "failover-concurrent-start", "helm"],
};

const commit = value => /^[a-f0-9]{40}$/.test(value);
const short = (value, max) => typeof value === "string" && value.length > 0 && value.length <= max && !/[\r\n|]/.test(value);

/** Validates one evidence object and returns it normalized. */
export function validate(value, name = "evidence") {
  const problem = reason => { throw new Error(`${name}: ${reason}`); };
  if (!value || typeof value !== "object" || Array.isArray(value)) problem("expected an object");
  const known = ["check", "commit", "date", "operator", "result", "url", "digest", "profile", "notes"];
  for (const key of Object.keys(value)) if (!known.includes(key)) problem(`unknown field ${key}`);
  if (!Object.hasOwn(checks, value.check)) problem("unknown check");
  if (!commit(value.commit)) problem("commit must be a full lowercase SHA");
  if (typeof value.date !== "string" || Number.isNaN(Date.parse(value.date)) || new Date(value.date).toISOString() !== value.date) problem("date must be an ISO timestamp");
  if (!short(value.operator, 100)) problem("operator is required");
  if (!["pass", "fail"].includes(value.result)) problem("result must be pass or fail");
  if (value.url !== undefined && !(short(value.url, 500) && URL.canParse(value.url) && new URL(value.url).protocol === "https:")) problem("url must be HTTPS");
  if (value.digest !== undefined && !/^sha256:[a-f0-9]{64}$/.test(value.digest)) problem("digest must be sha256:<64 hex>");
  if (value.profile !== undefined && !short(value.profile, 50)) problem("invalid profile");
  if (value.notes !== undefined && !short(value.notes, 1000)) problem("notes must be one line without pipes");
  return value;
}

/** Decides each check and claim for one commit. Any failure on that commit fails the check. */
export function qualify(entries, revision) {
  if (!commit(revision)) throw new Error("Expected a full lowercase commit SHA");
  const status = {};
  for (const check of Object.keys(checks)) {
    const own = entries.filter(e => e.check === check && e.commit === revision).sort((a, b) => a.date.localeCompare(b.date));
    const other = entries.filter(e => e.check === check && e.commit !== revision).length;
    status[check] = { status: !own.length ? "missing" : own.some(e => e.result === "fail") ? "fail" : "pass", evidence: own, otherRevisions: other };
  }
  const profiles = {};
  for (const [claim, needs] of Object.entries(claims)) {
    const blocking = needs.filter(check => status[check].status !== "pass");
    // Passing drills make high availability reviewable. They do not qualify it.
    profiles[claim] = blocking.length ? { status: "unqualified", blocking } : { status: claim === "High availability" ? "eligible for review" : "qualified", blocking };
  }
  return { revision, checks: status, profiles };
}

export function markdown(result) {
  const lines = [`# Release qualification for ${result.revision}`, "",
    "Generated from evidence files. Only results for this exact commit count. Review the linked evidence before publishing any claim.", "",
    "| Check | Required evidence | Result | Dates | Operators | Evidence |", "| --- | --- | --- | --- | --- | --- |"];
  for (const [check, { status, evidence, otherRevisions }] of Object.entries(result.checks)) {
    const links = evidence.map(e => e.url ? `[${e.result}](${e.url})` : e.result).join(", ") || (otherRevisions ? `${otherRevisions} for other commits` : "");
    const dates = [...new Set(evidence.map(e => e.date.slice(0, 10)))].join(", ");
    const operators = [...new Set(evidence.map(e => e.operator))].join(", ");
    lines.push(`| ${check} | ${checks[check]} | ${status === "pass" ? "Pass" : status === "fail" ? "**Fail**" : "Pending"} | ${dates} | ${operators} | ${links} |`);
  }
  const digests = [...new Set(Object.values(result.checks).flatMap(c => c.evidence.map(e => e.digest)).filter(Boolean))];
  lines.push("", `Artifact digests: ${digests.length ? digests.join(", ") : "none recorded"}.`, "", "| Claim | Status | Blocking checks |", "| --- | --- | --- |");
  for (const [claim, { status, blocking }] of Object.entries(result.profiles)) lines.push(`| ${claim} | ${status} | ${blocking.join(", ") || "none"} |`);
  lines.push("", "Publish only qualified claims. High availability additionally requires a reviewed design for exclusive writes and automated restoration checks.");
  return lines.join("\n");
}

async function load(dir) {
  const names = (await readdir(dir)).filter(name => name.endsWith(".json")).sort();
  return Promise.all(names.map(async name => validate(JSON.parse(await readFile(path.join(dir, name), "utf8")), name)));
}

export async function qualification(command, dir, args = [], env = process.env, now = () => new Date()) {
  if (command === "record" && dir) {
    const [check, result, url, digest] = args;
    const entry = validate({ check, commit: env.QUALIFY_COMMIT, date: now().toISOString(), operator: env.QUALIFY_OPERATOR, result,
      ...(url ? { url } : {}), ...(digest ? { digest } : {}), ...(env.QUALIFY_PROFILE ? { profile: env.QUALIFY_PROFILE } : {}), ...(env.QUALIFY_NOTES ? { notes: env.QUALIFY_NOTES } : {}) });
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const file = path.join(dir, `${check}-${entry.date.replace(/[:.]/g, "-")}.json`);
    await writeFile(file, JSON.stringify(entry, null, 2), { flag: "wx" });
    return entry;
  }
  if (command === "report" && dir) {
    const [revision, ...rest] = args;
    const result = qualify(await load(dir), revision);
    const index = rest.indexOf("--require");
    const wanted = index >= 0 ? (rest[index + 1] ?? "").split(",").filter(Boolean) : [];
    for (const claim of wanted) if (!Object.hasOwn(claims, claim)) throw new Error(`Unknown claim ${claim}. Use: ${Object.keys(claims).join(", ")}`);
    result.unmet = wanted.filter(claim => result.profiles[claim].status !== "qualified");
    return result;
  }
  throw new Error("Usage: qualification record DIRECTORY CHECK pass|fail [URL] [DIGEST] | qualification report DIRECTORY COMMIT [--require CLAIM,...]");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [command, dir, ...args] = process.argv.slice(2);
  qualification(command, dir, args).then(result => {
    if (command === "record") return console.log(JSON.stringify(result));
    console.log(markdown(result));
    if (result.unmet.length) {
      console.error(`Not qualified: ${result.unmet.join(", ")}`);
      process.exitCode = 2;
    }
  }).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
