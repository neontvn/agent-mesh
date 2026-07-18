#!/usr/bin/env bash
#
# Starts the Interview-Guide demo: 4 specialist agents + 1 orchestrator, each
# behind an AgentMesh sidecar running the A2A data plane.
#
# Prerequisite: the control plane must already be running (gRPC on :9091).
# See README.md.

set -euo pipefail
cd "$(dirname "$0")"
REPO_ROOT="$(cd ../.. && pwd)"

CP_ADDR="${CONTROL_PLANE_ADDR:-127.0.0.1:9091}"
OTLP="${OTLP_ENDPOINT:-127.0.0.1:4317}"

PIDS=()
cleanup() {
  echo
  echo "stopping demo..."
  for p in "${PIDS[@]}"; do kill "$p" 2>/dev/null || true; done
  for p in "${PIDS[@]}"; do wait "$p" 2>/dev/null || true; done
}
trap cleanup EXIT INT TERM

echo "building sidecar binary..."
( cd "$REPO_ROOT" && go build -o bin/sidecar ./cmd/sidecar )
SIDECAR="$REPO_ROOT/bin/sidecar"

# start <agent-id> <capability> <app-port> <inbound-port> <app-file> <mesh-api-addr>
# If a mesh-api-addr is given, the agent can call peers; point its client at it.
start() {
  local name="$1" cap="$2" app_port="$3" inbound="$4" app="$5" mesh="${6:-}"
  if [ -n "$mesh" ]; then
    AGENT_PORT="$app_port" AGENTMESH_API="http://$mesh" python3 "agents/$app" & PIDS+=($!)
  else
    AGENT_PORT="$app_port" python3 "agents/$app" & PIDS+=($!)
  fi
  sleep 0.3
  "$SIDECAR" \
    --data-plane a2a \
    --control-plane-addr "$CP_ADDR" \
    --otlp-endpoint "$OTLP" \
    --agent-id "$name" \
    --capabilities "$cap" \
    --endpoint "http://127.0.0.1:$inbound" \
    --listen-addr "127.0.0.1:$inbound" \
    --forward-to-url "http://127.0.0.1:$app_port/invoke" \
    --mesh-api-addr "$mesh" & PIDS+=($!)
  sleep 0.4
}

echo "starting writer replicas + leaf agents..."
start writer-1   write-questions 8002 9102 writer.py   ""
start writer-2   write-questions 8012 9112 writer.py   ""
start writer-3   write-questions 8013 9113 writer.py   ""
start critic-1   critique        8003 9103 critic.py   ""
start compiler-1 compile         8004 9104 compiler.py ""

echo "starting planner (outbound mesh API on 127.0.0.1:9099)..."
start planner-1  interview-kit   8000 9100 planner.py  127.0.0.1:9099

cat <<EOF

All agents are up. Trigger the demo in another terminal with:

  $SIDECAR --data-plane a2a --control-plane-addr $CP_ADDR \\
    --invoke-capability interview-kit \\
    --invoke-payload '{"role":"Senior Backend Engineer"}' --invoke-from demo

Ctrl+C here to stop everything.
EOF

wait
