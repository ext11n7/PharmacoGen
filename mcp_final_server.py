"""Two domain MCP tools used by the final assignment harness."""
from __future__ import annotations

from mcp.server import MCPServer

from rag_core import check_citations, search

class StrictMCPServer(MCPServer):
    async def list_tools(self):
        tools = await super().list_tools()
        for tool in tools:
            tool.input_schema["additionalProperties"] = False
        return tools


mcp = StrictMCPServer("pharmacogen-final", description="RAG tools for the PharmacoGen reference chat", version="1.0.0")


@mcp.tool()
def search_fragments(query: str, top_k: int = 3, threshold: float = 0.12) -> dict:
    """Search the local pharmacogenomics fragment index."""
    return search(query, top_k, threshold)


@mcp.tool()
def check_answer_citations(answer: str, fragment_ids: list[str]) -> dict:
    """Check that answer citations belong to the fragments retrieved in this turn."""
    return check_citations(answer, [{"id": fragment_id} for fragment_id in fragment_ids])


if __name__ == "__main__":
    mcp.run(transport="stdio")
