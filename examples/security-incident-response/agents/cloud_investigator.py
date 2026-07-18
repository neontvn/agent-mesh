"""Cloud investigation agent — capability ``investigate-cloud``."""

import os

from _serve import agent_id, run_agent, think


def handle(_capability: str, payload: dict) -> dict:
    think(1.0, 1.6)
    resource = payload.get("resource", "unknown-resource")
    data_store = any(token in resource for token in ("archive", "bucket", "data"))

    return {
        "asset_type": "cloud-resource",
        "asset": resource,
        "disposition": "accessed-by-compromised-identity",
        "confidence": 0.89,
        "findings": [
            "Access originated from a newly created credential",
            "Read volume exceeded the resource's normal baseline",
            "Sensitive data access detected" if data_store else "Configuration enumeration detected",
        ],
        "evidence": [
            f"cloud-audit://activity/{resource}",
            f"cloud-audit://access-pattern/{resource}",
        ],
        "handled_by": agent_id(),
    }


if __name__ == "__main__":
    run_agent(handle, int(os.environ.get("AGENT_PORT", "8240")))

