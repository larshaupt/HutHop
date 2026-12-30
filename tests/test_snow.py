"""Snow depth near a hut from the SLF's IMIS stations: choice of station, the reading and the endpoint (no network)."""

import httpx

from app.clients import snow

# Davos area, positions and altitudes as the SLF lists them
STATIONS = [
    {"code": "DAV2", "label": "Bärentälli", "lat": 46.6989, "lon": 9.8194, "elevation": 2558.0, "type": "SNOW_FLAT"},
    {"code": "DAV3", "label": "Hanengretji", "lat": 46.8000, "lon": 9.7700, "elevation": 2455.0, "type": "SNOW_FLAT"},
    {"code": "DAV1", "label": "Weissfluhjoch", "lat": 46.8300, "lon": 9.8100, "elevation": 2690.0, "type": "WIND"},
    {"code": "LOW1", "label": "Valley", "lat": 46.7000, "lon": 9.8200, "elevation": 1300.0, "type": "SNOW_FLAT"},
]
MEASUREMENTS = [
    {"station_code": "DAV2", "measure_date": "2026-12-29T12:00:00Z", "HS": 72.5},
    {"station_code": "DAV2", "measure_date": "2026-12-28T12:30:00Z", "HS": 60.2},
    {"station_code": "DAV2", "measure_date": "2026-12-29T11:30:00Z", "HS": None},
    {"station_code": "DAV3", "measure_date": "2026-12-29T12:00:00Z", "HS": 110.0},
    {"station_code": "DAV1", "measure_date": "2026-12-29T12:00:00Z", "HS": 90.0},
    {"station_code": "LOW1", "measure_date": "2026-12-29T12:00:00Z", "HS": 5.0},
]


def test_series_sorts_and_drops_missing_values():
    depths = snow.series(MEASUREMENTS)
    assert depths["DAV2"] == [("2026-12-28T12:30:00Z", 60.2), ("2026-12-29T12:00:00Z", 72.5)]


def test_nearest_takes_a_flat_station_at_a_similar_altitude():
    depths = snow.series(MEASUREMENTS)
    # right next to the valley station but at 2500 m: Bärentälli, not the valley station 1200 m lower
    assert snow.nearest(STATIONS, depths, 46.70, 9.82, 2500)["code"] == "DAV2"
    # beside Weissfluhjoch, which only measures wind: Hanengretji, about 4 km away
    assert snow.nearest(STATIONS, depths, 46.83, 9.81, 2600)["code"] == "DAV3"
    # nothing within 15 km
    assert snow.nearest(STATIONS, depths, 46.20, 7.50, 2500) is None
    # nothing within 500 m of altitude
    assert snow.nearest(STATIONS, depths, 46.80, 9.77, 3200) is None


def test_reading_gives_depth_and_change_over_a_day():
    depths = snow.series(MEASUREMENTS)
    station = snow.nearest(STATIONS, depths, 46.70, 9.82, 2500)
    r = snow.reading(station, depths["DAV2"])
    assert r["depth_cm"] == 72 and r["change_24h_cm"] == 12 and r["measured_at"] == "2026-12-29T12:00:00Z"
    assert r["station"]["name"] == "Bärentälli" and r["station"]["altitude"] == 2558
    # too short a series for a change; a slightly negative reading on bare ground is no snow
    short = snow.reading(station, [("2026-12-29T11:00:00Z", 1.0), ("2026-12-29T12:00:00Z", -2.4)])
    assert short["depth_cm"] == 0 and short["change_24h_cm"] is None


def fake_slf(monkeypatch, fail=False) -> list[str]:
    asked = []

    def get(url, **kwargs):
        asked.append(url.rsplit("/", 1)[1])
        request = httpx.Request("GET", url)
        if fail:
            return httpx.Response(503, request=request)
        return httpx.Response(200, json=STATIONS if url.endswith("/stations") else MEASUREMENTS, request=request)

    monkeypatch.setattr(snow.httpx, "get", get)
    monkeypatch.setattr(snow, "_cache", {})
    return asked


def test_near_fetches_once_for_many_huts(monkeypatch):
    asked = fake_slf(monkeypatch)
    assert snow.near(46.70, 9.82, 2500)["station"]["code"] == "DAV2"
    assert snow.near(46.83, 9.81, 2600)["station"]["code"] == "DAV3"
    assert sorted(asked) == ["measurements", "stations"]


def test_near_raises_on_errors(monkeypatch):
    fake_slf(monkeypatch, fail=True)
    try:
        snow.near(46.70, 9.82, 2500)
    except httpx.HTTPStatusError:
        return
    raise AssertionError("expected an HTTP error")
