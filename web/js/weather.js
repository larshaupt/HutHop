// Short-term weather at a hut (MeteoSwiss forecast via /api/huts/{id}/weather, about 5 days; DWD's where MeteoSwiss's
// model doesn't reach, on Austria's eastern edge): in the hut details, and per day in the tour view. Also the snow depth
// at the closest SLF station (/api/huts/{id}/snow), in the hut details.
import { esc } from "./util.js";
import { LOCALE, t } from "./i18n.js";

// WMO weather codes (as Open-Meteo returns them) → symbol and words
const CODES = [
  [0, "☀️", t("Clear")], [1, "🌤️", t("Mostly clear")], [2, "⛅", t("Partly cloudy")], [3, "☁️", t("Overcast")],
  [48, "🌫️", t("Fog")], [57, "🌦️", t("Drizzle")], [67, "🌧️", t("Rain")], [77, "🌨️", t("Snow")], [82, "🌧️", t("Showers")],
  [86, "🌨️", t("Snow showers")], [99, "⛈️", t("Thunderstorms")],
];
const DAY_FMT = new Intl.DateTimeFormat(LOCALE, { weekday: "short", day: "numeric" });
const forecasts = new Map(); // hut id → promise of { days, error }, kept for the page's life (the server caches an hour)

const describe = (code) => CODES.find(([max]) => code <= max) || CODES[CODES.length - 1];

export function hutForecast(id) {
  if (!forecasts.has(id)) {
    forecasts.set(id, fetch(`/api/huts/${id}/weather`).then((r) => (r.ok ? r.json() : { days: [], error: true }))
      .catch(() => ({ days: [], error: true })));
  }
  return forecasts.get(id);
}

/** One day's forecast in a line, e.g. "⛅ Partly cloudy · 2–9 °C · 1.2 mm · wind 25 km/h". */
export function weatherLine(d) {
  const [, icon, words] = describe(d.weather_code);
  const rain = d.precipitation_sum >= 0.1 ? ` · ${d.precipitation_sum.toFixed(1)} mm` : "";
  return `${icon} ${words} · ${Math.round(d.temperature_2m_min)}–${Math.round(d.temperature_2m_max)} °C${rain}` +
    ` · ${t("wind {speed} km/h", { speed: Math.round(d.wind_speed_10m_max) })}`;
}

/** The hut's forecast as a row of days into `el` (if it is still on the page). */
export async function loadWeather(id, el) {
  const data = await hutForecast(id);
  if (!el.isConnected) return;
  if (data.error || !data.days.length) {
    el.innerHTML = `<p class="hint">${t("No forecast available right now.")}</p>`;
    return;
  }
  el.innerHTML = `<div class="forecast">${data.days.map((d) => {
    const [, icon, words] = describe(d.weather_code);
    return `<div title="${esc(weatherLine(d))}"><small>${DAY_FMT.format(new Date(`${d.date}T12:00:00`))}</small>
      <span class="wx-icon" aria-label="${words}">${icon}</span><b>${Math.round(d.temperature_2m_max)}°</b>
      <small>${Math.round(d.temperature_2m_min)}°${d.precipitation_sum >= 0.5 ? ` · ${Math.round(d.precipitation_sum)} mm` : ""}</small></div>`;
  }).join("")}</div>
    <p class="hint">${data.source === "dwd"
    ? t("DWD forecast at the hut's altitude (via Open-Meteo; MeteoSwiss's model doesn't reach this far east). Mountain weather changes fast: check {geosphere} before you go.", {
      geosphere: '<a href="https://www.geosphere.at" target="_blank" rel="noopener">GeoSphere Austria</a>' })
    : t("MeteoSwiss forecast at the hut's altitude (via Open-Meteo). Mountain weather changes fast: check {meteoswiss} before you go.", {
      meteoswiss: '<a href="https://www.meteoswiss.admin.ch" target="_blank" rel="noopener">MeteoSwiss</a>' })}</p>`;
}

const TIME_FMT = new Intl.DateTimeFormat(LOCALE, { weekday: "short", hour: "2-digit", minute: "2-digit" });

/** The snow depth at the SLF station closest to the hut into `el`; the section `box` stays hidden without one. */
export async function loadSnow(id, el, box) {
  const data = await fetch(`/api/huts/${id}/snow`).then((r) => (r.ok ? r.json() : { station: null }))
    .catch(() => ({ station: null }));
  if (!el.isConnected || !data.station) return;
  const s = data.station, change = data.change_24h_cm;
  const trend = change == null || change === 0 ? ""
    : ` · ${t("{change} cm in 24 h", { change: change > 0 ? `+${change}` : `−${-change}` })}`;
  el.innerHTML = `<p class="snow"><b>${data.depth_cm} cm</b>${trend}</p>
    <p class="hint">${t("Measured at the SLF station {station} ({altitude} m, {distance} km away), {time}. Snow depth varies a lot over short distances: check the avalanche bulletin on {slf} before you go.", {
      station: esc(s.name), altitude: s.altitude, distance: s.distance_km.toLocaleString(LOCALE),
      time: TIME_FMT.format(new Date(data.measured_at)),
      slf: '<a href="https://www.slf.ch" target="_blank" rel="noopener">slf.ch</a>' })}</p>`;
  box.hidden = false;
}
