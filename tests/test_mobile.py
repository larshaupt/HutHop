"""Browser tests in mobile emulation (Playwright): the real app on a small seeded database, on phone viewports.

    stop Valley ── A ── B ── C ── D ── stop Pass   (plus A–C, B–D, B–Valley, C–Pass: several tours)

Needs a browser: `uv run playwright install chromium`. Map tiles come from the internet."""

import json
import re
import socket
import threading
import time
from urllib.parse import quote

import pytest
import uvicorn
from playwright.sync_api import Page, expect

from app.api.deps import get_db
from app.db import connect
from app.ingest.sync_sac import sync
from app.main import app
from tests.test_huts import raw_hut

DEVICES = ["iPhone 13", "Pixel 7"]
SEARCH = "#v=tours&tb=7.6,46.4,8.2,46.6"  # the seeded huts' area


def seed(path):
    conn = connect(path)
    sync(conn, [raw_hut(i, f"Hut {c}", "111111111111", "111111111111") for i, c in enumerate("ABCD", 1)])
    huts = [r[0] for r in conn.execute("SELECT place_id FROM hut ORDER BY sac_id")]
    for i, h in enumerate(huts):
        conn.execute("UPDATE place SET e_lv95 = ?, n_lv95 = 1150000, lat = 46.5, lon = ? WHERE id = ?",
                     (2_600_000 + i * 5000, 7.8 + i * 0.065, h))
    stops = []
    for name, lon, e in (("Valley", 7.75, 2_596_000), ("Pass", 8.05, 2_619_000)):
        s = conn.execute("INSERT INTO place (kind, name, e_lv95, n_lv95, lat, lon) VALUES ('stop', ?, ?, 1150000, 46.5, ?)",
                         (name, e, lon)).lastrowid
        conn.execute("INSERT INTO stop (place_id, uic, mode) VALUES (?, ?, 'bus')", (s, 8_500_000 + s))
        stops.append(s)
    a, b, c, d = huts
    pairs = [(stops[0], a), (a, b), (b, c), (c, d), (a, c), (b, d), (d, stops[1]), (c, stops[1]), (b, stops[0])]
    conn.executemany(
        "INSERT INTO edge (from_place, to_place, category_limit, max_category, time_min, distance_m, ascent_m, "
        "descent_m, source, geometry) VALUES (?, ?, 1, 1, 240, 10000, 600, 400, 'tlm_routed', '_p~iF~ps|U')",
        [e for x, y in pairs for e in ((x, y), (y, x))])
    conn.commit()
    conn.close()


@pytest.fixture(scope="module")
def server(tmp_path_factory):
    path = tmp_path_factory.mktemp("mobile") / "huthop.db"
    seed(path)

    def db():
        conn = connect(path, init=False)
        try:
            yield conn
        finally:
            conn.close()

    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        port = s.getsockname()[1]
    app.dependency_overrides[get_db] = db
    srv = uvicorn.Server(uvicorn.Config(app, port=port, log_level="warning"))
    thread = threading.Thread(target=srv.run, daemon=True)
    thread.start()
    while not srv.started:
        time.sleep(0.05)
    yield f"http://127.0.0.1:{port}/"
    srv.should_exit = True
    thread.join()
    app.dependency_overrides.clear()


@pytest.fixture(params=DEVICES)
def browser_context_args(browser_context_args, playwright, request):
    device = {k: v for k, v in playwright.devices[request.param].items() if k != "default_browser_type"}
    return {**browser_context_args, **device}


@pytest.fixture
def phone(page: Page, server):
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    yield page
    assert not errors, errors  # uncaught script errors


def no_sideways_scroll(page: Page):
    assert page.evaluate("document.documentElement.scrollWidth <= window.innerWidth")


