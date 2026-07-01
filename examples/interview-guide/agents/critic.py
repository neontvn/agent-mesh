"""Critic — capability "critique". Input: {"sections"}. Output: {"critique": [...]}.
"""

import os

from _serve import run_agent, think


def handle(_capability: str, payload: dict) -> dict:
    think(1.0, 1.5)
    sections = payload.get("sections", [])
    critique = [
        f"{s.get('competency', '?')}: add a follow-up probing trade-offs."
        for s in sections
    ]
    return {"critique": critique or ["No sections to review."]}


if __name__ == "__main__":
    run_agent(handle, int(os.environ.get("AGENT_PORT", "8003")))
