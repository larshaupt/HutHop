// Entry point: wires the modules together, global controls and start-up.
import { $, isMobile, revealPanel, setSheet } from "./util.js";
import { reloadFromHash, setState, state } from "./state.js";
import { addTrailLayer, initMap, setBaseStyle, setTrailsVisible, showAll } from "./map.js";
import { addHutLayers, bindHutEvents, bindHutMap, closeDetail, closeHutOutsideCountries, hutBounds, loadHuts, renderControls, selectHut,
  setHutClickHook, syncControls, update } from "./huts.js";
import { addEdgeLayers, bindConnectionEvents, redrawConnections } from "./connections.js";
import { bindEditorEvents } from "./editor.js";
import { bindAbout } from "./info.js";
import { bindFeedback } from "./feedback.js";
import { addTourLayers, bindTourForm, bindTourMap, clearTour, closeTour, hasResults, openTourById, redrawTour, rerenderTours, runTourSearch,
  syncTourForm } from "./tours.js";
import { addEditorLayers, bindEditorEvents as bindTourEditorEvents, editorHutClick, isEditing, reloadEditor }
  from "./tour-editor.js";
import { bindSettings, onSettingsChange, setSettings } from "./settings.js";
import { bindOffline } from "./offline.js";
import { LANG, LANGUAGES, t, translatePage } from "./i18n.js";

/** Our layers, bottom to top. Runs after every base-style (re)load. */
function addLayers() {
  addTrailLayer();
  addEdgeLayers();
  addHutLayers();
  addTourLayers();
  addEditorLayers();
  redrawConnections();
  redrawTour();
}

function setView(view) {
  setState({ view });
  document.body.dataset.view = view;  // style.css: the hut filters in the top bar only for the hut list
  document.querySelectorAll("#tabs button").forEach((b) => b.setAttribute("aria-selected", b.dataset.view === view));
  $("#hutsTab").hidden = view !== "huts";
  $("#toursTab").hidden = view !== "tours";
  $("#mineTab").hidden = view !== "mine";
  if (view === "tours") syncTourForm();  // e.g. the group size, also changed in a hut's free-beds calendar
  if (view === "huts" && state.tour) setState({ tour: 0 });
  if (view !== "tours" || (hasResults() && !state.tour)) clearTour();
}

/** After a change in the settings (⚙): show everything open again within them (units, pace, what is offered). */
let settingsTimer = null, settingsSearch = false, countriesChanged = false;
function applySettings(patch) {
  clearTimeout(settingsTimer);
  // Units and member prices only change how things are shown: no new search for them.
  settingsSearch ||= Object.keys(patch).some((k) => k !== "units" && k !== "member");
  countriesChanged ||= "countries" in patch;
  setTrailsVisible(state.trails);
  settingsTimer = setTimeout(() => {
    update();
    syncControls();
    // Unticking the open hut's country closes it: it has left the map and the list
    if (countriesChanged) closeHutOutsideCountries();
    countriesChanged = false;
    if (!settingsSearch) {
      rerenderTours();
      if (state.hut) selectHut(state.hut, { fly: false });
      return;
    }
    settingsSearch = false;
    if (state.hut) {
      selectHut(state.hut, { fly: false });
      if (hasResults() && !state.tour && !state.tid) runTourSearch();  // the list behind it, without opening a tour
    } else if (isEditing()) reloadEditor();
    else if (state.tid) openTourById(state.tid);
    else if (hasResults()) runTourSearch();
  }, 300);
}

