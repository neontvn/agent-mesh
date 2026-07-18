"""Alert triage agent — capability ``triage-alert``."""

import os

from _serve import agent_id, run_agent, think


def _unique(values: list[str]) -> list[str]:
    return list(dict.fromkeys(value for value in values if value))


def handle(_capability: str, payload: dict) -> dict:
    think(0.8, 1.3)
    signals = payload.get("signals", [])
    signal_text = " ".join(signals).lower()
    ransomware_markers = ("file rename", "shadow copy", "ransom", "encryption")
    suspected_ransomware = any(marker in signal_text for marker in ransomware_markers)

    return {
        "alert_id": payload.get("alert_id", "INC-DEMO-001"),
        "classification": "suspected-ransomware" if suspected_ransomware else "suspicious-activity",
        "severity": "critical" if suspected_ransomware else payload.get("severity", "high"),
        "confidence": 0.94 if suspected_ransomware else 0.78,
        "hypotheses": [
            "Ransomware execution followed by attempted lateral movement",
            "Compromised identity used to access cloud-hosted finance data",
        ],
        "scope": {
            "endpoints": _unique([
                payload.get("initial_host", ""),
                *payload.get("related_hosts", []),
            ]),
            "identities": _unique([
                payload.get("user", ""),
                *payload.get("related_identities", []),
            ]),
            "cloud_resources": _unique(payload.get("cloud_resources", [])),
            "indicators": _unique(payload.get("indicators", [])),
        },
        "handled_by": agent_id(),
    }


if __name__ == "__main__":
    run_agent(handle, int(os.environ.get("AGENT_PORT", "8210")))