def swipe(page: Page, dx: int):
    """A one-finger swipe across the open tour (Playwright has no swipe; touch events from script)."""
    page.evaluate("""dx => {
        const el = document.querySelector('#tourDetail');
        const r = el.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + 200;
        const touch = (cx) => new Touch({ identifier: 1, target: el, clientX: cx, clientY: y });
        el.dispatchEvent(new TouchEvent('touchstart', { touches: [touch(x)], changedTouches: [touch(x)], bubbles: true }));
        el.dispatchEvent(new TouchEvent('touchend', { touches: [], changedTouches: [touch(x + dx)], bubbles: true }));
    }""", dx)


def test_select_hut(phone: Page, server):
    phone.goto(server)
    phone.locator("#sheetHandle").click()  # the sheet starts collapsed
    phone.get_by_placeholder("Search huts").fill("Hut B")
    expect(phone.locator("#list .hut")).to_have_count(1)
    no_sideways_scroll(phone)
    phone.locator("#list .hut").click()
    expect(phone.locator("#detail h2")).to_have_text("Hut B")
    no_sideways_scroll(phone)


def test_search_open_and_swipe_between_tours(phone: Page, server):
    phone.goto(server + SEARCH + "&tour=1")
    detail = phone.locator("#tourDetail")
    expect(detail).to_be_visible()
    total = int(detail.locator(".tour-step span").inner_text().split("/")[1])
    assert total >= 3
    expect(detail.locator('[data-step-tour="-1"]')).to_be_disabled()
    no_sideways_scroll(phone)

    swipe(phone, -120)  # left: next tour
    expect(detail.locator(".tour-step span")).to_have_text(f"2 / {total}")
    assert "tour=2" in phone.url
    swipe(phone, 120)  # right: previous
    expect(detail.locator(".tour-step span")).to_have_text(f"1 / {total}")
    swipe(phone, 120)  # nothing before the first
    expect(detail.locator(".tour-step span")).to_have_text(f"1 / {total}")

    detail.get_by_label("Next tour").click()
    expect(detail.locator(".tour-step span")).to_have_text(f"2 / {total}")
    assert "tour=2" in phone.url

    detail.locator("#tourBack").click()
    expect(phone.locator(".tour-card")).to_have_count(total)
    no_sideways_scroll(phone)


def test_logo_goes_back_to_the_start(phone: Page, server):
    phone.goto(server + SEARCH + "&tour=1")
    expect(phone.locator("#tourDetail")).to_be_visible()
    phone.locator("#homeBtn").click()
    expect(phone.locator("#tourDetail")).to_be_hidden()
    expect(phone.locator("#hutsTab")).to_be_visible()
    assert not re.search(r"[#&](v|tour)=", phone.url)


def test_shared_hut_link_opens_the_hut(phone: Page, server):
    phone.goto(server)
    hut = phone.locator("#list .hut", has_text="Hut C").get_attribute("data-id")
    phone.goto(server + f"#hut={hut}")  # the link the hut's share button gives
    phone.reload()
    expect(phone.locator("#detail h2")).to_have_text("Hut C")
    expect(phone.locator("#hutShare")).to_be_visible()


def test_search_from_an_open_tour(phone: Page, server):
    """Outside the hut list, the search suggests huts; one opens, and back returns to the tour."""
    phone.goto(server + SEARCH + "&tour=1")
    expect(phone.locator("#tourDetail")).to_be_visible()
    phone.locator("#q").fill("Hut C")
    phone.locator("#qList li[data-id]").click()
    expect(phone.locator("#detail h2")).to_have_text("Hut C")
    phone.locator("#detail .back").click()
    expect(phone.locator("#tourDetail")).to_be_visible()


def test_mostly_vertical_swipe_keeps_the_tour(phone: Page, server):
    phone.goto(server + SEARCH + "&tour=1")
    expect(phone.locator(".tour-step span")).to_contain_text("1 /")
    phone.evaluate("""() => {
        const el = document.querySelector('#tourDetail');
        const t = (x, y) => new Touch({ identifier: 1, target: el, clientX: x, clientY: y });
        el.dispatchEvent(new TouchEvent('touchstart', { touches: [t(200, 400)], changedTouches: [t(200, 400)] }));
        el.dispatchEvent(new TouchEvent('touchend', { touches: [], changedTouches: [t(120, 200)] }));
    }""")
    expect(phone.locator(".tour-step span")).to_contain_text("1 /")


