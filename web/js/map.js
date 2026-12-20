// The MapLibre map: base styles, the trail overlay and shared map helpers.
import { $, CATEGORY, isMobile } from "./util.js";
import { state } from "./state.js";
import { settings } from "./settings.js";
import { t } from "./i18n.js";

const CH_BOUNDS = [[5.9, 45.8], [10.5, 47.85]];
// Switzerland and all of Austria; south to the Po, so a tall phone screen can frame the Alps above its sheet
const MAX_BOUNDS = [[4.5, 42], [17.8, 49.4]];
const link = (href, text) => `<a href="${href}" target="_blank" rel="noopener">${text}</a>`;
// The light map's sources bring their own (OpenFreeMap, relief)
const ATTRIBUTION = `${link("https://www.swisstopo.admin.ch", "© swisstopo")} · ` +
  `${link("https://waymarkedtrails.org", "© Waymarked Trails")} (CC BY-SA) · ` +
  `${t("Hut data")} ${link("https://www.sac-cas.ch", "© SAC-CAS")}, ${link("https://www.hut-reservation.org", "hut-reservation.org")} · ` +
  link("https://www.openstreetmap.org/copyright", "© OpenStreetMap");

// Two base maps, each one map for the whole area, so no labels are cut at a border: the light one is OpenFreeMap
// (OpenStreetMap, the same in every country) with relief shading from Mapzen's terrain tiles; "Swiss topo" is
// swisstopo's national map, white a few kilometres past the border.
const swisstopo = (layer, ext) => ({ url: `https://wmts.geo.admin.ch/1.0.0/${layer}/default/current/3857/{z}/{x}/{y}.${ext}` });
/** The topographic map's tiles (also saved with tours for offline use, js/offline.js). */
export const TOPO_TILES = swisstopo("ch.swisstopo.pixelkarte-farbe", "jpeg").url;
const GLYPHS = "https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf";  // Noto Sans, for our labels on both maps
const STYLES = {
  light: "https://tiles.openfreemap.org/styles/liberty",
  topo: {
    version: 8,
    glyphs: GLYPHS,
    // bounds: where swisstopo has tiles at zoom 13 (a little more further out; none beyond)
    sources: { topo: { type: "raster", tileSize: 256, maxzoom: 18, tiles: [TOPO_TILES], bounds: [3.87, 44.31, 13.66, 48.72] } },
    layers: [{ id: "topo", type: "raster", source: "topo" }],
  },
};
const RELIEF = { type: "raster-dem", encoding: "terrarium", tileSize: 256, maxzoom: 13,
  attribution: link("https://github.com/tilezen/joerd/blob/master/docs/attribution.md", t("Relief: Mapzen terrain tiles")),
  tiles: ["https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png"] };

// The trail overlay comes in two parts, cut at the border of Switzerland and Liechtenstein (/api/border):
// swissTLM3D's trails inside, which end at the border; past it our own trails (ownTrails) where we have them, else
// Waymarked Trails, which only shows the ways in a hiking route in OpenStreetMap. swisstopo's tiles reach a few
// kilometres past the border, less the further you zoom in: a cut there would jump with the zoom level. The parts are
// put together in the browser (trailTile). Only lines: no labels to cut.
const TRAILS = { inside: swisstopo("ch.swisstopo.swisstlm3d-wanderwege", "png"),
  outside: { url: "https://tile.waymarkedtrails.org/hiking/{z}/{x}/{y}.png", maxzoom: 18 } };
// swisstopo's colours and line width for the trail categories
const TRAIL_COLORS = { 1: "#fdc200", 2: "#ff0000", 3: "#0000ff" };
const TRAIL_WIDTH = 2.5;

// The border's rings in Web Mercator (0–1 across the world), or null without border data (then swisstopo everywhere)
const mercator = ([lon, lat]) => [(lon + 180) / 360, (1 - Math.asinh(Math.tan(lat * Math.PI / 180)) / Math.PI) / 2];
let border;
const borderRings = () => (border ??= fetch("/api/border").then((r) => r.json())
  .then((f) => f.geometry && (f.geometry.type === "Polygon" ? f.geometry.coordinates : f.geometry.coordinates.flat())
    .map((ring) => ring.map(mercator)))
  .catch(() => null));

