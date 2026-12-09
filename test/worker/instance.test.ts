import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import worker from "../../src/worker/index";
import { initializeInstance } from "../../src/worker/schema";
import { createAccount } from "../../src/worker/accounts";
import { HttpClient, signup, tokenFor } from "./helpers";

const settings = "/api/admin/instance/settings";
const password = "correct horse";
const claimBody = (email = "instance-admin@example.com") => ({ name: "Operator", workspaceName: "First workspace", email, password, code: env.INSTANCE_SETUP_CODE });
const config = () => new HttpClient().req("GET", "/api/config");
const count = (table: string) => env.DB.prepare(`SELECT count(*) n FROM ${table}`).first<number>("n");
const claim = async (client = new HttpClient(), email?: string) => {
  const r = await client.req("POST", "/api/setup", claimBody(email));
  expect(r.status).toBe(201);
  return { client, workspaceId: r.json.workspaceId as string };
};

beforeEach(async () => {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM instance_policy_audit"),
    env.DB.prepare("DELETE FROM instance_admin_adoptions"),
    env.DB.prepare("DELETE FROM users"),
    env.DB.prepare("DELETE FROM workspaces"),
    env.DB.prepare("DELETE FROM instance_settings"),
  ]);
  await initializeInstance(env);
});

describe("first-run claim", () => {
  it("requires configured operator proof and x-rf, and never exposes the setup code", async () => {
    expect((await config()).json).toMatchObject({ setupRequired: true, setupConfigured: true, signupOpen: false });
    expect(JSON.stringify((await config()).json)).not.toContain(env.INSTANCE_SETUP_CODE);
    const c = new HttpClient();
    expect((await c.req("POST", "/api/auth/signup", { email: "public@example.com", password })).status).toBe(403);
    expect((await c.req("POST", "/api/setup", claimBody(), { "x-rf": "" })).status).toBe(403);
    expect((await c.req("POST", "/api/setup", { ...claimBody(), code: "wrong" })).status).toBe(403);
    const ctx = createExecutionContext();
    const res = await worker.fetch(new Request("https://app.test/api/setup", {
      method: "POST", headers: { "x-rf": "1", "content-type": "application/json" }, body: JSON.stringify(claimBody()),
    }), { ...env, INSTANCE_SETUP_CODE: undefined }, ctx);
    await waitOnExecutionContext(ctx);
    expect(res.status).toBe(403);
    expect(await count("users")).toBe(0);
    expect(c.cookie).toBe("");
  });

  it("allows exactly one of two concurrent claims and issues only the winning session", async () => {
    const clients = [new HttpClient(), new HttpClient()];
    const results = await Promise.all(clients.map((client, i) => client.req("POST", "/api/setup", claimBody(`operator-${i}@example.com`))));
    expect(results.map(r => r.status).sort()).toEqual([201, 409]);
    const winner = results.findIndex(r => r.status === 201);
    const me = await clients[winner]!.req("GET", "/api/auth/me");
    expect(me.json.user).toMatchObject({ email: `operator-${winner}@example.com`, instanceAdmin: true });
    expect(me.json.workspaces).toEqual([{ id: results[winner]!.json.workspaceId, name: "First workspace", role: "owner" }]);
    expect(clients[1 - winner]!.cookie).toBe("");
    for (const table of ["users", "instance_admins", "workspaces", "members", "sessions"]) expect(await count(table)).toBe(1);
    expect((await config()).json).toMatchObject({ setupRequired: false, setupConfigured: false, signupOpen: false });
    expect((await new HttpClient().req("POST", "/api/setup", claimBody())).status).toBe(409);
  });

  it("rolls back the whole claim if membership creation fails and can retry", async () => {
    await env.DB.prepare("CREATE TRIGGER fail_claim BEFORE INSERT ON members BEGIN SELECT RAISE(ABORT, 'test claim failure'); END").run();
    const c = new HttpClient();
    try {
      expect((await c.req("POST", "/api/setup", claimBody())).status).toBe(500);
      expect(c.cookie).toBe("");
      for (const table of ["users", "instance_admins", "workspaces", "members", "sessions"]) expect(await count(table)).toBe(0);
      expect((await config()).json.setupRequired).toBe(true);
    } finally {
      await env.DB.prepare("DROP TRIGGER fail_claim").run();
    }
    await claim(c);
  });
});

