import { Hono } from "hono";
import { z } from "zod";
import type { StorageEditor } from "../shared/instance-storage";
import { HttpError, type Vars } from "./access";
import type { Env } from "./env";
import { requireInstanceAdmin } from "./instance";
import { confirmIdentity, proofMethod, publicHost } from "./instance-auth";
import { deploymentS3, savedStorage, s3Store } from "./s3";
import { encryptSecret } from "./secrets";

const text = z.string().trim().min(1).max(512).regex(/^\S+$/);
const input = z.strictObject({
  revision: z.union([z.literal(""), z.uuid()]), credential: z.string().max(1024),
  settings: z.strictObject({
    endpoint: text.refine(value => {
      if (!URL.canParse(value)) return false;
      const url = new URL(value);
      return url.protocol === "https:" && publicHost(url.hostname) &&
        (value === url.origin || value === url.origin + "/");
    }),
    bucket: text.max(63).regex(/^[a-z0-9][a-z0-9.-]*[a-z0-9]$/),
    region: text.regex(/^[\w-]+$/), accessKey: text, secret: text,
  }).nullable(),
});

export const storageSettings = new Hono<{ Bindings: Env; Variables: Vars }>();
storageSettings.use("*", async (c, next) => {
  c.header("Cache-Control", "private, no-store");
  await requireInstanceAdmin(c);
  await next();
});

storageSettings.get("/", async c => {
  const locked = deploymentS3(c.env);
  const hasKey = !!c.env.SECRET_KEY;
  const saved = !locked && hasKey ? await savedStorage(c.env) : null;
  const s = saved?.settings;
  const editor: StorageEditor = {
    locked, hasKey, revision: saved?.revision ?? "",
    credential: (await proofMethod(c.env, c.get("user")!.id)).method,
    settings: s ? { endpoint: s.S3_ENDPOINT, bucket: s.S3_BUCKET, region: s.S3_REGION } : null,
  };
  return c.json(editor);
});

storageSettings.post("/", async c => {
  const env = c.env;
  if (deploymentS3(env) || !env.SECRET_KEY) throw new HttpError(403, "Storage settings are deployment controlled.");
  const parsed = input.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) throw new HttpError(400, "Check the public HTTPS endpoint, bucket, region and credentials.");
  const { settings, credential, revision } = parsed.data;
  await confirmIdentity(c, credential);
  const conflict = () => new HttpError(409, "Storage settings changed. Reload this page.");
  if ((await savedStorage(env)).revision !== revision) throw conflict();
  const next = crypto.randomUUID();
  let sealed: string | null = null;
  if (settings) {
    const config = { S3_ENDPOINT: settings.endpoint, S3_BUCKET: settings.bucket, S3_REGION: settings.region,
      S3_ACCESS_KEY_ID: settings.accessKey, S3_SECRET_ACCESS_KEY: settings.secret };
    try {
      await s3Store({ ...env, ...config }).list("", undefined, 1);
    } catch {
      throw new HttpError(400, "Could not list the bucket. Check the endpoint, region, credentials and ListBucket permission.");
    }
    sealed = await encryptSecret(env.SECRET_KEY, JSON.stringify({ revision: next, ...config }));
  }
  const result = await env.DB.prepare(`INSERT INTO instance_storage (id,revision,secret_enc)
    SELECT 1,?,? WHERE EXISTS (SELECT 1 FROM instance_admins WHERE user_id=?)
    ON CONFLICT(id) DO UPDATE SET revision=excluded.revision,secret_enc=excluded.secret_enc WHERE instance_storage.revision=?`)
    .bind(next, sealed, c.get("user")!.id, revision).run();
  if (!result.meta.changes) throw conflict();
  return c.json({ revision: next });
});
