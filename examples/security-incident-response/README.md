# Security incident-response demo

An industry-style, read-only ransomware investigation that demonstrates why a
distributed agent system needs AgentMesh. Thirteen independently registered
agents cooperate through capability names; the coordinator never contains a
peer address or agent ID.

All evidence and conclusions are deterministic demo data. The example uses no
LLM, API key, security-product account, or external service.

## Agents

| Agents | Capability | Role |
|---|---|---|
| `coordinator-1` | `coordinate-incident` | triages the alert, fans out investigations, and coordinates synthesis |
| `triage-1/2` | `triage-alert` | classifies the alert and determines investigation scope |
| `endpoint-1/2/3` | `investigate-endpoint` | investigates hosts; replicas demonstrate load balancing and failover |
| `identity-1` | `investigate-identity` | analyzes sign-ins, sessions, credentials, and privilege activity |
| `cloud-1` | `investigate-cloud` | examines cloud resource access and audit activity |
| `threat-intel-1/2` | `enrich-indicators` | simulates two interchangeable intelligence providers |
| `blast-radius-1` | `assess-blast-radius` | correlates findings and determines affected assets and attack path |
| `containment-1` | `recommend-containment` | recommends actions but never executes them |
| `evidence-reporter-1` | `generate-incident-report` | produces the final evidence-backed Markdown report |

Only the coordinator makes outbound calls. The local sidecar performs
capability discovery, target selection, retries, circuit breaking, A2A
transport, and invocation reporting.

## Flow

```text
invoke "coordinate-incident"
            |
            v
      incident coordinator
            |
            +--> triage-alert
            |
            +--> investigate-endpoint x 6 -- balanced across endpoint-1/2/3
            +--> investigate-identity x 2
            +--> investigate-cloud x 2
            +--> enrich-indicators x 3 --- balanced across threat-intel-1/2
            |
            v
      assess-blast-radius
            |
            v
      recommend-containment (recommendation only)
            |
            v
      generate-incident-report --> human authorization
```

The fan-out is parallel, so the dashboard shows multiple in-flight tasks and
the mesh distributing equivalent work across replicas. The final report names
the concrete replica or simulated intelligence provider that handled each
piece of evidence.

## Prerequisites

- Go and Python 3. The agents and Python mesh client use only their standard
  libraries.
- A running control plane with the Agent CRD installed:

  ```bash
  make install
  make run
  ```

## Run

In a second terminal:

```bash
./examples/security-incident-response/run.sh
```

The script prints a complete trigger command containing a representative
ransomware alert. Run that command in a third terminal, then open
<http://127.0.0.1:8082> to inspect routing and the execution graph.

The result is a Markdown incident report with the classification, affected
assets, evidence sources, risk score, and containment recommendations.

## Resilience exercise

While repeated investigations are running, stop one of the endpoint or
threat-intelligence Python processes. Its sidecar observes failed invocations,
opens its local circuit after the configured threshold, and retries against
another agent advertising the same capability. The investigation can continue
without changing the coordinator.

This example intentionally performs no containment. Production execution of
account disablement, endpoint isolation, or network blocking requires workload
identity, authorization policy, durable audit, and a human approval boundary.