def test_filter_found_tours(phone: Page, server):
    """Chips in the top bar narrow the found tours without a new search, and can be cleared."""
    phone.goto(server + "#v=tours")
    phone.locator("#sheetHandle").click()
    phone.locator("#tFind").click()
    cards = phone.locator(".tour-card")
    expect(cards.first).to_be_visible()
    total = cards.count()
    catered, self_service = phone.locator('[data-rfilter="catered"]'), phone.locator('[data-rfilter="self"]')
    catered.click()  # the seeded huts are catered all year
    expect(cards).to_have_count(total)
    self_service.click()  # turns "catered" off: a tour can't be both
    expect(catered).to_have_attribute("aria-pressed", "false")
    expect(phone.locator("#tourResults")).to_contain_text("No tour matches these filters")
    assert "rf=self" in phone.url
    phone.locator("#rReset").click()
    expect(cards).to_have_count(total)
    expect(self_service).to_have_attribute("aria-pressed", "false")


def test_search_everywhere_unless_limited_to_the_map(phone: Page, server):
    phone.goto(server + "#v=tours")
    phone.locator("#sheetHandle").click()
    phone.locator("#tFind").click()
    expect(phone.locator(".tour-card").first).to_be_visible()
    assert "tb=" not in phone.url  # all huts, whatever the map shows
    phone.locator("#tourSummary").click()  # the form folded away once tours were found
    phone.get_by_label("Only in the area visible on the map").check()
    phone.locator("#tFind").click()
    expect(phone).to_have_url(re.compile(r"tb=[-\d.]+%2C"))


def no_clipped_text(page: Page):
    """Buttons, tabs, labels and badges show their whole text (a longer translation can overflow them)."""
    clipped = page.evaluate("""() => [...document.querySelectorAll(
            'button, .tabs button, .chip, .flag, .fact span, .field-label, .badge, .subtitle, .btn')]
        .filter((el) => el.offsetParent && el.scrollWidth > el.clientWidth + 1)
        .map((el) => el.textContent.trim())""")
    assert not clipped, clipped


def test_german_fits(phone: Page, server):
    phone.add_init_script("localStorage.setItem('huthop.settings', JSON.stringify({ lang: 'de' }))")
    phone.goto(server)
    expect(phone.locator("html")).to_have_attribute("lang", "de")
    expect(phone.locator("#tabs")).to_contain_text("Hütten")
    phone.locator("#sheetHandle").click()
    phone.locator("#sheetHandle").click()  # full height: all filters on screen
    no_sideways_scroll(phone)
    no_clipped_text(phone)
    phone.locator("#settingsBtn").click()
    expect(phone.locator("#settings h2")).to_have_text("Einstellungen")
    no_clipped_text(phone)
    phone.keyboard.press("Escape")
    phone.locator("#list .hut").first.click()
    expect(phone.locator("#detail h2")).to_have_text("Hut A")
    no_sideways_scroll(phone)
    no_clipped_text(phone)

    phone.goto(server + SEARCH)
    phone.reload()  # only the hash changed: load the page again, without the hut
    phone.locator("#sheetHandle").click()
    phone.locator("#tFind").click()
    expect(phone.locator(".tour-card").first).to_be_visible()
    no_sideways_scroll(phone)
    no_clipped_text(phone)
    phone.locator(".tour-card").first.click()
    expect(phone.locator("#tourDetail")).to_contain_text("Tag 1")
    no_sideways_scroll(phone)
    no_clipped_text(phone)
    phone.locator("#tourEdit").click()
    no_sideways_scroll(phone)
    no_clipped_text(phone)


