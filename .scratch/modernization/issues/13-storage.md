# Support S3-compatible external storage

Status: Awaiting user validation
Phase: 9
Blocked by: 03

Wrap R2 access across file routes, cleanup, imports and AI reads. Keep native and emulated R2 defaults. Demonstrate identical authorization, range responses, conditional reads, streaming, listing and cleanup against an S3-compatible provider. Retain local operation without external credentials.

## Implementation

`src/worker/attachments.ts` handles attachment reads and cleanup for both providers. `src/worker/s3.ts` signs path style requests, uploads in bounded parts and checks batch deletion results. See [configuration and migration](../../../docs/self-hosting.md#external-attachment-storage).

## Pending validation

1. Leave all `TEST_S3_*` variables unset. Run `bun run test:worker test/worker/attachments.test.ts test/worker/s3.test.ts test/worker/capabilities.test.ts test/worker/view-share.test.ts test/worker/limits.test.ts` against local R2.
2. Create a disposable private bucket. Export `TEST_S3_ENDPOINT`, `TEST_S3_REGION`, `TEST_S3_BUCKET`, `TEST_S3_ACCESS_KEY_ID` and `TEST_S3_SECRET_ACCESS_KEY` in the test process. Repeat the same command. These tests write and delete objects. Remove the bucket and credentials afterward.
3. Compare private and shared file access, range and conditional responses, multipart content, paged lists, prefix isolation, cleanup, Airtable file copies and AI inputs. Record the provider, version and results here.
4. Repeat on Docker and Cloudflare staging with normal deployment settings. Upload a large file, interrupt an upload, retry it, import an Airtable attachment and use it in an AI field. Check that incomplete parts expire and failed deletes remain eligible for retry. Confirm that an unavailable S3 bucket never sends writes to R2.

No checks or provider trials have run yet.
