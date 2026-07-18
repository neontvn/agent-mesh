"""Containment advisor — capability ``recommend-containment``.

This demo deliberately recommends actions but never executes them.
"""

import os

from _serve import agent_id, run_agent, think


def handle(_capability: str, payload: dict) -> dict:
    think(0.9, 1.4)
    blast_radius = payload.get("blast_radius", {})
    affected = blast_radius.get("affected_assets", [])

    return {
        "mode": "recommendation-only",
        "human_approval_required": True,
        "immediate_actions": [
            {
                "priority": 1,
                "action": "Isolate affected endpoints from the network",
                "targets": [asset for asset in affected if "-ws-" in asset or "runner" in asset],
            },
            {
                "priority": 2,
                "action": "Revoke active sessions and rotate credentials",
                "targets": [asset for asset in affected if "@" in asset or asset.startswith("svc-")],
            },
            {
                "priority": 3,
                "action": "Restrict access to affected cloud resources",
                "targets": [asset for asset in affected if "api" in asset or "archive" in asset],
            },
            {
                "priority": 4,
                "action": "Block confirmed malicious indicators at enforcement points",
                "targets": blast_radius.get("malicious_indicators", []),
            },
        ],
        "preserve_before_action": [
            "Endpoint volatile-memory evidence",
            "Identity and cloud audit logs",
            "Relevant process, file, and network telemetry",
        ],
        "handled_by": agent_id(),
    }


if __name__ == "__main__":
    run_agent(handle, int(os.environ.get("AGENT_PORT", "8270")))

