"""Snow depth near a hut: the SLF's automatic IMIS stations (measurement-api.slf.ch, public, no key; CC BY 4.0, the
SLF must be named with a link to www.slf.ch). About 130 stations measure the snow depth on flat ground, at 1300 to
3300 m in Switzerland, every 30 minutes: they stand where the huts are, unlike MeteoSwiss's mostly valley stations.

A station's value is a point measurement: snow depth changes a lot over short distances, so the app names the station,
its altitude and its distance, and only uses one that is close and at a similar altitude."""

import math
import time
from datetime import datetime

import httpx

from app.clients import USER_AGENT

API = "https://measurement-api.slf.ch/public/api/imis"
TIMEOUT_S = 15
STATIONS_TTL_S = 24 * 3600
MEASUREMENTS_TTL_S = 30 * 60  # new values every 30 minutes
MAX_DISTANCE_KM = 15
MAX_ALTITUDE_DIFF_M = 500
KM_PER_100_M = 1  # in the choice of station, 100 m of altitude difference count like 1 km of distance
MIN_CHANGE_SPAN_H = 20  # the change is only given over (nearly) a full day
# shortcut: an in-process cache (lost on restart, one per worker), like the weather's. Two requests serve every hut.
_cache: dict[str, tuple[float, object]] = {}


def _get(name: str, ttl_s: float) -> object:
    if (hit := _cache.get(name)) and time.time() - hit[0] < ttl_s:
        return hit[1]
    r = httpx.get(f"{API}/{name}", headers={"User-Agent": USER_AGENT}, timeout=TIMEOUT_S)
    r.raise_for_status()
    _cache[name] = (time.time(), r.json())
    return _cache[name][1]


def distance_km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    """Great-circle distance."""
    p1, p2 = math.radians(lat1), math.radians(lat2)
    a = math.sin((p2 - p1) / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(math.radians(lon2 - lon1) / 2) ** 2
    return 2 * 6371 * math.asin(math.sqrt(a))


def series(measurements: list[dict]) -> dict[str, list[tuple[str, float]]]:
    """Station code → its snow depths of the last 24 h as (time, cm), oldest first; stations without any left out."""
    out: dict[str, list[tuple[str, float]]] = {}
    for m in measurements:
        if m.get("HS") is not None:
            out.setdefault(m["station_code"], []).append((m["measure_date"], m["HS"]))
    for values in out.values():
        values.sort()
    return out


def hours_between(start: str, end: str) -> float:
    return (datetime.fromisoformat(end) - datetime.fromisoformat(start)).total_seconds() / 3600


def nearest(stations: list[dict], depths: dict[str, list], lat: float, lon: float, altitude_m: int | None) -> dict | None:
    """The best station with snow data for a point: on flat ground, within MAX_DISTANCE_KM and MAX_ALTITUDE_DIFF_M,
    the closest when 100 m of altitude count like a kilometre. None if there is none."""
    best, best_score = None, math.inf
    for s in stations:
        if s["type"] != "SNOW_FLAT" or s["code"] not in depths:
            continue
        km = distance_km(lat, lon, s["lat"], s["lon"])
        dz = abs(s["elevation"] - altitude_m) if altitude_m else 0
        if km > MAX_DISTANCE_KM or dz > MAX_ALTITUDE_DIFF_M:
            continue
        if (score := km + dz / 100 * KM_PER_100_M) < best_score:
            best, best_score = s | {"distance_km": km}, score
    return best


def reading(station: dict, values: list[tuple[str, float]]) -> dict:
    """What the app shows: the latest depth and its change over the day (None if the series is too short)."""
    (first_at, first), (last_at, last) = values[0], values[-1]
    full_day = hours_between(first_at, last_at) >= MIN_CHANGE_SPAN_H
    return {
        "station": {"code": station["code"], "name": station["label"], "altitude": round(station["elevation"]),
                    "distance_km": round(station["distance_km"], 1)},
        "depth_cm": max(0, round(last)),  # the sensor reads a few cm either way on bare ground
        "measured_at": last_at,
        "change_24h_cm": round(last - first) if full_day else None,
    }


def near(lat: float, lon: float, altitude_m: int | None) -> dict | None:
    """The snow depth at the best station near a point (see nearest), or None. Network and HTTP errors are raised."""
    depths = series(_get("measurements", MEASUREMENTS_TTL_S))
    station = nearest(_get("stations", STATIONS_TTL_S), depths, lat, lon, altitude_m)
    return reading(station, depths[station["code"]]) if station else None
