#!/usr/bin/env bash
# CI only. The disposable kind cluster owns the PVC and all rehearsal secrets.
set -euo pipefail
[[ "$(kubectl config current-context)" == kind-rehearsal ]]
chart=deploy/helm/rowflare
baseline=test-amd64
if [[ -n "${PREVIOUS_DIGEST:-}" ]]; then baseline=prior-amd64; fi
tmp=$(mktemp -d)
forward=
disconnect() {
  if [[ -n "$forward" ]]; then
    kill "$forward" 2>/dev/null || true
    wait "$forward" || true
    forward=
  fi
}
trap 'disconnect; rm -rf "$tmp"' EXIT
export INSTANCE_SETUP_CODE
INSTANCE_SETUP_CODE=$(openssl rand -hex 32)
printf 'INSTANCE_SETUP_CODE=%s\n' "$INSTANCE_SETUP_CODE" > "$tmp/setup.env"
kubectl create secret generic rehearsal-setup --from-env-file="$tmp/setup.env"
helm install rowflare "$chart" --wait --timeout 5m \
  --set "image.repository=rowflarey,image.tag=$baseline,image.pullPolicy=Never" \
  --set 'extraEnvFrom[0].secretRef.name=rehearsal-setup'

url=http://127.0.0.1:18787
connect() {
  kubectl rollout status deployment/rowflare --timeout=5m
  test "$(kubectl get deployment rowflare -o jsonpath='{.spec.template.spec.containers[0].image}')" = "rowflarey:$1"
  helm test rowflare
  kubectl port-forward service/rowflare 18787:8787 >"$tmp/forward.log" 2>&1 &
  forward=$!
  curl -fsS --retry 15 --retry-all-errors --retry-delay 1 "$url/api/config" >/dev/null
  kill -0 "$forward"
}
identity() {
  kubectl get pvc rowflare-data -o jsonpath='{.metadata.uid}' | jq -Re 'select(length > 0)'
  kubectl get secret rowflare -o jsonpath='{.data.SECRET_KEY}' | jq -Re 'select(length > 0)' | sha256sum
}
post() {
  curl -fsS -b "$tmp/session" -c "$tmp/session" -H 'x-rf: 1' -H 'content-type: application/json' --data-binary @- "$url$1"
}
get() { curl -fsS -b "$tmp/session" "$url$1"; }
row() {
  jq -n --arg tableId "$table" '{tableId:$tableId,limit:1}' | post "$base/query" | jq -ce '.rows[0]'
}
write_marker() {
  row | jq --arg table "$table" --arg field "$field" --arg marker "$1" \
    '{clientId:"helm-rehearsal",op:"update",tableId:$table,updates:[{id,revision,cells:{($field):$marker}}]}' |
    post "$base/rows" >/dev/null
}
verify() {
  local current
  current=$(identity)
  test "$current" = "$before"
  row | jq -e --arg field "$field" --arg marker "$1" '.cells[$field] == $marker' >/dev/null
  test "$(get "/api/files/$key")" = "$payload"
}

connect "$baseline"
before=$(identity)
ws=$(jq -n '{email:"helm@example.com",password:"disposable rehearsal",name:"Operator",workspaceName:"Upgrade",code:env.INSTANCE_SETUP_CODE}' |
  post /api/setup | jq -er '.workspaceId')
id=$(echo '{"template":"blank","name":"Migration probe"}' | post "/api/workspaces/$ws/bases" | jq -er '.id')
base="/api/bases/$id"
schema=$(get "$base")
table=$(jq -er '.schema.tables[0].id' <<<"$schema")
field=$(jq -er '.schema.tables[0].primaryFieldId' <<<"$schema")
payload=$(openssl rand -hex 24)
key=$(curl -fsS -b "$tmp/session" -H 'x-rf: 1' -H 'content-type: application/octet-stream' \
  --data-binary "$payload" "$url$base/attachments?name=probe.bin" | jq -er '.key | @uri')
write_marker original
verify original
disconnect

helm upgrade rowflare "$chart" --reuse-values --set image.tag=test-amd64,rowflare.logLevel=debug --wait --timeout 5m
connect test-amd64
verify original
write_marker upgraded
verify upgraded
disconnect

helm rollback rowflare 1 --wait --timeout 5m
connect "$baseline"
verify upgraded
write_marker restored
verify restored
printf 'Helm baseline: %s. Candidate: %s. PVC, key, session, attachment and record checks passed across upgrade and rollback.\n' \
  "${PREVIOUS_DIGEST:-same candidate image}" "$GITHUB_SHA" >> "$GITHUB_STEP_SUMMARY"
