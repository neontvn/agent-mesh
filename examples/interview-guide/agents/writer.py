"""Writer — capability "write-questions". Run as several replicas so the mesh
load-balances across them. Input: {"role", "competency"}. Output:
{"competency", "questions": [...]}.
"""

import os

from _serve import run_agent, think


def handle(_capability: str, payload: dict) -> dict:
    think(1.0, 1.5)
    role = payload.get("role", "the role")
    competency = payload.get("competency", "General")
    questions = [
        f"Tell me about a time you applied {competency.lower()} as a {role}.",
        f"Walk me through a hard {competency.lower()} decision you made.",
        f"How do you evaluate {competency.lower()} in a teammate?",
    ]
    return {"competency": competency, "questions": questions}


if __name__ == "__main__":
    run_agent(handle, int(os.environ.get("AGENT_PORT", "8002")))
