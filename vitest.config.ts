import { defineConfig } from "vitest/config";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";

// Never point destructive storage tests at a developer's normal bucket.
const storage = Object.fromEntries(["S3_ENDPOINT", "S3_BUCKET", "S3_REGION", "S3_ACCESS_KEY_ID", "S3_SECRET_ACCESS_KEY"].map(key => [key, process.env[`TEST_${key}`] ?? ""]));

export default defineConfig({
  test: {
    projects: [
      { test: { name: "unit", include: ["test/unit/**/*.test.ts"], environment: "node" } },
      {
        plugins: [
          cloudflareTest(async () => ({
            wrangler: { configPath: "./wrangler.jsonc" },
            // Bindings here win over .dev.vars, so a developer's local settings (test hosting, mail) do not reach the tests.
            miniflare: {
              bindings: { ...storage, BENCH_TOKEN: "vitest-only-benchmark", OPERATION_LOGS: "", RECOVERY_MODE: "", RECOVERY_TOKEN: "", RECOVERY_PROMOTE: "", OIDC_ISSUER: "", OIDC_CLIENT_ID: "", OIDC_CLIENT_SECRET: "", OIDC_MFA_ACR: "", TEST_MIGRATIONS: await readD1Migrations("./migrations"), MODE: "selfhost", INSTANCE_SETUP_CODE: "vitest-instance-setup-code-not-for-production", INSTANCE_ADOPTION_CODE: "vitest-admin-adoption-code-not-for-production", SECRET_KEY: "vitest-secret-key", AUTOMATION_ALLOW_PRIVATE: "false", DEV_TEST_HOSTING: "false", MAIL_PROVIDER: "" },
            },
          })),
        ],
        // Integration tests make many requests; 20 s keeps them from timing out on a busy machine.
        test: { name: "worker", include: ["test/worker/**/*.test.ts"], setupFiles: ["test/worker/setup.ts"], testTimeout: 20_000 },
      },
    ],
  },
});
