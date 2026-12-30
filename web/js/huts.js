// Hut browser: filters, list, hut layers on the map and the hut detail view.
import { $, BOOKING_LABEL, COLORS, MONTHS, STATUS_LABEL, esc, formatDuration, formatTravel, revealPanel, shareLink, telHref, travelMin }
  from "./util.js";
import { ALT_MAX, DEFAULTS, setState, state } from "./state.js";
import { map, mapPadding } from "./map.js";
import { clearConnections, connectionsSection, showConnections } from "./connections.js";
import { clearTour, returnToTour } from "./tours.js";
import { loadBeds } from "./beds.js";
import { isFavourite, toggleFavourite } from "./favourites.js";
import { loadSnow, loadWeather } from "./weather.js";
import { COUNTRY_LABELS, countryChoice, formatHeight, heightUnit, heightValue, home, inChosenCountries, openSettings, setSettings, settings }
  from "./settings.js";
import { LANG, LOCALE, countryName, t } from "./i18n.js";
import { noteSaved } from "./offline.js";

const SERVICE_LABELS = {
  half_board: t("Half board"), plain_meals: t("Simple meals"), drinks: t("Drinks"),
  cooking_non_catered: t("Guest kitchen (unstaffed)"), cooking_catered: t("Guest kitchen (staffed)"),
  family_rooms: t("Family rooms"), separable_group_rooms: t("Separate group rooms"),
  payment_creditcard: t("Card payment"), payment_mobile: t("Mobile payment"),
  dogs_on_request: t("Dogs on request"), internet: t("Internet"),
};

let huts = [];
let visible = [];
const details = new Map();

export async function loadHuts() {
  const res = await fetch("/api/huts");
  if (!res.ok) throw new Error(`huts: ${res.status}`);
  noteSaved(res);
  huts = await res.json();
}

/** Reload the hut list after manual changes. */
export async function reloadHuts() {
  await loadHuts();
  update();
}

export function invalidateHut(id) {
  details.delete(id);
}

/** The hut type filter: "club" covers SAC and other alpine club huts ("sac" is from older links). */
const operatorFilter = () => (state.operator === "sac" ? "club" : state.operator);
const isClub = (operator) => operator === "sac" || operator === "club";

/** Opening status in the selected month (from the API's per-month list), or "any" without a month filter. */
const hutStatus = (hut) => (state.month ? hut.months[state.month - 1] : "any");

/** The travel-time limit from home in minutes, or 0 when there is none (no limit chosen, or no home set). */
const travelLimit = () => (home() ? state.maxTravel : 0);

function filterHuts() {
  const q = state.q.trim().toLocaleLowerCase();
  const allowed = { any: ["catered", "self_service"], catered: ["catered"], self_service: ["self_service"] }[state.openAs];
  return huts.filter((h) => inChosenCountries(h) &&
    (!state.month || allowed.includes(h.months[state.month - 1])) &&
    (!state.hb || h.half_board) &&
    (!state.kitchen || h.self_catering) &&
    (!state.bookable || h.bookable) &&
    (!state.fav || isFavourite(h.id)) &&
    (!state.minBeds || (h.beds || 0) >= state.minBeds) &&
    (!travelLimit() || travelMin(home(), h) <= travelLimit()) &&
    (h.altitude || 0) >= state.altMin &&
    (state.altMax >= ALT_MAX || (h.altitude || 0) <= state.altMax) &&
    (state.operator === "all" || (operatorFilter() === "club" ? isClub(h.operator) : h.operator === operatorFilter())) &&
    (!q || h.name.toLocaleLowerCase().includes(q)),
  );
}

function sortHuts(list) {
  const byName = (a, b) => a.name.localeCompare(b.name, "de");
  const by = {
    name: byName,
    alt_desc: (a, b) => (b.altitude || 0) - (a.altitude || 0),
    alt_asc: (a, b) => (a.altitude || 0) - (b.altitude || 0),
    beds: (a, b) => (b.beds || 0) - (a.beds || 0),
    travel: home() ? (a, b) => travelMin(home(), a) - travelMin(home(), b) : byName,
  }[state.sort] || byName;
  return list.slice().sort(by);
}

// ---------- Filters ----------
export function renderControls() {
  $("#months").innerHTML = `<button data-m="0">${t("Any")}</button>` +
    MONTHS.map((m, i) => `<button data-m="${i + 1}">${m}</button>`).join("");
  syncControls();
}

