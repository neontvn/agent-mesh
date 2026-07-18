"""Threat-intelligence agent — capability ``enrich-indicators``."""

import os

from _serve import agent_id, run_agent, think


def _indicator_type(indicator: str) -> str:
    if indicator.startswith("sha256:"):
        return "file-hash"
    if indicator.replace(".", "").isdigit():
        return "ip-address"
    return "domain"


def handle(_capability: str, payload: dict) -> dict:
    think(0.8, 1.4)
    indicator = payload.get("indicator", "unknown")
    provider = os.environ.get("AGENT_VARIANT", "Community Threat Exchange")
    indicator_type = _indicator_type(indicator)

    return {
        "indicator": indicator,
        "indicator_type": indicator_type,
        "reputation": "malicious",
        "confidence": 0.92 if indicator_type == "file-hash" else 0.86,
        "associations": ["ransomware-infrastructure", "credential-access"],
        "provider": provider,
        "handled_by": agent_id(),
    }


if __name__ == "__main__":
    run_agent(handle, int(os.environ.get("AGENT_PORT", "8250")))

