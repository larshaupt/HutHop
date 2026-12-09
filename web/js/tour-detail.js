// Tour detail view: day-by-day timeline with nights, free beds and a height profile per day.
import { $, CATEGORY, categoryName, costTitle, decodePolyline, decodeValues, distanceM, esc, formatCost, formatMinutes, modeLabel }
  from "./util.js";
import { state } from "./state.js";
import { LOCALE, countryName, t as tr } from "./i18n.js";  // t is a tour here
import { bookingPanel, isBooked } from "./booking.js";
import { hutForecast, weatherLine } from "./weather.js";
import { offlineStatus } from "./offline.js";
import { distanceUnit, distanceValue, formatDistance, formatHeight, heightUnit, heightValue, settings } from "./settings.js";

const NIGHT_LABEL = { catered: tr("Catered"), self_service: tr("Self-service"), unknown: tr("No opening data"), closed: tr("Closed") };
const AVAIL_LABEL = {
  available: (a) => tr("{n} beds free", { n: a.free_beds }),
  full: (a) => tr("Full ({n} beds free)", { n: a.free_beds ?? 0 }),
  closed: () => tr("Closed"),
  not_released: () => tr("Not bookable yet"),
  no_booking: () => tr("No online booking"),
  not_checked: () => tr("Free beds not checked"),
  error: () => tr("Could not check free beds"),
};
const DAY_FMT = new Intl.DateTimeFormat(LOCALE, { weekday: "short", day: "numeric", month: "short" });

const formatDay = (iso) => DAY_FMT.format(new Date(`${iso}T12:00:00`));

function stopLabel(p) {
  return `<span class="mode">${modeLabel(p.mode)}</span> ${esc(p.name)}`;
}

/** Distance (m) and height (m) of each route point of a day, or null without a height profile. A day with a ride
 * joins its two walks (the ride adds no distance). */
function dayProfile(d) {
  const out = [];
  let dist = 0;
  for (const part of d.walks || [d]) {
    const points = decodePolyline(part.geometry || ""), heights = decodeValues(part.elevation || "");
    if (points.length < 2 || heights.length !== points.length) return null;
    points.forEach((p, i) => out.push([(dist += i ? distanceM(points[i - 1], p) : 0), heights[i]]));
  }
  return out;
}

/** Small height profile of one day. All days share the height scale, and widths follow the day's distance. */
function profileChart(profile, scale, color) {
  if (!profile) return "";
  const W = 300, H = 52, length = profile[profile.length - 1][0];
  const x = (m) => ((m / length) * W).toFixed(1);
  const y = (z) => (H - 2 - ((z - scale.min) / (scale.max - scale.min || 1)) * (H - 4)).toFixed(1);
  const line = profile.map(([m, z], i) => `${i ? "L" : "M"}${x(m)},${y(z)}`).join("");
  const zs = profile.map(([, z]) => z);
  const hi = Math.max(...zs), lo = Math.min(...zs);
  return `<div class="profile" title="${tr("Height profile")}: ${heightValue(lo)}–${formatHeight(hi)}">
      <div class="profile-plot"><svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" style="width:${Math.max(30, (length / scale.length) * 100)}%">
        <path d="${line}L${W},${H}L0,${H}Z" fill="${color}" opacity=".14"/>
        <path d="${line}" fill="none" stroke="${color}" stroke-width="1.6" vector-effect="non-scaling-stroke"/>
      </svg></div>
      <div class="profile-axis"><span>${formatHeight(hi)}</span><span>${formatHeight(lo)}</span></div>
    </div>`;
}

/** Height profile of the whole tour, its days end to end, without axis (tour cards and the tour's header);
 * none if a day has no heights. */
export function tourSparkline(t) {
  const points = [];
  let length = 0;
  for (const d of t.days) {
    const p = dayProfile(d);
    if (!p) return "";
    points.push(...p.map(([m, z]) => [m + length, z]));
    length += p[p.length - 1][0];
  }
  const zs = points.map(([, z]) => z), lo = Math.min(...zs), hi = Math.max(...zs);
  const W = 300, H = 40;
  const x = (m) => ((m / length) * W).toFixed(1), y = (z) => (H - 1 - ((z - lo) / (hi - lo || 1)) * (H - 4)).toFixed(1);
  const line = points.map(([m, z], i) => `${i ? "L" : "M"}${x(m)},${y(z)}`).join("");
  const label = tr("Height profile: {from}–{to}", { from: heightValue(lo), to: formatHeight(hi) });
  return `<svg class="sparkline" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="${label}">
      <title>${label}</title><path class="area" d="${line}L${W},${H}L0,${H}Z"/>
      <path class="line" d="${line}" vector-effect="non-scaling-stroke"/></svg>`;
}