export function syncControls() {
  document.querySelectorAll("#months button").forEach((b) => b.setAttribute("aria-pressed", Number(b.dataset.m) === state.month));
  document.querySelectorAll("#openAs button").forEach((b) => b.setAttribute("aria-pressed", b.dataset.v === state.openAs));
  document.querySelectorAll("#operator button").forEach((b) => b.setAttribute("aria-pressed", b.dataset.v === operatorFilter()));
  document.querySelectorAll("#maxTravel button").forEach((b) => {
    b.setAttribute("aria-pressed", Number(b.dataset.v) === travelLimit());
    b.disabled = !home();
  });
  // On the label's line, not one of its own: the filters fit on a small phone without scrolling (tests/test_mobile.py)
  $("#travelLabel").innerHTML = home() ? esc(t("from {place}", { place: home().name }))
    : `<button type="button" class="link set-home" title="${t("Set your home in the settings")}">${t("Set home")}</button>`;
  $("#maxTravel").title = home() ? t("Estimated from the air distance to the hut's area, by public transport.") : "";
  $("#sort").querySelector("[value=travel]").disabled = !home();
  document.querySelectorAll("#base button").forEach((b) => b.setAttribute("aria-pressed", b.dataset.v === state.base));
  document.querySelectorAll("[data-toggle]").forEach((b) => b.setAttribute("aria-pressed", state[b.dataset.toggle]));
  $("#trails").setAttribute("aria-pressed", state.trails);
  // Only meaningful for a chosen month
  document.querySelectorAll("#openAs button").forEach((b) => { b.disabled = !state.month; });
  // On the group: some browsers show no tooltip over a disabled button
  $("#openAs").title = state.month ? "" : t("Choose a month first");
  $("#q").value = state.q;
  $("#sort").value = state.sort;
  $("#altMin").value = state.altMin;
  $("#altMax").value = state.altMax;
  $("#minBeds").value = state.minBeds;
  const hi = state.altMax >= ALT_MAX ? t("max") : formatHeight(state.altMax);
  $("#altLabel").textContent = state.altMin || state.altMax < ALT_MAX ? `${heightValue(state.altMin)} – ${hi}` : t("Any");
  $("#altFill").style.left = `${(state.altMin / ALT_MAX) * 100}%`;
  $("#altFill").style.right = `${100 - (state.altMax / ALT_MAX) * 100}%`;
  $("#bedsLabel").textContent = state.minBeds ? `${state.minBeds}+` : t("Any");
  $("#legend").hidden = !state.month;

  // Not the search: it shows itself in the search box
  const active = ["month", "hb", "kitchen", "bookable", "fav", "minBeds"].filter((k) => state[k] !== DEFAULTS[k]).length +
    (travelLimit() ? 1 : 0) +
    (state.altMin !== DEFAULTS.altMin || state.altMax !== DEFAULTS.altMax ? 1 : 0) +
    (state.operator !== "all" ? 1 : 0) + (state.month && state.openAs !== "any" ? 1 : 0);
  $("#activeCount").hidden = !active;
  $("#activeCount").textContent = active;
  $("#reset").hidden = !active;
}

export function bindHutEvents() {
  $("#months").addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (b) { setState({ month: Number(b.dataset.m) }); update(); }
  });
  for (const [id, key] of [["#openAs", "openAs"], ["#operator", "operator"]]) {
    $(id).addEventListener("click", (e) => {
      const b = e.target.closest("button");
      if (b) { setState({ [key]: b.dataset.v }); update(); }
    });
  }
  $("#maxTravel").addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (b) { setState({ maxTravel: Number(b.dataset.v) }); update(); }
  });
  $("#travelLabel").addEventListener("click", (e) => {
    if (!e.target.closest(".set-home")) return;
    $("#filtersBody").hidePopover?.();
    openSettings("setHome");
  });
  document.querySelectorAll("[data-toggle]").forEach((b) => b.addEventListener("click", () => {
    setState({ [b.dataset.toggle]: !state[b.dataset.toggle] });
    update();
  }));
  $("#q").addEventListener("input", (e) => { setState({ q: e.target.value }); update(); suggestHuts(); });
  $("#q").addEventListener("focus", suggestHuts);
  $("#q").addEventListener("blur", () => { $("#qList").hidden = true; });
  $("#qList").addEventListener("mousedown", (e) => {
    const li = e.target.closest("li[data-id]");
    if (!li) return;
    e.preventDefault();  // keep the focus, so the blur doesn't hide the list before the click
    $("#qList").hidden = true;
    $("#q").blur();
    // The search has done its job: it doesn't stay behind as a filter of the hut list
    setState({ q: "" });
    update();
    selectHut(Number(li.dataset.id));
  });
  $("#sort").addEventListener("change", (e) => { setState({ sort: e.target.value }); update(); });
  $("#altMin").addEventListener("input", (e) => { setState({ altMin: Math.min(Number(e.target.value), state.altMax - 100) }); update(); });
  $("#altMax").addEventListener("input", (e) => { setState({ altMax: Math.max(Number(e.target.value), state.altMin + 100) }); update(); });
  $("#minBeds").addEventListener("input", (e) => { setState({ minBeds: Number(e.target.value) }); update(); });
  $("#reset").addEventListener("click", (e) => {
    e.preventDefault();
    setState({ month: 0, openAs: "any", hb: false, kitchen: false, bookable: false, fav: false, altMin: 0, altMax: ALT_MAX,
      minBeds: 0, operator: "all", q: "", maxTravel: 0 });
    update();
  });

  // Above the list, and on phones in the filters
  document.querySelectorAll(".countries-note").forEach((note) => note.addEventListener("click", (e) => {
    if (!e.target.closest(".more-countries")) return;
    $("#filtersBody").hidePopover?.();
    openSettings("setCountries");
  }));

  const list = $("#list");
  list.addEventListener("click", (e) => {
    const li = e.target.closest(".hut");
    if (li) selectHut(Number(li.dataset.id));
  });
  let hovered = null;
  const setHover = (id) => {
    if (hovered === id || !map.getSource("huts")) return;
    if (hovered) map.setFeatureState({ source: "huts", id: hovered }, { hover: false });
    hovered = id;
    if (id) map.setFeatureState({ source: "huts", id }, { hover: true });
  };
  list.addEventListener("mouseover", (e) => setHover(Number(e.target.closest(".hut")?.dataset.id) || null));
  list.addEventListener("mouseleave", () => setHover(null));
}

