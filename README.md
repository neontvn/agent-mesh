# AgentMesh

![AgentMesh architecture](./architecture-diagram.png)

AgentMesh is a **service mesh for AI agents**. It lets agents find and call each other by what they can do, not by where they run.

## Why

In a multi-agent system, one agent often needs another, for example a planner needs a search agent. Usually the planner must know the search agent's exact address. If that agent crashes, moves, or gets a second copy, the planner's config has to change.

With AgentMesh, the planner asks for a **capability**, for example `search`. AgentMesh picks a healthy agent that can do `search` and sends the call there. Agents can come and go without any change to the caller.

## How it works

AgentMesh has two parts:

**Control plane** (`cmd/main.go`), one Go service that:
- Stores every agent as a Kubernetes resource, with its capabilities, address and health.
- Picks a target for each call from the healthy agents with that capability (round-robin).
- Marks an agent unhealthy if it misses heartbeats for 30 seconds, so it gets no more calls.
- Serves a live UI on port 8082 that shows agents and the calls between them.

**Sidecar** (`cmd/sidecar/main.go`), a small Go program that runs next to each agent and:
- Registers the agent with the control plane on start.
- Sends a heartbeat every 10 seconds.
- Receives calls from other agents over gRPC and forwards them to its agent as HTTP `POST /invoke`. So an agent can be a simple HTTP server in any language.

Both send OpenTelemetry traces, which you can view in Jaeger.

## Example: research pipeline

`examples/research-pipeline/` answers a research question from the web, using Python agents:

| Agent | Capability | What it does |
|-------|------------|--------------|
| Planner | (caller) | Takes the user's question and calls the other agents through the mesh |
| Searcher ×2 | `search` | Searches the web with Tavily |
| Scraper | `scrape` | Downloads a page and pulls out the text |
| Summarizer ×2 | `summarize` | Turns page text into key points with Claude |
| Synthesizer | `synthesize` | Writes the final answer with Claude |

The request flow matches the numbers in the diagram:

1. **Ask:** the user sends a question from the Research UI.
2. **Split:** the planner asks Claude to split it into smaller questions.
3. **Select:** for each one, the planner asks the control plane for a healthy `search` agent.
4. **Invoke:** the planner calls that agent's sidecar, which forwards to the searcher. Result links are scraped the same way.
5. **Summarize:** each scraped page goes to a `summarize` agent.
6. **Synthesize:** all summaries go to the `synthesize` agent, and the answer streams back.
7. **Visualize:** every call is reported to the control plane and drawn in the live UI.

## Quick start

You need Go 1.25+, Docker, [kind](https://kind.sigs.k8s.io/), kubectl, Python 3.10+, and Tavily and Anthropic API keys. Kubernetes only stores the agent records here; everything else runs on your machine.

```sh
# 1. Start a local cluster and install the Agent resource type
kind create cluster --name agentmesh-dev
make install

# 2. (Optional) Start Jaeger for traces
docker run -d --name jaeger -p 16686:16686 -p 4317:4317 jaegertracing/all-in-one:latest

# 3. Start the control plane (leave it running)
make run

# 4. In a new terminal: build the sidecar
go build -o bin/sidecar ./cmd/sidecar

# 5. Set up and start the demo agents and their sidecars
cd examples/research-pipeline
python -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env   # add your API keys
make up
```

Then open:

| UI | Address |
|----|---------|
| Research UI | http://localhost:8000 |
| Live mesh UI | http://localhost:8082 |
| Jaeger | http://localhost:16686 |

Run `kubectl get agents` to see the registered agents. Stop everything with `make down`.

**Try failover:** stop one searcher with `kill $(cat pids/searcher-1.pid)`. After 30 seconds it is marked unhealthy and all searches go to `searcher-2`.

## Status

Early version (Phase 1).

**Works:** registration, heartbeats, health checks, capability-based routing, calls through sidecars, live UI, traces from the Go services.

**Not built yet:** rate-limit-aware routing, least-loaded routing, end-to-end tracing through the Python agents, and TLS between services.

See [DESIGN.md](./DESIGN.md) for the full design and roadmap.

## Project layout

| Path | Contents |
|------|----------|
| `cmd/` | Control plane and sidecar entry points |
| `internal/` | Routing server, health controller, live UI, tracing |
| `api/v1/` | Agent resource definition |
| `proto/` | gRPC API definitions |
| `examples/research-pipeline/` | The demo above |

## License

Apache License 2.0.
