"""Tests for the SAC import and the huts API, using a small temporary database."""

import json

import pytest
from fastapi.testclient import TestClient

from app.api.deps import get_db
from app.db import connect
from app.ingest.sync_sac import parse_hut, sync
from app.main import app
from app.planner.opening import month_status


def raw_hut(sac_id: int, name: str, catering: str, opening: str, **extra) -> dict:
    """A minimal SAC portal record. Codes are 12-character strings, one digit per month."""
    return {
        "id": sac_id,
        "display_name": name,
        "geom": {"type": "Point", "coordinates": [2620000.0, 1150000.0]},
        "altitude": extra.pop("altitude", 2500.0),
        "sleeps": extra.pop("sleeps", 40),
        "hrs_id": extra.pop("hrs_id", 0),
        "is_private": extra.pop("is_private", False),
        "catering": {f"month_{m:02d}": int(c) for m, c in enumerate(catering, 1)},
        "opening": {f"month_{m:02d}": int(c) for m, c in enumerate(opening, 1)},
        "services": extra.pop("services", {}),
        "routes": extra.pop("routes", []),
        "photos": [],
        **extra,
    }


HUTS = [
    raw_hut(1, "Summer Hut", "222221000122", "000000000000", altitude=2840.0, hrs_id=7,
            services={"half_board": True, "cooking_non_catered": True}),
    raw_hut(2, "Winter Room Only", "222222222222", "000000000000", altitude=3200.0, sleeps=12,
            services={"cooking_non_catered": True}),
    raw_hut(3, "Mystery Hut", "222222222222", "222222222222", altitude=1500.0, is_private=True),
]


@pytest.fixture
def db(tmp_path):
    conn = connect(tmp_path / "test.db")
    sync(conn, HUTS)
    yield conn
    conn.close()


@pytest.fixture
def client(db):
    app.dependency_overrides[get_db] = lambda: db
    yield TestClient(app)
    app.dependency_overrides.clear()


def test_parse_hut_converts_coordinates_and_drops_paid_routes():
    raw = raw_hut(9, " Test <b>Hut</b> ", "2" * 12, "0" * 12, description="Nice <b>view</b>", routes=[
        {"id": 1, "title": "Free", "discipline": "mountain_hiking", "availability": "free"},
        {"id": 2, "title": "Paid", "discipline": "mountain_hiking", "availability": "limited"},
    ])
    parsed = parse_hut(raw)
    assert parsed["place"]["name"] == "Test <b>Hut</b>"
    assert 46 < parsed["place"]["lat"] < 47 and 7 < parsed["place"]["lon"] < 9
    assert [r["title"] for r in json.loads(parsed["hut"]["routes"])] == ["Free"]
    assert parsed["hut"]["description"] == "Nice view"
    assert parsed["hut"]["hrs_id"] is None


def test_sync_is_idempotent_and_keeps_overrides(db):
    hut_id = db.execute("SELECT place_id FROM hut WHERE sac_id = 1").fetchone()[0]
    db.execute("INSERT INTO hut_override (hut_id, field, value) VALUES (?, 'beds', '55')", (hut_id,))
    sync(db, HUTS)
    assert db.execute("SELECT count(*) FROM hut").fetchone()[0] == 3
    assert db.execute("SELECT beds FROM hut_effective WHERE id = ?", (hut_id,)).fetchone()[0] == 55


@pytest.mark.parametrize(("catering", "self_service", "month", "expected"), [
    ("222221000122", "000000000000", 7, "catered"),
    ("222221000122", "000000000000", 6, "catered"),       # 1 = part of the month counts
    ("222221000122", "000000000000", 1, "self_service"),
    ("222221000122", "222222222222", 1, "closed"),
    ("222222222222", "222222222222", 7, "unknown"),       # all 2 = no data
])
def test_month_status(catering, self_service, month, expected):
    assert month_status(catering, self_service, month) == expected


def test_list(client):
    assert [h["name"] for h in client.get("/api/huts").json()] == ["Mystery Hut", "Summer Hut", "Winter Room Only"]


def test_detail(client):
    hut = next(h for h in client.get("/api/huts").json() if h["name"] == "Summer Hut")
    detail = client.get(f"/api/huts/{hut['id']}").json()
    assert detail["months"][6] == "catered" and detail["months"][0] == "self_service"
    assert detail["partial_months"][5] is True
    assert detail["booking_url"].endswith("/book-hut/7/wizard")
    assert detail["sac_url"].startswith("https://www.sac-cas.ch/en/huts-and-tours/sac-route-portal/summer-hut-")
    assert client.get("/api/huts/999999").status_code == 404


def test_frontend_is_revalidated():
    from fastapi.testclient import TestClient

    from app.main import app

    for path in ("/", "/js/main.js", "/style.css"):
        assert TestClient(app).get(path).headers["cache-control"] == "no-cache"


def test_sac_page_url():
    from app.clients.sac import page_url
    assert page_url(2147000060, "Refuge de Chalin CAS") == \
        "https://www.sac-cas.ch/en/huts-and-tours/sac-route-portal/refuge-de-chalin-cas-2147000060/"
    assert page_url(2147000234, "Sardonahütte SAC").endswith("/sardonahutte-sac-2147000234/")


def test_snow_endpoint(client, monkeypatch):
    from app.clients import snow
    hut = next(h for h in client.get("/api/huts").json() if h["name"] == "Summer Hut")
    reading = {"station": {"code": "X"}, "depth_cm": 50, "measured_at": "2026-12-29T12:00:00Z", "change_24h_cm": 3}
    monkeypatch.setattr(snow, "near", lambda lat, lon, alt: reading)
    assert client.get(f"/api/huts/{hut['id']}/snow").json() == {**reading, "error": False}
    monkeypatch.setattr(snow, "near", lambda lat, lon, alt: None)
    assert client.get(f"/api/huts/{hut['id']}/snow").json() == {"station": None, "error": False}
    monkeypatch.setattr(snow, "near", lambda lat, lon, alt: 1 / 0)
    assert client.get(f"/api/huts/{hut['id']}/snow").json() == {"station": None, "error": True}
    assert client.get("/api/huts/999999/snow").status_code == 404
