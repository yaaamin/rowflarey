import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { expect, it, vi } from "vitest";
import worker from "../../src/worker/index";
import { signup } from "./helpers";

it("links a verified provider account and records a redacted login event", async () => {
  const email = "oidc-owner@example.org";
  const local = await signup(email);
  const user = (await local.req("GET", "/api/auth/me")).json.user;
  const issuer = "https://identity.example.org";
  const settings = { ...env, APP_URL: "https://app.test", OIDC_ISSUER: issuer, OIDC_CLIENT_ID: "app", OIDC_CLIENT_SECRET: "fixture" };
  const request = async (path: string, cookie = "") => {
    const ctx = createExecutionContext();
    const response = await worker.fetch(new Request(settings.APP_URL + path, { headers: { cookie } }), settings, ctx);
    await waitOnExecutionContext(ctx);
    return response;
  };
  const { publicKey, privateKey } = await generateKeyPair("ES256");
  const key = await exportJWK(publicKey);
  let nonce = "";
  const provider = vi.spyOn(globalThis, "fetch").mockImplementation(async input => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.origin !== issuer) throw new Error("Unexpected provider origin");
    if (url.pathname === "/.well-known/openid-configuration") return Response.json({
      issuer, authorization_endpoint: `${issuer}/authorize`, token_endpoint: `${issuer}/token`, jwks_uri: `${issuer}/keys`,
    });
    if (url.pathname === "/keys") return Response.json({ keys: [{ ...key, kid: "fixture" }] });
    if (url.pathname !== "/token") throw new Error("Unexpected provider endpoint");
    const id_token = await new SignJWT({ nonce, email, email_verified: true, amr: ["mfa"], auth_time: Math.floor(Date.now() / 1000) })
      .setProtectedHeader({ alg: "ES256", kid: "fixture" }).setSubject("fixture-user").setIssuer(issuer)
      .setAudience("app").setIssuedAt().setExpirationTime("5m").sign(privateKey);
    return Response.json({ id_token });
  });
  try {
    const me = async (cookie: string) => (await request("/api/auth/me", cookie)).json<{ user: unknown }>();
    expect((await me(local.cookie)).user).toBeNull();
    const start = await request("/api/auth/oidc/start?next=/settings");
    const redirect = new URL(start.headers.get("location")!);
    expect(redirect.searchParams.get("code_challenge_method")).toBe("S256");
    nonce = redirect.searchParams.get("nonce")!;
    const flow = start.headers.get("set-cookie")!.split(";")[0];
    const callback = await request(`/api/auth/oidc/callback?code=fixture&state=${redirect.searchParams.get("state")}`, flow);
    expect(callback.headers.get("location")).toBe("/settings");
    const session = callback.headers.getSetCookie().find(value => value.startsWith("rf_session="))!;
    expect((await me(session.split(";")[0])).user).toMatchObject({ id: user.id, emailVerified: true });
    const event = await env.DB.prepare("SELECT * FROM enterprise_events WHERE actor_id=?").bind(user.id).first();
    expect(event).toEqual({ id: expect.any(String), actor_id: user.id, action: "oidc.login", base_id: null, occurred_at: expect.any(Number) });
  } finally {
    provider.mockRestore();
  }
});
