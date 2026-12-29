"""
Datenaufbereitung für das CO2-Ampel-Dashboard (Projektarbeit 3, HfT Stuttgart).

Liest die CSV-Exporte der CO2-Ampeln (eine Datei pro Sensor, benannt nach der ESP-ID),
bereinigt sie und schreibt kompakte JSON-Dateien für das Dashboard.
Die Rohdaten im Ordner rohdaten werden nur gelesen, nie verändert oder gelöscht.

Aufruf (aus dem Projektordner):
    python aufbereitung/aufbereitung.py rohdaten data

Eingabe  : rohdaten/CO2sensors_ESPxxxxxx.csv
Ausgabe  : data/meta.json               Sensorliste, Zeitspannen, Startzeitpunkt, Bereinigungsstatistik
           data/uebersicht.json         Stundenmittel CO2 aller Sensoren + Ausreißer je Stunde
           data/klima.json              Stundenmittel Temperatur und Luftfeuchte aller Sensoren
           data/sensoren/ESPxxxxxx.json 15-Minuten-Mittel CO2 je Sensor (für den Verlauf)

Regeln der Bereinigung (Stufe 1 bis 3, jeder verworfene Wert wird gezählt)
  1. Zeit: Es wird die Serverzeit verwendet. Die Sensorzeit ist teilweise falsch (z. B. 1970).
     Die Serverzeit wird als lokale Uhrzeit (ohne Zeitzone) behandelt.
  2. Physikalische Grenzen: CO2 unter 250 ppm oder über 10.000 ppm ist unmöglich bzw. ein
     Sensorfehler (Außenluft hat ca. 420 ppm; Werte wie -25536 sind Übertragungsfehler).
  3. Statistische Ausreißer (Hampel-Filter): Ein Wert, der stark vom gleitenden Median seiner
     11 Nachbarn (je nach Messintervall ca. 11 bis 55 Minuten) abweicht, gilt als Ausreißer: Abweichung > 6 x MAD
     (robuste Streuung) und gleichzeitig > 250 ppm. Echte Anstiege, wenn ein Raum sich füllt,
     verlaufen über mehrere Messungen und werden dadurch nicht erfasst, einzelne Spitzen schon.
  Ausreißer fließen nicht in die Mittelwerte ein. Wie viele es pro Stunde waren, steht in
  uebersicht.json, damit das Dashboard sie für jeden Zeitraum anzeigen kann.
"""
import json
import sys
from pathlib import Path

import numpy as np
import pandas as pd
from numpy.lib.stride_tricks import sliding_window_view

CO2_MIN, CO2_MAX = 250, 10_000
HAMPEL_FENSTER = 11       # Anzahl Messwerte im gleitenden Fenster (zentriert)
HAMPEL_FAKTOR = 6         # Vielfaches der robusten Streuung (MAD)
HAMPEL_MIN_PPM = 250      # Mindestabweichung, damit kleines Rauschen nicht zählt
TEMP_MIN, TEMP_MAX = -20, 60
LUECKE_MIN = 60           # Minuten ohne Messwert, ab denen eine Lücke gezählt wird
FEIN = "15min"            # Auflösung je Sensor
GROB = "1h"               # Auflösung der Übersicht


def lade_csv(pfad: Path) -> pd.DataFrame:
    """Liest eine Sensordatei. Zeile 1 = Name, Zeile 2 = Spalten, Zeile 3 = Einheiten."""
    df = pd.read_csv(
        pfad, sep=";", skiprows=[0, 2], header=0,
        usecols=[0, 2, 3, 4], names=["zeit", "co2", "temp", "feuchte"],
        on_bad_lines="skip", dtype=str,
    )
    df["zeit"] = pd.to_datetime(df["zeit"], format="%Y-%m-%d %H:%M:%S", errors="coerce")
    for spalte in ("co2", "temp", "feuchte"):
        df[spalte] = pd.to_numeric(df[spalte], errors="coerce")
    df = df.dropna(subset=["zeit", "co2"]).sort_values("zeit")
    df = df.drop_duplicates(subset="zeit")
    return df


