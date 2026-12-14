# Make jobs resumable and dependency-aware

Status: Awaiting user validation
Phase: 3
Blocked by: 06

Implement [job semantics](../../../docs/adr/0009-background-jobs.md). Interrupt a bulk update after its first batch. Confirm later matching records remain untouched, changed permissions stop writes and retries do not duplicate committed changes. Check formula progress, delayed automation and consistent export behavior. Exercise ambiguous HTTP or email delivery without unconditional redelivery.

## Implementation

- `src/worker/base/jobs.ts` saves the original selection, record revisions, progress, cancellation and retry deadlines. `src/worker/base-do.ts` checks session authority before each bulk batch. The [architecture](../../../docs/architecture.md#bulk-updates) documents the browser endpoints.
- `src/worker/base/store.ts` commits maintenance progress with writes, tracks stale dependencies across tables and blocks partial CSV exports. `src/web/base/BasePage.tsx` shows stale fields and progress.
- `src/worker/auto/` delays dependent conditions, checkpoints record steps transactionally and records delivery intent before external writes. `src/worker/ai/engine.ts` checks input revisions before accepting answers.
- `test/worker/jobs.test.ts` and the automation engine and executor tests cover job recovery and uncertain delivery.

## Pending user checks

No checks have run for this issue.

1. Run `bun run typecheck`, `bun run test:worker test/worker/jobs.test.ts`, `bun run test` and `bun run build`.
2. Submit a filtered update for more than 100 records. Stop after one batch, change and delete pending records, add another matching record and restart. Compare the job counts with the stored values. Repeat after cancelling or revoking the submitting session.
3. Change a formula in a table with more than 2,000 records. Inspect stale fields and progress on desktop and mobile. Verify that the app refuses CSV export and delays dependent runs until completion.
4. With test providers, interrupt a POST and an email after dispatch. Check the run history and verify that neither action repeats. Edit an AI input during a pending call and verify that the old answer cannot replace the new result.
5. Repeat alarm recovery on Cloudflare and self-hosted workerd.