/** Where a tile lies: "inside" or "outside" the border, or "both" (the border may cross it). */
function tileSide(rings, z, x, y) {
  const n = 2 ** z, [x0, y0, x1, y1] = [x / n, y / n, (x + 1) / n, (y + 1) / n];
  let crossings = 0;  // of a ray from the tile's centre to the west (even: outside)
  for (const ring of rings) {
    for (let i = 1; i < ring.length; i++) {
      const [ax, ay] = ring[i - 1], [bx, by] = ring[i];
      if (Math.max(ax, bx) >= x0 && Math.min(ax, bx) <= x1 && Math.max(ay, by) >= y0 && Math.min(ay, by) <= y1) return "both";
      const cy = (y0 + y1) / 2;
      if ((ay > cy) !== (by > cy) && ax + (cy - ay) / (by - ay) * (bx - ax) < x0) crossings++;
    }
  }
  return crossings % 2 ? "inside" : "outside";
}

/** Switzerland and Liechtenstein drawn on a tile (opaque inside the border). */
function borderMask(rings, z, x, y) {
  const canvas = new OffscreenCanvas(256, 256), ctx = canvas.getContext("2d");
  const n = 2 ** z * 256;
  ctx.beginPath();
  for (const ring of rings) ring.forEach(([mx, my], i) => ctx[i ? "lineTo" : "moveTo"](mx * n - x * 256, my * n - y * 256));
  ctx.fill("evenodd");  // the holes are the enclaves (Büsingen, Campione)
  return canvas;
}

const tileUrl = (source, z, x, y) => source.url.replace("{z}", z).replace("{x}", x).replace("{y}", y);

/** A source's tile, scaled up from its highest zoom level beyond it; null where it has none. */
async function tileImage(source, z, x, y, get) {
  const zoom = Math.min(z, source.maxzoom ?? z), over = 2 ** (z - zoom);
  const res = await get(tileUrl(source, zoom, Math.floor(x / over), Math.floor(y / over)));
  if (!res.ok || !(res.headers.get("content-type") || "").startsWith("image/")) return null;
  const image = await createImageBitmap(await res.blob());
  return { image, sx: (x % over) * 256 / over, sy: (y % over) * 256 / over, size: 256 / over };
}

/** Our trails on a tile (/api/trail-tiles, the network the planner walks abroad): their lines, and where they
 * replace the other sources: "all", null (nowhere: no lines either) or polygon rings. */
async function ownTrails(z, x, y, get) {
  const res = await get(`/api/trail-tiles/${z}/${x}/${y}`).catch(() => null);
  return res?.ok ? res.json() : { area: null, lines: [] };
}

const EXTENT = 4096;  // of the trail tiles' coordinates
const tracePath = (ctx, points) => {
  for (let i = 0; i < points.length; i += 2) ctx[i ? "lineTo" : "moveTo"](points[i] * 256 / EXTENT, points[i + 1] * 256 / EXTENT);
};

/** One tile of the trail overlay as image data: swissTLM3D's trails inside the border, ours or Waymarked Trails'
 * outside. */
