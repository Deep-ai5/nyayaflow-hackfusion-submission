"""
NyayaFlow <-> Hermes Agent (Nous Research) Open-Source Bridge Adapter
---------------------------------------------------------------------
Drop this module into an external Hermes Agent instance (https://github.com/NousResearch/hermes-agent)
to let Hermes call NyayaFlow's deterministic Control Plane APIs as typed tools.

Safety Guarantee:
- Hermes Agent proposes tool calls; NyayaFlow's deterministic Control Plane disposes.
- Sensitive auto-closure, AI rejection, identity reveal, and real-contact dispatch
  remain hard-blocked server-side regardless of agent prompts or learned skills.
"""

import sys
from pathlib import Path
from typing import Any, Dict, Optional
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from nyaya_rest import execute


def get_category_rules() -> Dict[str, Any]:
    """Read live Category Master policy flags from NyayaFlow (never hardcoded)."""
    return execute('get_category_rules', {})


def search_historical_cases(query: str, category_id: Optional[str] = None, top_k: int = 5) -> Dict[str, Any]:
    """Retrieve supporting historical Nanded cases (advisory only — never overrides policy)."""
    return execute('search_historical_cases',
        {"query": query, "category_id": category_id, "top_k": top_k},
    )


def submit_confirmed_grievance(draft_payload: Dict[str, Any], *, confirmed_by_host=False) -> Dict[str, Any]:
    """Submit a citizen-confirmed complaint through NyayaFlow's 6-stage Control Plane pipeline."""
    return execute('submit_confirmed_grievance', draft_payload, confirmed_by_host=confirmed_by_host)


def create_policy_gated_work_order(grievance_id: str, note: str = "", *, confirmed_by_host=False) -> Dict[str, Any]:
    """Attempt a mock department work order; returns HTTP 403 if Control Plane denies or requires human gate."""
    return execute('create_policy_gated_work_order',
        {"grievance_id": grievance_id, "actor": "AI_SYSTEM", "note": note},
        confirmed_by_host=confirmed_by_host,
    )


def inspect_public_sanitized_trace(trace_id: str) -> Dict[str, Any]:
    """Fetch the PII-redacted Decision Evidence Record and tool-call spans for a trace."""
    return execute('inspect_public_sanitized_trace', {'trace_id': trace_id})


HERMES_TOOL_MANIFEST = [
    {"name": "get_category_rules", "fn": get_category_rules, "mode": "READ"},
    {"name": "search_historical_cases", "fn": search_historical_cases, "mode": "READ"},
    {"name": "inspect_public_sanitized_trace", "fn": inspect_public_sanitized_trace, "mode": "READ"},
]
