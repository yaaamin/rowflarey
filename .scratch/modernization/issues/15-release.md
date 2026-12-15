# Qualify independent releases

Status: In progress
Phase: 10
Blocked by: 01, 10, 11, 12, 13

Publish independently named release candidates with attribution and the existing AGPL license. Replace upstream deployment links and registry references together. Verify Cloudflare staging, Docker on both architectures, Helm upgrade, telemetry and rollback. Publish [workload results](../../../docs/performance-targets.md) and only the profiles supported by evidence. Require ticket 14 for portable recovery and high availability claims.

## Implementation evidence

The proposed `0.2.0-rc.1` candidate uses `yaaamin/rowflarey` for source and registry references. `NOTICE` retains attribution. `.github/workflows/docker.yml` builds native images, checks setup and restart, and passes the tested AMD64 image to `.github/workflows/helm-release.yml` for a disposable cluster rehearsal. Publication requires a manual dispatch on a candidate tag. The package pins the multi-platform image digest. Existing selector names, storage identifiers and configuration keys remain unchanged.

The candidate UI, API reference and account mail use `src/shared/product.ts`. The logo and browser icon use `src/web/public/favicon.svg`. Storage identifiers, session formats and the MCP server name remain unchanged. `src/worker/telemetry.ts` adds opt-in operation events and server-generated request IDs. `.github/workflows/cloudflare-staging.yml` and `scripts/staging-smoke.mjs` provide the [staging rehearsal](../../../docs/release-qualification.md#cloudflare-staging-rehearsal).

`scripts/benchmark.mjs` produces [synthetic Worker reports](../../../docs/performance-targets.md#automated-worker-measurements). The native image jobs include smoke runs. `scripts/helm-rehearsal.sh` checks session, record, file, key and PVC persistence across upgrade and rollback. Supply a reviewed `previous_digest` for a different image; the default is a same-image rehearsal. The [draft notes](../../../docs/candidate-notes.md) do not claim qualified profiles.

## Remaining work and user checks

- Confirm the candidate name, repository visibility, runner availability and environment protection in the [publication procedure](../../../deploy/helm/RELEASING.md). Nothing has been published or validated.
- Run `bun run typecheck` and `bun run test`. Check telemetry redaction and correlation, review the icon in both themes and verify hidden public form branding. Run the staging workflow only after provisioning and protecting its environment.
- Complete prerequisites 01, 10, 11, 12 and 13. Record Cloudflare staging, Docker, cross-version Helm and telemetry results for the same commit in [release qualification](../../../docs/release-qualification.md).
- Record workloads per deployment profile. Keep unsupported capacity, recovery and failover claims out of release notes.
