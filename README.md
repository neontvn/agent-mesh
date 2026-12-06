# AgentMesh

![AgentMesh architecture](./architecture-diagram.png)

AgentMesh is a **service mesh for AI agents**. It helps many small agents find each other, call each other, and stay healthy, without each agent needing to know where the others run.

---

## Why does this exist?

When you build a multi-agent system, one agent often needs another agent's help. For example, a planner agent needs a search agent.

Without AgentMesh, the planner must know the exact address of the search agent. If that agent crashes, moves, or gets a second copy, the planner's code or config has to change.

With AgentMesh, the planner just asks for a **capability**, for example `search`. AgentMesh picks a healthy agent that can do `search` and sends the call there. Agents can come and go, and the planner's code stays the same.

---

## Key ideas

| Term | What it means |
|------|---------------|
| **Agent** | A small program that does one job, for example search or summarize. |
| **Capability** | The name of a job an agent can do, for example `search`. Callers ask for a capability, not an address. |
| **Control plane** | The central service. It keeps the list of agents, tracks their health, and picks which agent gets each call. |
| **Sidecar** | A small helper program that runs next to each agent. It registers the agent, sends heartbeats, and receives calls from other agents for it. |
| **Heartbeat** | A short "I am still alive" message the sidecar sends every 10 seconds. |
| **Agent resource** | A Kubernetes custom resource (a record stored in the cluster) that describes one agent: its capabilities, its address, and its health. |

---

## How it works

AgentMesh has two main parts: the **control plane** and the **sidecars**.

### Control plane (`cmd/main.go`)

The control plane is one Go program. It has four pieces inside:

1. **gRPC server (port 9091).** Sidecars and callers talk to it. It offers five calls:
   - `Register`: an agent says "I exist, here is what I can do". The control plane saves this as an Agent resource in Kubernetes.
   - `Heartbeat`: an agent says "I am still alive". The control plane updates the agent's health and last-seen time.
   - `Discover`: "give me every healthy agent that can do `search`".
   - `SelectTarget`: "give me one healthy agent that can do `search`". It picks agents in turn (round-robin).
   - `ReportInvoke`: "I just called agent X; it took 120 ms and it worked". This feeds the live UI.
2. **Controller.** Every 5 seconds it checks each agent. If an agent has not sent a heartbeat for 30 seconds, the controller marks it `unhealthy`, and the control plane stops sending calls to it.
3. **Event bus.** An in-memory channel that carries events: agent registered, heartbeat, health changed, agent removed, call finished.
4. **Live UI (port 8082).** A web page that shows the mesh in 3D and updates live from the event bus over a WebSocket.

### Sidecar (`cmd/sidecar/main.go`)

The sidecar is a second Go program. You run one sidecar next to each agent. It can run in two modes:

- **Server mode (normal).** On start, it registers its agent with the control plane, then sends a heartbeat every 10 seconds. It listens for calls from other agents over gRPC and forwards each call to its own agent as a plain HTTP `POST /invoke` request. This means the agent itself can be a simple HTTP server in any language.
- **Client mode (for testing).** You pass `--invoke-capability=search`. The sidecar asks the control plane for a target, calls it, and prints the answer. In this mode it also has a **circuit breaker**: after 3 failures in a row to the same agent, it skips that agent for 15 seconds and asks for another one.

### Tracing

The control plane and the sidecars send traces with OpenTelemetry to `localhost:4317`. If you run Jaeger there, you can see each call in the Jaeger UI at http://localhost:16686.

---

## Example: the research pipeline

The folder `examples/research-pipeline/` shows AgentMesh with a real task: answering a research question from the web.

| Agent | Capability | What it does |
|-------|------------|--------------|
| Planner | (caller) | Gets the question from the user, splits it into smaller questions with Claude, and calls the other agents through the mesh. |
| Searcher (2 copies) | `search` | Searches the web with the Tavily API. |
| Scraper | `scrape` | Downloads a web page and pulls out the text. |
| Summarizer (2 copies) | `summarize` | Turns page text into short bullet points with Claude. |
| Synthesizer | `synthesize` | Writes the final answer from all the bullet points with Claude. |

All agents are small Python FastAPI apps. Each worker agent has its own sidecar. The planner has no sidecar; it uses a small Python library (`lib/agentmesh_client.py`) to talk to the control plane and to the worker sidecars directly.

### Request flow

These steps match the numbers in the diagram above.

