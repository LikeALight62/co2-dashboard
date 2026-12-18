"""
Erzeugt data/raeume.json: Gebäude, Räume und die Zuordnung Ampel zu Raum.

Die echte Raumliste liegt uns nicht vor. Laut Absprache mit dem Dozenten verwenden wir eine
erfundene, aber plausible Beispielzuordnung. Die Gebäudeumrisse sind vereinfachte Rechtecke
in der Nähe der HfT (Schellingstraße), die Lage ist nur ungefähr.
Sobald eine echte Liste kommt, wird nur die Tabelle ZUORDNUNG unten angepasst.

Aufruf (aus dem Projektordner):
    python aufbereitung/raeume_beispiel.py data
"""
import json
import math
import sys
from pathlib import Path

ETAGEN_HOEHE = 3.5   # Meter pro Stockwerk
RAUM_BREITE = 9.0    # Meter entlang des Gebäudes

# Gebäude: Mittelpunkt (Länge, Breite), Länge Ost-West und Tiefe Nord-Süd in Metern, Stockwerke
GEBAEUDE = {
    "bau1": {"name": "Bau 1", "mitte": (9.17270, 48.78000), "laenge": 72, "tiefe": 16, "etagen": 5},
    "bau2": {"name": "Bau 2", "mitte": (9.17300, 48.77960), "laenge": 54, "tiefe": 15, "etagen": 4},
    "bau3": {"name": "Bau 3", "mitte": (9.17195, 48.77962), "laenge": 45, "tiefe": 15, "etagen": 3},
}

# Raum: (Gebäude, Etage, Raumnummer, Art) ; Sensor: Raum, Position im Raum
RAEUME = {
    "1.004": ("bau1", 0, "Hörsaal"), "1.012": ("bau1", 0, "Seminarraum"),
    "1.104": ("bau1", 1, "Seminarraum"), "1.110": ("bau1", 1, "PC-Pool"),
    "1.203": ("bau1", 2, "Seminarraum"), "1.207": ("bau1", 2, "Seminarraum"),
    "1.308": ("bau1", 3, "Hörsaal"), "1.312": ("bau1", 3, "Seminarraum"),
    "1.402": ("bau1", 4, "Seminarraum"),
    "2.003": ("bau2", 0, "Hörsaal"),
    "2.101": ("bau2", 1, "Seminarraum"), "2.106": ("bau2", 1, "PC-Pool"),
    "2.204": ("bau2", 2, "Seminarraum"), "2.209": ("bau2", 2, "Seminarraum"),
    "2.302": ("bau2", 3, "Labor"), "2.305": ("bau2", 3, "Seminarraum"),
    "3.001": ("bau3", 0, "Lernraum"),
    "3.102": ("bau3", 1, "Seminarraum"), "3.105": ("bau3", 1, "Seminarraum"),
    "3.201": ("bau3", 2, "Seminarraum"), "3.204": ("bau3", 2, "Hörsaal"), "3.208": ("bau3", 2, "Besprechungsraum"),
}
ZUORDNUNG = {
    "ESP01c186": ("1.004", "Mitte"), "ESP01c2db": ("1.012", "Mitte"),
    "ESP0202db": ("1.104", "Mitte"), "ESP020abf": ("1.110", "Mitte"),
    "ESP024f86": ("1.203", "Mitte"), "ESP1413c0": ("1.207", "Mitte"),
    "ESP14b466": ("1.308", "Fensterseite"), "ESP14b429": ("1.308", "Türseite"),
    "ESP1419e0": ("1.312", "Mitte"), "ESP14ac44": ("1.402", "Mitte"),
    "ESP14afa1": ("2.003", "Mitte"),
    "ESP14afcb": ("2.101", "Mitte"), "ESP1a5c94": ("2.106", "Mitte"),
    "ESP3cfef1": ("2.204", "Mitte"), "ESP3d035f": ("2.209", "Mitte"),
    "ESP3d03da": ("2.302", "Mitte"), "ESP58c917": ("2.305", "Mitte"),
    "ESP5e8715": ("3.001", "Mitte"),
    "ESP63b2ad": ("3.102", "Mitte"), "ESP6cd57b": ("3.105", "Mitte"),
    "ESP6d5b85": ("3.201", "Mitte"),
    "ESP6d691f": ("3.204", "Fensterseite"), "ESP6d7fd4": ("3.204", "Türseite"),
    "ESP6d8905": ("3.208", "Mitte"),
}

M_LAT = 111_200.0


def m_lng(lat: float) -> float:
    return 111_320.0 * math.cos(math.radians(lat))


def rechteck(cx: float, cy: float, dx: float, dy: float) -> list:
    """Rechteck um (cx, cy) mit halber Breite dx und halber Höhe dy in Metern, als Ring."""
    lx, ly = dx / m_lng(cy), dy / M_LAT
    return [[round(cx - lx, 6), round(cy - ly, 6)], [round(cx + lx, 6), round(cy - ly, 6)],
            [round(cx + lx, 6), round(cy + ly, 6)], [round(cx - lx, 6), round(cy + ly, 6)],
            [round(cx - lx, 6), round(cy - ly, 6)]]


def main(ziel: Path) -> None:
    gebaeude = []
    for gid, g in GEBAEUDE.items():
        cx, cy = g["mitte"]
        gebaeude.append({"id": gid, "name": g["name"], "etagen": g["etagen"],
                         "umriss": rechteck(cx, cy, g["laenge"] / 2, g["tiefe"] / 2)})

    raeume = []
    for rid, (gid, etage, art) in RAEUME.items():
        g = GEBAEUDE[gid]
        cx, cy = g["mitte"]
        nr = int(rid.split(".")[1][1:])            # letzte zwei Ziffern
        plaetze = int(g["laenge"] // RAUM_BREITE)
        platz = (nr // 2) % plaetze
        x = -g["laenge"] / 2 + RAUM_BREITE * (platz + 0.5)
        y = g["tiefe"] / 4 * (1 if nr % 2 else -1)  # ungerade Nummer Nordseite, gerade Südseite
        rx, ry = cx + x / m_lng(cy), cy + y / M_LAT
        raeume.append({"id": rid, "name": f"Raum {rid}", "art": art, "gebaeude": gid, "etage": etage,
                       "mitte": [round(rx, 6), round(ry, 6)],
                       "umriss": rechteck(rx, ry, RAUM_BREITE / 2 - 0.6, g["tiefe"] / 4 - 0.6)})

    sensoren = {sid: {"raum": rid, "position": pos} for sid, (rid, pos) in ZUORDNUNG.items()}
    (ziel / "raeume.json").write_text(json.dumps({
        "hinweis": "Beispielzuordnung für die Projektarbeit, vom Dozenten freigegeben. "
                   "Räume erfunden, Gebäudeumrisse vereinfacht, Lage ungefähr.",
        "etagenHoehe": ETAGEN_HOEHE,
        "gebaeude": gebaeude, "raeume": raeume, "sensoren": sensoren,
    }, ensure_ascii=False, indent=1))
    print(f"{len(gebaeude)} Gebäude, {len(raeume)} Räume, {len(sensoren)} Sensoren zugeordnet")


if __name__ == "__main__":
    main(Path(sys.argv[1]) if len(sys.argv) > 1 else Path("data"))
