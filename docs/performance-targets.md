# Performance targets

These are provisional goals, not benchmark results. Keep the current 125,000 record scope until evidence supports a change. See [existing measurements](architecture.md) for the baseline.

| Operation | Target |
| --- | --- |
| First grid window, indexed filter or indexed sort | Under 300 ms each |
| Adjacent window | Under 150 ms |
| Single cell write acknowledgment | Under 200 ms |
| Edit visible in another connected browser | Under 500 ms |
| Local optimistic feedback | Under 50 ms |
| Continuous scrolling | 60 frames per second on a 60 Hz display |
| Additional grid memory above the idle application | Under 150 MB |

Measure durations at the 95th percentile. Measure network operations at the client, local feedback through the first painted update, and remote delivery through the receiving client's paint. Report server time separately. Report peak memory and dropped frames separately from latency.

## Automated Worker measurements

Use an isolated, disposable deployment with no customer data. Set a unique random `BENCH_TOKEN` (at least 16 characters) in the Worker secrets or Docker environment and the operator shell. This enables the entire benchmark API. Never enable it on production. Remove it after the trial. Large fixtures and concurrent waves can consume significant storage, request and CPU budgets; start with smoke and set spending limits first.

Set `BENCH_URL` to an HTTPS origin or `http://127.0.0.1:8787` and `BENCH_PROFILE` to `selfhost` or `cloudflare`. Use a new output directory for every command:

```bash
bun run benchmark results-smoke smoke

# Example only: replace these labels with the deployed runtime and resources.
export BENCH_RUNTIME='workerd <version>' BENCH_RESOURCES='host <CPU/RAM>'
export BENCH_REVISION="$(git rev-parse HEAD)" # only if this is the deployed commit
export BENCH_SIZES=50000 BENCH_TRIALS=20 BENCH_CLIENTS=1
bun run benchmark results-grid matrix
bun run benchmark results-index projection
```

The revision must be a full lowercase commit SHA. Runtime and resource labels appear verbatim in reports; do not put secrets in them. Smoke uses 1,000 tasks, 1,000 projects and two trials. Matrix runs a single table and then a linked fixture with 2,000 **additional** projects at each size. Each task links to one project. The suite checks formula values, lookups, grid order, filters, grouping and revisions. Projection compares two linked fixtures serially, without computed fields, before and after identical score edits. It uses the bounded `/api/_bench/suite` endpoint instead of the manual calls below.

For larger trials, choose comma-separated `BENCH_SIZES` from `1000,50000,125000,1000000`, `BENCH_CLIENTS` from `1,100` (matrix only), and 1–100 `BENCH_TRIALS`. The million-task case is experimental. Each series has one excluded warmup followed by request waves without retries. These are HTTP requests against a synthetic object, **not** authenticated editors. No-op timings are separate. Grid filter and sort results do not establish indexed performance.

Keep `samples.json` and `report.md` together. Review fixture counts, cleanup, failures, client and Worker p95, response sizes, storage and projection counters. Client latency includes reading the body; Worker time surrounds the object call. Neither measures CPU, browser paint, memory, WebSocket delivery or authorization. Collect those separately. A failure stops subsequent runs and attempts cleanup. After interruption or failed cleanup, use the recorded run ID to identify the synthetic objects (`-json`, also `-typed` for projection) and retire the disposable environment.

## Typed projection experiment

Keep one Durable Object per base and the current JSON storage plan. Do not enable a production projection or raise the 125,000 record scope. The [historical measurements](architecture.md) report that expression indexes tripled rows written and recomputation time. They did not measure a separate typed projection. Single-object performance at the targets above remains unverified.

`src/worker/bench.ts` compares two plans for the first 100 IDs plus one lookahead. Both filter on `Score >= 200`, order by descending score and break ties by `ord, id`. The baseline extracts the score from each JSON row. The alternative stores one extra row and one index entry per task. It needs maintenance on score changes, moves, inserts and deletes. The experiment measures score edits only. It does not add writes to production bases.

Use two fresh, isolated benchmark bases per size. Supply `x-bench-token` on every request. Never enable benchmark access on a production deployment.

1. For `base=json50` and `base=typed50`, repeat `/api/_bench/seed?base=json50&n=1000&offset=0&nprojects=2000` with the appropriate base name. Increase `offset` by 1,000 each time until each base has 50,000 tasks. Use identical batch boundaries. Repeat with new names for the other sizes.
2. Call `/api/_bench/projection?base=typed50` once after seeding. Record `after` minus `before` in bytes and `rowsCopied`. Use a fresh base after a failed build. The benchmark does not maintain the projection outside `edit_typed`.
3. Compare `/api/_bench/time?base=json50&name=window_json&trials=20&reps=1` with the same call for `typed50` and `window_typed`. Require identical ordered IDs. Record `rowsRead` and the 95th percentile of `op_ms`. Report `noop_ms` separately.
4. Repeat with `edit_json` and `edit_typed` on their respective bases and the same `salt`. Record `extraRowsWritten`, database bytes and latency. Repeat the read comparison after the edits. Use runtime CPU metrics or a workerd CPU profile for each operation. The HTTP timer measures elapsed time, not CPU.
5. Record the results in [issue 08](../.scratch/modernization/issues/08-windows.md) per runtime. Include any failed sizes. No projection measurements have been recorded yet. This comparison alone does not qualify a higher capacity.

## Qualification procedure

1. Compare 50,000, 125,000 and 1 million records in a single base. Include a single large table and a linked multi-table dataset. Document field counts, payload sizes, link density, formula fan-out and saved indexes.
2. Run simple, filtered, grouped and computation-heavy views with one editor and with 100 active editors in the same base. Record edit rates, concurrent jobs, duration, sample counts, retries and errors. Include unindexed scans as a separate workload.
3. Record runtime version, Cloudflare plan or host resources, browser, network latency and cold versus warm state. Measure rows read and written, request bytes, CPU, storage and recomputation time before and after indexing.
4. Check record order, missing or duplicate rows, authorization and convergence after reconnects. A fast incorrect result fails qualification.
5. Publish results per deployment profile. If an object exceeds storage or execution limits, reduce advertised capacity or reopen [ownership](adr/0003-database-ownership.md). Do not silently partition a base.
