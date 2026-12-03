@echo off
REM Serves the planner at http://localhost:8000 (needs Python 3)
cd /d "%~dp0web"
start "" http://localhost:8000
python -m http.server 8000