def test_language_from_browser_and_switcher(browser, server):
    context = browser.new_context(locale="fr-CH")  # French and Italian get German until they have their own
    page = context.new_page()
    page.goto(server)
    expect(page.locator("html")).to_have_attribute("lang", "de")
    page.locator("#lang").select_option("en")  # kept, and the page reloads in English
    expect(page.locator("html")).to_have_attribute("lang", "en")
    expect(page.locator("#tabs")).to_contain_text("Huts")
    page.reload()
    expect(page.locator("html")).to_have_attribute("lang", "en")
    context.close()
def test_saved_tour_works_offline(phone: Page, server):
    phone.context.route(re.compile(r"^https://wmts\.geo\.admin\.ch/"), lambda route: route.abort())  # no map downloads
    phone.goto(server + SEARCH + "&tour=1")
    phone.wait_for_function("navigator.serviceWorker.controller")  # sw.js installed and in charge
    phone.locator("#tourKeep").click()
    expect(phone.locator("#offlineStatus")).to_contain_text("Saved for offline use", timeout=15000)
    expect(phone.locator("#offlineNote")).to_be_hidden()

    phone.context.set_offline(True)
    phone.goto(server + "#v=mine")
    phone.reload()  # a new page load, from the service worker's cache
    phone.locator("#sheetHandle").click()
    phone.locator("#yoursList .your-tour").click()
    expect(phone.locator("#tourDetail h2")).to_be_visible()
    expect(phone.locator("#offlineNote")).to_contain_text("Offline — showing saved data from")
    phone.locator("#tourDetail [data-hut]").first.click()  # the huts' details are saved too
    expect(phone.locator("#detail h2")).to_have_text(re.compile("Hut"))
    no_sideways_scroll(phone)
    phone.context.set_offline(False)


def test_offline_map_tiles_are_capped(phone: Page, server):
    phone.goto(server)
    # one straight day of 115 km: the gap between its two points is filled, and the cap keeps high zoom levels out
    tiles = phone.evaluate("""async () => {
        const { tourTiles, MAX_TILES } = await import('/js/offline.js');
        const { urls, zoom } = tourTiles({ days: [{ geometry: '_`yzG_ptf@?_~cH' }] });
        return { count: urls.length, unique: new Set(urls).size, zoom, max: MAX_TILES };
    }""")
    assert 0 < tiles["count"] <= tiles["max"] and tiles["unique"] == tiles["count"]
    assert 10 <= tiles["zoom"] < 15


def test_flexible_search_from_link(phone: Page, server):
    """A shared flexible search: the window comes from the link, and each card names its start date."""
    phone.goto(server + "#v=tours&tf=3")
    phone.locator("#sheetHandle").click()
    expect(phone.locator("#tFlex")).to_have_value("3")
    phone.locator("#tFind").click()
    expect(phone.locator(".tour-card").first).to_be_visible()
    expect(phone.locator(".tour-head").first).to_contain_text(re.compile(r"(Mon|Tue|Wed|Thu|Fri|Sat|Sun) \d+ \w+ · "))
    no_sideways_scroll(phone)


def test_top_bar_leaves_room_for_the_search(phone: Page, server):
    """Language, feedback and about sit behind one button, so the search shows its placeholder; the menu works."""
    phone.goto(server)
    assert phone.locator(".search").bounding_box()["width"] >= 140
    expect(phone.locator("#aboutBtn")).to_be_hidden()
    phone.locator("#moreBtn").click()
    expect(phone.locator("#moreBtn")).to_have_attribute("aria-expanded", "true")
    phone.locator("#aboutBtn").click()
    expect(phone.locator("#about")).to_be_visible()
    expect(phone.locator("#moreMenu")).to_be_hidden()  # closed once a choice is made
    no_sideways_scroll(phone)


def test_map_sources_start_folded(phone: Page, server):
    phone.goto(server)
    phone.wait_for_function("document.querySelector('.maplibregl-ctrl-attrib.maplibregl-compact:not([open])')")
    assert phone.locator(".maplibregl-ctrl-attrib").bounding_box()["height"] < 40  # just the ⓘ button


