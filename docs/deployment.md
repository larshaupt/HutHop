# HutHop deployment

Live on the Oracle VM since 2026-10-26 (before: the home server `server2`, see History); this file is kept up to date
(last: 2026-10-26).

## Summary

HutHop runs on the Oracle Cloud VM `oracle` with Docker Compose, next to the website. The website's Cloudflare tunnel
publishes it at **https://huthop.larshauptmann.com**, behind a Cloudflare Access login (email code), so only invited
people can open it. GitHub Actions builds the image, and the server pulls it every 5 minutes. The app itself only has
an admin password for changing data.

- **Push to deploy.** A push to `main` runs the tests and publishes `ghcr.io/larshaupt/huthop:latest` for amd64 and
  arm64. Cron on the server picks it up within 5 minutes.
- **Everything on the server.** One FastAPI container and a SQLite file. Data refreshes and the route graph build
  (about 2 GB RAM) run in a one-off container from the same image (`server/refresh.sh`).
- **Private by login.** The container has no public port. Cloudflare Access lets in only the listed email addresses;
  the tunnel is outgoing only, so nothing on the VM accepts connections from the internet.

## App profile

Serving HutHop takes little: a few hundred MB of RAM and a fraction of a CPU. Only the yearly route graph build is heavy.

| Part | What it is | Why it matters for deployment |
| --- | --- | --- |
| Web app | One FastAPI/uvicorn process (`app/main.py`); the static frontend in `web/` needs no build step | One container is enough |
| Database | SQLite `data/huthop.db`, about 100 MB, WAL mode; path set with `HUTHOP_DB` | One persistent volume; no database server |
| `sync_sac` | Fetches SAC huts, about 10 s and 5 requests | Weekly, in `server/refresh.sh` |
| `load_stops` | Public transport stops, about 5 MB download | Weekly, in `server/refresh.sh` |
| `load_timetable` | Lines, summer departures and service days per stop (GTFS, this year's and next year's timetable), about 90 MB download each when a new weekly edition is out, ~600 MB RAM to read both | Weekly; rebuilds the graph only if lines changed |
| Austrian timetables (`at_transit`) | 8 GTFS datasets from data.mobilitaetsverbuende.at, about 420 MB per year; needs the account in `server/.env` (`MVO_USERNAME=…`, `MVO_PASSWORD=…`, `chmod 600`), skipped without it | Weekly, in `server/refresh.sh` |
| OpenStreetMap trails (`osm_trails`, `trail_map`) | Extracts of Austria and Bavaria (~800 MB each) and Trentino-South Tyrol (~130 MB), again after 30 days; extracting peaks at ~1.5 GB RAM and takes ~8 min for Austria, ~7 min for Bavaria, ~2 min for Trentino-South Tyrol | Monthly, in `server/refresh.sh`; don't run alongside `build_edges` |
| German and Italian timetables (`transit_feeds`) | Open GTFS, no account: gtfs.de Germany (~280 MB, only the next ~30 days), South Tyrol (~150 MB), Trentino (~12 MB); each downloaded when changed and cut to its region (~16 MB kept in `data/gtfs/de`, `data/gtfs/it`), ~100 MB RAM; one source failing doesn't stop the others | Weekly, in `server/refresh.sh` |
| `build_edges` | Route graph on swissTLM3D and the OpenStreetMap trails of the regions abroad (Austria, Bavaria, Trentino-South Tyrol): about 2.5 GB RAM and 7 min in the orb, 651 MB of input in `data/tlm/`; took 12 min on server2 (not yet measured on the VM) | Yearly (new trail edition) or after new huts; `server/refresh.sh` |
| Writes while running | Availability cache; hut corrections, added huts and edge exclusions (admin password) | The server's database is not read-only, and it is the master copy |
| Settings | `huthop.toml` ("best" weights, impressum), baked into the image | Changing it means a commit and deploy |
| Memory | Route graph cached per trail limit, plus a bounded cache of route-line overlaps (~40 MB at most) | A few hundred MB in total |
| Browser dependencies | Map tiles: TopPlusOpen (light map), swisstopo (Swiss topo map, trails), Waymarked Trails; the labels' font is served by the app | The browser needs internet access; the server doesn't serve them |
| Server calls out to | SAC API (weekly sync), swisstopo, BAV and opentransportdata.swiss (weekly refresh), hut-reservation.org (free beds, on demand) | Outgoing internet only |

## Constraints

Any deployment has to keep the app private, because the SAC terms allow private use only.

1. **No public access.** SAC hut data may not be redistributed (brief §6). Cloudflare Access is the access control:
   only listed email addresses get a login code. Inside, everyone can view and plan; **changing data needs the admin
   password** (`app/admin.py`, HTTP Basic auth over HTTPS). `server/compose.yaml` sets `HUTHOP_REQUIRE_ADMIN=1`, so
   changes are refused until a password is set.