async function trailTile(z, x, y, get) {
  const rings = await borderRings();
  const side = rings ? tileSide(rings, z, x, y) : "inside";
  if (side === "inside") {
    const res = await get(tileUrl(TRAILS.inside, z, x, y));
    if (!res.ok) throw new Error(`${res.status} ${res.url}`);
    return res.arrayBuffer();
  }
  const own = await ownTrails(z, x, y, get);
  const canvas = new OffscreenCanvas(256, 256), ctx = canvas.getContext("2d");
  if (own.area !== "all") {
    const tile = await tileImage(TRAILS.outside, z, x, y, get).catch(() => null);
    if (tile) ctx.drawImage(tile.image, tile.sx, tile.sy, tile.size, tile.size, 0, 0, 256, 256);
  }
  if (own.area) {
    ctx.globalCompositeOperation = "destination-out";  // Waymarked Trails' lines, where ours replace them
    if (own.area !== "all") {
      ctx.beginPath();
      for (const ring of own.area) tracePath(ctx, ring);
      ctx.fill("evenodd");
    }
    ctx.globalCompositeOperation = "source-over";
    Object.assign(ctx, { lineWidth: TRAIL_WIDTH, lineCap: "round", lineJoin: "round" });
    for (const category of [1, 2, 3]) {  // the harder ones on top, as swisstopo's
      ctx.beginPath();
      for (const [c, ...points] of own.lines) if (c === category) tracePath(ctx, points);
      ctx.strokeStyle = TRAIL_COLORS[category];
      ctx.stroke();
    }
  }
  if (side === "both") {  // swissTLM3D's trails inside the border
    ctx.globalCompositeOperation = "destination-out";
    ctx.drawImage(borderMask(rings, z, x, y), 0, 0);
    const tile = await tileImage(TRAILS.inside, z, x, y, get).catch(() => null);
    ctx.globalCompositeOperation = "destination-over";
    if (tile) ctx.drawImage(tile.image, 0, 0);
  }
  return (await canvas.convertToBlob({ type: "image/png" })).arrayBuffer();
}

// huthop://trails/{z}/{x}/{y}: a tile of the trail overlay
maplibregl.addProtocol("huthop", async (params, abort) => {
  const [, z, x, y] = params.url.slice("huthop://".length).split("/");
  return { data: await trailTile(+z, +x, +y, (url) => fetch(url, { signal: abort.signal })) };
});

/** The map instance (set by initMap). */
export let map;

/** Create the map. `onStyleLoad` runs after every (re)load of a base style, to add our own layers. */
export function initMap(onStyleLoad) {
  map = new maplibregl.Map({
    container: "map",
    style: STYLES[state.base],
    bounds: CH_BOUNDS,
    fitBoundsOptions: { padding: mapPadding({ sheet: "peek" }) },
    maxBounds: MAX_BOUNDS,
    attributionControl: false,
    dragRotate: false,
    pitchWithRotate: false,
  });
  map.touchZoomRotate.disableRotation();
  map.addControl(new maplibregl.AttributionControl({ compact: true, customAttribution: ATTRIBUTION }), "bottom-right");
  // Phones: the sources start folded into their ⓘ button (MapLibre opens them until the first drag; they would
  // cover a third of the map). A tap on ⓘ still shows them.
  if (isMobile()) map.once("load", () => {
    const attrib = document.querySelector(".maplibregl-ctrl-attrib.maplibregl-compact");
    attrib?.classList.remove("maplibregl-compact-show");
    attrib?.removeAttribute("open");
  });
  // Touch screens zoom with two fingers: no +/− buttons taking room on the map
  if (!matchMedia("(pointer: coarse)").matches) map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-right");
  map.addControl(new maplibregl.GeolocateControl({ positionOptions: { enableHighAccuracy: false } }), "top-right");
  map.addControl(new maplibregl.ScaleControl({ unit: "metric" }), "bottom-right");
  map.on("style.load", () => {
    if (!map.getSource("topo")) addRelief();
    onStyleLoad();
  });
  bindOsmPaths();
}

/** The light map: relief shading under its roads, borders and labels. */
function addRelief() {
  map.addSource("relief", RELIEF);
  const above = map.getStyle().layers.find((l) => l.type === "line" || l.type === "symbol");
  map.addLayer({ id: "relief", type: "hillshade", source: "relief",
    paint: { "hillshade-exaggeration": 0.35, "hillshade-shadow-color": "#5a6b70" } }, above?.id);
}