/** First or last connection of the day at the tour's start or end stop, with a warning when it is tight. */
function connectionLine(s, role, extra = "") {
  if (!s) return "";
  if (!s.known) return `<div class="tl-meta transit warn-text">${tr("No timetable for this date yet – check connections")}</div>`;
  if (!s.calls) return `<div class="tl-meta transit warn-text">${tr("No public transport on this day")}</div>`;
  if (role === "access") {
    return `<div class="tl-meta transit${s.late ? " warn-text" : ""}">${tr("First connection {first} · at the hut from about {time}", { first: s.first, time: s.hut_from })}${
      s.late ? ` – ${tr("late for dinner, plan an earlier arrival")}` : ""}${extra}</div>`;
  }
  return `<div class="tl-meta transit${s.early ? " warn-text" : ""}">${tr("Last connection {last} · leave the hut by {time}", { last: s.last, time: s.leave_by })}${
    s.early ? ` – ${tr("a very early start")}` : ""}${extra}</div>`;
}

/** A day with a ride: the walk to the stop, the ride (line, direction, times, stops) and the walk on to the hut. */
function rideLine(d) {
  const r = d.ride, [a, b] = d.walks;
  const ride = r.headsign
    ? tr("Walk {walk} to {stop} · {line} towards {headsign} at {departure}, arrives {arrival} at {to} · walk {walkOn} to the hut",
      { walk: formatMinutes(a.time_min), stop: stopLabel(r.from), line: `<b>${esc(r.line)}</b>`, headsign: esc(r.headsign),
        departure: `<b>${r.departure}</b>`, arrival: r.arrival, to: stopLabel(r.to), walkOn: formatMinutes(b.time_min) })
    : tr("Walk {walk} to {stop} · {line} at {departure}, arrives {arrival} at {to} · walk {walkOn} to the hut",
      { walk: formatMinutes(a.time_min), stop: stopLabel(r.from), line: `<b>${esc(r.line)}</b>`,
        departure: `<b>${r.departure}</b>`, arrival: r.arrival, to: stopLabel(r.to), walkOn: formatMinutes(b.time_min) });
  return `<div class="tl-meta transit ride">${ride}${timetableLink(r.from, d.date)}</div>`;
}

const timetableLink = (stop, date) =>
  ` <button class="link inline" data-timetable="${stop.id}" data-date="${date}">${tr("Timetable")}</button>`;

/** Show or hide a stop's departures on the day, below the line with its "Timetable" button. */
export async function toggleTimetable(button) {
  const line = button.parentElement, shown = line.nextElementSibling;
  if (shown?.classList.contains("timetable")) { shown.remove(); return; }
  const res = await fetch(`/api/stops/${button.dataset.timetable}/departures?date=${button.dataset.date}`).catch(() => null);
  const t = res?.ok ? await res.json() : null;
  if (line.nextElementSibling?.classList.contains("timetable")) return;  // clicked twice meanwhile
  const body = !t ? tr("Could not load the timetable.")
    : !t.known ? tr("No timetable for this date yet.")
      : !t.lines.length ? tr("No departures on this day.")
        : t.lines.map((l) => `<div><b>${esc(l.line)}</b>${l.headsign ? ` → ${esc(l.headsign)}` : ""}: ${l.times.join(" ")}</div>`).join("");
  line.insertAdjacentHTML("afterend", `<div class="tl-meta timetable">${t ? `<b>${esc(t.stop.name)}, ${formatDay(t.date)}</b>` : ""}${body}</div>`);
}

export { AVAIL_LABEL, connectionLine, formatDay, stopLabel, NIGHT_LABEL };

