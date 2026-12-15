#!/usr/bin/env bash
# Use only a fresh disposable container. This creates the instance administrator.
set -euo pipefail
image=${1:?candidate image required}
name="candidate-$$"
jar=$(mktemp)
trap 'docker rm -fv "$name" >/dev/null 2>&1 || true; rm -f "$jar"' EXIT
export INSTANCE_SETUP_CODE=$(openssl rand -hex 32)
export BENCH_TOKEN=$(openssl rand -hex 32)
docker run -d --name "$name" -p 127.0.0.1::8787 -e INSTANCE_SETUP_CODE -e BENCH_TOKEN "$image"
url="http://$(docker port "$name" 8787/tcp)"
ready() {
  curl -fsS --retry 30 --retry-all-errors --retry-delay 2 "$url/api/config" >/dev/null
}
ready
curl -fsS "$url/" >/dev/null
post() {
  curl -fsS -b "$jar" -c "$jar" -H 'x-rf: 1' -H 'content-type: application/json' --data-binary @- "$url$1"
}
ws=$(jq -n '{email:"ci@example.com",password:"candidate setup",name:"Operator",workspaceName:"CI",code:env.INSTANCE_SETUP_CODE}' | post /api/setup | jq -er '.workspaceId')
base=$(echo '{"template":"project-tracker","name":"Persistence check"}' | post "/api/workspaces/$ws/bases" | jq -er '.id')
docker restart "$name"
ready
curl -fsS -b "$jar" "$url/api/bases/$base" | jq -e '.base.name == "Persistence check" and (.schema.tables | length > 0)'
BENCH_URL="$url" BENCH_PROFILE=selfhost node scripts/benchmark.mjs "${RUNNER_TEMP:-/tmp}/benchmark-$$" smoke