/** Hover on an unofficial path: what it is and its grade (handlers survive style reloads). */
function bindOsmPaths() {
  const popup = new maplibregl.Popup({ closeButton: false, closeOnClick: false });
  map.on("mousemove", "osm-paths", (e) => {
    const grade = e.features[0].properties.grade;
    map.getCanvas().style.cursor = "help";
    popup.setLngLat(e.lngLat).setHTML(`${t("Unofficial path")}${grade ? ` · ${grade}` : ""}<small>${t("OpenStreetMap, not signposted")}</small>`)
      .addTo(map);
  });
  map.on("mouseleave", "osm-paths", () => {
    map.getCanvas().style.cursor = "";
    popup.remove();
  });
}

/** The start view: the given bounds (the huts, see hutBounds), else all of Switzerland. On phones the sheet is
 * collapsed then, so only its peek is kept clear. */
export function showAll(bounds, { duration = 700 } = {}) {
  map.fitBounds(bounds || CH_BOUNDS, { padding: mapPadding({ sheet: "peek" }), duration });
}

export function setBaseStyle(name) {
  map.setStyle(STYLES[name], { diff: false });  // a full reload re-runs onStyleLoad, so our layers come back
}

export function addTrailLayer() {
  map.addSource("trails", { type: "raster", tiles: ["huthop://trails/{z}/{x}/{y}"], tileSize: 256, maxzoom: 18 });
  map.addLayer({
    id: "trails", type: "raster", source: "trails",
    paint: { "raster-opacity": ["interpolate", ["linear"], ["zoom"], 7, 0.45, 10, 0.9] },
    layout: { visibility: state.trails ? "visible" : "none" },
  });
  // Unofficial OSM paths to huts off the signposted network, with the trails when the settings allow them
  map.addSource("osm-paths", { type: "geojson", data: "/api/osm-paths" });
  map.addLayer({
    id: "osm-paths", type: "line", source: "osm-paths",
    paint: { "line-color": CATEGORY[4].color, "line-width": ["interpolate", ["linear"], ["zoom"], 8, 1.5, 13, 3],
      "line-dasharray": [2, 1.5] },
    layout: { visibility: osmVisible(state.trails) ? "visible" : "none", "line-cap": "butt" },
  });
}

const osmVisible = (trails) => trails && settings().limit >= 4;

/** The trail overlay on or off; also call it when the settings change (unofficial paths follow the trail limit). */
export function setTrailsVisible(visible) {
  if (map.getLayer("trails")) map.setLayoutProperty("trails", "visibility", visible ? "visible" : "none");
  if (map.getLayer("osm-paths")) map.setLayoutProperty("osm-paths", "visibility", osmVisible(visible) ? "visible" : "none");
}

/** Space the panel covers, so fitted content stays visible. On phones the sheet is taken as half open (where it goes
 * when something opens), or as `sheet` says. */
export function mapPadding({ sheet = "half" } = {}) {
  const top = $("#topbar").offsetHeight + 24;  // the search (and on wider screens the filters) over the map
  if (isMobile()) {
    const peek = parseFloat(getComputedStyle($("#panel")).getPropertyValue("--peek")) || 148;
    return { top, bottom: sheet === "peek" ? peek + 16 : window.innerHeight * 0.55, left: 20, right: 20 };
  }
  return { top, bottom: 40, left: $("#panel").offsetWidth + 40, right: 40 };
}

export function fitCoords(coords, maxZoom = 13) {
  if (!coords.length) return;
  const bounds = coords.reduce((b, c) => b.extend(c), new maplibregl.LngLatBounds(coords[0], coords[0]));
  map.fitBounds(bounds, { padding: mapPadding(), maxZoom, duration: 700 });
}

/** Map bounds of the area not covered by the panel, as [west, south, east, north]. */
export function visibleBox() {
  const canvas = map.getCanvas().getBoundingClientRect();
  const panel = $("#panel").getBoundingClientRect();
  const left = isMobile() ? 0 : panel.right - canvas.left;
  const bottom = isMobile() ? panel.top - canvas.top : canvas.height;
  const sw = map.unproject([left, bottom]);
  const ne = map.unproject([canvas.width, 0]);
  return [sw.lng, sw.lat, ne.lng, ne.lat];
}