describe("instance signup policy", () => {
  it("requires an admin session, audits saves, and keeps passwords and invites working when closed", async () => {
    const { client: admin, workspaceId } = await claim();
    const guest = new HttpClient();
    expect((await guest.req("GET", settings)).status).toBe(401);
    expect((await new HttpClient(await tokenFor(admin)).req("GET", settings)).status).toBe(403);
    expect((await admin.req("PATCH", settings, { signupPolicy: "open" }, { "x-rf": "" })).status).toBe(403);
    expect((await admin.req("PATCH", settings, { signupPolicy: "open" })).status).toBe(200);
    expect((await config()).json.signupOpen).toBe(true);
    const owner = await signup("public-owner@example.com");
    const me = (await owner.req("GET", "/api/auth/me")).json;
    expect(me.user.instanceAdmin).toBe(false);
    expect(me.workspaces).toHaveLength(1);
    expect(me.workspaces[0]).toMatchObject({ role: "owner" });
    expect(me.workspaces[0].id).not.toBe(workspaceId);
    expect((await owner.req("GET", settings)).status).toBe(403);
    expect((await owner.req("PATCH", settings, { signupPolicy: "invite_only" })).status).toBe(403);

    const invite = (await admin.req("POST", `/api/workspaces/${workspaceId}/invites`, { role: "editor" })).json.id;
    expect((await admin.req("PATCH", settings, { signupPolicy: "invite_only" })).status).toBe(200);
    expect((await config()).json.signupOpen).toBe(false);
    expect((await guest.req("POST", "/api/auth/signup", { email: "too-late@example.com", password })).status).toBe(403);
    expect((await owner.req("GET", "/api/auth/me")).json.user.id).toBe(me.user.id);
    expect((await guest.req("POST", "/api/auth/login", { email: me.user.email, password })).status).toBe(200);
    const invited = await signup("invited@example.com", invite);
    expect((await invited.req("GET", "/api/auth/me")).json.workspaces).toEqual([{ id: workspaceId, name: "First workspace", role: "editor" }]);

    const actor = (await admin.req("GET", "/api/auth/me")).json.user.id;
    const audit = (await env.DB.prepare("SELECT actor_user_id, changed_at, old_policy, new_policy FROM instance_policy_audit ORDER BY rowid").all()).results;
    expect(audit).toEqual([
      { actor_user_id: actor, changed_at: expect.any(Number), old_policy: "invite_only", new_policy: "open" },
      { actor_user_id: actor, changed_at: expect.any(Number), old_policy: "open", new_policy: "invite_only" },
    ]);
    await initializeInstance({ ...env, MODE: "cloud", ALLOW_SIGNUP: "true" });
    expect((await admin.req("GET", settings)).json).toEqual({ signupPolicy: "invite_only" });
  });

  it("does not write an account or workspace if policy closes after the initial check", async () => {
    await claim();
    await env.DB.prepare("UPDATE instance_settings SET signup_policy = 'open' WHERE id = 1").run();
    const db = new Proxy(env.DB, {
      get(target, key) {
        if (key === "batch") return async (statements: D1PreparedStatement[]) => {
          await target.prepare("UPDATE instance_settings SET signup_policy = 'invite_only' WHERE id = 1").run();
          return target.batch(statements);
        };
        const value = Reflect.get(target, key);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    await expect(createAccount({ ...env, DB: db }, { email: "stale-signup@example.com", password, verified: false })).rejects.toMatchObject({ status: 403 });
    for (const table of ["users", "workspaces", "members"]) expect(await count(table)).toBe(1);
  });

  it.each([
    { mode: "selfhost", allow: "true", open: true },
    { mode: "cloud", allow: "false", open: true },
    { mode: "selfhost", allow: "false", open: false },
  ])("imports $mode/$allow once, preserving sessions and requiring explicit adoption", async ({ mode, allow, open }) => {
    await env.DB.prepare("UPDATE instance_settings SET setup_completed_at = ?, signup_policy = 'open' WHERE id = 1").bind(Date.now()).run();
    const owner = await signup("legacy-owner@example.com");
    const designee = await signup("legacy-designee@example.com");
    const before = (await designee.req("GET", "/api/auth/me")).json;
    const workspaceId = (await owner.req("GET", "/api/auth/me")).json.workspaces[0].id;
    const invite = (await owner.req("POST", `/api/workspaces/${workspaceId}/invites`, { role: "viewer" })).json.id;
    await env.DB.prepare("DELETE FROM instance_settings").run();
    await initializeInstance({ ...env, MODE: mode, ALLOW_SIGNUP: allow });
    expect((await config()).json).toMatchObject({ setupRequired: false, signupOpen: open });
    const invited = await signup("legacy-invited@example.com", invite);
    expect((await invited.req("GET", "/api/auth/me")).json.workspaces).toMatchObject([{ id: workspaceId, role: "viewer" }]);
    expect((await owner.req("GET", settings)).status).toBe(403);
    expect(await count("instance_admins")).toBe(0);
    const c = new HttpClient();
    expect((await c.req("POST", "/api/setup", claimBody())).status).toBe(409);
    const adoption = { code: env.INSTANCE_ADOPTION_CODE, email: before.user.email };
    expect((await c.req("POST", "/api/setup/adopt", adoption, { "x-rf": "" })).status).toBe(403);
    expect((await c.req("POST", "/api/setup/adopt", { ...adoption, code: env.INSTANCE_SETUP_CODE })).status).toBe(403);
    expect((await c.req("POST", "/api/setup/adopt", adoption)).status).toBe(200);
    expect(c.cookie).toBe("");
    expect((await designee.req("GET", settings)).status).toBe(200);
    expect((await designee.req("GET", "/api/auth/me")).json).toEqual({ ...before, user: { ...before.user, instanceAdmin: true } });
    expect((await c.req("POST", "/api/setup/adopt", { ...adoption, email: "legacy-owner@example.com" })).status).toBe(409);
    expect((await owner.req("GET", settings)).status).toBe(403);
  });
});
