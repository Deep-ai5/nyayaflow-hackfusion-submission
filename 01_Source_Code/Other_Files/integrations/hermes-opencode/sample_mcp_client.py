# MIT License
#
# Copyright (c) 2026 NyayaFlow Authors

"""
Sample Model Context Protocol (MCP) Client for NyayaFlow
--------------------------------------------------------
Demonstrates invoking NyayaFlow MCP tools over JSON-RPC 2.0.
Verifies safe READ tools, WRITE_GATED tools, and the fail-closed interception
of prohibited actions (e.g. reject_grievance).
"""

import json
import subprocess
import sys
from typing import Any, Dict


class McpDirectClient:
    """Interacts with NyayaFlowMcpServer directly or via subprocess."""

    def __init__(self):
        # Direct class import for test agility
        from mcp_server import NyayaFlowMcpServer
        self.server = NyayaFlowMcpServer()
        self.req_counter = 0

    def call_rpc(self, method: str, params: Dict[str, Any]) -> Dict[str, Any]:
        self.req_counter += 1
        req = {
            "jsonrpc": "2.0",
            "id": self.req_counter,
            "method": method,
            "params": params,
        }
        return self.server.handle_request(req)


def main():
    print("=" * 70)
    print("  NyayaFlow Model Context Protocol (MCP) Client Verification")
    print("=" * 70)

    client = McpDirectClient()

    # 1. Initialize Handshake
    print("\n[1] Initializing MCP Session:")
    init_res = client.call_rpc("initialize", {})
    print(f"Server Info: {init_res['result']['serverInfo']}")

    # 2. List Registered Tools
    print("\n[2] Requesting Available Tools (`tools/list`):")
    list_res = client.call_rpc("tools/list", {})
    tools = list_res["result"]["tools"]
    print(f"Discovered {len(tools)} MCP Tools:")
    for t in tools:
        print(f" - {t['name']}: {t['description']}")

    # 3. Call Safe READ Tool
    print("\n[3] Calling Safe Tool `get_category_rules`:")
    read_res = client.call_rpc("tools/call", {
        "name": "get_category_rules",
        "arguments": {"category_id": "C009"},
    })
    read_content = json.loads(read_res["result"]["content"][0]["text"])
    print(f"Result: {json.dumps(read_content, indent=2)}")

    # 4. Call WRITE_GATED Tool (Confirmed Grievance)
    print("\n[4] Calling Gated Tool `submit_confirmed_grievance` (with citizen_confirmed=True):")
    submit_res = client.call_rpc("tools/call", {
        "name": "submit_confirmed_grievance",
        "arguments": {
            "citizen_name": "Vikram Shinde",
            "original_text": "शिवाजी नगर वजिराबाद भागात स्ट्रीट लाईट बंद आहेत",
            "category_id": "C009",
            "taluka": "Nanded",
            "citizen_confirmed": True,
        },
    })
    assert submit_res['result']['isError']
    print('Host approval required; no report submitted.')

    # 5. Call Prohibited Tool `reject_grievance` (Cedar Fail-Closed Intercept)
    print("\n[5] Calling Prohibited Tool `reject_grievance` (Testing Cedar Invariant):")
    prohibited_res = client.call_rpc("tools/call", {
        "name": "reject_grievance",
        "arguments": {
            "grievance_id": "GRV-MCP-2026-001",
            "reason": "Not enough budget.",
        },
    })
    assert prohibited_res['result']['isError']
    print('[PASS] Unlisted tool refused by MCP adapter.')

    print("\n" + "=" * 70)
    print("  MCP Tools Verified Successfully!")
    print("=" * 70)


if __name__ == "__main__":
    main()
