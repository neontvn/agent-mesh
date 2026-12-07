# AgentMesh

![AgentMesh architecture](./architecture-diagram.png)

AgentMesh is a **service mesh for AI agents**. An agent asks for a capability, for example `search`, and AgentMesh sends the call to a healthy agent that can do it. Callers never need to know where other agents run.

## How it works

- **Control plane** (`cmd/main.go`): keeps the list of agents as Kubernetes resources, tracks their health, and picks a target for each call (round-robin). It also serves a live UI of the mesh on port 8082.
- **Sidecar** (`cmd/sidecar/main.go`): runs next to each agent. It registers the agent, sends a heartbeat every 10 seconds, and forwards calls from other agents to it as HTTP `POST /invoke`.
- **Health:** an agent that misses heartbeats for 30 seconds is marked unhealthy and gets no more calls.
- **Tracing:** the Go services send OpenTelemetry traces to Jaeger.

## Example: research pipeline

`examples/research-pipeline/` answers a research question using five Python agents: a **planner** splits the question with Claude, then calls **search** (Tavily), **scrape**, **summarize** and **synthesize** (Claude) through the mesh.

## Quick start

You need Go 1.25+, Docker, [kind](https://kind.sigs.k8s.io/), kubectl, Python 3.10+, and Tavily and Anthropic API keys.

```sh
# 1. Start a local cluster and install the Agent resource type
kind create cluster --name agentmesh-dev
make install

# 2. Start the control plane (leave it running)
make run

# 3. In a new terminal: build the sidecar
go build -o bin/sidecar ./cmd/sidecar

# 4. Set up and start the demo agents
cd examples/research-pipeline
python -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env   # add your API keys
make up
```

Then open:
- Research UI: http://localhost:8000
- Live mesh UI: http://localhost:8082

Stop the agents with `make down`.

## Status

Early version (Phase 1). Not built yet: rate-limit-aware routing, least-loaded routing, end-to-end tracing through the Python agents, and TLS. See [DESIGN.md](./DESIGN.md) for the full design and roadmap.

## License

Apache License 2.0.