/** Outside the hut list (tour planner, my tours, an open hut or tour), the search shows matching huts below it;
 * one opens like a hut on the map, and "back" returns to where you were. In the hut list, the list itself filters. */
function suggestHuts() {
  const q = state.q.trim().toLocaleLowerCase();
  const inList = state.view === "huts" && !$("#browse").hidden;
  const found = q && !inList ? huts.filter((h) => inChosenCountries(h) && h.name.toLocaleLowerCase().includes(q)).slice(0, 8) : [];
  $("#qList").innerHTML = found.map((h) => `<li role="option" data-id="${h.id}">${esc(h.name)}` +
    `<small>${h.altitude ? formatHeight(h.altitude) : ""}</small></li>`).join("") ||
    (q && !inList ? `<li class="none">${t("No hut found")}</li>` : "");
  $("#qList").hidden = !$("#qList").innerHTML;
}

// ---------- List and map ----------
export function update() {
  syncControls();
  visible = sortHuts(filterHuts());
  $("#count").textContent = visible.length;
  $("#countLabel").textContent = t("huts", { n: visible.length });
  $("#filtersDone").textContent = t("Show {n} huts", { n: visible.length });
  renderCountriesNote();
  renderList();
  map?.getSource("huts")?.setData(hutsGeoJSON());
}

/** Which countries the list and map show, when not all: a link to choose more. */
function renderCountriesNote() {
  const chosen = settings().countries;
  const all = huts.every((h) => chosen.includes(countryChoice(h.country)));
  document.querySelectorAll(".countries-note").forEach((note) => {
    note.hidden = all;
    note.innerHTML = `${esc(t("Huts in {countries}", { countries: chosen.map((c) => COUNTRY_LABELS[c]).join(", ") }))} · ` +
      `<button type="button" class="link more-countries">${t("More countries")}</button>`;
  });
}

/** The huts in the chosen countries as map bounds [[w, s], [e, n]] (whatever the filters), or null before they load:
 * the start view frames the huts, not the empty Jura and Mittelland above them. */
export function hutBounds() {
  const shown = huts.filter(inChosenCountries);
  if (!shown.length) return null;
  const lons = shown.map((h) => h.lon), lats = shown.map((h) => h.lat);
  return [[Math.min(...lons), Math.min(...lats)], [Math.max(...lons), Math.max(...lats)]];
}

function renderList() {
  if (!visible.length) {
    $("#list").innerHTML = `<li class="empty">${state.fav && !huts.some((h) => isFavourite(h.id))
      ? t("No favourite huts yet: open a hut and tap the ☆ on its photo.") : t("No huts match these filters.")}</li>`;
    return;
  }
  $("#list").innerHTML = visible.map((h) => {
    const status = hutStatus(h);
    const badge = status === "any" ? "" : `<span class="badge"><i class="dot ${status}"></i>${STATUS_LABEL[status]}</span>`;
    const img = h.photo
      ? `<img src="${esc(h.photo)}" alt="" loading="lazy" decoding="async" width="64" height="44">`
      : `<span class="noimg">▲</span>`;
    const meta = [h.altitude && formatHeight(h.altitude), h.beds && t("{n} beds", { n: h.beds }),
      home() && `<span title="${esc(t("Estimated travel from {place}", { place: home().name }))}">${formatTravel(travelMin(home(), h))}</span>`]
      .filter(Boolean).join(" · ");
    return `<li class="hut" data-id="${h.id}">${img}<div><div class="hut-name">${isFavourite(h.id) ? `<span class="fav" title="${t("Favourite")}">★</span> ` : ""}${esc(h.name)}</div>` +
      `<div class="hut-meta">${meta}</div>${seasonStrip(h)}</div>${badge}</li>`;
  }).join("");
}

