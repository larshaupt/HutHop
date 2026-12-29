// General settings, kept in this browser (local storage, per device) and sent with every request that offers or
// shows routes: the hardest trail and the highest point a route may reach, whether to avoid start and end stops
// served only by mountain lifts, whether a day between huts may include a bus or train ride, your walking pace (times
// scale with it), Alpine Club member prices, whether searches check free beds, metric or imperial units, and the
// countries whose huts are shown and offered (Switzerland unless more are chosen), and your home (a station or your
// position: travel times to huts and tours are estimated from it, see travelMin in util.js). Anything outside them is never offered. The language ("lang", chosen in the header) is kept here too, but read by i18n.js.
import { $, esc, modeLabel } from "./util.js";
import { countryName, t } from "./i18n.js";

const KEY = "huthop.settings";
export const SETTING_DEFAULTS = {
  limit: 4, maxAltitude: null, avoidLifts: false, transit: false, pace: 1, member: true, checkBeds: true, units: "metric",
  countries: ["CH"], home: null, v: 2,
};
// The countries setting's choices (ISO codes as the server takes them). Liechtenstein and huts of no known country (just
// across the Swiss border) count as Switzerland.
export const COUNTRIES = ["CH", "AT", "DE", "IT"];
export const countryChoice = (code) => ({ LI: "CH" }[code] || code || "CH");
const ALTITUDES = [2000, 2250, 2500, 2750, 3000, 3250];
const PACES = [0.7, 0.8, 0.9, 1, 1.1, 1.2, 1.3, 1.5];
const listeners = [];
let current = load();

function load() {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) || "{}");
    // Saves before v2 hold the whole object, so limit 3 there was the old default, not a choice: use the new one
    if (!saved.v && saved.limit === 3) delete saved.limit;
    const countries = Array.isArray(saved.countries) ? saved.countries.filter((c) => COUNTRIES.includes(c)) : [];
    const home = Number.isFinite(saved.home?.lat) && Number.isFinite(saved.home?.lon) ? saved.home : null;
    return { ...SETTING_DEFAULTS, ...saved, countries: countries.length ? countries : SETTING_DEFAULTS.countries, home };
  } catch {
    return { ...SETTING_DEFAULTS };
  }
}

export const settings = () => current;
export const onSettingsChange = (fn) => listeners.push(fn);

export function setSettings(patch) {
  current = { ...current, ...patch };
  try {
    localStorage.setItem(KEY, JSON.stringify(current));
  } catch {
    // storage blocked: the settings last until the page is reloaded
  }
  listeners.forEach((fn) => fn(patch));
}

/** The settings the server applies, as query parameters (also merged into the search body). */
export function settingsParams() {
  const p = { limit: current.limit, avoid_lifts: current.avoidLifts, pace: current.pace, countries: current.countries.join(",") };
  if (current.maxAltitude) p.max_altitude = current.maxAltitude;
  return p;
}

export const settingsQuery = () => new URLSearchParams(settingsParams()).toString();

/** Your home ({ name, lat, lon }) for travel times, or null when not set. */
export const home = () => current.home;

/** Whether a hut (or anything with a country code) is in the chosen countries. */
export const inChosenCountries = (place) => current.countries.includes(countryChoice(place.country));

// ---------- Units ----------
const FEET_PER_M = 3.28084;
const M_PER_MILE = 1609.344;
const imperial = () => current.units === "imperial";

/** 4500 → "4.5" (km) or "2.8" (mi); see distanceUnit. */
export const distanceValue = (m, digits = 1) => (m / (imperial() ? M_PER_MILE : 1000)).toFixed(digits);
export const distanceUnit = () => (imperial() ? "mi" : "km");
export const formatDistance = (m, digits = 1) => `${distanceValue(m, digits)} ${distanceUnit()}`;
/** 1234 → "1'234" (m) or "4'049" (ft); see heightUnit. */
export const heightValue = (m) => Math.round(imperial() ? m * FEET_PER_M : m).toLocaleString("de-CH");
export const heightUnit = () => (imperial() ? "ft" : "m");
export const formatHeight = (m) => `${heightValue(m)} ${heightUnit()}`;

// ---------- Dialog ----------
export const COUNTRY_LABELS = { CH: countryName("CH"), AT: countryName("AT"), DE: t("Bavaria"), IT: t("South Tyrol, Trentino") };

