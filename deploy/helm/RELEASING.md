# Publishing a candidate chart

The repository uses the GitHub Container Registry for the image and OCI chart. Do not reuse the upstream Pages repository, Docker Hub credentials, Artifact Hub identity or image digest. The chart source remains in `deploy/helm/rowflare`. Helm resource names and selectors retain the historical `rowflare` default. Keep the original release name, namespace, values, PVC and Secret for upgrades.

## Candidate procedure

1. Configure a protected GitHub environment named `release-candidate`. Require review and restrict deployments to protected candidate tags. Grant package write access to the workflow. Confirm that the repository and its corresponding source are available to intended users. See [qualification](../../docs/release-qualification.md).
2. Choose a new version such as `0.2.0-rc.1`. Keep `package.json`, `docs/openapi.json`, `Chart.yaml` version and appVersion aligned. Keep the source `image.digest` empty. The packaged chart receives the tested image index digest.
3. Require CI and the image and chart rehearsals on the exact commit. Only after review, create the matching `v0.2.0-rc.1` tag. Tag creation alone does not publish anything. Dispatch the workflow on that tag, for example `gh workflow run docker.yml --ref v0.2.0-rc.1 -f publish=true`.
4. Review both architecture runs and the disposable cluster test before approving the environment. The publication job uploads the tested image archives, creates the multi-platform index and pushes the chart to `oci://ghcr.io/yaaamin/rowflarey/charts/rowflarey`. It never updates a stable or `latest` alias. If publication fails after pushing an artifact, treat the version as incomplete and start a new version.
5. Record the commit, image digest, chart digest and workflow link. Check GHCR package visibility separately. Inspect the published chart with `helm show values oci://ghcr.io/yaaamin/rowflarey/charts/rowflarey --version 0.2.0-rc.1`. Compare `image.digest` with the index digest. Run the cross-version rehearsal on a copy before recommending any upgrade.

Pass `-f previous_digest=sha256:<digest>` with the full 64-digit digest of a compatible public Rowflarey image for the [cross-version rehearsal](../../docs/release-qualification.md#helm-upgrade-rehearsal). Without it the disposable upgrade changes a setting with the same candidate image. Neither replaces a trial with the prior chart and a representative data copy. Restore a pre-upgrade snapshot if the prior reader cannot read the migrated database.