1. **Ask.** The user types a question in the Research UI (http://localhost:8000).
2. **Split.** The planner asks Claude to split the question into smaller questions.
3. **Select.** For each smaller question, the planner asks the control plane for a healthy `search` agent.
4. **Invoke.** The planner calls that agent's sidecar. The sidecar forwards the call to the searcher, which calls Tavily. The same happens with `scrape` for each result link.
5. **Summarize.** Each scraped page goes to a `summarize` agent.
6. **Synthesize.** All summaries go to the `synthesize` agent, and the final answer streams back to the user.
7. **Visualize.** After every call, the planner reports it to the control plane, and the live UI draws it.

---

## Project status

This project is an early version (Phase 1). Here is what works today and what does not.

**Works today:**
- Agents register, send heartbeats, and are stored as Kubernetes Agent resources.
- Agents that stop sending heartbeats are marked unhealthy after 30 seconds and get no more calls.
- Callers find agents by capability, with round-robin selection.
- Calls between agents go through sidecars over gRPC.
- Live 3D UI of agents and calls.
- OpenTelemetry traces from the Go programs to Jaeger.
- Circuit breaker, but only in the sidecar's client mode (not in the Python planner).

**Not built yet** (planned in [DESIGN.md](./DESIGN.md)):
- Detecting rate limits (HTTP 429) from AI model providers and routing away from those agents.
- Picking the least-busy agent. Today every sidecar reports a load of 0 and a health of "healthy".
- Passing trace context through the Python agents, so one request shows as one trace end to end.
- Security between services (no TLS yet; all gRPC connections are plaintext).

---

## Quick start: run the research demo on your laptop

In this setup, Kubernetes only stores the Agent resources. The control plane, the sidecars, and the agents all run as normal processes on your machine.

### 1. Install the tools

- Go 1.25 or newer
- Docker
- [kind](https://kind.sigs.k8s.io/) (runs a small Kubernetes cluster inside Docker)
- kubectl
- Python 3.10 or newer
- A [Tavily](https://tavily.com) API key (free tier is fine) and an [Anthropic](https://console.anthropic.com) API key

### 2. Create a local Kubernetes cluster

```sh
kind create cluster --name agentmesh-dev
```

### 3. Install the Agent resource type into the cluster

```sh
make install
```

This teaches Kubernetes what an "Agent" record looks like.

### 4. (Optional) Start Jaeger to see traces

```sh
docker run -d --name jaeger -p 16686:16686 -p 4317:4317 jaegertracing/all-in-one:latest
```

### 5. Start the control plane

```sh
make run
```

Leave this running. It starts the gRPC server on port 9091 and the live UI on port 8082.

### 6. Build the sidecar

In a new terminal, from the project root:

```sh
go build -o bin/sidecar ./cmd/sidecar
```

### 7. Set up the Python agents

```sh
cd examples/research-pipeline
python -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env    # then put your Tavily and Anthropic keys in .env
```

The gRPC Python code is already in `lib/`. If you change the `.proto` files, run `make proto` to rebuild it.

### 8. Start all agents and sidecars

```sh
make up
```

This starts 6 worker agents, 6 sidecars, and the planner.

### 9. Open the UIs

| UI | Address | What you see |
|----|---------|--------------|
| Research UI | http://localhost:8000 | Ask a question and watch the answer being built. |
| Live mesh UI | http://localhost:8082 | Agents and calls between them, live. |
| Jaeger | http://localhost:16686 | Traces of each call. |

Some sample questions are in `samples/demo-questions.txt`.

### 10. Stop everything

```sh
make down     # stop all agents and sidecars
make clean    # stop and delete logs
make logs     # (while running) follow all logs
```

To see failover, stop one searcher while the demo runs (for example `kill $(cat pids/searcher-1.pid)`). After 30 seconds the control plane marks it unhealthy, and all `search` calls go to `searcher-2`.

---

## Try the mesh without Python

You can test the mesh with only the sidecar binary. The sidecar's client mode asks the control plane for an agent and calls it:

```sh
./bin/sidecar --invoke-capability=search \
  --invoke-payload='{"query":"kubernetes operators","max_results":3}'
```

Add `--invoke-interval=2s` to repeat the call every 2 seconds. This is useful to watch round-robin and the circuit breaker in the live UI.

---

## Ports

| Port | Used by | Purpose |
|------|---------|---------|
| 9091 | Control plane | gRPC API for sidecars and callers |
| 8082 | Control plane | Live mesh UI and WebSocket (`/ws`) |
| 8081 | Control plane | Kubernetes health probes |
| 9090, 9092–9096 | Sidecars | Receive calls from other agents (demo values) |
| 8000 | Planner | Research UI and `POST /research` |
| 8001–8006 | Worker agents | HTTP `POST /invoke`, called only by their own sidecar |
| 4317 | Jaeger | Receives traces (OTLP gRPC) |
| 16686 | Jaeger | Trace UI |

---

## Writing your own agent

An agent only needs to be an HTTP server with one route:

- **Route:** `POST /invoke`
- **Request body:** the caller's payload (JSON in the demo)
- **Header:** `X-AgentMesh-Capability` tells the agent which capability was called
- **Response:** HTTP 200 with the result in the body. Any other status counts as a failure.

Then start a sidecar next to it:

```sh
./bin/sidecar \
  --agent-id=my-agent-1 \
  --capabilities=translate \
  --endpoint=localhost:9097 \
  --listen-addr=:9097 \
  --forward-to-url=http://localhost:8007/invoke
```

| Flag | Meaning |
|------|---------|
| `--agent-id` | Unique name for this agent. Becomes the Agent resource name. |
| `--capabilities` | Comma-separated list of jobs this agent can do. |
| `--endpoint` | Address other agents use to reach this sidecar. |
| `--listen-addr` | Address the sidecar listens on. Usually the same port as `--endpoint`. |
| `--forward-to-url` | Your agent's HTTP `/invoke` URL. |
| `--control-plane-addr` | Control plane address. Default `localhost:9091`. |
| `--heartbeat-interval` | How often to send a heartbeat. Default `10s`. Must stay under 30s. |

Any agent can now call `translate` through the mesh.

---

## The Agent resource

Each registered agent is stored in Kubernetes as an Agent resource. You can list them:

```sh
kubectl get agents
kubectl get agent searcher-1 -o yaml
```

Example:

```yaml
apiVersion: agentmesh.agentmesh.io/v1
kind: Agent
metadata:
  name: searcher-1
  namespace: default
spec:
  capabilities: [search]
  endpoint: localhost:9090
status:
  health: healthy          # healthy, degraded, or unhealthy
  lastHeartbeat: "2026-06-04T19:02:07Z"
```

You can also create one by hand with `kubectl apply -k config/samples/`. Note that an Agent created this way has no sidecar sending heartbeats, so it becomes unhealthy after 30 seconds.

---

## Project layout

| Path | What is inside |
|------|----------------|
| `cmd/main.go` | Control plane entry point |
| `cmd/sidecar/main.go` | Sidecar entry point |
| `api/v1/` | Agent resource definition (Go types) |
| `internal/server/` | Control plane gRPC server (register, heartbeat, discover, select) |
| `internal/controller/` | Controller that marks silent agents unhealthy |
| `internal/circuit/` | Circuit breaker used by the sidecar client mode |
| `internal/tracing/` | OpenTelemetry setup |
| `internal/web/` | Event bus and live 3D UI |
| `proto/agentmesh/v1/` | gRPC API definitions (`control_plane.proto`, `data_plane.proto`) |
| `config/` | Kubernetes manifests (resource type, permissions, deployment) |
| `examples/research-pipeline/` | The demo described above |
| `DESIGN.md` | Full design: the problem, goals, and roadmap |
| `KUBERNETES-PRIMER.md` | Short explanations of the Kubernetes terms used here |

---

## Deploying the control plane to a cluster

The quick start runs the control plane on your laptop. To run it inside a cluster instead:

```sh
make docker-build docker-push IMG=<your-registry>/agentmesh:tag
make install
make deploy IMG=<your-registry>/agentmesh:tag
```

To remove it:

```sh
make undeploy
make uninstall
```

Two limits to know:
- The deployment manifests do not yet expose ports 9091 (gRPC) and 8082 (UI) through a Kubernetes Service. You need to add a Service, or use `kubectl port-forward`, before sidecars can reach the control plane.
- There are no manifests yet for running sidecars and agents as pods.

---

## Development

| Command | What it does |
|---------|--------------|
| `make test` | Run unit tests (uses a local test Kubernetes API) |
| `make lint` | Run the Go linter |
| `make manifests` | Regenerate the resource type and permissions YAML after changing `api/v1/` |
| `make generate` | Regenerate Go helper code after changing `api/v1/` |
| `make help` | List all make targets |

This project was created with [Kubebuilder](https://book.kubebuilder.io/). Do not hand-edit generated files (`config/crd/bases/`, `config/rbac/role.yaml`, `zz_generated.*`). See [AGENTS.md](./AGENTS.md) for details.

---

## License

Copyright 2026.

Licensed under the Apache License, Version 2.0 (the "License");
you may not use this file except in compliance with the License.
You may obtain a copy of the License at

    http://www.apache.org/licenses/LICENSE-2.0

Unless required by applicable law or agreed to in writing, software
distributed under the License is distributed on an "AS IS" BASIS,
WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
See the License for the specific language governing permissions and
limitations under the License.
