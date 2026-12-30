# HutHop

A web app to browse mountain huts in Switzerland, Liechtenstein, Austria, the Bavarian Alps and Trentino-South Tyrol
(SAC and hut-reservation.org, plus huts added by hand) and to suggest multi-day summer hut tours from your
constraints, with live free-bed checks.

**Status (Dec 2026):** the code is public; the running app is private, deployed at huthop.larshauptmann.com behind a login (Oracle VM, Cloudflare Access). Hut map with filters, free-beds calendar and hand
corrections; walking connections on swisstopo's trail network (OpenStreetMap's abroad); multi-day tour suggestions ranked by a fixed "best"
score (new trail, shape, free beds, opening data, …), sortable in the browser; height profiles; GPX export (whole tour or per day, for Komoot and the swisstopo app); a Share button with link previews; weather forecast, trail closures and
military shooting notices per day; snow depth at the closest SLF station in a hut's details; prices, season dates and booking details read from the hut websites, with a cost
estimate per tour and a "Cheapest" sort; a tour editor, "Your tours" and favourite huts (kept in the browser);
shareable links (the open view is in the URL); a "Book this tour" checklist; About dialog; installable as an app, with the tours in "My tours"
saved for use without a connection; a Countries setting (Switzerland by default; Austria, Bavaria and
Trentino-South Tyrol on request) keeps the map, hut list and tours to the chosen countries. See [`hut-tour-planner.md`](hut-tour-planner.md) for the project brief (requirements,
design, APIs, plan) and [`spikes/`](spikes/) for the Phase 0 findings.

![Map of the huts in Switzerland, Austria, Bavaria and Trentino-South Tyrol with a line for each pair connected by trail within 10 hours, coloured by the hardest trail category](docs/hut-graph.svg)

