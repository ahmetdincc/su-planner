#!/bin/sh
# Starts the AI connector (MCP) over HTTP at http://localhost:8787/mcp plus the planner at http://localhost:8787/
# Pass a tunnel address to make plan links public:  ./run-mcp.sh https://xyz.trycloudflare.com
cd "$(dirname "$0")" && if [ -n "$1" ]; then node mcp/server.js --http 8787 --public-url "$1"; else node mcp/server.js --http 8787; fi
