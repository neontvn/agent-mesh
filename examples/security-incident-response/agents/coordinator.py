"""Incident coordinator — capability ``coordinate-incident``.

The coordinator knows only capability names. AgentMesh discovers concrete
instances, balances the fan-out, retries failures, and records the call graph.
"""

import os
import sys
from concurrent.futures import ThreadPoolExecutor, as_completed

_REPO_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", ".."))
sys.path.insert(0, os.path.join(_REPO_ROOT, "clients", "python"))

from agentmesh import Mesh  # noqa: E402

from _serve import run_agent, think  # noqa: E402

mesh = Mesh()


def _fan_out(alert_id: str, triage: dict) -> dict:
    scope = triage.get("scope", {})
    work = []
    for endpoint in scope.get("endpoints", []):
        work.append(("endpoints", "investigate-endpoint", {"endpoint": endpoint}))
    for identity in scope.get("identities", []):
        work.append(("identities", "investigate-identity", {"identity": identity}))
    for resource in scope.get("cloud_resources", []):
        work.append(("cloud_resources", "investigate-cloud", {"resource": resource}))
    for indicator in scope.get("indicators", []):
        work.append(("indicators", "enrich-indicators", {"indicator": indicator}))

    results = {"endpoints": [], "identities": [], "cloud_resources": [], "indicators": []}
    with ThreadPoolExecutor(max_workers=max(1, len(work))) as executor:
        futures = {
            executor.submit(
                mesh.invoke,
                capability,
                {"alert_id": alert_id, **item},
                {"incident_id": alert_id},
            ): category
            for category, capability, item in work
        }
        for future in as_completed(futures):
            results[futures[future]].append(future.result())

    for values in results.values():
        values.sort(key=lambda result: result.get("asset", result.get("indicator", "")))
    return results


def handle(_capability: str, payload: dict) -> dict:
    alert_id = payload.get("alert_id", "INC-DEMO-001")
    metadata = {"incident_id": alert_id}

    think(0.8, 1.2)
    triage = mesh.invoke("triage-alert", payload, metadata)
    investigations = _fan_out(alert_id, triage)

    think(0.7, 1.0)
    blast_radius = mesh.invoke(
        "assess-blast-radius",
        {"alert_id": alert_id, "triage": triage, "investigations": investigations},
        metadata,
    )
    containment = mesh.invoke(
        "recommend-containment",
        {"alert_id": alert_id, "blast_radius": blast_radius},
        metadata,
    )
    return mesh.invoke(
        "generate-incident-report",
        {
            "alert_id": alert_id,
            "triage": triage,
            "investigations": investigations,
            "blast_radius": blast_radius,
            "containment": containment,
        },
        metadata,
    )


if __name__ == "__main__":
    run_agent(handle, int(os.environ.get("AGENT_PORT", "8200")))