2. **Build and serving share the database, not the process.** `build_edges` runs in its own short-lived container
   (memory capped at 3 GB) and writes to the live database (WAL mode lets the app keep serving).
3. **Server-side edits must survive a rebuild.** Hut corrections, added huts and edge exclusions are written on the
   server. Rebuilds keep them (overrides are separate tables; exclusions are carried over by place pair).
4. **Be a polite API consumer.** Use low request rates, caching and an identifiable User-Agent toward SAC and
   hut-reservation.org. That applies equally to the server.

## Setup

`oracle` (Oracle Cloud VM: aarch64, Ubuntu 26.04, 4 cores, 23 GB RAM, 190 GB disk; `ssh oracle`, user `ubuntu`)
also runs the website (`/opt/website`: Caddy and `cloudflared`, Compose project `server`, Docker network `server_web`).

```
  GitHub: push to main ──▶ Actions: pytest, build amd64 + arm64 ──▶ ghcr.io/larshaupt/huthop:latest
                                                                         │ pulled every 5 min
  Browser ──HTTPS──▶ Cloudflare: Access login (email code)               │
                         │ tunnel (outgoing from the VM)                 │
┌─ oracle ───────────────▼───────────────────────────────────────────────▼──┐
│  cloudflared (website's Compose project, network server_web)              │
│        │ http://huthop:8000                                               │
│  ┌─────▼──────────────────────────┐                                       │     Internet (outgoing only)
│  │ huthop container               │──────────────────────────────────────────▶ SAC API, hut-reservation.org
│  │ FastAPI + web/, 127.0.0.1:8100 │                                       │
│  └─────▲──────────────────────────┘                                       │
│  ┌─────▼──────────────────────────┐   ┌────────────────────────────────┐  │
│  │ /opt/huthop/data               │◀──│ refresh.sh: one-off container  │─────▶ SAC, swisstopo, BAV, SBB
│  │ huthop.db backups/ tlm/ gtfs/  │   │ (data refresh, graph build)    │  │
│  └────────────────────────────────┘   └────────────────────────────────┘  │
└───────────────────────────────────────────────────────────────────────────┘
```

**Files in the repo.**

| File | Purpose |
| --- | --- |
| `Dockerfile` | uv base image, Python 3.12, runtime dependencies only; runs uvicorn on port 8000 as uid 1000. Contains code only, no data |
| `.github/workflows/deploy.yml` | On push to `main`: run tests, build for linux/amd64 and linux/arm64 (arm64 emulated with QEMU), push `latest` and `sha-…` tags to GHCR |
| `server/compose.yaml` | Pulls the image, joins the website's `server_web` network (as `huthop`), publishes `127.0.0.1:8100` for the host only, mounts `../data`, read-only root filesystem, no capabilities, health check |
| `server/update.sh` | `git pull`, `docker compose pull`, `up -d`, prune old HutHop images |

**On the server.** The repo is cloned to `/opt/huthop` with a read-only deploy key (`~/.ssh/huthop_deploy`, SSH alias
`github-huthop` in `~/.ssh/config`). The database lives in `/opt/huthop/data/` (gitignored), owned by uid 1000, the
container's user; the login user `ubuntu` is uid 1001, so changing files there directly needs `sudo`. The VM was
already logged in to ghcr.io for the website's image, which also covers HutHop's private image.

**Cloudflare** (Zero Trust dashboard, same account and tunnel as the website):

