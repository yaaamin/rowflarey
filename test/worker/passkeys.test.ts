import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import worker from "../../src/worker/index";
import { HttpClient, signup } from "./helpers";

// ---------- a software authenticator: ES256 keys, "none" attestation ----------

const enc = new TextEncoder();
const concat = (...parts: (Uint8Array | number[])[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let i = 0;
  for (const p of parts) { out.set(p, i); i += p.length; }
  return out;
};
const b64u = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64u = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), c => c.charCodeAt(0));
const sha = async (data: Uint8Array) => new Uint8Array(await crypto.subtle.digest("SHA-256", data));

function cbor(value: unknown): Uint8Array {
  const head = (major: number, n: number) => n < 24 ? [major << 5 | n] : n < 256 ? [major << 5 | 24, n] : [major << 5 | 25, n >> 8, n & 255];
  if (typeof value === "number") return Uint8Array.from(value >= 0 ? head(0, value) : head(1, -1 - value));
  if (typeof value === "string") { const b = enc.encode(value); return concat(head(3, b.length), b); }
  if (value instanceof Uint8Array) return concat(head(2, value.length), value);
  if (value instanceof Map) return concat(head(5, value.size), ...[...value].flatMap(([k, v]) => [cbor(k), cbor(v)]));
  throw new Error("Unsupported CBOR value");
}

/** WebCrypto signs ECDSA as r||s; WebAuthn wants ASN.1 DER. */
function der(raw: Uint8Array) {
  const int = (b: Uint8Array) => {
    let i = 0;
    while (i < b.length - 1 && b[i] === 0) i++;
    const v = b[i] & 0x80 ? concat([0], b.slice(i)) : b.slice(i);
    return concat([0x02, v.length], v);
  };
  const r = int(raw.slice(0, 32)), s = int(raw.slice(32));
  return concat([0x30, r.length + s.length], r, s);
}

class Authenticator {
  id = crypto.getRandomValues(new Uint8Array(16));
  counter = 0;
  userHandle = "";
  private constructor(private keys: CryptoKeyPair) {}
  static async create() {
    return new Authenticator(await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]) as CryptoKeyPair);
  }
  get credentialId() { return b64u(this.id); }

  async register(options: any, origin = "https://app.test") {
    this.userHandle = options.user.id;
    const jwk = await crypto.subtle.exportKey("jwk", this.keys.publicKey);
    const cose = cbor(new Map<number, unknown>([[1, 2], [3, -7], [-1, 1], [-2, unb64u(jwk.x!)], [-3, unb64u(jwk.y!)]]));
    const authData = concat(await sha(enc.encode(options.rp.id)), [0x45], [0, 0, 0, 0], new Uint8Array(16), [0, this.id.length], this.id, cose);
    const clientData = enc.encode(JSON.stringify({ type: "webauthn.create", challenge: options.challenge, origin, crossOrigin: false }));
    const attestationObject = cbor(new Map<string, unknown>([["fmt", "none"], ["attStmt", new Map()], ["authData", authData]]));
    return {
      id: this.credentialId, rawId: this.credentialId, type: "public-key", clientExtensionResults: {}, authenticatorAttachment: "platform",
      response: { clientDataJSON: b64u(clientData), attestationObject: b64u(attestationObject), transports: ["internal"] },
    };
  }

  async assert(options: any, { origin = "https://app.test", counter = ++this.counter } = {}) {
    const authData = concat(await sha(enc.encode(options.rpId)), [0x05], [counter >>> 24, (counter >> 16) & 255, (counter >> 8) & 255, counter & 255]);
    const clientData = enc.encode(JSON.stringify({ type: "webauthn.get", challenge: options.challenge, origin, crossOrigin: false }));
    const signed = concat(authData, await sha(clientData));
    const signature = der(new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, this.keys.privateKey, signed)));
    return {
      id: this.credentialId, rawId: this.credentialId, type: "public-key", clientExtensionResults: {}, authenticatorAttachment: "platform",
      response: { clientDataJSON: b64u(clientData), authenticatorData: b64u(authData), signature: b64u(signature), userHandle: this.userHandle },
    };
  }
}

// ---------- helpers ----------