/** Open the settings, e.g. at the countries (`at`: an element id in the dialog). */
export function openSettings(at) {
  render();
  $("#settings").showModal();
  if (at) document.getElementById(at)?.scrollIntoView({ block: "nearest" });
}

function seg(name, options, value) {
  return `<div class="seg" role="group" data-setting="${name}">${options.map(([v, label]) =>
    `<button type="button" data-v="${v}" aria-pressed="${String(v) === String(value)}">${label}</button>`).join("")}</div>`;
}

function check(name, label) {
  return `<label class="check"><input type="checkbox" data-setting="${name}"${current[name] ? " checked" : ""}> ${label}</label>`;
}

function render() {
  const s = current;
  const pace = (p) => (p === 1 ? t("100 % (Swiss hiking times)") : `${Math.round(p * 100)} % ${p < 1 ? t("(faster)") : t("(slower)")}`);
  $("#settings").innerHTML = `
    <div class="about-head">
      <h2>${t("Settings")}</h2>
      <button class="about-close" data-close aria-label="${t("Close")}">×</button>
    </div>
    <div class="about-body settings-body">
      <p class="hint">${t("Saved in this browser. Routes outside these settings are never offered: not in tour suggestions, the tour editor or a hut's connections.")}</p>
      <div class="field" id="setCountries"><div class="field-label">${t("Countries")}</div>
        <div class="seg" role="group" data-setting="countries">${COUNTRIES.map((c) =>
          `<button type="button" data-v="${c}" aria-pressed="${s.countries.includes(c)}">${COUNTRY_LABELS[c]}</button>`).join("")}</div>
        <p class="hint">${t("Huts on the map and in tours. Liechtenstein counts as Switzerland; a day between two huts may still cross a border.")}</p></div>
      <div class="field" id="setHome"><label class="field-label" for="setHomeInput">${t("Home")}</label>
        ${s.home ? `<div class="chip-picked"><span>${esc(s.home.name)}</span><button type="button" id="setHomeClear" aria-label="${t("Clear home")}">×</button></div>`
    : `<div class="stop-picker"><input class="input" id="setHomeInput" placeholder="${t("A station, e.g. Zürich HB")}" aria-autocomplete="list" aria-controls="setHomeList">
          <ul class="suggest" id="setHomeList" role="listbox" hidden></ul></div>
        <button type="button" class="link inline" id="setHomeHere">${t("Use my location")}</button>`}
        <p class="hint" id="setHomeHint">${t("For the travel-time filter and sort. Times are estimated from the air distance, not the timetable: expect ±20 min, more on slow bus lines.")}</p></div>
      <div class="field"><div class="field-label">${t("Hardest trail")}</div>
        ${seg("limit", [[1, `<i class="trail-swatch c1"></i>${t("Yellow")}`], [2, `<i class="trail-swatch c2"></i>${t("Red-white")}`],
          [3, `<i class="trail-swatch c3"></i>${t("Blue-white")}`], [4, `<i class="trail-swatch c4"></i>${t("Unofficial")}`]], s.limit)}
        <p class="hint">${t("Unofficial: also OpenStreetMap paths to huts away from the signposted trails, often alpine or glacier routes (T4–T6). Not checked by anyone: judge them yourself.")}</p></div>
      <div class="field"><label class="field-label" for="setAltitude">${t("Highest point of a route")}</label>
        <select class="input" id="setAltitude" data-setting="maxAltitude">
          <option value=""${s.maxAltitude ? "" : " selected"}>${t("No limit")}</option>
          ${ALTITUDES.map((a) => `<option value="${a}"${a === s.maxAltitude ? " selected" : ""}>${t("Up to {height}", { height: esc(formatHeight(a)) })}</option>`).join("")}
        </select></div>
      <div class="field"><label class="field-label" for="setPace">${t("Walking pace")}</label>
        <select class="input" id="setPace" data-setting="pace">
          ${PACES.map((p) => `<option value="${p}"${p === s.pace ? " selected" : ""}>${pace(p)}</option>`).join("")}
        </select>
        <p class="hint">${t("Times are shown at your pace, and days must fit your hours at it.")}</p></div>
      <div class="field"><div class="field-label">${t("Units")}</div>
        ${seg("units", [["metric", t("Kilometres, metres")], ["imperial", t("Miles, feet")]], s.units)}</div>
      ${check("avoidLifts", t("Avoid mountain lifts (cable cars, chairlifts, funiculars) to and from the huts"))}
      ${check("transit", t("Allow bus/train during a tour: a day between huts may walk to a stop, ride, and walk on to the next hut (only the walking counts towards your hours)"))}
      ${check("member", t("Alpine Club member (SAC, DAV, …): member prices in the cost estimate"))}
      ${check("checkBeds", t("Check free beds on hut-reservation.org when searching"))}
      <button class="link inline" id="setReset">${t("Back to the defaults")}</button>
    </div>`;
}

