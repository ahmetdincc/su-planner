#!/bin/sh
# Serves the planner at http://localhost:8000 (needs Python 3)
cd "$(dirname "$0")/web" && echo "Open http://localhost:8000 in your browser (Ctrl+C to stop)" && python3 -m http.server 8000
