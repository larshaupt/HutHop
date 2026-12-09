"""Draw the hut-to-hut graph as an SVG for the README (light and dark mode).

    uv run python docs/graph_figure.py      # reads data/huthop.db and the borders, writes docs/hut-graph.svg

One straight line per hut pair that is connected within MAX_MIN in at least one direction (the faster direction
counts), coloured like the trail markings (yellow, red-white dashed, blue-white dashed) by the hardest trail
category along the route, using all category limits (up to unofficial OpenStreetMap paths, drawn dotted purple).
Huts without any computed edge are drawn hollow. Underneath, the covered countries (Switzerland and Liechtenstein
from data/countries.json, each region's part from data/osm/border_<code>.json, as app.ingest.countries reads them),
labelled with their number of huts. Everything is projected to ETRS89-LAEA (EPSG:3035): LV95 is only true to scale
near Switzerland and turns Austria askew, LAEA keeps distances and areas across the Alps.
"""

import sqlite3
import sys
from pathlib import Path

import shapely
from pyproj import Transformer

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
from app.ingest import countries  # noqa: E402

DB = ROOT / "data/huthop.db"
OUT = ROOT / "docs/hut-graph.svg"
MAX_MIN = 600  # the edge cutoff of build_edges, i.e. every stored hut pair
WIDTH = 960
PAD = 24
TOP = 64  # room for title and legend
SIMPLIFY_M = 400  # about half a pixel: border detail the figure cannot show
# Country code → label on the map and where its middle goes (WGS84 lon, lat), in a part without huts
LABELS = {"CH": ("Switzerland", 7.4, 47.06), "AT": ("Austria", 14.7, 48.12), "DE": ("Bavaria", 11.3, 47.78),
          "IT": ("Trentino-South Tyrol", 11.05, 45.62)}
WGS84_TO_LAEA = Transformer.from_crs("EPSG:4326", "EPSG:3035", always_xy=True)
LV95_TO_LAEA = Transformer.from_crs("EPSG:2056", "EPSG:3035", always_xy=True)
CATEGORIES = {1: "Hiking (yellow)", 2: "Mountain (red-white)", 3: "Alpine (blue-white)", 4: "Unofficial (OSM)"}

# Per direction the edge of the most permissive category limit (as in app/api/edges.py), then per pair the
# faster direction.
PAIRS = """
WITH best AS (
  SELECT * FROM (
    SELECT e.*, ROW_NUMBER() OVER (
      PARTITION BY e.from_place, e.to_place
      ORDER BY e.source = 'manual' DESC, e.category_limit DESC) AS rn
    FROM edge e
    JOIN place a ON a.id = e.from_place AND a.kind = 'hut'
    JOIN place b ON b.id = e.to_place AND b.kind = 'hut'
    WHERE e.excluded = 0
  ) WHERE rn = 1
)
SELECT MIN(from_place, to_place) AS a, MAX(from_place, to_place) AS b, max_category, MIN(time_min) AS t
FROM best GROUP BY 1, 2 HAVING t <= :max
"""

STYLE = """
svg { --surface: #fcfcfb; --text: #0b0b0b; --muted: #52514e; --node: #0b0b0b; --land: #f0efe9; --border: #a3a29b;
      --c1: #eda100; --c2: #e34948; --c3: #2a78d6; --c4: #7a3e9d; }
@media (prefers-color-scheme: dark) {
  svg { --surface: #1a1a19; --text: #f0efec; --muted: #c3c2b7; --node: #f0efec; --land: #252523; --border: #5e5d58;
        --c1: #c98500; --c2: #e34948; --c3: #3987e5; --c4: #b07cd0; }
}
text { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Helvetica, Arial, sans-serif; fill: var(--text); }
.sub { fill: var(--muted); font-size: 13px; }
.land { fill: var(--land); }
.border { fill: none; stroke: var(--border); stroke-width: 0.8; stroke-linejoin: round; }
.country { fill: var(--muted); font-size: 12px; font-weight: 600; letter-spacing: 0.04em; text-anchor: middle;
           paint-order: stroke; stroke: var(--surface); stroke-width: 3px; stroke-linejoin: round; }
.e { stroke-width: 1.2; stroke-linecap: round; stroke-opacity: 0.8; fill: none; }
.e1 { stroke: var(--c1); } .e2 { stroke: var(--c2); } .e3 { stroke: var(--c3); } .e4 { stroke: var(--c4); }
.e2, .e3 { stroke-dasharray: 5 2; stroke-linecap: butt; }  /* the white of the red-white and blue-white markings */
.e4 { stroke-dasharray: 1.5 2; stroke-linecap: butt; }  /* unofficial: no marking */
.hut { fill: var(--node); stroke: var(--surface); stroke-width: 1; }
.lone { fill: var(--surface); stroke: var(--node); stroke-width: 1.2; }
"""


