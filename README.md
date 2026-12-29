# CO2-Ampeln HfT, Dashboard

Projektarbeit 3, HfT Stuttgart · Hidir & Noureledin · Stand: Kolloquium (18.01.2027)

Web-Dashboard für die CO2-Ampeln der HfT: Wo hängt welche Ampel, wie ist die Luft gerade, welcher Raum ist der beste, und wie war es während einer bestimmten Vorlesung?

## Starten

Die Seite lädt ihre Daten per `fetch` und braucht deshalb einen Webserver (Doppelklick auf `index.html` funktioniert nicht).

- **Online:** über GitHub Pages, siehe unten.
- **Lokal (Mac):** Terminal im Projektordner öffnen, `python3 -m http.server 8000`, dann im Browser `http://localhost:8000`. Oder `start-mac.command` doppelt anklicken.
- **Lokal (Windows):** `start-windows.bat` doppelt anklicken.

Die Karte braucht WebGL (jeder aktuelle Browser) und lädt den Kartenhintergrund von OpenStreetMap. Ohne Internet fehlt nur der Hintergrund, Gebäude und Räume werden trotzdem gezeichnet.

## Funktionen

| Funktion | Beschreibung |
|---|---|
| Zeitregler | Tag und Stunde frei wählbar; alle Kacheln, die Karte, die Empfehlung und die Stand-Linie passen sich an |
| Karte 2D/3D | 2D: Grundriss einer Etage. 3D: alle Stockwerke als Schale, Räume als farbige Blöcke auf ihrer Höhe. Etagen-Wechsler, Klick auf einen Raum wählt seine Ampel |
| Sensor-Infos | Raum, Gebäude, Etage, Position im Raum, gemessene Größen, Temperatur und Luftfeuchte zum Stand, Status, letztes Signal, Messintervall, Bereinigungsstatistik |
| Beste Luft | Die drei Räume mit dem niedrigsten CO2-Wert zum Stand, dazu der schlechteste Raum; direkt anzeigen oder vergleichen |
| Vergleich | Zweite Ampel im selben Diagramm und in der Kennzahlentabelle |
| Zeiträume | Schnellwahl 08–11, 11–14, 14–17 Uhr, Tag, Woche; stufenloses Zoomen mit Mausrad und Regler. Kennzahlen gelten immer für den sichtbaren Bereich |
| Kennzahlen | Durchschnitt, Höchstwert, Zeitanteil ab 1000 und über 2000 ppm, Messabdeckung, bereinigte Ausreißer |
| Lücken | Umschaltbar: gestrichelt (keine Werte erfunden) oder geschätzt (Lücken bis 2 Std. mit dem Mittel der 5 nächsten echten Werte) |
| Alarm | Ampeln, die eine volle Stunde lang keinen Messwert geschickt haben, werden oben gezählt |
| Grenzwerte | Knopf „Grenzwerte (UBA)“ im Kopf erklärt Stufen und Rechenweg |
| Wochenmuster | Heatmap nach Wochentag und Uhrzeit für den gewählten Raum: Durchschnitt, Anteil der Stunden ab 1000 ppm, Datenabdeckung oder Unterschied zum Vergleichsraum (nur gemeinsame Stunden). Zeitraum frei wählbar. Felder mit weniger als 4 Stunden sind schraffiert, Felder ohne Messwerte gepunktet. Die drei auffälligsten Felder sind umrandet, Klick auf ein Feld zeigt den jüngsten passenden Tag im Verlauf |

## Aufbau

```
index.html                 Seite
css/style.css              Aussehen
js/daten.js                Daten laden, Zustand, Status, Alarm
js/karte.js                2D/3D-Karte (MapLibre GL)
js/verlauf.js              CO2-Verlauf (Apache ECharts), Lücken, Kennzahlen
js/heatmap.js              Wochenmuster: Heatmap nach Wochentag und Uhrzeit (Apache ECharts)
js/app.js                  verbindet alles: Zeitregler, Kacheln, Empfehlung, Auswahl
data/                      fertige JSON-Dateien (werden vom Skript erzeugt)
data/raeume.json           Gebäude, Räume, Zuordnung Ampel zu Raum
aufbereitung/              Python-Skripte, die data/ erzeugen
vendor/                    ECharts und MapLibre lokal, damit keine fremden Server nötig sind
rohdaten/                  CSV-Export (nicht im Repository, zu groß)
```

## Datenaufbereitung

```
pip install pandas
python aufbereitung/aufbereitung.py rohdaten data
python aufbereitung/raeume_beispiel.py data
```

Die Rohdaten werden nur gelesen, nie verändert. Bereinigt wird in drei Stufen:

1. **Zeit:** Serverzeit statt Sensorzeit (die Sensorzeit steht oft auf 1970).
2. **Physikalisch unmöglich:** CO2 unter 250 oder über 10.000 ppm (Ergebnis: 808 Werte).
3. **Statistische Ausreißer (Hampel-Filter):** Abweichung vom Median im gleitenden Fenster aus 11 Messwerten größer als 6-mal die robuste Streuung in diesem Fenster (MAD mal 1,4826) und größer als 250 ppm (Ergebnis: 194 Werte, 0,01 %). Gleichmäßige Anstiege, wenn sich ein Raum füllt, bleiben erhalten.

Verworfene Werte fließen nicht in die Mittelwerte ein; ihre Anzahl je Stunde wird mitgespeichert und im Dashboard für jeden Zeitraum angezeigt.

## Raumzuordnung

Die echte Raumliste liegt nicht vor. Nach Absprache mit dem Dozenten nutzt das Projekt eine erfundene Beispielzuordnung, Gebäudeumrisse sind vereinfacht. Eine echte Liste wird in `aufbereitung/raeume_beispiel.py` (Tabelle `ZUORDNUNG`) eingetragen, danach das Skript neu starten.

## Veröffentlichen mit GitHub Pages

Einmalig:

```
cd Pfad/zum/co2-dashboard
git init
git add .
git commit -m "Dashboard für das Kolloquium"
git branch -M main
git remote add origin https://github.com/BENUTZERNAME/co2-dashboard.git
git push -u origin main
```

Dann auf GitHub im Repository: **Settings → Pages → Build and deployment → Source: Deploy from a branch → Branch: main, Ordner / (root) → Save**. Nach ein bis zwei Minuten läuft die Seite unter `https://BENUTZERNAME.github.io/co2-dashboard/`.

Jede Änderung danach:

```
git add .
git commit -m "Was geändert wurde"
git push
```

GitHub Pages baut die Seite nach jedem Push automatisch neu.
