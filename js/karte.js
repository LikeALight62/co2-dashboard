/*
 * Karte mit MapLibre GL: 2D-Grundriss einer Etage oder 3D-Ansicht mit allen Stockwerken.
 * Räume sind farbig nach Ampelstufe, Gebäude als Schale mit ihren Etagen.
 * Gebäude und Räume kommen aus data/raeume.json (Beispielzuordnung, Umrisse vereinfacht).
 */
import { state, raumStatus, status, FARBE, etagenName } from './daten.js';

let karte;
let marken = [];
let beiKlick = () => {};

const KLASSEN_FARBE = ['match', ['get', 'klasse'], 'gruen', FARBE.gruen, 'gelb', FARBE.gelb, 'rot', FARBE.rot, FARBE.leer];

export function initKarte(el, onKlick) {
  beiKlick = onKlick;
  const alle = state.plan.gebaeude.flatMap((g) => g.umriss);
  const lng = alle.map((p) => p[0]), lat = alle.map((p) => p[1]);
  karte = new maplibregl.Map({
    container: el,
    style: {
      version: 8,
      sources: {
        osm: {
          type: 'raster', tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'], tileSize: 256, maxzoom: 19,
          attribution: '© OpenStreetMap-Mitwirkende',
        },
      },
      layers: [
        { id: 'hintergrund', type: 'background', paint: { 'background-color': '#E8ECE6' } },
        { id: 'osm', type: 'raster', source: 'osm', paint: { 'raster-opacity': 0.75, 'raster-saturation': -0.6 } },
      ],
    },
    bounds: [[Math.min(...lng), Math.min(...lat)], [Math.max(...lng), Math.max(...lat)]],
    fitBoundsOptions: { padding: 50 },
    maxPitch: 70,
    attributionControl: { compact: true },
  });
  karte.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), 'top-right');
  // 'style.load' statt 'load': 'load' wartet auf die Hintergrundkacheln und bleibt ohne Internet aus
  return new Promise((fertig) => karte.once('style.load', () => { ebenen(); fertig(); }));
}

function ebenen() {
  const leer = { type: 'FeatureCollection', features: [] };
  ['gebaeude', 'schalen', 'raeume', 'sensoren'].forEach((id) => karte.addSource(id, { type: 'geojson', data: leer }));

  // 2D: Gebäudeumriss, Räume der gewählten Etage, Sensorpunkte
  karte.addLayer({ id: 'geb-2d', type: 'fill', source: 'gebaeude', paint: { 'fill-color': '#FBFBF8', 'fill-opacity': 0.92 } });
  karte.addLayer({ id: 'geb-2d-linie', type: 'line', source: 'gebaeude', paint: { 'line-color': '#13202B', 'line-width': 1.5 } });
  karte.addLayer({ id: 'raum-2d', type: 'fill', source: 'raeume', paint: { 'fill-color': KLASSEN_FARBE, 'fill-opacity': 0.85 } });
  karte.addLayer({ id: 'raum-2d-linie', type: 'line', source: 'raeume', paint: { 'line-color': '#13202B', 'line-width': 0.8, 'line-opacity': 0.6 } });
  karte.addLayer({ id: 'raum-auswahl', type: 'line', source: 'raeume', filter: ['==', ['get', 'gewaehlt'], true], paint: { 'line-color': '#13202B', 'line-width': 3.5 } });
  karte.addLayer({
    id: 'sensor-2d', type: 'circle', source: 'sensoren',
    paint: {
      'circle-radius': ['case', ['get', 'gewaehlt'], 8, 6], 'circle-color': KLASSEN_FARBE,
      'circle-stroke-color': '#13202B', 'circle-stroke-width': ['case', ['get', 'gewaehlt'], 3, 1.5],
    },
  });

  // 3D: Etagen als durchscheinende Schale, Räume als farbige Blöcke auf ihrer Höhe
  karte.addLayer({
    id: 'raum-3d-blass', type: 'fill-extrusion', source: 'raeume', filter: ['==', ['get', 'blass'], true],
    paint: { 'fill-extrusion-color': KLASSEN_FARBE, 'fill-extrusion-base': ['get', 'unten'], 'fill-extrusion-height': ['get', 'oben'], 'fill-extrusion-opacity': 0.3 },
  });
  karte.addLayer({
    id: 'raum-3d', type: 'fill-extrusion', source: 'raeume', filter: ['==', ['get', 'blass'], false],
    paint: {
      'fill-extrusion-color': ['case', ['get', 'gewaehlt'], '#13202B', KLASSEN_FARBE],
      'fill-extrusion-base': ['get', 'unten'], 'fill-extrusion-height': ['get', 'oben'], 'fill-extrusion-opacity': 0.92,
    },
  });

  karte.addLayer({
    id: 'schale-3d', type: 'fill-extrusion', source: 'schalen',
    paint: { 'fill-extrusion-color': '#C9D1CC', 'fill-extrusion-base': ['get', 'unten'], 'fill-extrusion-height': ['get', 'oben'], 'fill-extrusion-opacity': 0.28 },
  });
  for (const ebene of ['raum-2d', 'raum-3d', 'raum-3d-blass', 'sensor-2d']) {
    karte.on('click', ebene, (e) => {
      const f = e.features[0].properties;
      beiKlick(f.sensor);
    });
    karte.on('mouseenter', ebene, () => { karte.getCanvas().style.cursor = 'pointer'; });
    karte.on('mouseleave', ebene, () => { karte.getCanvas().style.cursor = ''; });
  }
  setze3D(state.ansicht3d, false);
}