export function renderTourDetail(t, { kept = false, booking = false, people = 2, nav = null } = {}) {
  const start = t.days[0].from, end = t.days[t.days.length - 1].to;
  const profiles = t.days.map(dayProfile);
  const heights = profiles.filter(Boolean).flatMap((p) => p.map(([, z]) => z));
  const scale = { min: Math.min(...heights), max: Math.max(...heights),
    length: Math.max(...profiles.filter(Boolean).map((p) => p[p.length - 1][0])) };
  const rows = t.days.map((d, i) => {
    const cat = CATEGORY[d.max_category];
    const sac = d.sac_time_min ? ` · SAC ${formatMinutes(d.sac_time_min)}` : "";
    const from = d.from.kind === "stop" ? stopLabel(d.from) : esc(d.from.name);
    const to = d.to.kind === "stop" ? stopLabel(d.to) : `<a href="#" data-hut="${d.to.id}">${esc(d.to.name)}</a>`;
    const night = d.night ? `<li class="tl-night">
        <div class="tl-dot hut"><span>${d.day}</span></div>
        <div><b><a href="#" data-hut="${d.to.id}">${esc(d.to.name)}</a></b>
          <div class="tl-meta">${tr("Night of {date}", { date: formatDay(d.date) })} ·
            <span class="night ${d.night.status}">${NIGHT_LABEL[d.night.status]}${d.night.partial ? `, ${tr("part of the month – check dates")}` : ""}</span></div>
          ${nightAvailability(d)}
          ${nightCost(d.night.cost)}
        </div></li>` : "";
    return `<li class="tl-day" data-day="${d.day}">
        <div class="tl-dot" style="--c:${cat.color}"></div>
        <div><div class="tl-title">${tr("Day {day}", { day: d.day })} · ${formatDay(d.date)}</div>
          <div>${from} → ${to}</div>
          <div class="tl-meta"><b>${formatMinutes(d.time_min)}</b> · ${formatDistance(d.distance_m)} ·
            ↑ ${formatHeight(d.ascent_m)} · ↓ ${formatHeight(d.descent_m)} · <span style="color:${cat.color}">${categoryName(d.max_category, d.osm_grade)}</span>${sac}</div>
          ${i === 0 ? connectionLine(t.access, "access", timetableLink(d.from, d.date)) : ""}
          ${d.ride ? rideLine(d) : ""}
          ${i === t.days.length - 1 ? connectionLine(t.exit, "exit", timetableLink(d.to, d.date)) : ""}
          <div data-day-notes="${d.day}"></div>
          ${profileChart(profiles[i], scale, cat.color)}
        </div></li>${night}`;
  }).join("");
  $("#tourDetail").innerHTML = `
    <div class="tour-nav">
        <button class="back flat" id="tourBack"><svg viewBox="0 0 24 24"><path d="M15 18l-6-6 6-6"/></svg>${state.view === "mine" ? tr("My tours") : tr("Tours")}</button>
        ${nav ? `<div class="tour-step">
          <button class="btn" data-step-tour="-1" aria-label="${tr("Previous tour")}"${nav.n > 1 ? "" : " disabled"}>‹</button>
          <span>${nav.n} / ${nav.total}</span>
          <button class="btn" data-step-tour="1" aria-label="${tr("Next tour")}"${nav.n < nav.total ? "" : " disabled"}>›</button>
        </div>` : ""}
    </div>
    <div class="tour-top">
      <h2>${esc(start.name)} → ${esc(end.name)}</h2>
      <div class="subtitle">${tr("{n} nights", { n: t.nights })}, ${tr("{n} days", { n: t.days.length })} ·
        ${formatDay(t.days[0].date)} – ${formatDay(t.days[t.days.length - 1].date)}</div>
      <div class="facts">
        <div class="fact"><b>${formatMinutes(t.time_min).replace(" h", "")}</b><span>${tr("hours walking")}</span></div>
        <div class="fact"><b>${distanceValue(t.distance_m)}</b><span>${distanceUnit()}</span></div>
        <div class="fact"><b>${heightValue(t.ascent_m)}</b><span>${heightUnit()} ${tr("ascent")}</span></div>
      </div>
      ${tourSparkline(t)}
      ${outsideSettings(t)}
      ${unofficialWarning(t)}
      ${tourCost(t)}
      <!-- Phones: one row, the smaller actions as icons (GPX is under "Take it to Komoot") -->
      <div class="tour-actions">
      <div class="actions">
        <button class="btn${booking ? "" : " primary"}" id="tourBook" aria-pressed="${booking}">${booking ? tr("Hide booking") : tr("Book this tour")}</button>
        <button class="btn" id="tourEdit" aria-label="${tr("Edit tour")}">${ICON.edit}<span class="btn-label">${tr("Edit tour")}</span></button>
      </div>
      <div class="actions quiet">
        <button class="btn" id="tourKeep" aria-pressed="${kept}" aria-label="${kept ? tr("In my tours") : tr("Add to my tours")}">${kept ? "★" : "☆"}<span class="btn-label">${kept ? tr("In my tours") : tr("Add to my tours")}</span></button>
        <a class="btn desktop-only" href="/api/tours/${encodeURIComponent(t.id)}/gpx" download>↓ GPX</a>
        <button class="btn" id="tourShare" aria-label="${tr("Share")}">${ICON.share}<span class="btn-label">${tr("Share")}</span></button>
      </div>
      </div>
      ${kept ? `<p class="hint" id="offlineStatus" data-tour="${esc(t.id)}">${esc(offlineStatus(t.id))}</p>` : ""}
    </div>
    <div class="detail-body">
      ${booking ? bookingPanel(t, people) : ""}
      <ol class="timeline">${rows}</ol>
      ${exportPanel(t)}
      <details class="source"><summary>${tr("Data sources")}</summary><p>${tr("Trails from swisstopo, outside Switzerland and Liechtenstein from OpenStreetMap; walking times use the Swiss hiking-time formula without breaks. Opening data from the SAC, for huts abroad from their booking calendar; free beds from hut-reservation.org (cached up to 10 minutes; not a reservation). Weather: MeteoSwiss forecast (via Open-Meteo; DWD's on Austria's eastern edge, which MeteoSwiss's model doesn't cover) at the day's hut, for the next 5 days. Trail closures (Swiss Hiking Federation) and military shooting notices from map.geo.admin.ch, for Switzerland only. Check conditions, weather and official sources before you go.")}</p></details>
    </div>`;
  dayNotes(t);
}

