# SU Flowchart Planner

## Run it locally
* Easiest: double-click **SU-Planner.html** (all data is inside the file, works offline; fonts need internet, otherwise system fonts are used).
* Or run a tiny local server (Python 3): `./run.sh` (macOS/Linux), double-click `run.command` (macOS) or `run.bat` (Windows), then open http://localhost:8000.
* **Use it from your AI (Claude, ChatGPT, Cursor…):** see [mcp/README.md](mcp/README.md). Claude Desktop setup is one config line; `node mcp/server.js --config` prints it.
* Your stars, edits and locks are saved in the browser you use, per address (file vs localhost keep separate copies).

Pastel flowchart planner for Sabancı University undergraduate programs
(CS, EE, ME majors; Physics and Mathematics minors), admit terms Fall 2019 – Spring 2027.

* `web/index.html` + `web/data.json` – the app (static; serve the folder, e.g. `python3 -m http.server -d web`).
* `data/sabanci.db` – SQLite database built from the scrape (tables: courses, offerings, prerequisites,
  degree_terms, categories, category_courses; see `schema.sql`).
* `build_db.py` – rebuilds `data/sabanci.db` and `web/data.json` from `raw/scrape.json` + `raw/minors.json`.
* `scraper/scrape_in_browser.js` – refreshes the raw data. Run it in the browser console on any
  sabanciuniv.edu degree-detail page, then `window.__SU.download()`, move the two JSON files into `raw/`
  and run `python3 build_db.py`.

P_TERM codes: `YYYY01` = Fall YYYY-(YYYY+1), `YYYY02` = Spring YYYY-(YYYY+1).

Season icons on each course box come from the course's offering history over the last
three academic years (Fall leaf, Spring flower, Summer sun).

Plan generator: required courses of every selected program + starred courses + their
prerequisites, scheduled term by term (prerequisites first, only in seasons the course
was offered recently, under the per-term SU cap), with elective placeholders for the
remaining Core / Area / Free elective credits. Edits (drag & drop, add/remove) and stars
are saved in the browser.

Simplifications: "A or B is required" picks one option (preferring one another selected
program already requires); double-major requirements are shown as the full second major.
