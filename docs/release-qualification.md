# Release qualification

`0.2.0-rc.1` is the proposed Rowflarey candidate version. Nothing in this record establishes that a tag, registry artifact or deployment exists. No profile has qualified yet. The legacy package, Worker, storage and configuration identifiers remain unchanged to avoid an implicit migration.

## Evidence required

Record the exact commit, date, operator, workflow URL and artifact digest for every result. Record failures and the affected revision. Do not transfer a passing result to another build.

| Check | Required evidence | Result |
| --- | --- | --- |
| Clean checkout | Frozen Bun installation, typecheck, unit and workerd tests, browser build and Docker bundle | Pending |
| License and source | Original attribution, AGPL-3.0-only license, public corresponding source link on the sign-in page and matching image revision | Pending |
| Cloudflare staging | Separate account or unused resources, first claim, second claim rejection, workspace and record writes, file reads, WebSocket reconnect, cron and a rollback to the preceding Worker | Pending |
| Docker | Native `linux/amd64` and `linux/arm64` builds, setup, authenticated base creation, persistent reads after restart and index digest | Pending |
| Helm | Render with ingress, install, upgrade and rollback with the same PVC and encryption key. Repeat against the previous release with real data on a copy. | Pending |
| Telemetry | Correlate a failed workspace read with its request ID. Compare job backlog, errors and socket counts with the test load. Check logs for credentials and record contents. | Pending |
| Enterprise and storage | OIDC provider MFA, restricted reader isolation, service credential rotation, local R2 and disposable S3 trials | Pending |
| Browser | Theme and viewport comparisons, keyboard workflows, edit latency, memory and frame intervals | Pending |
| Recovery | Bidirectional isolated restoration, external fencing, stale owner trial, measured data loss and outage | Pending |