/** GPX per day for Komoot (one tour per file) and the swisstopo app, with short import steps. Neither app has a
 * public import link or API (checked Nov 2026), so files it is. */
function exportPanel(t) {
  const url = `/api/tours/${encodeURIComponent(t.id)}/gpx`;
  const days = t.days.map((d) => `<a class="btn" href="${url}?day=${d.day}" download>${tr("Day {day}", { day: d.day })}</a>`).join("");
  return `<section class="export">
      <h3>${tr("Take it to Komoot or the swisstopo app")}</h3>
      <div class="actions">${days}<a class="btn" href="${url}" download>${tr("Whole tour")}</a></div>
      <details><summary>${tr("How to import")}</summary><p>${tr("<b>Komoot:</b> download one file per day, then upload each at {link}. <b>swisstopo app:</b> on your phone, open the downloaded file and share it to the swisstopo app (or in the app: Tours, +, Import GPX/KML).",
        { link: '<a href="https://www.komoot.com/upload" target="_blank" rel="noopener">komoot.com/upload</a>' })}</p></details>
    </section>`;
}

// Lucide icons (ISC licence)
const ICON = {
  edit: '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M21.17 6.81a2.83 2.83 0 0 0-4-4L3.84 16.17a2 2 0 0 0-.5.83l-1.32 4.35a.5.5 0 0 0 .62.62l4.35-1.32a2 2 0 0 0 .83-.5z"/><path d="m15 5 4 4"/></svg>',
  share: '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8"/><path d="m16 6-4-4-4 4"/><path d="M12 2v13"/></svg>',
};

const warnings = new Map(); // tour id → promise of { days, error }, for the page's life (the server caches an hour)

