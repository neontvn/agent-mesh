"""Compiler — capability "compile". Input: {"role", "sections", "critique"}.
Output: {"role", "guide_markdown"}.
"""

import os

from _serve import run_agent, think


def handle(_capability: str, payload: dict) -> dict:
    think(1.0, 1.5)
    role = payload.get("role", "the role")
    sections = payload.get("sections", [])
    critique = payload.get("critique", [])

    lines = [f"# Interview Kit — {role}", ""]
    for s in sections:
        lines.append(f"## {s.get('competency', '')}")
        for i, q in enumerate(s.get("questions", []), start=1):
            lines.append(f"{i}. {q}")
        lines.append("")
    if critique:
        lines.append("## Reviewer notes")
        lines += [f"- {c}" for c in critique]
        lines.append("")

    return {"role": role, "guide_markdown": "\n".join(lines)}


if __name__ == "__main__":
    run_agent(handle, int(os.environ.get("AGENT_PORT", "8004")))
