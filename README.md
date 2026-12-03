# SU Flowchart Planner

Pastel flowchart planner for Sabancı University undergraduate programs: Computer Science, Electronics and
Mechatronics Engineering majors, Physics and Mathematics minors, admit terms Fall 2019 to Spring 2027.
Pick your program and admit term, star the courses you want, and it builds a term-by-term plan that respects
prerequisites, seasons, credit limits and every degree requirement (double major and minor included).

## Use it with your AI
Click **Connect your AI** at the top of the site, copy the link, and add it once:
* **Claude:** Settings → Connectors → Add custom connector → paste the link.
* **ChatGPT:** Settings → Apps & Connectors → Advanced → Developer mode on → Create connector → paste the link (authentication: none).

Then just ask, for example *"I'm CS, admitted Fall 2025, I passed MATH 101 and CS 201. Plan the rest with an EE double major."*
The AI can search courses, explain prerequisites and requirements, and generate or check plans. Every plan
comes with a link that opens it in the site.

## Hosting
`node mcp/server.js` serves the site at `/` and the AI connector at `/mcp` (Node 18+, no dependencies).
On Render: New → Blueprint → pick this repo (uses `render.yaml`). Any Docker host works too (`Dockerfile`).

## Data
Scraped from sabanciuniv.edu degree pages and the course catalog; it can be out of date, so check with your advisor.
* `web/data.json` – what the site and connector use; `data/sabanci.db` – the same data as SQLite (`schema.sql`).
* To refresh: run `scraper/scrape_in_browser.js` in the browser console on a sabanciuniv.edu degree-detail page,
  save the JSON files into `raw/`, then `python3 build_db.py`.
