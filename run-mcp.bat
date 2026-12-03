@echo off
REM Starts the AI connector (MCP) at http://localhost:8787/mcp plus the planner at http://localhost:8787/
cd /d "%~dp0"
if "%~1"=="" (node mcp\server.js --http 8787) else (node mcp\server.js --http 8787 --public-url %1)
pause