const polygon = (ring, props) => ({ type: 'Feature', properties: props, geometry: { type: 'Polygon', coordinates: [ring] } });

// Etage, die in 2D gezeigt wird: die gewählte, sonst die der ausgewählten Ampel
function etage2d() {
  if (state.etage !== null) return state.etage;
  const o = state.ort.get(state.auswahl);
  return o ? state.raeume.get(o.raum).etage : 0;
}

// Daten der Karte für den aktuellen Zeitpunkt, die Etage und die Auswahl neu setzen
export function aktualisiereKarte() {
  if (!karte || !karte.getSource('raeume')) return;
  const h = state.plan.etagenHoehe;
  const e2 = etage2d();
  const gewaehlterRaum = state.ort.get(state.auswahl)?.raum;

  karte.getSource('gebaeude').setData({ type: 'FeatureCollection', features: state.plan.gebaeude.map((g) => polygon(g.umriss, { id: g.id })) });
  karte.getSource('schalen').setData({
    type: 'FeatureCollection',
    features: state.plan.gebaeude.flatMap((g) => Array.from({ length: g.etagen }, (_, e) => polygon(g.umriss, { unten: e * h, oben: e * h + h - 0.25 }))),
  });

  const raeume = [];
  for (const r of state.raeume.values()) {
    if (!r.sensoren.length) continue;
    const st = raumStatus(r.id, state.t);
    const sichtbar3d = state.etage === null || r.etage === state.etage;
    if (!state.ansicht3d && r.etage !== e2) continue;
    raeume.push(polygon(r.umriss, {
      raum: r.id, klasse: st.klasse, gewaehlt: r.id === gewaehlterRaum, blass: state.ansicht3d && !sichtbar3d,
      unten: r.etage * h + 0.4, oben: r.etage * h + h - 0.7, sensor: st.sensor || r.sensoren[0],
    }));
  }
  karte.getSource('raeume').setData({ type: 'FeatureCollection', features: raeume });

  // Sensorpunkte (nur 2D): bei zwei Sensoren in einem Raum an Fenster- und Türseite versetzt
  const punkte = [];
  for (const [id, o] of state.ort) {
    const r = state.raeume.get(o.raum);
    if (state.ansicht3d || r.etage !== e2 || r.sensoren.length < 2) continue;   // Punkte nur, wo sich zwei Sensoren einen Raum teilen
    const versatz = o.position === 'Fensterseite' ? 0.000018 : o.position === 'Türseite' ? -0.000018 : 0;
    punkte.push({
      type: 'Feature', properties: { sensor: id, klasse: status(id, state.t).klasse, gewaehlt: id === state.auswahl },
      geometry: { type: 'Point', coordinates: [r.mitte[0], r.mitte[1] + versatz] },
    });
  }
  karte.getSource('sensoren').setData({ type: 'FeatureCollection', features: punkte });
  beschriftung(e2);
}

// Beschriftungen als kleine HTML-Marken: Gebäude immer, Raumnummern nur in 2D
function beschriftung(e2) {
  marken.forEach((m) => m.remove());
  marken = [];
  for (const g of state.plan.gebaeude) {
    const xs = g.umriss.map((p) => p[0]), ys = g.umriss.map((p) => p[1]);
    const el = document.createElement('div');
    el.className = 'karte-bau';
    el.textContent = state.ansicht3d ? g.name : `${g.name}, ${etagenName(e2)}`;
    marken.push(new maplibregl.Marker({ element: el, anchor: 'bottom' }).setLngLat([(Math.min(...xs) + Math.max(...xs)) / 2, Math.max(...ys)]).addTo(karte));
  }
  if (state.ansicht3d) return;
  for (const r of state.raeume.values()) {
    if (r.etage !== e2 || !r.sensoren.length) continue;
    const el = document.createElement('div');
    el.className = 'karte-raum';
    el.textContent = r.id;
    marken.push(new maplibregl.Marker({ element: el, anchor: 'center' }).setLngLat(r.mitte).addTo(karte));
  }
}

export function setze3D(an, animiert = true) {
  state.ansicht3d = an;
  // Karte noch nicht fertig geladen: Die Ansicht wird nach dem Laden übernommen (siehe ebenen)
  if (!karte || !karte.getLayer('geb-2d')) return;
  const zwei = ['geb-2d', 'geb-2d-linie', 'raum-2d', 'raum-2d-linie', 'raum-auswahl', 'sensor-2d'];
  const drei = ['schale-3d', 'raum-3d', 'raum-3d-blass'];
  zwei.forEach((id) => karte.setLayoutProperty(id, 'visibility', an ? 'none' : 'visible'));
  drei.forEach((id) => karte.setLayoutProperty(id, 'visibility', an ? 'visible' : 'none'));
  const ziel = an ? { pitch: 58, bearing: -28 } : { pitch: 0, bearing: 0 };
  animiert ? karte.easeTo({ ...ziel, duration: 900 }) : karte.jumpTo(ziel);
  aktualisiereKarte();
}

export function zeigeRaum(raumId) {
  const r = state.raeume.get(raumId);
  if (karte && r) karte.easeTo({ center: r.mitte, duration: 700 });
}
