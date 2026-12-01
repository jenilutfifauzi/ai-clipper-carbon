"""Write agent-server.json beside it: the Agent's scoped MCP server (backend/app/mcp_server.py, /mcp/agent)
as the phone's Agent sends it to a model, its instructions and its tools' names, descriptions and
input schemas, from the backend's own code (mobile/src/local/agent):

    cd backend && uv run python ../mobile/assets/backend/export_agent.py

test/local-agent.test.mjs checks it against test/fixtures/agent.json; run both again when a tool changes.
"""

import asyncio
import json
from pathlib import Path
from types import SimpleNamespace

from app.agent.scope import ScopeRegistry
from app.mcp_server import build_mcp

OUT = Path(__file__).resolve().parent / "agent-server.json"

scoped = build_mcp(SimpleNamespace(state=SimpleNamespace(agent_scopes=ScopeRegistry())), scoped=True)
tools = asyncio.run(scoped.list_tools())
OUT.write_text(
    json.dumps(
        {
            "instructions": scoped.instructions,
            "tools": [{"name": tool.name, "description": tool.description, "inputSchema": tool.input_schema} for tool in tools],
        },
        ensure_ascii=False,
    )
    + "\n"
)
print(len(tools), "tools")
