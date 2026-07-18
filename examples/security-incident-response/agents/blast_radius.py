"""Blast-radius agent — capability ``assess-blast-radius``."""

import os

from _serve import agent_id, run_agent, think


def handle(_capability: str, payload: dict) -> dict:
    think(1.1, 1.7)
    investigations = payload.get("investigations", {})
    asset_results = [
        *investigations.get("endpoints", []),
        *investigations.get("identities", []),
        *investigations.get("cloud_resources", []),
    ]
    affected = [
        result.get("asset")
        for result in asset_results
        if result.get("disposition") != "monitored"
    ]
    monitored = [
        result.get("asset")
        for result in asset_results
        if result.get("disposition") == "monitored"
    ]
    intel = investigations.get("indicators", [])
    malicious_iocs = [item.get("indicator") for item in intel if item.get("reputation") == "malicious"]
    risk_score = min(100, 45 + len(affected) * 7 + len(malicious_iocs) * 4)

    return {
        "risk_score": risk_score,
        "assessment": "widespread-compromise" if risk_score >= 80 else "contained-compromise",
        "affected_assets": affected,
        "monitored_assets": monitored,
        "malicious_indicators": malicious_iocs,
        "likely_attack_path": [
            "Compromised workforce identity",
            "Execution on initial endpoint",
            "Credential access and lateral movement",
            "Cloud finance-data access",
        ],
        "handled_by": agent_id(),
    }


if __name__ == "__main__":
    run_agent(handle, int(os.environ.get("AGENT_PORT", "8260")))