def test_all_filters_fit_on_screen(phone: Page, server):
    phone.goto(server)
    phone.locator("#filtersBtn").click()
    body = phone.locator(".filters-body")
    expect(body).to_be_visible()
    assert body.evaluate("e => e.scrollHeight <= e.clientHeight")  # nothing hidden behind a scroll
    expect(phone.locator("#operator")).to_be_in_viewport()


def test_top_bar_is_just_the_search(phone: Page, server):
    """The hut filters sit in the sheet and the map tools behind one button, so the map keeps the room; pinch zooms."""
    phone.goto(server)
    expect(phone.locator("#panel #quick")).to_be_attached()
    assert phone.locator("#topbar").bounding_box()["height"] <= 50  # the search pill alone
    expect(phone.locator(".maplibregl-ctrl-zoom-in")).to_have_count(0)
    expect(phone.locator("#trails")).to_be_hidden()
    phone.locator("#layersBtn").click()
    phone.locator("#trails").click()
    expect(phone.locator("#trails")).to_have_attribute("aria-pressed", "true")
    no_sideways_scroll(phone)


def test_filters_sheet_shows_what_it_finds(phone: Page, server):
    phone.goto(server)
    phone.locator("#filtersBtn").click()
    done = phone.locator("#filtersDone")
    expect(done).to_have_text("Show 4 huts")
    phone.locator('#operator [data-v="private"]').click()  # the seeded huts are SAC huts
    expect(done).to_have_text("Show 0 huts")
    done.click()
    expect(phone.locator("#filtersBody")).to_be_hidden()
    expect(phone.locator("#activeCount")).to_have_text("1")


def fake_photos(page: Page, n: int):
    """Give every hut n photos (the seeded ones have none)."""
    photos = [{"large": "data:image/svg+xml," + quote(f"<svg xmlns='http://www.w3.org/2000/svg' width='1200' height='750'>"
                                                       f"<rect width='1200' height='750' fill='#{i}{i}{i}'/></svg>"),
               "caption": "", "copyright": f"Photographer {i + 1}"} for i in range(n)]
    # In the page: the service worker answers the API, out of reach of Playwright's routing
    page.add_init_script(r"""{
        const fetch = window.fetch;
        window.fetch = async (url, ...rest) => {
            const res = await fetch(url, ...rest);
            if (!/\/api\/huts\/\d+$/.test(String(url))) return res;
            return Response.json({ ...await res.json(), photos: PHOTOS });
        };
    }""".replace("PHOTOS", json.dumps(photos)))


def test_hut_photo_leaves_room_for_the_name(phone: Page, server):
    """A photo's own height doesn't stretch the short (3:1) header, so the name shows in the half-open sheet."""
    fake_photos(phone, 1)
    phone.goto(server)
    phone.locator("#sheetHandle").click()
    phone.locator("#list .hut").first.click()
    expect(phone.locator("#detail .hero img")).to_be_visible()
    hero = phone.locator("#detail .hero").bounding_box()
    assert hero["height"] <= hero["width"] / 3 + 1
    expect(phone.locator("#detail h2")).to_be_in_viewport()
    expect(phone.locator("#heroCount")).to_have_count(0)  # one photo: nothing to count


def test_hut_photos_swipe(phone: Page, server):
    fake_photos(phone, 3)
    phone.goto(server)
    phone.locator("#sheetHandle").click()
    phone.locator("#list .hut").first.click()
    expect(phone.locator("#heroCount")).to_have_text("1 / 3")
    expect(phone.locator(".hero-arrow.next")).to_be_hidden()  # touch: swipe, no arrows
    strip = phone.locator("#heroStrip")
    strip.evaluate("e => e.scrollTo(e.clientWidth * 2, 0)")
    expect(phone.locator("#heroCount")).to_have_text("3 / 3")
    expect(phone.locator("#heroCredit")).to_have_text("© Photographer 3")
    hero = phone.locator("#detail .hero").bounding_box()
    assert hero["height"] <= hero["width"] / 3 + 1
    no_sideways_scroll(phone)


