# Connect your AI to the SU Planner (MCP)

`mcp/server.js` is an MCP server (Model Context Protocol), the standard way to plug tools into
Claude, ChatGPT, Cursor and other assistants. Once connected, you can ask things like
*"I'm CS, admitted Fall 2025, passed MATH 101 and CS 201, I'm in Spring 2026 now. Plan the rest
with an EE double major and Machine Learning, graduating by Spring 2030."*
The AI gets the same answers as the website, because the server runs the website's own planning code.
Every plan comes with an **open_in_planner** link that opens it as a flowchart, ready to edit.

Needs **Node.js 18+** (https://nodejs.org). No `npm install`, no API keys, nothing leaves your computer.

## Tools the AI gets
| Tool | What it does |
|---|---|
| `list_programs` | majors, minors and admit terms covered |
| `search_courses` | find courses by code, name or topic, filter by program category (core/area/free/...), season or level |
| `get_course` | credits, ECTS split, prerequisites (and/or), minimum completed credits, seasons, what it unlocks, how it counts |
| `get_requirements` | every requirement category of a program and admit term, with catalog notes |
| `generate_plan` | full term-by-term plan from completed / in-progress / starred courses, current term, graduation target, SU cap, double major or minor |
| `check_plan` | checks a plan you wrote: prerequisites, seasons, credit rules, SU cap, all requirements |
| `search` / `fetch` | the two tools ChatGPT's research mode expects |

## Claude Desktop (easiest)
1. Run `node mcp/server.js --config` in this folder. It prints the exact config with your path.
2. Claude Desktop → **Settings → Developer → Edit Config**, put that block inside `"mcpServers"`:
   ```json
   {
     "mcpServers": {
       "su-planner": { "command": "node", "args": ["/FULL/PATH/su-planner/mcp/server.js"] }
     }
   }
   ```
   (Windows paths need double backslashes: `"C:\\Users\\you\\su-planner\\mcp\\server.js"`.)
3. Restart Claude Desktop. "su-planner" shows up under the tools (slider) icon.

Plan links open `SU-Planner.html` from this folder.

**Claude Code:** `claude mcp add su-planner -- node /FULL/PATH/su-planner/mcp/server.js`
**Cursor / others:** same command, `node /FULL/PATH/su-planner/mcp/server.js` (stdio).

## ChatGPT, claude.ai (web) and anything that wants a URL
These connect over HTTPS, so the server must be reachable from the internet:
1. Start it in HTTP mode: `./run-mcp.sh` (macOS/Linux) or `run-mcp.bat` (Windows), or
   `node mcp/server.js --http 8787`. That gives http://localhost:8787/mcp (and the website at http://localhost:8787/).
2. Open a public tunnel to it in a second terminal. Two free options:
   * `cloudflared tunnel --url http://localhost:8787` (https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/; no account needed), or
   * `ngrok http 8787`.
   Copy the `https://….trycloudflare.com` / `https://….ngrok-free.app` address.
3. Restart the server with that address so plan links point to it:
   `node mcp/server.js --http 8787 --public-url https://YOUR-TUNNEL-ADDRESS`
4. Add the connector:
   * **ChatGPT:** Settings → Apps & Connectors → Advanced settings → turn on **Developer mode** →
     Create / Add connector → URL `https://YOUR-TUNNEL-ADDRESS/mcp`, authentication **None**.
     Then in a chat, pick it from the + / Developer mode menu. (Needs a plan with developer mode, e.g. Plus/Pro.)
   * **claude.ai:** Settings → Connectors → Add custom connector → URL `https://YOUR-TUNNEL-ADDRESS/mcp`.

The tunnel address changes every time you start a quick tunnel, so update the connector URL when it does.
Anyone with the address can use your server while it runs; it is read-only and holds no personal data,
but stop the tunnel (Ctrl+C) when you're done.

To host it permanently for everyone (e.g. for classmates), run `node mcp/server.js --http $PORT --public-url https://your-domain`
on any Node host (Render, Railway, Fly.io, a VPS); the same address then serves both the website and `/mcp`.

## Good to know
* Terms: "Fall 2025" is fall of 2025-2026, "Spring 2026" is spring of 2025-2026, "Summer 2026" is the summer after it.
* Data is scraped from sabanciuniv.edu (see the main README to refresh it) and can be out of date; check with your advisor.
* The server reads `web/index.html` and `web/data.json`, so rebuilding the data or updating the website updates the AI tools too.
