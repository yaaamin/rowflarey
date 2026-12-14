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

## Qualification procedure

1. Compare 50,000, 125,000 and 1 million records in a single base. Include a single large table and a linked multi-table dataset. Document field counts, payload sizes, link density, formula fan-out and saved indexes.
2. Run simple, filtered, grouped and computation-heavy views with one editor and with 100 active editors in the same base. Record edit rates, concurrent jobs, duration, sample counts, retries and errors. Include unindexed scans as a separate workload.
3. Record runtime version, Cloudflare plan or host resources, browser, network latency and cold versus warm state. Measure rows read and written, request bytes, CPU, storage and recomputation time before and after indexing.
4. Check record order, missing or duplicate rows, authorization and convergence after reconnects. A fast incorrect result fails qualification.
5. Publish results per deployment profile. If an object exceeds storage or execution limits, reduce advertised capacity or reopen [ownership](adr/0003-database-ownership.md). Do not silently partition a base.
