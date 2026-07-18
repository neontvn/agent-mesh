"""Evidence reporter — capability ``generate-incident-report``."""

import os

from _serve import agent_id, run_agent, think


def handle(_capability: str, payload: dict) -> dict:
    think(1.0, 1.6)
    triage = payload.get("triage", {})
    investigations = payload.get("investigations", {})
    blast = payload.get("blast_radius", {})
    containment = payload.get("containment", {})
    alert_id = payload.get("alert_id", "INC-DEMO-001")

    lines = [
        f"# Incident Report — {alert_id}",
        "",
        "## Executive summary",
        (
            f"The alert was classified as **{triage.get('classification', 'unknown')}** "
            f"with **{triage.get('severity', 'unknown')}** severity. The correlated "
            f"blast-radius score is **{blast.get('risk_score', 0)}/100**."
        ),
        "",
        "## Affected assets",
    ]
    lines.extend(f"- {asset}" for asset in blast.get("affected_assets", []))
    lines.extend(["", "## Investigation evidence"])

    for category in ("endpoints", "identities", "cloud_resources"):
        for result in investigations.get(category, []):
            lines.append(
                f"- **{result.get('asset', 'unknown')}** — "
                f"{result.get('disposition', 'unknown')} "
                f"(agent: `{result.get('handled_by', 'unknown')}`)"
            )
    for result in investigations.get("indicators", []):
        lines.append(
            f"- **{result.get('indicator', 'unknown')}** — {result.get('reputation', 'unknown')} "
            f"via {result.get('provider', 'unknown')} "
            f"(agent: `{result.get('handled_by', 'unknown')}`)"
        )

    lines.extend(["", "## Recommended containment"])
    for item in containment.get("immediate_actions", []):
        targets = ", ".join(item.get("targets", [])) or "No targets identified"
        lines.append(f"{item.get('priority', '-')}. {item.get('action')} — {targets}")
    lines.extend([
        "",
        "> No containment action was executed. Human authorization is required.",
        "",
    ])

    return {
        "alert_id": alert_id,
        "status": "awaiting-human-authorization",
        "risk_score": blast.get("risk_score", 0),
        "incident_report_markdown": "\n".join(lines),
        "handled_by": agent_id(),
    }


if __name__ == "__main__":
    run_agent(handle, int(os.environ.get("AGENT_PORT", "8280")))