def hampel(werte: pd.Series) -> pd.Series:
    """True für statistische Ausreißer (Hampel-Filter mit gleitendem Median)."""
    if len(werte) < 5:   # zu wenige Nachbarn für einen Vergleich
        return pd.Series(False, index=werte.index)
    rand = HAMPEL_FENSTER // 2
    x = werte.to_numpy(dtype=float)
    # je Messwert eine Zeile mit den Werten seines Fensters, am Rand der Reihe mit NaN aufgefüllt
    fenster = sliding_window_view(np.pad(x, rand, constant_values=np.nan), HAMPEL_FENSTER)
    median = np.nanmedian(fenster, axis=1)
    # Streuung im Fenster um den Median DIESES Fensters. Nimmt man stattdessen für jeden Nachbarn
    # dessen eigenen Median, wird die Streuung bei einem gleichmäßigen Anstieg fast 0 und echte
    # Höchstwerte gelten fälschlich als Ausreißer.
    mad = np.nanmedian(np.abs(fenster - median[:, None]), axis=1) * 1.4826
    abweichung = np.abs(x - median)
    return pd.Series((abweichung > HAMPEL_FAKTOR * mad) & (abweichung > HAMPEL_MIN_PPM), index=werte.index)


def ms(ts: pd.Timestamp) -> int:
    """Zeitpunkt als Millisekunden; die lokale Uhrzeit wird dabei wie UTC behandelt."""
    return int(ts.value // 1_000_000)


def runde(serie: pd.Series, stellen: int = 0) -> list:
    if stellen == 0:
        return [None if pd.isna(v) else int(round(v)) for v in serie]
    return [None if pd.isna(v) else round(float(v), stellen) for v in serie]


def duenn(serie: pd.Series) -> list:
    """Nur Stunden mit Zählwert > 0 als [Index, Anzahl] (spart Platz)."""
    return [[i, int(v)] for i, v in enumerate(serie) if v > 0]


def main(quelle: Path, ziel: Path) -> None:
    (ziel / "sensoren").mkdir(parents=True, exist_ok=True)
    dateien = sorted(quelle.glob("CO2sensors_*.csv"))
    if not dateien:
        sys.exit(f"Keine CSV-Dateien in {quelle} gefunden.")

    meta, stunden, temp_h, feuchte_h, fehler_h = [], {}, {}, {}, {}
    luecken_gesamt = 0
    for pfad in dateien:
        sid = pfad.stem.replace("CO2sensors_", "")
        roh = lade_csv(pfad)
        n_roh = len(roh)

        # Stufe 2: physikalische Grenzen
        unmoeglich = (roh.co2 < CO2_MIN) | (roh.co2 > CO2_MAX)
        df = roh[~unmoeglich].copy()
        if df.empty:
            print(f"{sid}: keine gültigen Werte, übersprungen")
            continue
        # Stufe 3: statistische Ausreißer
        ausreisser = hampel(df["co2"].reset_index(drop=True)).to_numpy()
        gueltig = df[~ausreisser]

        # Wann wurde wie viel verworfen? (Stufe 2 und 3 zusammen, je Stunde)
        verworfen = pd.concat([roh.loc[unmoeglich, "zeit"], df.loc[ausreisser, "zeit"]])
        fehler_h[sid] = pd.Series(1, index=verworfen).resample(GROB).sum() if len(verworfen) else pd.Series(dtype=int)

        # Lücken zählen (Zeitumstellung Ende März herausgerechnet)
        z = gueltig["zeit"].reset_index(drop=True)
        luecke = z.diff().dt.total_seconds() / 60
        vorher = z.shift()
        sprung = ((z.dt.month == 3) & (z.dt.dayofweek == 6) & (z.dt.day >= 25)
                  & (vorher.dt.date == z.dt.date) & (vorher.dt.hour < 2) & (z.dt.hour >= 3))
        luecke = luecke - sprung * 60
        n_luecken = int((luecke > LUECKE_MIN).sum())

        s = gueltig.set_index("zeit")
        fein = s["co2"].resample(FEIN).mean()
        stunden[sid] = s["co2"].resample(GROB).mean()
        temp_h[sid] = s["temp"].where(s["temp"].between(TEMP_MIN, TEMP_MAX)).resample(GROB).mean()
        feuchte_h[sid] = s["feuchte"].where(s["feuchte"].between(0, 100)).resample(GROB).mean()

        (ziel / "sensoren" / f"{sid}.json").write_text(json.dumps({
            "id": sid,
            "start": ms(fein.index[0]),
            "schritt": 15 * 60 * 1000,
            "co2": runde(fein),
        }, separators=(",", ":")))

        meta.append({
            "id": sid,
            "von": ms(gueltig.zeit.iloc[0]),
            "bis": ms(gueltig.zeit.iloc[-1]),
            "messwerte": int(len(gueltig)),
            "rohwerte": int(n_roh),
            "unmoeglich": int(unmoeglich.sum()),
            "ausreisser": int(ausreisser.sum()),
            "luecken": n_luecken,
            "intervallSek": int(z.diff().dt.total_seconds().median()),
            "misst": ["CO2", "Temperatur", "Luftfeuchte"],
        })
        luecken_gesamt += n_luecken
        print(f"{sid}: {len(gueltig):>7} gültig, {int(unmoeglich.sum()):>4} unmöglich, "
              f"{int(ausreisser.sum()):>4} Ausreißer, {n_luecken:>4} Lücken über 60 Min.")

    # Übersicht: gemeinsame Stundenachse für alle Sensoren
    start = min(s.index[0] for s in stunden.values())
    ende = max(s.index[-1] for s in stunden.values())
    achse = pd.date_range(start, ende, freq=GROB)
    werte = {sid: runde(s.reindex(achse)) for sid, s in stunden.items()}
    fehler = {sid: duenn(f.reindex(achse, fill_value=0)) for sid, f in fehler_h.items()}

    # Startzeitpunkt für die Demo: Vorlesungszeit (Mo–Fr, 9–16 Uhr) mit mindestens
    # 10 aktiven Ampeln und möglichst vielen auffälligen Räumen (über 1000 bzw. 2000 ppm)
    tabelle = pd.DataFrame({sid: s.reindex(achse) for sid, s in stunden.items()})
    aktiv = tabelle.notna().sum(axis=1)
    vorlesung = (tabelle.index.dayofweek < 5) & (tabelle.index.hour >= 9) & (tabelle.index.hour <= 16)
    bewertung = (tabelle > 1000).sum(axis=1) * 10 + (tabelle > 2000).sum(axis=1) * 25 + aktiv
    kandidaten = bewertung[vorlesung & (aktiv >= 10)]
    standard = (kandidaten if not kandidaten.empty else bewertung).idxmax()

    kopf = {"start": ms(achse[0]), "schritt": 60 * 60 * 1000, "sensoren": list(werte.keys())}
    (ziel / "uebersicht.json").write_text(json.dumps(
        {**kopf, "werte": werte, "verworfen": fehler}, separators=(",", ":")))
    (ziel / "klima.json").write_text(json.dumps({
        **kopf,
        "temp": {sid: runde(s.reindex(achse), 1) for sid, s in temp_h.items()},
        "feuchte": {sid: runde(s.reindex(achse)) for sid, s in feuchte_h.items()},
    }, separators=(",", ":")))

    (ziel / "meta.json").write_text(json.dumps({
        "erstellt": pd.Timestamp.now().strftime("%Y-%m-%d %H:%M"),
        "regeln": {"co2Min": CO2_MIN, "co2Max": CO2_MAX, "hampelFenster": HAMPEL_FENSTER,
                   "hampelFaktor": HAMPEL_FAKTOR, "hampelMinPpm": HAMPEL_MIN_PPM},
        "standardZeit": ms(standard),
        "sensoren": meta,
    }, ensure_ascii=False, indent=1))

    print(f"\n{len(meta)} Sensoren, Zeitraum {achse[0]:%d.%m.%Y} bis {achse[-1]:%d.%m.%Y}")
    print(f"Startzeitpunkt: {standard:%d.%m.%Y %H:%M}")
    print(f"Gültige Werte: {sum(m['messwerte'] for m in meta)}, "
          f"physikalisch unmöglich: {sum(m['unmoeglich'] for m in meta)}, "
          f"statistische Ausreißer: {sum(m['ausreisser'] for m in meta)}")
    print(f"Lücken über 60 Min.: {luecken_gesamt}")


if __name__ == "__main__":
    q = Path(sys.argv[1]) if len(sys.argv) > 1 else Path("rohdaten")
    z = Path(sys.argv[2]) if len(sys.argv) > 2 else Path("data")
    main(q, z)
