import { Window } from "happy-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { scalarHtml, scalarScript } from "../../src/worker/api-docs-ui";

const windows: Window[] = [];
afterEach(async () => { await Promise.all(windows.splice(0).map(w => w.happyDOM.close())); });

function harness(url = "https://app.test/scalar", bases = [{ id: "appOne", name: "Private base" }]) {
  const w = new Window({ url });
  windows.push(w);
  // No network scripts: exercise the wrapper with Scalar's documented mounting interface.
  w.document.write(scalarHtml.replace(/<script[\s\S]*?<\/script>/g, ""));
  Object.assign(w, { Request, Response, Headers, AbortController });
  const mounts: any[] = [];
  const destroy = vi.fn();
  (w as any).Scalar = { createApiReference: vi.fn((_root, config) => { mounts.push(config); return { destroy }; }) };
  const fetch = vi.fn(async (req: Request) => {
    const path = new URL(req.url).pathname;
    if (path === "/api/v1/bases") return Response.json({ bases });
    if (path === "/openapi.json") return Response.json({ openapi: "3.1.0", info: { title: "Generic" }, paths: {} });
    if (path.endsWith("/openapi.json")) return Response.json({ openapi: "3.1.0", info: { title: "Private tables" }, paths: {} });
    return Response.json({ records: [] });
  });
  (w as any).fetch = fetch;
  const el = (id: string) => w.document.getElementById(id)! as any;
  const change = (id: string, value: string) => { el(id).value = value; el(id).dispatchEvent(new w.Event("change")); };
  w.eval(scalarScript);
  return { w, fetch, mounts, destroy, el, change };
}

const settled = async (h: ReturnType<typeof harness>) => vi.waitFor(() => expect(h.mounts.length).toBeGreaterThan(0));

describe("Scalar live reference wrapper", () => {
  it("loads session bases and a deep-linked private document without embedding credentials", async () => {
    const h = harness("https://app.test/scalar?base=appOne&fieldKeys=ids");
    await settled(h);
    expect(h.el("base").value).toBe("appOne");
    expect(h.mounts[0].content.info.title).toBe("Private tables");
    expect(h.fetch.mock.calls[1][0].url).toContain("/api/bases/appOne/openapi.json?fieldKeys=ids");
    expect(h.mounts[0]).toMatchObject({ persistAuth: false, proxyUrl: "", telemetry: false, baseServerURL: "https://app.test" });
    await h.mounts[0].customFetch("https://app.test/api/v1/appOne/tblOne", { method: "POST", body: '{"fields":{}}' });
    const request = h.fetch.mock.calls.at(-1)![0];
    expect(request.headers.get("x-rf")).toBe("1");
    expect(request.credentials).toBe("same-origin");
    expect(request.redirect).toBe("error");
    expect(await request.text()).toBe('{"fields":{}}');
  });

  it("connects a token in memory, omits cookies, and blocks external requests", async () => {
    const h = harness();
    await settled(h);
    h.el("token").value = "rf_secret";
    h.el("token").dispatchEvent(new h.w.Event("input"));
    expect(h.destroy).toHaveBeenCalled();
    expect(h.el("base").disabled).toBe(true);
    h.el("credentials").dispatchEvent(new h.w.Event("submit", { cancelable: true }));
    await vi.waitFor(() => expect(h.el("base").disabled).toBe(false));
    expect(h.el("token").value).toBe("");
    h.change("base", "appOne");
    await vi.waitFor(() => expect(h.mounts.at(-1).content.info.title).toBe("Private tables"));
    const config = h.mounts.at(-1);
    expect(JSON.stringify(config)).not.toContain("rf_secret");
    await config.customFetch(new Request("https://app.test/api/v1/appOne/tblOne", { method: "POST", body: "{}" }));
    const req = h.fetch.mock.calls.at(-1)![0];
    expect(req.headers.get("Authorization")).toBe("Bearer rf_secret");
    expect(req.credentials).toBe("omit");
    expect(req.headers.has("x-rf")).toBe(false);
    expect(h.w.location.href).not.toContain("rf_secret");
    expect(h.w.localStorage.length).toBe(0);
    await expect(config.customFetch("https://outside.test/steal")).rejects.toThrow("Only requests to this Rowflarey instance");
    h.el("session").click();
    await vi.waitFor(() => expect(h.mounts.at(-1)).not.toBe(config));
    await expect(config.customFetch("https://app.test/api/v1/bases")).rejects.toThrow("reference has changed");
    const lastBasesRequest = h.fetch.mock.calls.map(([r]) => r).filter(r => r.url.endsWith("/api/v1/bases")).at(-1)!;
    expect(lastBasesRequest.headers.has("Authorization")).toBe(false);
  });

  it("clears stale metadata on access loss and ignores delayed schema fetches", async () => {
    const h = harness();
    await settled(h);
    let resolve: (response: Response) => void = () => {};
    const previous = h.fetch.getMockImplementation()!;
    h.fetch.mockImplementation(async req => req.url.includes("/api/bases/appOne/") ? new Promise<Response>(r => { resolve = r; }) : previous(req));
    h.change("base", "appOne");
    const previousMountCount = h.mounts.length;
    h.change("base", "");
    await vi.waitFor(() => expect(h.mounts.length).toBe(previousMountCount + 1));
    resolve(Response.json({ info: { title: "Stale private schema" } }));
    await new Promise(r => setTimeout(r, 10));
    expect(h.mounts.at(-1).content.info.title).toBe("Generic");
    const oldConfig = h.mounts.at(-1);
    h.fetch.mockImplementation(async () => Response.json({ error: "Denied" }, { status: 403 }));
    await oldConfig.customFetch("https://app.test/api/v1/bases");
    expect(h.el("base").disabled).toBe(true);
    expect(h.el("status").textContent).toContain("access was denied");
    expect(h.el("reference").childNodes.length).toBe(0);
  });

  it("keeps untrusted names as text and handles an anonymous/empty reference", async () => {
    const h = harness("https://app.test/scalar", [{ id: "appOne", name: '<img src=x onerror="alert(1)">' }]);
    await settled(h);
    expect(h.el("base").querySelector("img")).toBeNull();
    expect(h.el("base").options[1].textContent).toContain("<img");
    const empty = harness("https://app.test/scalar", []);
    await settled(empty);
    expect(empty.el("status").textContent).toContain("No accessible bases");
  });
});
