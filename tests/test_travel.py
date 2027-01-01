"""The travel-time estimate from home (app/planner/travel.py), and that the app's copy uses the same constants."""

import re
from pathlib import Path

import pytest

from app.planner import travel

ZURICH_HB = (47.3779, 8.5403)


def test_air_distance():
    assert travel.air_m(*ZURICH_HB, *ZURICH_HB) == 0
    assert travel.air_m(*ZURICH_HB, 46.0244, 7.7476) == pytest.approx(162_000, rel=0.01)  # Zermatt


def test_estimate_close_to_the_timetable():
    # Zürich HB → Engelberg: 103 min by train; → Zermatt: 192 min (the estimate is rough on fast main lines)
    assert travel.estimate_min(ZURICH_HB, 46.8195, 8.4026) == pytest.approx(103, abs=15)
    assert travel.estimate_min(ZURICH_HB, 46.0244, 7.7476) == pytest.approx(192, abs=45)
    assert travel.estimate_min(ZURICH_HB, *ZURICH_HB) == travel.BASE_MIN


def test_app_uses_the_same_constants():
    js = (Path(__file__).resolve().parent.parent / "web" / "js" / "util.js").read_text()
    base, per_km = re.search(r"TRAVEL_BASE_MIN = ([\d.]+), TRAVEL_MIN_PER_KM = ([\d.]+)", js).groups()
    assert (float(base), float(per_km)) == (travel.BASE_MIN, travel.MIN_PER_KM)