def test_tour_form_folds_into_a_summary(phone: Page, server):
    phone.goto(server + SEARCH)
    phone.reload()
    phone.locator("#sheetHandle").click()
    expect(phone.locator("#tourSummary")).to_be_hidden()
    phone.locator("#tFind").click()
    expect(phone.locator(".tour-card").first).to_be_visible()
    expect(phone.locator("#tourForm")).to_be_hidden()
    summary = phone.locator("#tourSummary")
    expect(summary).to_contain_text("2 people")
    expect(phone.locator("#tourResults .results-head")).to_be_in_viewport()
    summary.click()
    expect(phone.locator("#tourForm")).to_be_visible()
    expect(phone.locator("#tFind")).to_be_visible()


def test_a_link_to_another_view_switches_to_it(phone: Page, server):
    phone.goto(server)
    expect(phone.locator("#hutsTab")).to_be_visible()
    phone.goto(server + "#v=tours")  # only the hash changes: no new page load
    expect(phone.locator("#toursTab")).to_be_attached()
    expect(phone.locator("#tabs [aria-selected=true]")).to_have_attribute("data-view", "tours")
    expect(phone.locator("#toursTab")).not_to_have_attribute("hidden", "")


def test_hut_dots_fade_behind_found_tours(phone: Page, server):
    hut_opacity = """async () => (await import('/js/map.js')).map.getPaintProperty('huts', 'circle-opacity') ?? 1"""
    phone.goto(server + SEARCH)
    phone.reload()
    phone.locator("#sheetHandle").click()
    phone.locator("#tFind").click()
    expect(phone.locator(".tour-card").first).to_be_visible()
    assert phone.evaluate(hut_opacity) == 0.3
    phone.locator("#tabs [data-view=huts]").click()
    assert phone.evaluate(hut_opacity) == 1


def test_tour_actions_fit_one_row(phone: Page, server):
    phone.goto(server + SEARCH + "&tour=1")
    phone.reload()
    expect(phone.locator("#tourDetail h2")).to_be_visible()
    phone.wait_for_timeout(500)  # the sheet has settled
    tops = phone.evaluate("""() => new Set(["#tourBook", "#tourEdit", "#tourKeep", "#tourShare"]
        .map((sel) => Math.round(document.querySelector(sel).getBoundingClientRect().top))).size""")
    assert tops == 1  # one row
    for sel in ("#tourEdit", "#tourKeep", "#tourShare"):
        box = phone.locator(sel).bounding_box()
        assert box["width"] >= 44 and box["height"] >= 44
    expect(phone.locator("#tourDetail .source p")).to_be_hidden()  # folded: "Data sources"
    no_sideways_scroll(phone)


def test_picked_hut_leaves_no_search_behind(phone: Page, server):
    phone.goto(server + "#v=tours")
    phone.locator("#q").fill("Hut C")
    phone.locator("#qList li[data-id]").click()
    expect(phone.locator("#detail h2")).to_have_text("Hut C")
    expect(phone.locator("#q")).to_have_value("")
    expect(phone.locator("#activeCount")).to_be_hidden()


def test_tour_options_are_easy_to_tap(phone: Page, server):
    phone.goto(server + "#v=tours")
    phone.locator("#sheetHandle").click()
    phone.locator("#sheetHandle").click()
    for label in phone.locator("#tourForm .check").all():
        assert label.bounding_box()["height"] >= 44


def test_open_sheet_stays_below_the_search(phone: Page, server):
    phone.goto(server)
    phone.locator("#sheetHandle").click()
    phone.locator("#sheetHandle").click()
    expect(phone.locator("#panel")).to_have_attribute("data-sheet", "full")
    phone.wait_for_timeout(400)  # the sheet's transition
    assert phone.locator("#panel").bounding_box()["y"] >= phone.locator(".pill").bounding_box()["y"] + 46