def main() -> None:
    conn = sqlite3.connect(DB)
    rows = conn.execute("SELECT p.id, p.e_lv95, p.n_lv95, p.country FROM place p JOIN hut h ON h.place_id = p.id"
                        ).fetchall()
    xs, ys = LV95_TO_LAEA.transform([r[1] for r in rows], [r[2] for r in rows])
    huts = {r[0]: (x, y) for r, x, y in zip(rows, xs, ys)}
    per_country: dict[str | None, int] = {}
    for r in rows:
        per_country[r[3]] = per_country.get(r[3], 0) + 1
    pairs = conn.execute(PAIRS, {"max": MAX_MIN}).fetchall()
    connected = {i for (i,) in conn.execute(
        "SELECT from_place FROM edge UNION SELECT to_place FROM edge")}
    lands = {code: shapely.transform(shapely.simplify(shape, SIMPLIFY_M),
                                     lambda c: list(zip(*LV95_TO_LAEA.transform(c[:, 0], c[:, 1]))))
             for code, shape in countries.borders().items()}

    # The frame holds every hut and every covered country
    x0, y0, x1, y1 = shapely.total_bounds(shapely.multipoints(list(huts.values())).union(
        shapely.union_all(list(lands.values()))) if lands else shapely.multipoints(list(huts.values())))
    scale = (WIDTH - 2 * PAD) / (x1 - x0)
    height = round(TOP + PAD + (y1 - y0) * scale + PAD)

    def px(x: float, y: float) -> tuple[float, float]:
        return round(PAD + (x - x0) * scale, 1), round(TOP + PAD + (y1 - y) * scale, 1)

    def path(shape: shapely.Geometry) -> str:
        d = []
        for poly in getattr(shape, "geoms", [shape]):
            for ring in [poly.exterior, *poly.interiors]:
                pts = [px(x, y) for x, y in ring.coords]
                d.append("M" + "L".join(f"{x} {y}" for x, y in pts) + "Z")
        return "".join(d)

    names = ", ".join(LABELS[c][0] for c in LABELS if c in lands)
    out = [f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {WIDTH} {height}" width="{WIDTH}" '
           f'height="{height}" role="img" aria-label="Map of the huts in {names} and the walking connections '
           f'between them">',
           f"<style>{STYLE}</style>",
           f'<rect width="{WIDTH}" height="{height}" fill="var(--surface)"/>',
           f'<text x="{PAD}" y="28" font-size="17" font-weight="600">HutHop route graph: {len(huts)} huts, '
           f"{len(pairs):,} hut pairs within {MAX_MIN // 60} h</text>"]
    # Legend, one row under the title
    x = PAD
    for cat, label in CATEGORIES.items():
        n = sum(1 for p in pairs if p[2] == cat)
        out.append(f'<line x1="{x}" y1="47" x2="{x + 18}" y2="47" class="e e{cat}" stroke-width="2.5" '
                   f'stroke-opacity="1"/><text x="{x + 24}" y="51" class="sub">{label} · {n:,}</text>')
        x += 24 + 6.6 * len(f"{label} · {n:,}") + 14
    out.append(f'<circle cx="{x + 5}" cy="47" r="3.5" class="lone"/>'
               f'<text x="{x + 14}" y="51" class="sub">No trail connection</text>')

    # All areas first, then all borders, so no area covers a neighbour's border
    out += [f'<path class="land" d="{path(shape)}"/>' for shape in lands.values()]
    out += [f'<path class="border" d="{path(shape)}"/>' for shape in lands.values()]
    # Hardest category drawn first, so the easy routes stay visible on top
    for cat in sorted(CATEGORIES, reverse=True):
        segs = []
        for a, b, c, _ in pairs:
            if c == cat:
                (ax, ay), (bx, by) = px(*huts[a]), px(*huts[b])
                segs.append(f"M{ax} {ay}L{bx} {by}")
        out.append(f'<path class="e e{cat}" d="{"".join(segs)}"/>')
    for i in huts:
        cx, cy = px(*huts[i])
        out.append(f'<circle cx="{cx}" cy="{cy}" r="{2.2 if i in connected else 3}" '
                   f'class="{"hut" if i in connected else "lone"}"/>')
    for code, (label, lon, lat) in LABELS.items():
        if code in lands:
            lx, ly = px(*WGS84_TO_LAEA.transform(lon, lat))
            out.append(f'<text x="{lx}" y="{ly + 4}" class="country">{label} · {per_country.get(code, 0)}'
                       "</text>")
    out.append("</svg>")
    OUT.write_text("\n".join(out) + "\n")
    print(f"{OUT.relative_to(ROOT)}: {len(huts)} huts ({per_country}), {len(pairs)} pairs, "
          f"{OUT.stat().st_size // 1024} KB")


if __name__ == "__main__":
    main()