/** Twelve small bars, one per month: open (catered, self-service), closed or no data; the chosen month stands out. */
function seasonStrip(h) {
  const bars = h.months.map((s, i) => `<i class="${s}${i === state.month - 1 ? " sel" : ""}"></i>`).join("");
  // Runs of the same status, e.g. "Jun–Sep Catered · Oct–May Closed"
  const runs = [];
  h.months.forEach((s, i) => (runs.at(-1)?.s === s ? (runs.at(-1).to = i) : runs.push({ s, from: i, to: i })));
  const label = runs.map((r) => `${MONTHS[r.from]}${r.to > r.from ? `–${MONTHS[r.to]}` : ""} ${STATUS_LABEL[r.s]}`).join(" · ");
  return `<span class="mini-season" role="img" title="${t("Months, Jan to Dec: {label}", { label })}" aria-label="${label}">${bars}</span>`;
}

function hutsGeoJSON() {
  return {
    type: "FeatureCollection",
    features: visible.map((h) => ({
      type: "Feature", id: h.id,
      geometry: { type: "Point", coordinates: [h.lon, h.lat] },
      properties: { id: h.id, name: h.name, altitude: h.altitude, beds: h.beds || 0, status: hutStatus(h) },
    })),
  };
}

export function addHutLayers() {
  map.addSource("huts", { type: "geojson", data: hutsGeoJSON() });
  const statusColor = ["match", ["get", "status"], ...Object.entries(COLORS).flat(), COLORS.any];
  const selected = ["case", ["boolean", ["feature-state", "selected"], false], 1, 0];
  map.addLayer({
    id: "huts-selected", type: "circle", source: "huts",
    paint: {
      "circle-radius": ["interpolate", ["linear"], ["zoom"], 6, 10, 12, 15],
      "circle-color": "rgba(200,16,46,0.18)", "circle-stroke-color": COLORS.any, "circle-stroke-width": 2,
      "circle-opacity": selected, "circle-stroke-opacity": selected,
    },
  });
  map.addLayer({
    id: "huts", type: "circle", source: "huts",
    paint: {
      "circle-radius": ["interpolate", ["linear"], ["zoom"], 6, 4, 9, 6, 13, 9],
      "circle-color": statusColor,
      "circle-stroke-color": ["match", ["get", "status"], "unknown", COLORS.closed, "#ffffff"],
      "circle-stroke-width": ["case", ["boolean", ["feature-state", "hover"], false], 3, 1.5],
    },
  });
  map.addLayer({
    id: "hut-labels", type: "symbol", source: "huts", minzoom: 10,
    layout: {
      "text-field": ["get", "name"], "text-font": ["Noto Sans Bold"],
      "text-size": ["interpolate", ["linear"], ["zoom"], 10, 11, 14, 13],
      // Try several positions around the dot before hiding a name; larger huts win when space is tight.
      "text-variable-anchor": ["top", "bottom", "right", "left"], "text-radial-offset": 0.75, "text-justify": "auto",
      "text-max-width": 9, "text-optional": true, "symbol-sort-key": ["-", 0, ["coalesce", ["get", "beds"], 0]],
    },
    paint: { "text-color": "#1d2521", "text-halo-color": "#ffffff", "text-halo-width": 1.6 },
  });
  if (state.hut) map.setFeatureState({ source: "huts", id: state.hut }, { selected: true });
}

let hutClickHook = null;
/** Handle clicks on hut dots elsewhere first; the hook returns true if it handled the click. */
export function setHutClickHook(fn) {
  hutClickHook = fn;
}