The [qualification report](#qualification-report) assembles these rows from evidence files.

Run the [candidate procedure](../deploy/helm/RELEASING.md) only after reviewing the exact revision. The candidate workflow includes a benchmark smoke on both native Docker builds and a disposable Helm rehearsal. It does not deploy to Cloudflare or publish stable artifacts. Set `VITE_SOURCE_URL` to a public URL for the exact source revision before building a modified deployment. The candidate image workflow sets it automatically. See the [draft release notes](candidate-notes.md) for the proposed scope.

## Qualification report

`scripts/qualification.mjs` keeps one JSON file per result and decides which claims the evidence supports for one commit. It does not run any check. Record each result after reviewing its evidence:

```sh
export QUALIFY_COMMIT=<full commit SHA> QUALIFY_OPERATOR='Release operator'
bun run qualification record /secure/evidence docker-amd64 pass https://github.com/yaaamin/rowflarey/actions/runs/<id> sha256:<index digest>
bun run qualification report /secure/evidence <full commit SHA> --require Docker
```

Set `QUALIFY_PROFILE` or `QUALIFY_NOTES` to add a profile label or a one-line note. Never put credentials in a note. The [recovery drill](recovery.md#recording-a-trial) writes its own evidence files. Checks are `clean-checkout`, `license-source`, `cloudflare-staging`, `docker-amd64`, `docker-arm64`, `helm`, `helm-cross-version`, `telemetry`, `enterprise-storage`, `browser`, `workloads-cloudflare`, `workloads-selfhost` and the five recovery drill checks.

The report counts only evidence for the requested commit. Any failure on that commit fails the check, even after a later pass. Investigate and qualify a new commit instead. A claim qualifies only when all of its checks pass:

| Claim | Required checks |
| --- | --- |
| Native Cloudflare | Clean checkout, license and source, telemetry, enterprise and storage, browser, Cloudflare staging, Cloudflare workloads |
| Docker | Clean checkout, license and source, telemetry, enterprise and storage, browser, both native images, self-hosted workloads |
| Helm single replica | Docker checks, Helm rehearsal and cross-version Helm upgrade |
| Portable recovery | Restore in both directions |
| High availability | Both restores, all three failover drills and the Helm rehearsal |

High availability never qualifies from evidence files alone. When its checks pass, the report marks it eligible for review. `--require` exits with status 2 when a listed claim has not qualified. Paste the generated tables into this record together with the evidence links. Only qualified claims may appear in [release notes](candidate-notes.md).

## Helm upgrade rehearsal

For a rehearsal without publication, dispatch `docker.yml` with `publish=false` and `previous_digest=sha256:<64 lowercase hex digits>` for a reviewed, public `ghcr.io/yaaamin/rowflarey` image with AMD64 support and compatible setup and record APIs. Record the previous revision and confirm it represents a different release. When omitted, the workflow changes only configuration on the candidate image; this is not cross-version evidence.

The disposable kind cluster uses the candidate chart throughout. `scripts/helm-rehearsal.sh` creates an owner, base, record marker and attachment. It checks the PVC UID, encryption key fingerprint, authenticated session, record and file after upgrade, writes a new value, rolls back and verifies the old reader can read and update that value. Retain the workflow summary and both revisions. This does not exercise historical chart templates, provider credential decryption or a representative production database. Rehearse those separately on a fenced copy before recommending an upgrade. If no compatible earlier image exists, leave cross-version qualification pending.

## Cloudflare staging rehearsal

`.github/workflows/cloudflare-staging.yml` runs only on manual dispatch in `yaaamin/rowflarey`, on `main` or a `v` tag. It is separate from the image publication workflow. This deployment changes a real staging account. Protect the `cloudflare-staging` GitHub environment with required reviewers and protected branch and tag rules before use.

1. Use a dedicated Cloudflare account with a workers.dev subdomain. Precreate an empty D1 database named `rowflarey-staging` and an empty R2 bucket named `rowflarey-staging-files`. Reserve the Worker name `rowflarey-staging`. Do not reuse production credentials, bindings, custom routes or data. Keep external S3, mail, OIDC and recovery secrets off this Worker.
2. Set environment variables `STAGING_ACCOUNT_ID` and `STAGING_D1_ID`. Set environment secrets `STAGING_API_TOKEN` for deployment and binding checks, `STAGING_PASSWORD` for the disposable local administrator and `STAGING_SETUP_CODE` for first claim. Scope the API token to staging. Use independent random values of at least 32 characters for the password and setup code.
3. Review the exact commit. Dispatch `cloudflare-staging.yml` with `bootstrap=true` only for the first claim. The workflow checks the database and bucket names, generates a configuration with explicit staging targets and checks the deployed revision before sending application credentials. Once claimed, remove `INSTANCE_SETUP_CODE` from the staging Worker and remove `STAGING_SETUP_CODE` from GitHub. Use `bootstrap=false` for subsequent trials.
4. Keep the workflow summary with its commit and request IDs. The smoke script claims or signs in, expects a second claim to fail, creates a temporary base, updates a record, reads it back and compares an uploaded file. It attempts to delete the base and sign out even on failure. After an interruption, inspect the staging account for leftover candidate bases and active sessions.
5. Match the query and rejected claim IDs to [operation logs](self-hosting.md#operation-logs). Separately exercise WebSocket reconnect, cron dispatch and rollback to the previous Worker on a compatible data copy. Record those results before qualifying the profile.

## Workload results

Attach the [automated Worker measurements](performance-targets.md#automated-worker-measurements) for each runtime, including failed or incomplete runs. Do not substitute Docker smoke or synthetic request concurrency for the editor measurements below.

Follow [the workload matrix](performance-targets.md#qualification-procedure). Publish a separate row per dataset, workload and concurrency level. Include browser, network, runtime, plan, indexing, record shape, warmup, duration, sample counts, retries, failed operations and raw evidence. Include server CPU, request bytes, storage, recomputation time and correctness checks alongside the browser results. Report incorrect or incomplete results as failures.

| Profile | Records and editors | First window p95 | Adjacent window p95 | Write p95 | Remote paint p95 | Peak grid memory | Dropped frames | Result |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Cloudflare | Not measured | Unknown | Unknown | Unknown | Unknown | Unknown | Unknown | Unqualified |
| Standard self-hosted | Not measured | Unknown | Unknown | Unknown | Unknown | Unknown | Unknown | Unqualified |

The inherited 125,000-record scope is not an observed capacity. The historical architecture measurements are not results for this revision. Withhold portable recovery and high availability claims until [issue 14](../.scratch/modernization/issues/14-recovery.md) has evidence. A volume lock alone cannot fence a partitioned node.

## Rollback decision

Before upgrading, record the current Worker version, container digest, chart version, volume and bucket snapshots, D1 checkpoint and credential key IDs. Keep the old deployment stopped while the replacement owns storage. On a failed check, stop traffic and outbound jobs. Roll back the application only if the prior reader accepts the new schema. Otherwise restore the corresponding data and attachments in isolation using the [recovery runbook](recovery.md). Check permissions and record consistency before resuming traffic.