function bindGlobalEvents() {
  $("#tabs").addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (b) setView(b.dataset.view);
  });
  $("#base").addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b || b.dataset.v === state.base) return;
    setState({ base: b.dataset.v });
    syncControls();
    setBaseStyle(state.base);
  });
  $("#trails").addEventListener("click", () => {
    setState({ trails: !state.trails });
    syncControls();
    setTrailsVisible(state.trails);
  });
  $("#sheetHandle").addEventListener("click", () => {
    if (sheetDragged) return;  // the end of a drag, not a tap
    setSheet({ peek: "half", half: "full", full: "peek" }[$("#panel").dataset.sheet]);
  });
  bindSheetDrag();
  $("#lang").innerHTML = Object.entries(LANGUAGES).map(([code, label]) =>
    `<option value="${code}"${code === LANG ? " selected" : ""}>${label}</option>`).join("");
  $("#lang").addEventListener("change", (e) => {
    setSettings({ lang: e.target.value });
    location.reload();  // every text is in the new language, without re-rendering each view
  });
  $("#q").addEventListener("focus", () => {
    if (isMobile() && state.view === "huts") setSheet("half");  // the hut list below the search, in view
  });
  // The logo: back to the start (the hut list, nothing open, all the huts); filters and search stay
  $("#homeBtn").addEventListener("click", () => {
    if (state.tour || state.tid) closeTour();
    if (state.hut) closeDetail();
    setView("huts");
    if (isMobile()) setSheet("peek");
    showAll(hutBounds());
  });
  bindFilters();
  // Phones: base map and trails behind the layers button on the map
  const setLayers = (open) => {
    $("#mapTools").classList.toggle("open", open);
    $("#layersBtn").setAttribute("aria-expanded", String(open));
  };
  $("#layersBtn").addEventListener("click", () => setLayers(!$("#mapTools").classList.contains("open")));
  // Phones: adding a hut is in the "more" menu (above the list on wider screens)
  $("#addHutMenu").addEventListener("click", () => {
    $("#addHut").click();
    revealPanel();
  });
  // Phones: the "more" menu (language, feedback, about); it closes once a choice is made
  const setMore = (open) => {
    $("#moreMenu").classList.toggle("open", open);
    $("#moreBtn").setAttribute("aria-expanded", String(open));
  };
  $("#moreBtn").addEventListener("click", () => setMore(!$("#moreMenu").classList.contains("open")));
  $("#moreMenu").addEventListener("click", (e) => { if (e.target.closest("button")) setMore(false); });
  // The "more" menu and the layers close on a click elsewhere (the filters popover closes by itself)
  document.addEventListener("click", (e) => {
    if (!e.target.closest("#moreMenu, #moreBtn")) setMore(false);
    if (!e.target.closest("#mapTools")) setLayers(false);
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "/" && !e.target.closest("input, textarea")) {
      e.preventDefault();
      $("#q").focus();
    } else if (e.key === "Escape") {
      if ($("#moreMenu").classList.contains("open")) setMore(false);
      else if ($("#mapTools").classList.contains("open")) setLayers(false);
      else if ($("#filtersBody").matches(":popover-open")) $("#filtersBody").hidePopover();
      else if (state.hut) closeDetail();
      else if (state.tour || state.tid) closeTour();
      else if (document.activeElement === $("#q")) $("#q").blur();
    }
  });
  window.addEventListener("hashchange", () => {
    const previousHut = state.hut, previousView = state.view;
    reloadFromHash();
    if (state.view !== previousView) setView(state.view);  // e.g. a link to #v=tours
    else if (state.view === "tours") syncTourForm();
    update();
    if (state.hut !== previousHut) state.hut ? selectHut(state.hut) : closeDetail();
  });
}

/** The hut filters: a popover below their chip on wider screens, a sheet from the bottom on phones (style.css), whose
 * button shows the huts found and closes it. */
function bindFilters() {
  const body = $("#filtersBody");
  body.addEventListener("beforetoggle", (e) => {
    if (e.newState !== "open") return;
    const r = $("#filtersBtn").getBoundingClientRect();
    // In the top layer, so placed by hand below the chip (anchor positioning isn't everywhere yet)
    Object.assign(body.style, isMobile() ? { top: "", left: "" } : { top: `${r.bottom + 8}px`, left: `${r.left}px` });
  });
  body.addEventListener("toggle", (e) => $("#filtersBtn").setAttribute("aria-expanded", String(e.newState === "open")));
  $("#filtersDone").addEventListener("click", () => body.hidePopover());
}

/** Phones: the hut filters and the found tours' filters sit in the sheet, above their lists, so the top bar is just
 * the search. Wider screens: in the top bar, beside the map tools. */