/** Hover popup and click on hut dots (bound once; MapLibre keeps layer handlers across style reloads). */
export function bindHutMap() {
  const popup = new maplibregl.Popup({ closeButton: false, closeOnClick: false, offset: 12 });
  let hoverId = null;
  map.on("mousemove", "huts", (e) => {
    const f = e.features[0];
    map.getCanvas().style.cursor = "pointer";
    if (hoverId !== f.id) {
      if (hoverId) map.setFeatureState({ source: "huts", id: hoverId }, { hover: false });
      hoverId = f.id;
      map.setFeatureState({ source: "huts", id: hoverId }, { hover: true });
      document.querySelectorAll(".hut.hover").forEach((el) => el.classList.remove("hover"));
      document.querySelector(`.hut[data-id="${hoverId}"]`)?.classList.add("hover");
    }
    const status = f.properties.status;
    popup.setLngLat(f.geometry.coordinates)
      .setHTML(`${esc(f.properties.name)}<small>${f.properties.altitude ? formatHeight(f.properties.altitude) : ""}` +
        `${status !== "any" ? ` · ${STATUS_LABEL[status]}` : ""}</small>`)
      .addTo(map);
  });
  map.on("mouseleave", "huts", () => {
    map.getCanvas().style.cursor = "";
    if (hoverId) map.setFeatureState({ source: "huts", id: hoverId }, { hover: false });
    document.querySelectorAll(".hut.hover").forEach((el) => el.classList.remove("hover"));
    hoverId = null;
    popup.remove();
  });
  map.on("click", "huts", (e) => {
    if ($("#addForm") && !$("#detail").hidden) return;  // adding a hut: a click on the map picks its position
    const f = e.features[0];
    if (hutClickHook?.(f.id, f.properties.name)) return;  // e.g. the tour editor offers the edits the hut fits
    selectHut(f.id, { fly: false });
  });
}

// ---------- Detail view ----------
async function loadDetail(id) {
  if (!details.has(id)) {
    const res = await fetch(`/api/huts/${id}`);
    if (!res.ok) throw new Error(`hut ${id}: ${res.status}`);
    details.set(id, await res.json());
  }
  return details.get(id);
}

export async function selectHut(id, { fly = true } = {}) {
  if (map.getSource("huts")) {
    if (state.hut) map.setFeatureState({ source: "huts", id: state.hut }, { selected: false });
    map.setFeatureState({ source: "huts", id }, { selected: true });
  }
  setState({ hut: id });
  const hut = huts.find((h) => h.id === id);
  if (hut && fly) {
    map.flyTo({ center: [hut.lon, hut.lat], zoom: Math.max(map.getZoom(), 12), padding: mapPadding(), speed: 1.4 });
  }
  let d;
  try {
    d = await loadDetail(id);
  } catch (err) {
    console.error(err);
    return;
  }
  if (state.hut !== id) return; // another hut was selected meanwhile
  renderDetail(d);
  showConnections(id);
  $("#tourDetail").hidden = true;
  $("#browse").hidden = true;
  $("#detail").hidden = false;
  clearTour();  // after the views switch: the listed tours' lines hide while a hut is open
  $("#detail").scrollTop = 0;
  revealPanel();
}

export function closeDetail() {
  if (state.hut && map.getSource("huts")) map.setFeatureState({ source: "huts", id: state.hut }, { selected: false });
  setState({ hut: 0 });
  clearConnections();
  $("#detail").hidden = true;
  if (!(state.view === "tours" && state.tour && returnToTour())) $("#browse").hidden = false;
  clearTour();  // the listed tours' lines come back with the list
}

/** After the countries setting changed: close the open hut if its country is no longer chosen (it has left the map
 * and the list). True if it closed. */
export function closeHutOutsideCountries() {
  const hut = huts.find((h) => h.id === state.hut);
  if (!hut || inChosenCountries(hut)) return false;
  closeDetail();
  return true;
}

/** A hut outside the chosen countries (e.g. opened from a shared link): say so, with a button to add its country. */
function countryNote(d) {
  if (inChosenCountries(d)) return "";
  const label = COUNTRY_LABELS[countryChoice(d.country)];
  return `<p class="warn">${esc(t("{country} isn't in your countries.", { country: label }))} ` +
    `<button type="button" class="link inline" id="addHutCountry">${esc(t("Show {country}", { country: label }))}</button></p>`;
}

const PRICE_LABEL = { overnight: t("Night"), half_board: t("Half board"), breakfast: t("Breakfast"), dinner: t("Dinner"),
  tax: t("Tourist tax"), winter_room: t("Winter room"), self_catering_fee: t("Kitchen use") };
// Lucide "share" (ISC licence)
const SHARE_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8"/>` +
  `<path d="m16 6-4-4-4 4"/><path d="M12 2v13"/></svg>`;
const UNVERIFIED = `<span class="unverified" title="${t("Not found word for word on the website: check there")}">?</span>`;

function formatMonthDay(md) {
  const [m, d] = md.split("-").map(Number);
  return new Date(2000, m - 1, d).toLocaleDateString(LOCALE, { day: "numeric", month: "short" });
}

