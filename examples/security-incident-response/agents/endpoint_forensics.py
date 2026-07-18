"""Endpoint forensics agent — capability ``investigate-endpoint``."""

import os

from _serve import agent_id, run_agent, think


def handle(_capability: str, payload: dict) -> dict:
    think(1.0, 1.7)
    hostname = payload.get("endpoint", "unknown-host")
    score_seed = sum(ord(char) for char in hostname)
    compromised = score_seed % 4 != 0

    if compromised:
        findings = [
            "Unsigned process launched from a user-writable directory",
            "Volume shadow-copy deletion command observed",
            "Outbound connection matched an investigation indicator",
        ]
        disposition = "likely-compromised"
        confidence = 0.91
    else:
        findings = [
            "No malicious persistence found",
            "Related authentication observed but execution evidence was absent",
        ]
        disposition = "monitored"
        confidence = 0.76

    return {
        "asset_type": "endpoint",
        "asset": hostname,
        "disposition": disposition,
        "confidence": confidence,
        "findings": findings,
        "evidence": [
            f"edr://process-tree/{hostname}",
            f"edr://network-events/{hostname}",
        ],
        "handled_by": agent_id(),
    }


if __name__ == "__main__":
    run_agent(handle, int(os.environ.get("AGENT_PORT", "8220")))

