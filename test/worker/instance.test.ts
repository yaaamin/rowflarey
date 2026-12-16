import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { attachments } from "../../src/worker/attachments";
import { setMailerForTests, type AccountMail } from "../../src/worker/account-mail";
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
    env.DB.prepare("DELETE FROM instance_storage"),
    env.DB.prepare("DELETE FROM instance_auth"),
    env.DB.prepare("DELETE FROM instance_auth_audit"),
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

describe("instance authentication", () => {
  const path = "/api/admin/instance/authentication";
  const sent: AccountMail[] = [];
  // Use the same Worker module as the test mailer rather than SELF's separate module.
  class AuthClient extends HttpClient {
    override async req(method: string, url: string, body?: unknown) {
      const ctx = createExecutionContext();
      const res = await worker.fetch(new Request(`https://app.test${url}`, {
        method, headers: { "x-rf": "1", "content-type": "application/json", cookie: this.cookie },
        body: body === undefined ? undefined : JSON.stringify(body),
      }), { ...env, APP_URL: "https://app.test" }, ctx);
      await waitOnExecutionContext(ctx);
      this.cookie = res.headers.get("set-cookie")?.split(";")[0] ?? this.cookie;
      return { status: res.status, json: await res.json<any>(), headers: res.headers };
    }
  }
  beforeEach(() => {
    sent.length = 0;
    setMailerForTests(async message => { sent.push(message); });
  });
  afterEach(() => setMailerForTests(undefined));

  it("protects attachment settings, tests S3 before saving and never returns keys", async () => {
    const url = "/api/admin/instance/storage";
    const { client } = await claim(new AuthClient());
    expect((await new HttpClient().req("GET", url)).status).toBe(401);
    expect((await new HttpClient(await tokenFor(client)).req("GET", url)).status).toBe(403);
    const initial = await client.req("GET", url);
    if (env.S3_ENDPOINT) {
      expect(initial.json.locked).toBe(true);
      expect((await client.req("POST", url, {})).status).toBe(403);
      return;
    }
    const visible = { endpoint: "https://objects.example.test", region: "auto", bucket: "test-bucket" };
    const settings = { ...visible, accessKey: "test-key", secret: "fixture-secret" };
    const body = { revision: "", credential: password, settings };
    expect((await client.req("POST", url, { ...body, credential: "wrong" })).status).toBe(403);
    expect((await client.req("POST", url, { ...body, settings: { ...settings, endpoint: "https://localhost" } })).status).toBe(400);
    const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response(null, { status: 403 }))
      .mockImplementation(async () => new Response("<ListBucketResult><IsTruncated>false</IsTruncated></ListBucketResult>"));
    try {
      expect((await client.req("POST", url, body)).status).toBe(400);
      expect(await count("instance_storage")).toBe(0);
      const result = await client.req("POST", url, body);
      expect(result.status).toBe(200);
      const read = await client.req("GET", url);
      expect(read.json.settings).toEqual(visible);
      const stored = await env.DB.prepare("SELECT secret_enc FROM instance_storage").first();
      for (const key of [settings.accessKey, settings.secret]) expect(JSON.stringify([stored, read.json, result.json])).not.toContain(key);
      await attachments(env).list("base/");
      expect((fetch.mock.calls.at(-1)![0] as Request).url).toContain("objects.example.test/test-bucket");
      expect((await client.req("POST", url, { ...body, settings: null })).status).toBe(409);
      expect((await client.req("POST", url, { ...body, settings: null, revision: result.json.revision })).status).toBe(200);
      expect((await client.req("GET", url)).json.settings).toBeNull();
    } finally {
      fetch.mockRestore();
    }
  });

  it("requires a session, fresh password and a usable local method", async () => {
    const { client } = await claim();
    expect((await new HttpClient().req("GET", path)).status).toBe(401);
    expect((await new HttpClient(await tokenFor(client)).req("GET", path)).status).toBe(403);
    const { settings } = (await client.req("GET", path)).json;
    const input = { ...settings, credential: password, mailSecret: "" };
    expect((await client.req("POST", `${path}/draft`, { ...input, credential: "incorrect" })).status).toBe(403);
    expect((await client.req("POST", `${path}/draft`, { ...input, password: false })).status).toBe(400);
    expect((await client.req("POST", `${path}/draft`, { ...input, mail: "off", code: true })).status).toBe(400);
    expect(await count("instance_auth")).toBe(0);
  });

  it("shows separate connector buttons without exposing secrets and rejects incomplete tests", async () => {
    const { client } = await claim(new AuthClient());
    const { settings } = (await client.req("GET", path)).json;
    const connectors = [
      { id: crypto.randomUUID(), kind: "google", label: "Google", issuer: "https://accounts.google.com", client: "google-id", clientSecret: "secret-google", acr: "" },
      { id: crypto.randomUUID(), kind: "microsoft", label: "Microsoft", issuer: `https://login.microsoftonline.com/${crypto.randomUUID()}/v2.0`, client: "ms-id", clientSecret: "secret-ms", acr: "" },
    ];
    const input = { ...settings, credential: password, mail: "off", mailSecret: "", connectors };
    const draft = await client.req("POST", `${path}/draft`, input);
    expect(draft.json.tests).toEqual(connectors.map(c => c.id));
    const activate = () => client.req("POST", `${path}/activate`, { id: draft.json.id, token: "" });
    expect((await activate()).status).toBe(400);
    // Simulate each successful callback independently. One proof cannot activate the other.
    await env.DB.prepare("UPDATE instance_auth_drafts SET oidc_verified=oidc_verified & ~2").run();
    expect((await activate()).status).toBe(400);
    await env.DB.prepare("UPDATE instance_auth_drafts SET oidc_verified=oidc_verified & ~4").run();
    expect((await activate()).status).toBe(200);
    const options = (await config()).json.signInOptions;
    expect(options.map((item: {url: string}) => item.url)).toEqual(connectors.map(c => `/api/auth/oidc/start?connector=${c.id}`));
    const metadata = JSON.stringify([options, (await client.req("GET", path)).json]);
    for (const item of connectors) expect(metadata).not.toContain(item.clientSecret);
  });

  it("tests delivery before enabling both methods and never returns provider secrets", async () => {
    const { client } = await claim(new AuthClient());
    const { settings } = (await client.req("GET", path)).json;
    const input = { ...settings, code: true, credential: password, mail: "resend", from: "mail@example.com", mailSecret: "private-key-example" };
    const draft = await client.req("POST", `${path}/draft`, input);
    expect(draft.status).toBe(200);
    expect(draft.json.testMail).toBe(true);
    const id = draft.json.id;
    expect((await client.req("POST", `${path}/activate`, { id, token: "wrong" })).status).toBe(400);
    expect((await config()).json.allowCode).toBeFalsy();
    const token = sent[0].body.split(": ").pop();
    expect((await client.req("POST", `${path}/activate`, { id, token })).status).toBe(200);
    expect((await client.req("POST", `${path}/activate`, { id, token })).status).toBe(409);
    expect((await config()).json).toMatchObject({ emailAuth: "password", allowCode: true });
    expect(await count("instance_auth_audit")).toBe(1);
    expect(JSON.stringify((await client.req("GET", path)).json)).not.toContain(input.mailSecret);
    expect(await env.DB.prepare("SELECT secret_enc FROM instance_auth").first<string>("secret_enc")).not.toContain(input.mailSecret);
    const email = claimBody().email;
    expect((await new HttpClient().req("POST", "/api/auth/login", { email, password })).status).toBe(200);
    const other = new AuthClient();
    expect((await other.req("POST", "/api/auth/code", { email })).status).toBe(200);
    const code = sent[1].body.match(/\b\d{6}\b/)![0];
    expect((await other.req("POST", "/api/auth/code/verify", { email, code })).status).toBe(200);
    expect((await other.req("GET", path)).status).toBe(200);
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
