"""
Searcher agent — wraps Exa web search behind the AgentMesh sidecar contract.

The sidecar forwards inbound A2A Invoke calls here as HTTP POST /invoke with:
  - Body: a JSON payload like {"query": "...", "max_results": 5, "objective": "..."}
  - Headers:
      Content-Type: application/json
      X-AgentMesh-Capability: search
      X-AgentMesh-Meta-<k>: <v>   (optional, ignored here)

Response body becomes the gRPC Invoke response payload, so we return JSON
like {"results": [...]} that downstream agents can consume.
"""
from __future__ import annotations

import logging
import os
from typing import List, Optional

from dotenv import load_dotenv
from fastapi import FastAPI, Header, HTTPException
from pydantic import BaseModel, Field
from exa_py import Exa

# Load .env if present (no error if absent).
load_dotenv()

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s %(name)s %(levelname)s %(message)s",
)
log = logging.getLogger("searcher")

EXA_API_KEY = os.getenv("EXA_API_KEY")
if not EXA_API_KEY:
    log.warning("EXA_API_KEY is not set; /invoke will return HTTP 500")
exa = Exa(api_key=EXA_API_KEY) if EXA_API_KEY else None

app = FastAPI(title="AgentMesh Searcher")


# ---------- wire types ----------

class SearchRequest(BaseModel):
    query: str = Field(..., description="Natural-language search query")
    max_results: int = Field(default=5, ge=1, le=10)
    objective: Optional[str] = Field(
        default=None,
        max_length=4096,
        description="Goal this search serves in the larger task; helps Exa rank results",
    )


class SearchResult(BaseModel):
    title: str = ""
    url: str = ""
    content: str = ""


class SearchResponse(BaseModel):
    results: List[SearchResult]


# ---------- handlers ----------

@app.post("/invoke", response_model=SearchResponse)
def invoke(
    req: SearchRequest,
    x_agentmesh_capability: str = Header(default="search"),
) -> SearchResponse:
    if exa is None:
        raise HTTPException(status_code=500, detail="EXA_API_KEY not configured")

    log.info(
        "search query=%r max_results=%d capability=%s",
        req.query, req.max_results, x_agentmesh_capability,
    )

    try:
        # Highlights (relevant passages) instead of full page text: keeps
        # payloads small for the summarizer's LLM calls.
        result = exa.search(
            req.query,
            type="auto",
            num_results=req.max_results,
            objective=req.objective,
            contents={"highlights": True},
        )
    except Exception as exc:
        log.exception("exa call failed")
        raise HTTPException(status_code=502, detail=f"exa error: {exc}")

    items = [
        SearchResult(
            title=r.title or "",
            url=r.url or "",
            content="\n".join(r.highlights or []),
        )
        for r in result.results
    ]
    log.info("returning %d results", len(items))
    return SearchResponse(results=items)


@app.get("/health")
def health() -> dict:
    return {"status": "ok", "agent": "searcher", "exa_configured": exa is not None}


# ---------- entrypoint ----------

if __name__ == "__main__":
    import uvicorn

    port = int(os.getenv("PORT", "8001"))
    uvicorn.run(app, host="0.0.0.0", port=port)