The route graph built by `build_edges`: one line per hut pair connected within 10 h, the longest connection it
stores, over the areas the app covers, each labelled with its number of huts (Liechtenstein, with one hut, has no
label; the SAC huts just across the French and Italian borders lie outside the shaded areas). Dotted purple lines use unofficial OpenStreetMap paths, which reach huts away from the signposted
trails. Hollow huts have no trail connection, usually because no path within reach leads to them.
Bus and train stops are left out. Regenerate the figure with `uv run python docs/graph_figure.py` (it reads
`data/huthop.db` and the border files `data/countries.json` and `data/osm/border_<code>.json`; for a local copy of
the server's data, see the data workflow in [`docs/deployment.md`](docs/deployment.md)).

## Setup

Requires [uv](https://docs.astral.sh/uv/) and Python 3.12.

```sh
uv sync                                   # create .venv and install dependencies
uv run python -m app.ingest.refresh       # huts, stops, timetable, trails (if new) and route graph (if needed)
uv run uvicorn app.main:app --reload      # http://localhost:8000
uv run pytest                             # tests (use a throwaway database, see tests/conftest.py)
uv run playwright install chromium        # once: the browser for the mobile tests (tests/test_mobile.py)
```

`refresh` runs the individual jobs (`countries`, `sync_sac`, `sync_hrs`, `at_transit`, `transit_feeds`, `load_stops`,
`osm_trails`, `trail_map`, `load_timetable`, `osm_access`, `build_edges`, `footprints`), downloads a new swissTLM3D edition
only when swisstopo publishes one, and rebuilds the route graph only when hut/stop positions or trails changed
(`--rebuild` forces it). Each run is logged to `data/refresh_log.json`. Run it weekly during the season.
`sync_sac --from-file data/raw/sac/huts.json` re-imports the last saved API response without fetching.
Huts abroad (Austria, the Bavarian Alps, Trentino-South Tyrol) come from hut-reservation.org (`sync_hrs`: hut info found by probing ids, opening months from each
hut's booking calendar, responses kept in `data/raw/hrs/`; `--offline` re-imports them without fetching).

Deployment (Oracle VM, Cloudflare tunnel and Access), backups and the data workflow: see [`docs/deployment.md`](docs/deployment.md).
Changing data needs the admin password once one is set (`python -m app.admin set-password`); on the server,
changes are refused until then.

Settings: `huthop.toml`, read on every request and baked into the Docker image: the weights of the "best" tour
order (shown in the app's About dialog) and the impressum. Manual corrections: "Edit hut data" in a hut's detail
view, "+ Add hut" in the hut list, and excluding a connection in a hut's connection list; all survive re-syncs and
rebuilds. New huts get walking connections at the next `refresh`.

`refresh` downloads the swissTLM3D hiking network (swisstopo open data, about 200 MB) into `data/tlm/` when needed,
and the official timetables (GTFS, opentransportdata.swiss, about 90 MB each: this year's and, from autumn, next
year's) into `data/gtfs/` when a new edition is out. They give the lines and summer departures of each stop (a hut
only gets a connection to the closest stop of each line) and on which days and from when to when each stop is
served: tours start and end at the closest stop that runs on that day (cable car and lift stations included).
Liechtenstein needs no sources of its own: the SAC portal lists its huts (Pfälzerhütte), and swissTLM3D, the
federal stop list and the Swiss timetable cover it. `countries` tags every hut and stop with its country from
swisstopo's swissBOUNDARIES3D (`data/countries.json`); trail closures and shooting notices are only published for
Switzerland, so a tour day that leaves it says where they were not checked.
Huts more than 500 m from a signposted trail (glacier and high-alpine huts, bivouacs) get the shortest
OpenStreetMap path to one, fetched with the Overpass API by `osm_access` into `data/osm/access.json`, with heights from
the Open-Meteo elevation API (Copernicus DEM, ~90 m; the free tier's rate limit makes a fetch take several minutes).
The build adds these as trail category 4, "unofficial path", which the planner only uses with "Hardest trail:
Unofficial" in the settings. They are fetched again only when the set of far huts changes (`--force` to refetch); a
hut that only became far in this run gets its path at the next one.
Outside Switzerland and Liechtenstein, in the regions of `app/ingest/regions.py` (Austria; Bavaria south of
47.9° N; Trentino-South Tyrol), the trails come from OpenStreetMap: `osm_trails` downloads each region's extract
(Austria and Bavaria ~800 MB each from Geofabrik, Trentino-South Tyrol ~130 MB from openstreetmap.fr; again after
30 days) into `data/osm/` and extracts the hiking network into `data/osm/trails_<code>.gpkg` (signposted: ways in
hiking routes and paths with a `sac_scale`, and tracks and minor roads within 1 km of a hut; other paths as
category 4) and the country's part of the region into `data/osm/border_<code>.json`. Where two extracts overlap,
the first region in `REGIONS` has the trails. Heights come from the Copernicus DEM GLO-30 (`dem`, tiles cached in `data/dem/`).
`build_edges` uses them instead of swissTLM3D within the extracts' areas and joins both networks at the border.
Without the trail file, it builds on swissTLM3D alone. `trail_map` turns the trail files into the map's trail overlay
there (`data/osm/trails_map_<code>.npz`, served as `/api/trail-tiles`); without it the map shows Waymarked Trails.
On the server, `server/refresh.sh` does the same in a one-off container (see the deployment doc). Edges without a stored
footprint (grid cells and shape samples for the tour search) get one with `python -m app.ingest.footprints`, which
`refresh` also runs.

Every tour search is stored in the `search_log` table (query with the date window `flex_days`, number of results,
best tour, duration) for analysing searches: `sqlite3 data/huthop.db "SELECT * FROM search_log ORDER BY id DESC LIMIT 20"`.

Other commands: `python -m app.backup` (dated copy in `data/backups/`, keeps 14), `python -m app.admin set-password`.

## Contributing

No secrets or accounts are needed to run HutHop locally: `refresh` fetches all data from public sources, and
locally no admin password is required. Austrian timetables (`at_transit`, GTFS from Mobilitätsverbünde
Österreich, free licence) need a free account at user.mobilitaetsverbuende.at in `MVO_USERNAME` and `MVO_PASSWORD`;
without it they are skipped. The German and Italian timetables (`transit_feeds`) are open and need no account. Only
`python -m app.ingest.scrape_huts` (prices and season dates from the hut websites) needs Gemini on Vertex AI via your own `gcloud` login and project (`GEMINI_PROJECT`).

Work on a branch and open a pull request against `main`. CI runs `uv run ruff check .` and `uv run pytest -q` on
every pull request (including the mobile browser tests, with screenshots of failures as a build artifact);
run both before pushing. A merge into `main` builds the Docker image and deploys it to the live
server, so `main` only changes through reviewed pull requests.

The interface is in English and German (French and Italian to come). Texts in `web/` go through `t("English
text")` (`web/js/i18n.js`): the English wording is the key, and `web/js/i18n/de.js` has the German for it
(Swiss usage: "ss", informal "du"); `web/js/i18n/en.js` only has English plurals. Static text in
`web/index.html` is translated by its wording at start-up. `tests/test_i18n.py` fails when a text has no German.

## Layout

```
app/
  main.py    FastAPI app: routers, /api/health, static frontend (revalidated on every load)
  admin.py   admin password (HTTP Basic) for data-changing routes; `python -m app.admin set-password`
  backup.py  database backup; config.py: huthop.toml
  api/       routes: huts (list, detail, /availability calendar, /weather), edges (connections, exclude), manual
             (overrides, added huts), tours (/suggest, /{id}, /{id}/gpx (?day=N for one day), /{id}/warnings, /{id}/options for the editor, /huts/{id}/tour, /stops),
             info (About dialog), feedback (sent from the app; reading it needs the admin password)
  db/        schema.sql (tables, views, change-counter triggers) and connect() (migrations, WAL)
  ingest/    offline jobs: refresh, sync_sac, sync_hrs (huts abroad from hut-reservation.org), load_stops, load_timetable, osm_access, build_edges, footprints,
             countries (borders of Switzerland, Liechtenstein and the regions; which country each hut and stop is in),
             regions (the areas abroad), osm_trails, trail_map and dem (OpenStreetMap trails abroad, their map
             overlay and heights), at_transit, transit_feeds and foreign_transit (timetables and stops abroad),
             scrape_huts (prices, season dates and booking from the hut websites)
  planner/   graph (model, loading, cache), tours (beam search, scoring, rebuilding, diversity),
             planning (search with free-bed rounds, rebuild by id: what the API calls), ranking (sub-scores,
             "best"), geometry (retracing, shape), costs (price estimate), availability (cache, classification, calendar), opening,
             transit (stops served on a date, departures, rides), editing (tour editor: possible edits, warnings), gpx,
             hiking_time, polyline
  clients/   external APIs (SAC, hut-reservation.org, weather via Open-Meteo, geo.admin closures and
             shooting notices, hut websites, Gemini); USER_AGENT for all outgoing requests
web/         static frontend (MapLibre, vendored in web/vendor/; base maps TopPlusOpen and swisstopo, Noto Sans in web/fonts/; no build step), ES modules in web/js/:
             main (wiring), state (URL hash), map, huts (list, detail), beds (free-beds calendar), weather,
             connections, tours (form, results, sorting, opening a tour), tour-detail (timeline, profiles),
             tour-editor (editing a tour), booking (book-this-tour checklist), your-tours and favourites (kept in the browser), settings (general
             settings and units, kept in the browser), editor (hut data),
             info (About dialog), feedback (dialog), offline (saving "My tours" for offline use), i18n (translations;
             dictionaries in web/js/i18n/), util; sw.js: the service worker (app shell and saved tours offline),
             manifest.json and icons: the installable app
server/      compose.yaml, update.sh (deploy) and refresh.sh (data refresh and graph build) for the server
docs/        deployment plan, route graph figure
spikes/      Phase 0 experiments and findings (historical)
tests/
```

## Usage and data

The code is open source under the [MIT licence](LICENSE). The licence covers the code only, not the data it loads.

No data is in this repository: the app fetches it from its sources into a local database (`data/`, not in git). The hosted app is for private, non-commercial use, behind a login; opening it to the public is planned, but only once SAC has given its written consent. Hut data comes from the SAC (© sac-cas.ch) and must not be redistributed: if you run your own copy, keep it private too. Maps and trail data © swisstopo; outside Switzerland and Liechtenstein the map shows BKG's TopPlusOpen (© BKG, dl-de/by-2-0), and the trails of our OpenStreetMap network in the regions abroad and Waymarked Trails' hiking routes (CC BY-SA) beyond it, cut at the border (`web/js/map.js`). Unofficial paths © OpenStreetMap contributors (ODbL). Suggested tours are planning aids: always check difficulty, conditions, weather and official sources before you go.
