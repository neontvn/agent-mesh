"""Identity investigation agent — capability ``investigate-identity``."""

import os

from _serve import agent_id, run_agent, think


def handle(_capability: str, payload: dict) -> dict:
    think(0.9, 1.5)
    identity = payload.get("identity", "unknown-user")
    service_account = identity.startswith("svc-")

    return {
        "asset_type": "identity",
        "asset": identity,
        "disposition": "likely-compromised",
        "confidence": 0.88 if service_account else 0.93,
        "findings": [
            "Successful login from a previously unseen network",
            "New access credential created shortly after login",
            "Authentication overlapped with affected endpoint activity",
        ],
        "evidence": [
            f"iam://sign-ins/{identity}",
            f"iam://privilege-events/{identity}",
        ],
        "handled_by": agent_id(),
    }


if __name__ == "__main__":
    run_agent(handle, int(os.environ.get("AGENT_PORT", "8230")))