// ---------- Home ----------
const homeSearch = { timer: null, seq: 0 };

/** Stops by name, as you type in the home field (any country: home may lie outside the chosen ones). */
function searchHome(q) {
  clearTimeout(homeSearch.timer);
  const list = $("#setHomeList");
  if (q.length < 2) { list.hidden = true; return; }
  homeSearch.timer = setTimeout(async () => {
    const seq = ++homeSearch.seq;
    const res = await fetch(`/api/stops?q=${encodeURIComponent(q)}`).catch(() => null);
    const stops = res?.ok ? await res.json() : [];
    if (seq !== homeSearch.seq || !list.isConnected) return;
    list.innerHTML = stops.map((p) => `<li role="option" data-name="${esc(p.name)}" data-lat="${p.lat}" data-lon="${p.lon}">` +
      `<span class="mode">${modeLabel(p.mode)}</span> ${esc(p.name)}</li>`).join("") || `<li class="none">${t("No stop found")}</li>`;
    list.hidden = false;
  }, 180);
}

/** Home at the browser's position, to about 100 m (it is sent with tour searches). */
function homeHere() {
  const hint = $("#setHomeHint");
  navigator.geolocation?.getCurrentPosition((pos) => {
    const round = (x) => Math.round(x * 1000) / 1000;
    setSettings({ home: { name: t("My location"), lat: round(pos.coords.latitude), lon: round(pos.coords.longitude) } });
    render();
  }, () => { if (hint.isConnected) hint.textContent = t("Your location isn't available: choose a station instead."); },
  { timeout: 10000, maximumAge: 600000 });
}

export function bindSettings() {
  const dialog = $("#settings");
  $("#settingsBtn").addEventListener("click", () => openSettings());
  dialog.addEventListener("input", (e) => { if (e.target.id === "setHomeInput") searchHome(e.target.value.trim()); });
  dialog.addEventListener("focusout", (e) => {
    if (e.target.id === "setHomeInput") setTimeout(() => { if ($("#setHomeList")) $("#setHomeList").hidden = true; }, 100);
  });
  dialog.addEventListener("mousedown", (e) => {
    const li = e.target.closest("#setHomeList li[data-lat]");
    if (!li) return;
    e.preventDefault();
    setSettings({ home: { name: li.dataset.name, lat: Number(li.dataset.lat), lon: Number(li.dataset.lon) } });
    render();
  });
  dialog.addEventListener("click", (e) => {
    if (e.target === dialog || e.target.closest("[data-close]")) { dialog.close(); return; }
    if (e.target.closest("#setReset")) { setSettings({ ...SETTING_DEFAULTS }); render(); return; }
    if (e.target.closest("#setHomeClear")) { setSettings({ home: null }); render(); $("#setHomeInput").focus(); return; }
    if (e.target.closest("#setHomeHere")) { homeHere(); return; }
    const b = e.target.closest(".seg[data-setting] button");
    if (b) {
      const name = b.closest("[data-setting]").dataset.setting;
      if (name === "countries") {
        // Several at once; at least one stays chosen
        const on = current.countries.includes(b.dataset.v);
        const countries = COUNTRIES.filter((c) => (c === b.dataset.v ? !on : current.countries.includes(c)));
        if (countries.length) setSettings({ countries });
      } else setSettings({ [name]: name === "limit" ? Number(b.dataset.v) : b.dataset.v });
      render();
    }
  });
  dialog.addEventListener("change", (e) => {
    const name = e.target.dataset.setting;
    if (!name) return;
    const value = e.target.type === "checkbox" ? e.target.checked
      : name === "maxAltitude" ? (Number(e.target.value) || null) : Number(e.target.value);
    setSettings({ [name]: value });
  });
}
