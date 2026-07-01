"""Planner — capability "interview-kit".

Decomposes a role into competencies, fans out one parallel "write-questions"
call per competency (load-balanced across the writer replicas by the mesh),
then runs critic and compiler. Input: {"role"}. Output: {"role", "guide_markdown"}.
"""

import os
import sys
from concurrent.futures import ThreadPoolExecutor

_REPO_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", ".."))
sys.path.insert(0, os.path.join(_REPO_ROOT, "clients", "python"))

from agentmesh import Mesh  # noqa: E402

from _serve import run_agent, think  # noqa: E402

mesh = Mesh()

COMPETENCIES = [
    "System design",
    "Debugging",
    "Data modeling",
    "Collaboration",
    "Ownership",
    "Communication",
]


def handle(_capability: str, payload: dict) -> dict:
    think(1.1, 1.5)
    role = payload.get("role", "Software Engineer")

    with ThreadPoolExecutor(max_workers=len(COMPETENCIES)) as ex:
        sections = list(ex.map(
            lambda c: mesh.invoke("write-questions", {"role": role, "competency": c}),
            COMPETENCIES,
        ))

    think(1.0, 1.3)  # let the writer responses land before calling the critic
    critique = mesh.invoke("critique", {"sections": sections})

    think(1.0, 1.3)  # let the critique land before compiling
    guide = mesh.invoke("compile", {
        "role": role,
        "sections": sections,
        "critique": critique["critique"],
    })

    think(1.0, 1.3)  # let the compile response land before returning to the caller
    return guide


if __name__ == "__main__":
    run_agent(handle, int(os.environ.get("AGENT_PORT", "8000")))
