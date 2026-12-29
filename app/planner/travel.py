"""Travel time from home (a place picked in the app's settings) to a stop or hut, estimated from the air distance.

shortcut: a proxy, not a timetable query. Fitted to 14 Swiss public-transport journeys from city stations to valley
stations (Zürich HB → Zermatt 192 min, → Engelberg 103 min, Bern → Kandersteg 62 min, …): typically within ±20 min,
up to about ±45 min (fast main lines vs. slow valley buses). The loaded timetable can't route this: it only has the
trips through stops with walking connections to huts (load_timetable.py), not the main lines from the cities.
Kept in step with web/js/util.js (travelMin), which uses the same constants for the hut list.
"""

import math

BASE_MIN = 10  # changes and waiting, whatever the distance
MIN_PER_KM = 1.3  # per km of air distance: detours of the lines and their average speed together
EARTH_DIAMETER_M = 12_742_000


def air_m(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    """Distance in metres between two WGS84 points (haversine)."""
    rad = math.pi / 180
    h = math.sin((lat2 - lat1) * rad / 2) ** 2 + \
        math.cos(lat1 * rad) * math.cos(lat2 * rad) * math.sin((lon2 - lon1) * rad / 2) ** 2
    return EARTH_DIAMETER_M * math.asin(math.sqrt(h))


def estimate_min(home: tuple[float, float], lat: float, lon: float) -> float:
    """Estimated public-transport time in minutes from `home` (lat, lon) to the point."""
    return BASE_MIN + MIN_PER_KM * air_m(*home, lat, lon) / 1000