| What | Where | Setting |
| --- | --- | --- |
| Route | Networks → Tunnels → *(website's tunnel)* → Published application routes | `huthop.larshauptmann.com` → `HTTP` → `huthop:8000` (DNS record created by Cloudflare) |
| Login wall | Access controls → Applications → HutHop (Self-hosted, Public DNS) | Login method One-time PIN; policy "Allow" with the invited email addresses; session 1 month |
| Login method | Settings → Authentication → Login methods | One-time PIN |

To invite someone, add their email address to the Allow policy. They open the link, enter that address and the code
they get by email; no account needed. Never add a route for HutHop without the Access application in front.

## Feedback

The 💬 button in the app's header sends a message, saved in the `feedback` table with the page it was sent from and
the sender's login email (Cloudflare Access passes it on). To read it, open https://huthop.larshauptmann.com/api/feedback
and log in with the admin password (any username). Newest first.

## Data workflow

The server's database is the only live copy. Everything that changes it runs on the server:

```sh
/opt/huthop/server/refresh.sh            # backup, then huts, stops, timetable, trails if new, rebuild if needed
/opt/huthop/server/refresh.sh --rebuild  # force a rebuild
```

`refresh.sh` takes a backup, then runs `python -m app.ingest.refresh` in a one-off container (the `refresh`
service in `compose.yaml`: no web server, memory capped at 3 GB, progress printed live). The route graph is rebuilt
when hut or stop positions, the lines per stop or the trails changed since the last successful build
(`data/built_from.json`), so a failed run is retried by the next one. The running app notices new data through
`data_version`; its first search afterwards takes ~10 s while it loads the new graph, then ~2 s.

For local development, copy a backup from `data/backups/` to the Mac.

**Hut websites** (prices, season dates, booking; once or twice per season) are the exception: reading them needs
Gemini through the gcloud login on the Mac. Fetch and extract on the Mac, then load the results on the server
(only the `.json` files are needed, not `pdf/`). Without `--refetch`, fetch and extract only do huts that
have no saved result yet; the second `extract` retries huts that timed out:

```sh
uv run python -m app.ingest.scrape_huts fetch --refetch                                  # Mac
uv run python -m app.ingest.scrape_huts extract --refetch && uv run python -m app.ingest.scrape_huts extract  # Mac
(cd data/raw/web && COPYFILE_DISABLE=1 tar -cf - --no-xattrs *.json) | ssh oracle 'sudo mkdir -p /opt/huthop/data/raw/web && \
  sudo tar -xf - -C /opt/huthop/data/raw/web && sudo chown -R 1000:1000 /opt/huthop/data/raw'   # Mac
cd /opt/huthop/server && docker compose exec -T huthop python -m app.backup && \
  docker compose run --rm -T refresh python -m app.ingest.scrape_huts load                       # server
```

## Server-related code

- `Dockerfile`, `server/compose.yaml`, `server/update.sh` and the GitHub Actions workflow (see Setup).
- SQLite WAL mode in `connect()` (`PRAGMA journal_mode=WAL`), so reads keep working while the availability cache
  writes; app connections wait up to 60 s for the refresh's write lock. The database is then more than one file
  (`huthop.db-wal`, `-shm`): copy it with `python -m app.backup` or with the container stopped, never while it runs.
- `GET /api/health` for the Docker health check and monitoring (answers with hut and edge counts).
- The frontend is served with `Cache-Control: no-cache`, so browsers pick up a deploy on a normal reload.
- Cache the route graph per trail limit (`cached_graph`). Triggers bump `data_version` on every change to huts,
  overrides, stops and edges, from any process, and the next search reloads.

## Admin password

Set it once on the server (the hash is stored in `/opt/huthop/data/admin_password`, never in git):

```sh
cd /opt/huthop/server && docker compose exec huthop python -m app.admin set-password
```

The browser asks for it the first time you edit a hut or exclude a connection; any username works.
Run the same command again to change it. On the Mac, editing stays open unless a password is set there.

## Operations

Deploying is a push to `main`; the rest is three cron jobs of user `ubuntu` on the VM.

| Task | How often | How |
| --- | --- | --- |
| App update | Every 5 min | `/opt/huthop/server/update.sh >> /opt/huthop/update.log 2>&1`. The script waits 150 s so it doesn't overlap the website's update (whose `docker image prune` broke pulls on server2), retries the pull once, and prunes only HutHop images |
| Data refresh | Mondays 4:00 | `/opt/huthop/server/refresh.sh >> /opt/huthop/refresh.log 2>&1`. Backup, SAC huts, stops, timetable, trails if swisstopo has a new edition, route graph rebuild if needed |
| Availability | On demand | Fetched per hut and cached for 10 minutes by the app; no job |
| Backup | Nightly 3:30 | `cd /opt/huthop/server && docker compose exec -T huthop python -m app.backup >> /opt/huthop/backup.log 2>&1`. Writes `data/backups/huthop-YYYY-MM-DD.db`, keeps 14. Sometimes copy one off the server |
| Monitoring | Ongoing | Docker health check on `/api/health`; optionally a healthchecks.io ping after `update.sh`, like the website |

## Moving to another server

The live state is `/opt/huthop/data`; everything else comes from git and the image. With the app stopped on the old
server (and its cron jobs off), copy the folder with tar over ssh (no rsync needed), `chown -R 1000:1000` it, clone the
repo with a deploy key, `docker compose up -d`, check `/api/health` against the old counts, add the cron jobs, and
point the tunnel route at the new place. Browser data ("My tours", booking ticks, settings) is kept per address, so
keep the same hostname.

## History

- 2026-10-18: first deploy on the home server `server2` (larsbox, x86_64), reachable over Tailscale only
  (`tailscale serve` on port 8443). The graph was built on the Mac and the database copied over.
- 2026-10-19: refresh and graph build moved to the server (`server/refresh.sh`); height profiles imported once.
- 2026-10-26: moved to the Oracle VM behind the website's Cloudflare tunnel and Cloudflare Access, so friends need
  no Tailscale; the image is built for arm64 too. server2 keeps its last copy of `/opt/huthop/data` as a fallback
  (its HutHop cron jobs are commented out, the old crontab is in `~/crontab.before-huthop-move`; its deploy key was
  removed from GitHub, so going back needs a new one).

## Open questions

- [ ] Should backups also go off the machine (external drive, cloud)?