async function withPasskey(email: string) {
  const c = await signup(email);
  const key = await Authenticator.create();
  const options = await c.req("POST", "/api/auth/passkeys/register/options", { credential: "correct horse" });
  expect(options.status).toBe(200);
  const added = await c.req("POST", "/api/auth/passkeys/register", { response: await key.register(options.json), name: "Test key" });
  expect(added.status).toBe(201);
  return { c, key };
}

async function passkeyLogin(key: Authenticator, opts: { origin?: string; invite?: string } = {}) {
  const c = new HttpClient();
  const options = await c.req("POST", "/api/auth/passkeys/login/options", {});
  expect(options.status).toBe(200);
  const response = await key.assert(options.json, { origin: opts.origin });
  const r = await c.req("POST", "/api/auth/passkeys/login/verify", { response, invite: opts.invite });
  return { c, r, response };
}

async function callWith(bindings: object, path: string, method = "GET", body?: unknown) {
  const ctx = createExecutionContext();
  const res = await worker.fetch(new Request("https://app.test" + path, {
    method, headers: { "x-rf": "1", "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body),
  }), { ...env, ...bindings } as typeof env, ctx);
  await waitOnExecutionContext(ctx);
  return { status: res.status, json: await res.json().catch(() => null) as any };
}

// ---------- tests ----------

describe("passkeys", () => {
  it("signs in with a registered passkey, without an email or password", async () => {
    const { c, key } = await withPasskey("pk-login@example.com");
    const list = await c.req("GET", "/api/auth/passkeys");
    expect(list.json.passkeys).toMatchObject([{ id: key.credentialId, name: "Test key" }]);
    expect(list.json).toMatchObject({ password: true, method: "password" });

    const { c: fresh, r } = await passkeyLogin(key);
    expect(r.status).toBe(200);
    const me = await fresh.req("GET", "/api/auth/me");
    expect(me.json.user).toMatchObject({ email: "pk-login@example.com", passkeyPrompt: false });
  });

  it("asks password sign-ins to add a passkey until one exists, and 'Not now' hides the prompt", async () => {
    const c = await signup("pk-prompt@example.com");
    expect((await c.req("GET", "/api/auth/me")).json.user.passkeyPrompt).toBe(true);
    expect((await c.req("POST", "/api/auth/passkeys/prompt/snooze", {})).status).toBe(200);
    expect((await c.req("GET", "/api/auth/me")).json.user.passkeyPrompt).toBe(false);

    const other = await signup("pk-prompt-2@example.com");
    const key = await Authenticator.create();
    const options = await other.req("POST", "/api/auth/passkeys/register/options", { credential: "correct horse" });
    await other.req("POST", "/api/auth/passkeys/register", { response: await key.register(options.json) });
    expect((await other.req("GET", "/api/auth/me")).json.user.passkeyPrompt).toBe(false);
  });

  it("needs the current password before adding a passkey", async () => {
    const c = await signup("pk-proof@example.com");
    expect((await c.req("POST", "/api/auth/passkeys/register/options", { credential: "wrong password" })).status).toBe(403);
    expect((await c.req("POST", "/api/auth/passkeys/register/options", { credential: "passkey" })).status).toBe(403);
    // Registering without options issued to this session fails.
    const key = await Authenticator.create();
    const forged = await key.register({ rp: { id: "app.test" }, user: { id: "eA" }, challenge: b64u(crypto.getRandomValues(new Uint8Array(32))) });
    expect((await c.req("POST", "/api/auth/passkeys/register", { response: forged })).status).toBe(400);
  });

  it("refuses a replayed assertion, another origin and an unknown passkey", async () => {
    const { key } = await withPasskey("pk-replay@example.com");
    const { r, response } = await passkeyLogin(key);
    expect(r.status).toBe(200);
    const again = await new HttpClient().req("POST", "/api/auth/passkeys/login/verify", { response });
    expect(again.status).toBe(400);

    expect((await passkeyLogin(key, { origin: "https://evil.test" })).r.status).toBe(400);
    expect((await passkeyLogin(await Authenticator.create())).r.status).toBe(400);
  });

  it("refuses a counter that goes backwards", async () => {
    const { key } = await withPasskey("pk-counter@example.com");
    expect((await passkeyLogin(key)).r.status).toBe(200);
    const c = new HttpClient();
    const options = await c.req("POST", "/api/auth/passkeys/login/options", {});
    const stale = await key.assert(options.json, { counter: 1 });
    expect((await c.req("POST", "/api/auth/passkeys/login/verify", { response: stale })).status).toBe(400);
  });

  it("does not sign in a suspended account", async () => {
    const { c, key } = await withPasskey("pk-suspended@example.com");
    const id = (await c.req("GET", "/api/auth/me")).json.user.id;
    await env.DB.prepare("INSERT INTO suspended_accounts (user_id, suspended_at) VALUES (?, ?)").bind(id, Date.now()).run();
    expect((await passkeyLogin(key)).r.status).toBe(403);
  });

  it("a passkey confirmation stands in for the password for five minutes", async () => {
    const { c, key } = await withPasskey("pk-confirm@example.com");
    expect((await c.req("POST", "/api/auth/passkeys/register/options", { credential: "passkey" })).status).toBe(403);
    const options = await c.req("POST", "/api/auth/passkeys/confirm/options", {});
    expect(options.json.allowCredentials).toMatchObject([{ id: key.credentialId }]);
    expect((await c.req("POST", "/api/auth/passkeys/confirm", { response: await key.assert(options.json) })).status).toBe(200);
    const second = await Authenticator.create();
    const reg = await c.req("POST", "/api/auth/passkeys/register/options", { credential: "passkey" });
    expect(reg.status).toBe(200);
    expect(reg.json.excludeCredentials).toMatchObject([{ id: key.credentialId }]);
    expect((await c.req("POST", "/api/auth/passkeys/register", { response: await second.register(reg.json) })).status).toBe(201);

    // The confirmation belongs to this session only.
    const { c: other } = await passkeyLogin(key);
    expect((await other.req("POST", "/api/auth/passkeys/register/options", { credential: "passkey" })).status).toBe(403);
  });

  it("renames and removes only the account's own passkeys", async () => {
    const { c, key } = await withPasskey("pk-manage@example.com");
    const stranger = await signup("pk-stranger@example.com");
    const path = `/api/auth/passkeys/${encodeURIComponent(key.credentialId)}`;
    expect((await stranger.req("PATCH", path, { name: "Mine" })).status).toBe(404);
    expect((await stranger.req("DELETE", path)).status).toBe(404);
    expect((await c.req("PATCH", path, { name: "Laptop" })).status).toBe(200);
    expect((await c.req("GET", "/api/auth/passkeys")).json.passkeys[0].name).toBe("Laptop");
    expect((await c.req("DELETE", path)).status).toBe(200);
    expect((await passkeyLogin(key)).r.status).toBe(400);
  });

  it("accepts an invite while signing in", async () => {
    const owner = await signup("pk-owner@example.com");
    const ws = (await owner.req("GET", "/api/auth/me")).json.workspaces[0].id;
    const invite = (await owner.req("POST", `/api/workspaces/${ws}/invites`, { role: "editor" })).json.id;
    const { key } = await withPasskey("pk-invitee@example.com");
    const { c, r } = await passkeyLogin(key, { invite });
    expect(r.status).toBe(200);
    expect((await c.req("GET", "/api/auth/me")).json.workspaces.map((w: { id: string }) => w.id)).toContain(ws);
  });

  it("API tokens cannot manage passkeys", async () => {
    const { c } = await withPasskey("pk-token@example.com");
    const token = (await c.req("POST", "/api/tokens", { name: "t" })).json.token;
    expect((await new HttpClient(token).req("GET", "/api/auth/passkeys")).status).toBe(403);
  });

  it("is absent where the deployment enforces OpenID Connect", async () => {
    const strong = { OIDC_ISSUER: "https://idp.example.com", OIDC_CLIENT_ID: "client", OIDC_CLIENT_SECRET: "secret" };
    expect((await callWith(strong, "/api/config")).json.passkeys).toBeUndefined();
    expect((await callWith(strong, "/api/auth/passkeys/login/options", "POST", {})).status).toBe(404);
    expect((await callWith({}, "/api/config")).json.passkeys).toBe(true);
  });
});
