# Interview-kit demo

A multi-agent demo that exercises the mesh's routing **and** its resilience. A
planner generates an interview kit by fanning out work across several identical
worker replicas, so the mesh has real load to balance and a node you can kill.

## The agents

| Agent | Capability | App port | Sidecar (A2A) | Role |
|---|---|---|---|---|
| `planner-1` | `interview-kit` | 8000 | 9100 | decomposes the role, fans out, then critic + compiler |
| `writer-1/2/3` | `write-questions` | 8002/8012/8013 | 9102/9112/9113 | three replicas; each writes questions for one competency |
| `critic-1` | `critique` | 8003 | 9103 | reviews the sections |
| `compiler-1` | `compile` | 8004 | 9104 | assembles the markdown kit |

The planner is the only agent that makes outbound calls (mesh API on
`127.0.0.1:9099`). It addresses peers only by capability, never by address.

## Flow

```
invoke "interview-kit"
        │
        ▼
     planner ── decomposes role into 6 competencies, then 6 parallel calls:
        ├──▶ write-questions ┐
        ├──▶ write-questions │ round-robined across writer-1 / -2 / -3
        ├──▶ write-questions │ (load balancing happens here)
        ├──▶ write-questions │
        ├──▶ write-questions │
        ├──▶ write-questions ┘
        ├──▶ critique     (one pass over all sections)
        └──▶ compile      (assemble) ──▶ markdown kit
```

Because three writers share the same `write-questions` capability, the mesh
spreads the six calls across them. Kill one replica mid-run and its calls
reroute to the survivors — the kit still completes.

## Prerequisites

- Go and Python 3 (agents and the mesh client are stdlib-only).
- A running control plane with the Agent CRD installed (needs a Kubernetes
  cluster, e.g. kind):

  ```bash
  make install      # install the Agent CRD
  make run          # control plane: gRPC :9091, dashboard :8082
  ```

## Run

```bash
# terminal 1: control plane
make run

# terminal 2: agents + sidecars
./examples/interview-guide/run.sh

# terminal 3: trigger
go run ./cmd/sidecar --data-plane a2a \
  --invoke-capability interview-kit \
  --invoke-payload '{"role":"Senior Backend Engineer"}' --invoke-from demo
```

Each agent sleeps briefly to simulate work, so you can watch tasks move through
`submitted → working → completed` and the load spread across the writers in the
dashboard (`:8082`). To see failover, `kill` one writer process during a run.

## Notes

- Uses the A2A transport end to end (`--data-plane a2a`). The gRPC data plane is
  still available with `--data-plane grpc`.
- Agent logic is templated (no LLM) on purpose — the point is the mesh wiring.
