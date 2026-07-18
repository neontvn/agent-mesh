#!/usr/bin/env bash
# Starts the deterministic security incident-response demo behind A2A sidecars.

set -euo pipefail
cd "$(dirname "$0")"
REPO_ROOT="$(cd ../.. && pwd)"

CP_ADDR="${CONTROL_PLANE_ADDR:-127.0.0.1:9091}"
OTLP="${OTLP_ENDPOINT:-127.0.0.1:4317}"

PIDS=()
cleanup() {
  echo
  echo "stopping security incident-response demo..."
  for p in "${PIDS[@]}"; do kill "$p" 2>/dev/null || true; done
  for p in "${PIDS[@]}"; do wait "$p" 2>/dev/null || true; done
}
trap cleanup EXIT INT TERM

echo "building sidecar binary..."
( cd "$REPO_ROOT" && go build -o bin/sidecar ./cmd/sidecar )
SIDECAR="$REPO_ROOT/bin/sidecar"

# start <id> <capability> <app-port> <inbound-port> <app-file> [mesh-api] [variant]
start() {
  local name="$1" cap="$2" app_port="$3" inbound="$4" app="$5"
  local mesh="${6:-}" variant="${7:-deterministic-demo}"

  AGENT_ID="$name" AGENT_PORT="$app_port" AGENTMESH_API="http://$mesh" \
    AGENT_VARIANT="$variant" python3 "agents/$app" & PIDS+=($!)
  sleep 0.25
  "$SIDECAR" \
    --data-plane a2a \
    --control-plane-addr "$CP_ADDR" \
    --otlp-endpoint "$OTLP" \
    --agent-id "$name" \
    --capabilities "$cap" \
    --metadata "example=security-incident-response,implementation=deterministic" \
    --endpoint "http://127.0.0.1:$inbound" \
    --listen-addr "127.0.0.1:$inbound" \
    --forward-to-url "http://127.0.0.1:$app_port/invoke" \
    --mesh-api-addr "$mesh" & PIDS+=($!)
  sleep 0.35
}

echo "starting replicated triage, endpoint, and threat-intelligence agents..."
start triage-1           triage-alert          8210 9210 triage.py
start triage-2           triage-alert          8211 9211 triage.py
start endpoint-1         investigate-endpoint  8220 9220 endpoint_forensics.py
start endpoint-2         investigate-endpoint  8221 9221 endpoint_forensics.py
start endpoint-3         investigate-endpoint  8222 9222 endpoint_forensics.py
start threat-intel-1     enrich-indicators     8250 9250 threat_intelligence.py "" "Sentinel Atlas"
start threat-intel-2     enrich-indicators     8251 9251 threat_intelligence.py "" "Open Threat Exchange"

echo "starting identity, cloud, correlation, containment, and reporting agents..."
start identity-1         investigate-identity  8230 9230 identity_investigator.py
start cloud-1            investigate-cloud     8240 9240 cloud_investigator.py
start blast-radius-1     assess-blast-radius   8260 9260 blast_radius.py
start containment-1      recommend-containment 8270 9270 containment_advisor.py
start evidence-reporter-1 generate-incident-report 8280 9280 evidence_reporter.py

echo "starting incident coordinator (outbound mesh API on 127.0.0.1:9299)..."
start coordinator-1 coordinate-incident 8200 9200 coordinator.py 127.0.0.1:9299

cat <<EOF

All 13 agents are up. Trigger the demo in another terminal with:

  $SIDECAR --data-plane a2a --control-plane-addr $CP_ADDR \\
    --invoke-capability coordinate-incident \\
    --invoke-payload '{"alert_id":"INC-2026-0716-042","severity":"critical","initial_host":"fin-ws-042","user":"alex.chen@corp.example","related_hosts":["fin-ws-043","hr-ws-118","build-runner-07","ops-ws-221","legal-ws-014"],"related_identities":["svc-backup"],"cloud_resources":["prod-payments-api","finance-archive"],"indicators":["185.220.101.17","invoice-review.example","sha256:8f14e45fceea167a5a36dedd4bea2543"],"signals":["mass file rename","shadow copy deletion","impossible travel login","new access key"]}' \\
    --invoke-from soc-console

Open http://127.0.0.1:8082 to watch capability routing and the call graph.
No API keys or external services are used. Ctrl+C here stops everything.
EOF

wait