function formatPrice(p) {
  const amount = (v) => (v == null ? "" : Number.isInteger(v) ? String(v) : v.toFixed(2));
  const main = p.member != null && p.non_member != null && p.member !== p.non_member
    ? t("{member} members · {regular}", { member: amount(p.member), regular: amount(p.non_member) }) : amount(p.non_member ?? p.member);
  const reduced = [p.youth != null && t("youth {price}", { price: amount(p.youth) }), p.child != null && t("children {price}", { price: amount(p.child) })]
    .filter(Boolean).join(" · ");
  return `${p.currency} ${main}${reduced ? `<span class="route-meta"> · ${reduced}</span>` : ""}`;
}

// A text the extraction model wrote in English and German (older extractions: English only)
const inLanguage = (en, de) => (LANG === "de" && de) || en;

// What the hut website says (read by app/ingest/scrape_huts.py); values may be outdated, so the source is linked.
function websiteSection(w) {
  if (!w || w.status !== "ok") return "";
  const notes = inLanguage(w.notes, w.notes_de);
  const seasons = w.seasons.map((s) => {
    const range = `${s.approximate ? `${t("about")} ` : ""}${formatMonthDay(s.start_md)} – ${formatMonthDay(s.end_md)}${s.year ? ` ${s.year}` : ""}`;
    return `<li><b>${STATUS_LABEL[s.kind]}</b> ${range}${s.verified === 0 ? UNVERIFIED : ""}${s.note ? `<span class="route-meta"> · ${esc(inLanguage(s.note, s.note_de))}</span>` : ""}</li>`;
  });
  const prices = w.prices.map((p) => {
    const what = p.item === "half_board" && !p.includes_overnight ? t("Half board (plus night)") : PRICE_LABEL[p.item];
    return `<tr><td>${what}<span class="route-meta"> ${esc(p.label || "")}</span></td>` +
      `<td>${formatPrice(p)}${p.verified === 0 ? UNVERIFIED : ""}</td></tr>`;
  });
  const booking = w.booking_methods.map((m) => BOOKING_LABEL[m]).filter(Boolean).join(", ");
  const priceYear = Math.max(...w.prices.map((p) => p.year || 0));
  let host = w.url;
  try { host = new URL(w.url).hostname.replace(/^www\./, ""); } catch { /* keep the URL */ }
  if (!seasons.length && !prices.length && !booking && !notes) return "";
  return `<div class="section website-info"><h3>${t("From the hut website")}</h3>
    ${booking ? `<p>${t("Booking:")} ${booking}${/^https?:\/\//i.test(w.booking_url) ? ` · <a href="${esc(w.booking_url)}" target="_blank" rel="noopener">${t("booking page")}</a>` : ""}</p>` : ""}
    ${notes ? `<p>${esc(notes)}</p>` : ""}
    ${seasons.length ? `<ul class="web-seasons">${seasons.join("")}</ul>` : ""}
    ${prices.length ? `<table class="prices"><caption>${t("Prices per person and night")}${priceYear ? ` (${priceYear})` : ""}</caption>${prices.join("")}</table>` : ""}
    <p class="hint">${t("Read from {site} by AI on {date}; may be outdated or wrong. Check there before you go.", {
      site: `<a href="${esc(w.url)}" target="_blank" rel="noopener">${esc(host)}</a>`,
      date: new Date(w.checked_at).toLocaleDateString("de-CH") })}</p>
  </div>`;
}

/** Several photos: swipe (or scroll) through them; arrows for a mouse; the count and credit follow. */
function bindPhotos(photos) {
  const strip = $("#heroStrip");
  const index = () => Math.round(strip.scrollLeft / strip.clientWidth);
  const sync = () => {
    const i = Math.min(photos.length - 1, Math.max(0, index()));
    $("#heroCount").textContent = `${i + 1} / ${photos.length}`;
    $("#heroCredit").textContent = `© ${photos[i].copyright}`;
    $(".hero-arrow.prev").hidden = i === 0;
    $(".hero-arrow.next").hidden = i === photos.length - 1;
  };
  strip.addEventListener("scroll", () => requestAnimationFrame(sync), { passive: true });
  for (const b of document.querySelectorAll(".hero-arrow")) {
    b.addEventListener("click", () => strip.scrollTo({ left: (index() + Number(b.dataset.photo)) * strip.clientWidth, behavior: "smooth" }));
  }
}

function renderDetail(d) {
  const photo = d.photos[0];
  const currentMonth = new Date().getMonth();
  // An alpine club hut's owner is the club itself (ÖAV, DAV, …); an SAC hut's is a section, a private hut's a person
  const subtitle = [{ sac: t("SAC hut"), club: t("Alpine club hut") }[d.operator] || t("Hut"),
    d.owner && (d.operator === "club" ? esc(d.owner) : t("owned by {owner}", { owner: esc(d.owner) })),
    d.country && d.country !== "CH" && countryName(d.country)].filter(Boolean).join(" · ");
  const services = Object.entries(SERVICE_LABELS).filter(([k]) => d.services[k]).map(([, label]) => `<span>${label}</span>`);
  const routes = d.routes.map((r) => {
    const grade = (r.main_difficulty || "").trim();
    const time = formatDuration(r.ascent_time_min, r.ascent_time_max);
    const meta = [time, r.ascent_altitude && `↑ ${formatHeight(r.ascent_altitude)}`, r.descent_altitude && `↓ ${formatHeight(r.descent_altitude)}`,
      r.normal_route && t("normal route")].filter(Boolean).join(" · ");
    return `<li><span class="grade g${grade.charAt(1) || 0}">${esc(grade || "–")}</span>` +
      `<span class="route-title">${esc(r.title)}</span><span class="route-meta">${meta}</span></li>`;
  });
  const [e, n] = d.lv95.map(Math.round);
  const geoAdmin = `https://map.geo.admin.ch/#/map?lang=${LANG}&center=${e},${n}&z=9&bgLayer=ch.swisstopo.pixelkarte-farbe` +
    "&layers=ch.swisstopo.swisstlm3d-wanderwege&crosshair=marker";
  // swisstopo's maps end a few kilometres past the border: huts further abroad link to OpenStreetMap
  const swiss = d.source !== "hrs_api" && (!d.country || ["CH", "LI"].includes(d.country));
  const mapLink = swiss ? [geoAdmin, "map.geo.admin.ch"]
    : [`https://www.openstreetmap.org/?mlat=${d.lat}&mlon=${d.lon}#map=15/${d.lat}/${d.lon}`, "openstreetmap.org"];
  const long = (d.description || "").length > 320;
  // Phone, email and pages as one calm list instead of a row of buttons: label, then what you get
  const host = (url) => { try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return url; } };
  const external = 'target="_blank" rel="noopener"';
  const contacts = [
    d.phone && [t("Phone"), telHref(d.phone), d.phone, ""],
    d.email && [t("Email"), `mailto:${d.email}`, d.email, ""],
    d.website && [t("Website"), d.website, host(d.website), external],
    d.sac_url && [t("SAC page"), d.sac_url, host(d.sac_url), external],
    [t("Map"), ...mapLink, external],
  ].filter(Boolean).map(([label, href, text, attrs]) =>
    `<li><a href="${esc(href)}" ${attrs}><span>${label}</span><b>${esc(text)}</b></a></li>`).join("");

  $("#detail").innerHTML = `
    <div class="hero${photo ? "" : " no-photo"}">
      ${photo ? `<div class="hero-strip" id="heroStrip">${d.photos.map((p, i) =>
        `<img src="${esc(p.large || p.medium)}" alt="${esc(p.caption || d.name)}"${i ? ' loading="lazy"' : ""} decoding="async">`).join("")}</div>` : ""}
      ${d.photos.length > 1 ? `<button class="hero-arrow prev" data-photo="-1" aria-label="${t("Previous photo")}" hidden>‹</button>
        <button class="hero-arrow next" data-photo="1" aria-label="${t("Next photo")}">›</button>
        <span class="hero-count" id="heroCount">1 / ${d.photos.length}</span>` : ""}
      <button class="back" id="back"><svg viewBox="0 0 24 24"><path d="M15 18l-6-6 6-6"/></svg>${state.view === "tours" && state.tour ? t("Tour") : state.view === "huts" ? t("All huts") : t("Back")}</button>
      ${photo ? `<span class="credit" id="heroCredit">© ${esc(photo.copyright)}</span>` : ""}
      <div class="hero-tools">
        <button class="hero-btn" id="hutShare" aria-label="${t("Share this hut")}" title="${t("Share this hut")}">${SHARE_ICON}</button>
        <button class="hero-btn fav-toggle" id="favourite" aria-pressed="${isFavourite(d.id)}" aria-label="${t("Favourite")}"
          title="${t("Favourite")}">${isFavourite(d.id) ? "★" : "☆"}</button>
      </div>
    </div>
    <div class="detail-body">
      <h2>${esc(d.name)}</h2>
      <div class="subtitle">${subtitle}</div>
      ${countryNote(d)}
      <div class="facts">
        <div class="fact"><b>${d.altitude ? heightValue(d.altitude) : "–"}</b><span>${t("{unit} altitude", { unit: heightUnit() })}</span></div>
        <div class="fact"><b>${d.beds ?? "–"}</b><span>${t("beds")}</span></div>
        <div class="fact"><b>${d.shelter_beds ?? "–"}</b><span>${t("winter room")}</span></div>
      </div>
      <div class="actions">
        ${d.booking_url ? `<a class="btn primary" href="${esc(d.booking_url)}" target="_blank" rel="noopener">${t("Check availability")}</a>` : ""}
        <button class="btn${d.booking_url ? "" : " primary"}" data-plan-tour="${d.id}">${t("Plan a tour from here")}</button>
      </div>
      <div class="section"><h3>${t("Contact and links")}</h3><ul class="contact">${contacts}</ul></div>
      <div class="section">
        <h3>${t("Season")}</h3>
        <div class="season">${d.months.map((s, i) =>
          `<div class="${i === currentMonth ? "now" : ""}" title="${MONTHS[i]}: ${STATUS_LABEL[s]}${d.partial_months[i] ? ` (${t("part of the month")})` : ""}">` +
          `<i class="${s}${d.partial_months[i] ? " partial" : ""}"></i>${MONTHS[i].charAt(0)}</div>`).join("")}</div>
        <div class="season-legend">
          <span><i class="dot catered"></i>${t("Catered")}</span><span><i class="dot self_service"></i>${t("Self-service only")}</span>
          <span><i class="dot closed"></i>${t("Closed")}</span>${d.months[0] === "unknown" ? `<span><i class="dot unknown"></i>${t("No data")}</span>` : ""}
          <span>${t("Half-filled: part of the month")}</span>
        </div>
        ${d.source === "hrs_api" ? `<p class="hint">${t("From the hut's booking calendar on hut-reservation.org; months that can't be booked yet are estimated.")}</p>` : ""}
      </div>
      ${websiteSection(d.web)}
      <div class="section"><h3>${t("Weather")}</h3><div id="weather"><p class="hint">${t("Loading the forecast…")}</p></div></div>
      <div class="section" id="snowBox" hidden><h3>${t("Snow depth")}</h3><div id="snow"></div></div>
      ${d.booking_url ? `<div class="section"><h3>${t("Free beds")}</h3><div id="bedCal"><p class="hint">${t("Checking free beds…")}</p></div></div>` : ""}
      ${connectionsSection(d)}
      ${d.description ? `<div class="section"><h3>${t("About")}</h3><p class="desc ${long ? "clamped" : ""}" id="desc">${esc(d.description)}</p>
        ${long ? `<button class="link" id="more">${t("Show more")}</button>` : ""}</div>` : ""}
      ${routes.length ? `<div class="section"><h3>${t("Access routes")}</h3><ul class="routes">${routes.join("")}</ul></div>` : ""}
      ${services.length ? `<div class="section"><h3>${t("Services")}</h3><div class="services">${services.join("")}</div></div>` : ""}
      <p class="source">${d.source === "manual" ? t("Hut added by hand") : `${t("Hut data")} ${d.source === "hrs_api"
        ? '<a href="https://www.hut-reservation.org" target="_blank" rel="noopener">hut-reservation.org</a>'
        : '© <a href="https://www.sac-cas.ch" target="_blank" rel="noopener">SAC-CAS</a>'},
        ${t("synced {date}", { date: d.synced_at ? new Date(d.synced_at).toLocaleDateString("de-CH") : "–" })}`}. ${t("Check conditions and official sources before you go.")}
        <a href="#" data-edit-hut="${d.id}">${t("Edit hut data")}</a></p>
    </div>`;
  $("#back").addEventListener("click", closeDetail);
  if (d.photos.length > 1) bindPhotos(d.photos);
  $("#addHutCountry")?.addEventListener("click", () => {
    setSettings({ countries: [...settings().countries, countryChoice(d.country)] });
  });
  $("#hutShare").addEventListener("click", async (ev) => {
    const button = ev.currentTarget;
    if (!await shareLink(`${location.origin}/#hut=${d.id}`, d.name)) return;
    button.textContent = "✓";
    button.title = t("Link copied");
    setTimeout(() => { button.innerHTML = SHARE_ICON; button.title = t("Share this hut"); }, 2000);
  });
  if (d.booking_url) loadBeds(d.id);
  loadWeather(d.id, $("#weather"));
  loadSnow(d.id, $("#snow"), $("#snowBox"));
  $("#favourite").addEventListener("click", (ev) => {
    const fav = toggleFavourite(d.id);
    ev.currentTarget.setAttribute("aria-pressed", fav);
    ev.currentTarget.textContent = fav ? "★" : "☆";
    update();
  });
  $("#more")?.addEventListener("click", (ev) => {
    $("#desc").classList.remove("clamped");
    ev.target.remove();
  });
}