/** Weather and official warnings per day, filled in when they arrive (the tour shows without them). */
async function dayNotes(t) {
  const el = (day) => document.querySelector(`#tourDetail [data-day-notes="${day}"]`);
  if (!warnings.has(t.id)) {
    warnings.set(t.id, fetch(`/api/tours/${encodeURIComponent(t.id)}/warnings`)
      .then((r) => (r.ok ? r.json() : { days: [], error: true })).catch(() => ({ days: [], error: true })));
  }
  const weatherOf = (d) => {
    const hut = d.to.kind === "hut" ? d.to : d.from;  // the last day: where it starts
    return hutForecast(hut.id).then((f) => f.days.find((w) => w.date === d.date));
  };
  const [found, ...forecast] = await Promise.all([warnings.get(t.id), ...t.days.map(weatherOf)]);
  t.days.forEach((d, i) => {
    const target = el(d.day);
    if (!target) return;  // another tour or view meanwhile
    const w = found.days.find((x) => x.day === d.day) || { closures: [], shooting: [], unchecked: [] };
    const link = (url, text) => (/^https?:\/\//i.test(url || "") ? ` · <a href="${esc(url)}" target="_blank" rel="noopener">${text}</a>` : "");
    target.innerHTML = [
      forecast[i] && `<div class="tl-meta" title="${tr("Forecast at {name}", { name: esc(d.to.kind === "hut" ? d.to.name : d.from.name) })}">${weatherLine(forecast[i])}</div>`,
      ...w.closures.map((c) => `<div class="tl-meta warn-text">⚠ ${tr("Trail closure")}: ${esc(c.title)}` +
        `${c.reason ? ` – ${esc(c.reason)}` : ""}${c.duration ? ` (${esc(c.duration)})` : ""}${c.details ? `. ${esc(c.details)}` : ""}` +
        `${link(c.url, tr("details"))}</div>`),
      ...w.shooting.map((z) => `<div class="tl-meta${z.times.length ? " warn-text" : ""}">` +
        `${z.times.length ? `⚠ ${tr("Military shooting on this day")}, ${esc(z.times.join(", "))}` : tr("Crosses a military danger zone, no shooting published for this day")}` +
        `: ${esc(z.name)}${z.places.length ? ` (${esc(z.places.join(", "))})` : ""}${link(z.url, tr("shooting notice"))}</div>`),
      w.unchecked?.length && `<div class="tl-meta">${tr("Trail closures and shooting notices are only published for Switzerland: not checked in {places}.",
        { places: w.unchecked.map(countryName).join(", ") })}</div>`,
    ].filter(Boolean).join("");
  });
  if (found.error) el(1)?.insertAdjacentHTML("beforeend", `<div class="tl-meta">${tr("Could not check trail closures and shooting notices right now.")}</div>`);
}

function nightCost(c) {
  if (!c) return `<div class="tl-meta">${tr("No prices known for this hut")}</div>`;
  const amount = settings().member ? c.member : c.non_member;
  return `<div class="tl-meta">≈ ${c.currency} ${Math.round(amount)} ${tr("per person")}: ${tr(c.basis)}` +
    `${c.tax ? ` + ${tr("tax")}` : ""}${c.label ? ` (${esc(c.label)}` + (c.year ? `, ${c.year})` : ")") : ""}</div>`;
}

/** Estimated hut costs for the tour: per person and for the group, with how many nights have prices. */
function tourCost(t) {
  if (!t.cost?.priced) return `<p class="hint">${tr("No hut prices known for this tour.")}</p>`;
  const people = state.tPeople;
  const from = t.cost.priced < t.nights ? `${tr("from (price)")} ` : "";
  return `<p class="tour-cost" title="${esc(costTitle(t, settings().member, people))}">${tr("Hut costs")} ≈ <b>${from}` +
    `${formatCost(t.cost.totals, settings().member)}</b> ${tr("per person")}${people > 1 ? `, ${from}${formatCost(t.cost.totals, settings().member, people)} ${tr("for {n}", { n: people })}` : ""}` +
    `${t.cost.priced < t.nights ? ` · ${tr("{n} nights without prices", { n: t.nights - t.cost.priced })}` : ""}</p>`;
}

/** A tour made earlier or shared by someone else can use what your settings wouldn't offer: say what. */
export function outsideSettings(t) {
  const reasons = { trail: tr("a harder trail"), altitude: tr("a route higher than your altitude limit"),
    lift: tr("a mountain lift at the start or end"), country: tr("a hut or stop in a country you haven't chosen") };
  const list = (t.outside_settings || []).map((r) => reasons[r]).filter(Boolean);
  return list.length ? `<p class="warn">${tr("Outside your settings (⚙): this tour uses {what}.", { what: list.join(` ${tr("and")} `) })}</p>` : "";
}

/** Days on unofficial OSM paths: not signposted or maintained, often glacier or alpine terrain. */
function unofficialWarning(t) {
  const days = t.days.filter((d) => d.max_category === 4);
  if (!days.length) return "";
  const which = days.map((d) => `${tr("day {day}", { day: d.day })}${d.osm_grade ? ` (${d.osm_grade})` : ""}`).join(", ");
  return `<p class="warn">${tr("Unofficial path on {days}: from OpenStreetMap, not signposted or maintained, often across glaciers or alpine terrain. Check the route, conditions and the hut's access description before you go.", { days: which })}</p>`;
}

function nightAvailability(d) {
  if (isBooked(d)) return `<div class="tl-meta avail available">✓ ${tr("Booked")}</div>`;
  const a = d.night.availability;
  if (!a) return "";
  return `<div class="tl-meta avail ${a.state}">${AVAIL_LABEL[a.state](a)}${a.state === "available" ? checkedAgo(a) : ""}</div>`;
}

/** " · checked N min ago" for a night's free beds. */
export function checkedAgo(a) {
  if (!a.checked_at) return "";
  const min = Math.max(0, Math.round((Date.now() - new Date(a.checked_at)) / 60000));
  return min < 1 ? ` · ${tr("checked just now")}` : ` · ${tr("checked {n} min ago", { n: min })}`;
}
