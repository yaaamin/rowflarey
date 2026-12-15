import { env } from "cloudflare:test";
import { afterEach, expect, it, vi } from "vitest";
import { attachments, deleteBaseFiles } from "../../src/worker/attachments";

function store() {
  return attachments({
    ...env,
    S3_ENDPOINT: "https://objects.example.test",
    S3_BUCKET: "test-bucket",
    S3_REGION: "us-east-1",
    S3_ACCESS_KEY_ID: "test-key",
    S3_SECRET_ACCESS_KEY: "fixture-secret",
  });
}

afterEach(() => { vi.restoreAllMocks(); });

it("signs paginated requests, preserves opaque cursors and refuses keys outside the base", async () => {
  const requests: Request[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async input => {
    const request = input as Request;
    requests.push(request);
    const url = new URL(request.url);
    if (request.method === "POST") {
      expect(request.headers.get("content-md5")).toBeTruthy();
      expect(await request.text()).toContain("<Key>base/att/a b.png</Key>");
      return new Response("<DeleteResult><Deleted><Key>base/att/a b.png</Key></Deleted></DeleteResult>");
    }
    const page = url.searchParams.has("continuation-token")
      ? "<IsTruncated>false</IsTruncated><Contents><Key>other/att/a.png</Key></Contents>"
      : "<IsTruncated>true</IsTruncated><NextContinuationToken>+/=</NextContinuationToken><Contents><Key>base/att/a b.png</Key></Contents>";
    return new Response(`<ListBucketResult>${page}</ListBucketResult>`);
  });
  await expect(deleteBaseFiles(store(), "base")).rejects.toThrow("Unexpected attachment prefix");
  expect(requests.map(r => r.method)).toEqual(["GET", "POST", "GET"]);
  expect(new URL(requests[2].url).searchParams.get("continuation-token")).toBe("+/=");
  for (const request of requests) {
    expect(request.headers.get("authorization")).toMatch(/^AWS4-HMAC-SHA256 Credential=test-key\//);
    expect(request.redirect).toBe("manual");
    expect(new URL(request.url).pathname).toBe("/test-bucket");
  }
});

it("rejects partial batch deletion even when the provider returns HTTP 200", async () => {
  vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("<DeleteResult><Deleted><Key>base/a</Key></Deleted><Error><Key>base/b</Key><Code>AccessDenied</Code></Error></DeleteResult>"));
  await expect(store().delete(["base/a", "base/b"])).rejects.toThrow();
});

it("aborts a failed multipart upload without retrying the consumed stream", async () => {
  const calls: string[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async input => {
    const request = input as Request;
    calls.push(request.method);
    if (request.method === "POST") return new Response("<InitiateMultipartUploadResult><UploadId>test-id</UploadId></InitiateMultipartUploadResult>");
    expect(new URL(request.url).searchParams.get("uploadId")).toBe("test-id");
    if (request.method === "DELETE") return new Response(null, { status: 204 });
    await request.body?.cancel();
    return new Response("provider error", { status: 503 });
  });
  const body = new Response(new Uint8Array(5 * 1024 * 1024 + 1)).body!;
  await expect(store().put("base/att/video.mp4", body, "video/mp4")).rejects.toThrow("S3 PUT failed");
  expect(calls).toEqual(["POST", "PUT", "DELETE"]);
});