function placeChips() {
  if (isMobile()) {
    $("#hutsTab").prepend($("#quick"));
    $("#tourResults").before($("#tourQuick"));
  } else {
    $(".bar-row").prepend($("#tourQuick"));
    $(".bar-row").prepend($("#quick"));
  }
}

const SHEETS = ["full", "half", "peek"];  // top to bottom
const DRAG_ZONES = "#sheetHandle, #tabs";
let sheetDragged = false;

/** Mobile: drag the bottom sheet by its handle, header or tabs. It follows the finger and settles at the nearest
 * position (full, half, peek), or the next one in the direction of a quick flick. A tap on the handle still cycles. */
function bindSheetDrag() {
  const panel = $("#panel");
  let drag = null;
  // translateY of each position, as in style.css: the panel is --sheet-h high, half shows 55dvh, peek shows --peek
  const offsets = () => {
    const h = panel.offsetHeight, peek = parseFloat(getComputedStyle(panel).getPropertyValue("--peek")) || 148;
    return { full: 0, half: h - window.innerHeight * 0.55, peek: h - peek };
  };
  panel.addEventListener("pointerdown", (e) => {
    if (!isMobile() || !e.isPrimary || !e.target.closest(DRAG_ZONES)) return;
    const y = new DOMMatrix(getComputedStyle(panel).transform).m42;
    drag = { id: e.pointerId, startY: e.clientY, y, from: y, moved: false, at: e.timeStamp, v: 0 };
    sheetDragged = false;
  });
  panel.addEventListener("pointermove", (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const dy = e.clientY - drag.startY;
    if (!drag.moved) {
      if (Math.abs(dy) < 6) return;
      drag.moved = true;
      panel.setPointerCapture(e.pointerId);
      panel.style.transition = "none";
      document.activeElement?.blur();  // e.g. the hut search, so the keyboard doesn't fight the drag
    }
    const y = Math.min(Math.max(drag.from + dy, 0), offsets().peek);
    drag.v = (y - drag.y) / Math.max(1, e.timeStamp - drag.at);  // px per ms, downwards positive
    drag.y = y;
    drag.at = e.timeStamp;
    panel.style.transform = `translateY(${y}px)`;
  });
  const end = (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const { moved, y, v } = drag;
    drag = null;
    if (!moved) return;
    sheetDragged = true;
    setTimeout(() => { sheetDragged = false; });  // swallow only the click that ends this drag
    const pos = offsets();
    let target = SHEETS.reduce((a, b) => (Math.abs(pos[b] - y) < Math.abs(pos[a] - y) ? b : a));
    if (Math.abs(v) > 0.5) {  // a flick: the next position in its direction
      const next = v > 0 ? SHEETS.find((m) => pos[m] > y + 1) : [...SHEETS].reverse().find((m) => pos[m] < y - 1);
      target = next || target;
    }
    panel.style.transition = "";
    panel.style.transform = "";
    setSheet(target);
  };
  panel.addEventListener("pointerup", end);
  panel.addEventListener("pointercancel", end);
}

async function main() {
  translatePage();
  bindOffline();
  if (!navigator.onLine) state.base = "topo";  // the light map's vector tiles are not saved offline
  renderControls();
  bindHutEvents();
  bindConnectionEvents();
  bindTourForm();
  bindEditorEvents();
  bindAbout();
  bindFeedback();
  bindSettings();
  onSettingsChange(applySettings);
  bindGlobalEvents();
  placeChips();
  matchMedia("(max-width: 720px)").addEventListener("change", placeChips);
  initMap(addLayers);
  bindHutMap();
  bindTourMap();
  bindTourEditorEvents();
  setHutClickHook(editorHutClick);
  await loadHuts();
  update();
  if (!state.hut && !state.tour && !state.tid) showAll(hutBounds(), { duration: 0 });
  syncTourForm();
  setView(state.view);
  if (state.view === "tours" && state.tour) await runTourSearch();
  else if ((state.view === "tours" || state.view === "mine") && state.tid) await openTourById(state.tid, { edit: state.tEdit });
  if (state.hut) selectHut(state.hut);
}

main().catch((err) => {
  console.error(err);
  $("#list").innerHTML = `<li class="empty">${t("Could not load huts. Is the server running?")}</li>`;
});
