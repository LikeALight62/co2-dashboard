/*
 * Wochenmuster (Heatmap): CO2 nach Wochentag und Uhrzeit für den gewählten Raum.
 * Grundlage sind die Stundenmittel aus uebersicht.json, also nur echte, bereinigte Messwerte.
 * Geschätzte Werte aus dem Lückenmodus gehen nicht ein. Bei zwei Sensoren in einem Raum zählt
 * je Stunde der höhere Wert, wie bei Kacheln und Karte.
 */
import { state, STUNDE, stufe, fmtZahl, zw } from './daten.js';

export const MIN_STUNDEN = 4;      // weniger Stunden in einem Feld: zu wenig Daten für eine Aussage
const TAGE = ['Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag', 'Sonntag'];
const TAGE_KURZ = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'];
const LEER = '#FFFFFF';
const WENIG = '#D9DEDB';
// Muster, damit fehlende und unsichere Felder auch ohne Farbsehen von echten Werten unterscheidbar sind
const MUSTER_LEER = { symbol: 'circle', symbolSize: 0.5, dashArrayX: [[1, 0], [0, 1]], dashArrayY: [3, 0], color: 'rgba(19,32,43,0.22)' };
const MUSTER_WENIG = { symbol: 'rect', dashArrayX: [1, 0], dashArrayY: [2, 4], rotation: -Math.PI / 4, color: 'rgba(19,32,43,0.18)' };

// Farbstufen je Kennzahl. Beim Durchschnitt bleiben die UBA-Grenzen 1000 und 2000 ppm erhalten,
// innerhalb von Grün und Gelb gibt es hellere und kräftigere Töne, damit Muster sichtbar werden.
export const SKALEN = {
  mittel: {
    titel: 'Durchschnitt (ppm)',
    stufen: [
      { bis: 600, farbe: '#D3EEDC', text: 'unter 600' },
      { bis: 800, farbe: '#A3D9B5', text: '600 bis 800' },
      { bis: 1000, farbe: '#5DBB7E', text: '800 bis 1000' },
      { bis: 1500, farbe: '#F7DC8F', text: '1000 bis 1500' },
      { bis: 2000, farbe: '#F2C14E', text: '1500 bis 2000' },
      { bis: Infinity, farbe: '#E8736C', text: 'über 2000' },
    ],
    hinweis: 'Grün unbedenklich, Gelb auffällig, Rot inakzeptabel (UBA 2008)',
  },
  anteil: {
    titel: 'Anteil der Stunden ab 1000 ppm',
    stufen: [
      { bis: 0.0001, farbe: '#E4F1E7', text: '0 %' },
      { bis: 0.1, farbe: '#FBE7B0', text: 'unter 10 %' },
      { bis: 0.25, farbe: '#F4C96A', text: '10 bis 25 %' },
      { bis: 0.5, farbe: '#E99A5B', text: '25 bis 50 %' },
      { bis: Infinity, farbe: '#D4564E', text: '50 % und mehr' },
    ],
    hinweis: 'Wie oft der Raum zu dieser Zeit hygienisch auffällig oder schlechter war',
  },
  abdeckung: {
    titel: 'Datenabdeckung',
    stufen: [
      { bis: 0.25, farbe: '#E4EEF0', text: 'unter 25 %' },
      { bis: 0.5, farbe: '#B5D3D9', text: '25 bis 50 %' },
      { bis: 0.75, farbe: '#6FA9B5', text: '50 bis 75 %' },
      { bis: Infinity, farbe: '#1B6B7B', text: '75 % und mehr' },
    ],
    hinweis: 'Anteil der Stunden mit Messwert an allen Stunden im Zeitraum',
  },
  differenz: {
    titel: 'Unterschied zum Vergleichsraum (ppm)',
    stufen: [
      { bis: -300, farbe: '#3E7FB1', text: 'über 300 niedriger' },
      { bis: -100, farbe: '#A9C9E2', text: '100 bis 300 niedriger' },
      { bis: 100, farbe: '#D8D9CF', text: 'etwa gleich (unter 100)' },
      { bis: 300, farbe: '#F1B7A6', text: '100 bis 300 höher' },
      { bis: Infinity, farbe: '#D4645A', text: 'über 300 höher' },
    ],
    hinweis: 'Nur Stunden, in denen beide Räume gemessen haben',
  },
};
const farbe = (metrik, v) => SKALEN[metrik].stufen.find((s) => v < s.bis).farbe;

let chart;
let letzte = null;   // letzte Berechnung, für Tooltip und Klick

export function initHeatmap(el, beiKlick) {
  chart = echarts.init(el, null, { renderer: 'canvas' });
  chart.on('click', (p) => {
    if (!letzte || !p.data) return;
    const [h, w] = p.data.value;
    const z = letzte.zellen[w][h];
    if (z.n) beiKlick(w, h);
  });
  window.addEventListener('resize', () => chart.resize());
}

// Messzeitraum eines Raums: von der ersten bis zur letzten Messung seiner Sensoren
export function raumZeitraum(ids) {
  const s = ids.map((id) => state.sensoren.get(id)).filter(Boolean);
  return [Math.min(...s.map((x) => x.von)), Math.max(...s.map((x) => x.bis))];
}

// Stundenwert eines Raums: höchster Wert seiner Sensoren in dieser Stunde, sonst null
function raumWert(ids, i) {
  let max = null;
  for (const id of ids) {
    const v = state.ueb.werte[id][i];
    if (v != null && (max == null || v > max)) max = v;
  }
  return max;
}

// Alle Felder (7 Wochentage x 24 Stunden) für den Zeitraum [von, bis) berechnen
export function berechne(ids, vergleichIds, von, bis) {
  const [rv, rb] = raumZeitraum(ids);
  const a = Math.max(von, Math.floor(rv / STUNDE) * STUNDE, state.ueb.start);
  const b = Math.min(bis, rb + STUNDE, state.ende + STUNDE);
  const zellen = Array.from({ length: 7 }, () => Array.from({ length: 24 }, () => ({
    n: 0, summe: 0, max: null, n1000: 0, n2000: 0, moeglich: 0, nPaar: 0, diff: 0,
  })));
  const gesamt = { n: 0, moeglich: 0 };
  if (b <= a) return { zellen, gesamt, von: a, bis: a };
  const i0 = Math.round((a - state.ueb.start) / STUNDE);
  const i1 = Math.round((b - state.ueb.start) / STUNDE);
  const d0 = new Date(state.ueb.start + i0 * STUNDE);
  let stunde = d0.getUTCHours();
  let tag = (d0.getUTCDay() + 6) % 7;   // 0 = Montag
  for (let i = i0; i < i1; i++) {
    const z = zellen[tag][stunde];
    z.moeglich++;
    const v = raumWert(ids, i);
    if (v != null) {
      z.n++; z.summe += v;
      if (z.max == null || v > z.max) z.max = v;
      if (v >= 1000) z.n1000++;
      if (v > 2000) z.n2000++;
      if (vergleichIds) {
        const w = raumWert(vergleichIds, i);
        if (w != null) { z.nPaar++; z.diff += v - w; }
      }
    }
    if (++stunde === 24) { stunde = 0; tag = (tag + 1) % 7; }
  }
  for (const reihe of zellen) {
    for (const z of reihe) {
      z.mittel = z.n ? z.summe / z.n : null;
      z.anteil = z.n ? z.n1000 / z.n : null;
      z.anteil2000 = z.n ? z.n2000 / z.n : null;
      z.abdeckung = z.moeglich ? z.n / z.moeglich : null;
      z.differenz = z.nPaar ? z.diff / z.nPaar : null;
      gesamt.n += z.n; gesamt.moeglich += z.moeglich;
    }
  }
  return { zellen, gesamt, von: a, bis: b };
}

// Für eine Kennzahl: gilt das Feld als aussagekräftig?
const genug = (z, metrik) => (metrik === 'differenz' ? z.nPaar >= MIN_STUNDEN : metrik === 'abdeckung' ? z.moeglich > 0 : z.n >= MIN_STUNDEN);

export function zeichneHeatmap(erg, metrik) {
  letzte = { ...erg, metrik };
  // die drei auffälligsten Felder (nicht bei der Abdeckung) werden umrandet
  const kandidaten = [];
  erg.zellen.forEach((reihe, w) => reihe.forEach((z, h) => {
    if (metrik !== 'abdeckung' && genug(z, metrik)) kandidaten.push({ w, h, v: metrik === 'differenz' ? Math.abs(z.differenz) : z[metrik] });
  }));
  kandidaten.sort((x, y) => y.v - x.v);
  const schwelle = metrik === 'differenz' ? 100 : 0;
  const spitze = new Set(kandidaten.slice(0, 3).filter((k) => k.v > schwelle).map((k) => `${k.w}-${k.h}`));

  const daten = [], oben = [];
  erg.zellen.forEach((reihe, w) => reihe.forEach((z, h) => {
    let c = LEER, decal = MUSTER_LEER;
    if (genug(z, metrik)) { c = farbe(metrik, z[metrik]); decal = undefined; }
    else if ((metrik === 'differenz' ? z.nPaar : z.n) > 0) { c = WENIG; decal = MUSTER_WENIG; }
    daten.push({ value: [h, w, 1], itemStyle: { color: c, decal, borderColor: '#FBFBF8', borderWidth: 1.5 } });
    if (spitze.has(`${w}-${h}`)) oben.push({ value: [h, w, 1], itemStyle: { color: c, borderColor: '#13202B', borderWidth: 2.5 } });
  }));

  chart.setOption({
    animation: false,
    textStyle: { fontFamily: 'Inter, "Segoe UI", system-ui, Arial, sans-serif' },
    grid: { left: 34, right: 30, top: 8, bottom: 26 },
    tooltip: {
      confine: true, borderColor: '#D3D9D2', textStyle: { color: '#13202B', fontSize: 12 },
      formatter: (p) => tooltip(p.data.value[1], p.data.value[0]),
    },
    xAxis: {
      type: 'category', data: Array.from({ length: 24 }, (_, h) => zw(h)), splitArea: { show: false },
      axisTick: { show: false }, axisLine: { show: false }, axisLabel: { color: '#4A5866', fontSize: 11 },
      name: 'Uhr', nameLocation: 'end', nameGap: 4, nameTextStyle: { color: '#4A5866', fontSize: 11, verticalAlign: 'top', padding: [14, 0, 0, 0] },
    },
    yAxis: {
      type: 'category', data: TAGE_KURZ, inverse: true,
      axisTick: { show: false }, axisLine: { show: false }, axisLabel: { color: '#4A5866', fontSize: 12 },
    },
    series: [
      { type: 'heatmap', data: daten, emphasis: { itemStyle: { borderColor: '#1B6B7B', borderWidth: 2.5 } }, progressive: 0 },
      { type: 'heatmap', data: oben, emphasis: { itemStyle: { borderColor: '#1B6B7B', borderWidth: 2.5 } }, progressive: 0, z: 3 },
    ],
  }, true);
}

function tooltip(w, h) {
  const z = letzte.zellen[w][h];
  const kopf = `<b>${TAGE[w]}, ${zw(h)} bis ${zw((h + 1) % 24)} Uhr</b>`;
  if (!z.n) return `${kopf}<br>Keine Messwerte in diesem Zeitraum<br><span style="color:#4A5866">möglich wären ${z.moeglich} Stunden</span>`;
  const z1 = [
    kopf,
    `Durchschnitt: <b>${fmtZahl(Math.round(z.mittel))} ppm</b> (${stufe(z.mittel).bewertung.split(',')[0]})`,
    `Höchstes Stundenmittel: ${fmtZahl(z.max)} ppm`,
    `Stunden ab 1000 ppm: ${Math.round(z.anteil * 100)} %, über 2000 ppm: ${Math.round(z.anteil2000 * 100)} %`,
  ];
  if (letzte.metrik === 'differenz') {
    z1.push(z.nPaar ? `Unterschied zum Vergleichsraum: ${z.differenz > 0 ? '+' : ''}${fmtZahl(Math.round(z.differenz))} ppm (${z.nPaar} gemeinsame Stunden)` : 'Keine gemeinsamen Stunden mit dem Vergleichsraum');
  }
  z1.push(`<span style="color:#4A5866">Grundlage: ${z.n} von ${z.moeglich} Stunden mit Messwert (${Math.round(z.abdeckung * 100)} %)</span>`);
  if (z.n < MIN_STUNDEN) z1.push('<span style="color:#C4524B">Zu wenige Stunden für eine verlässliche Aussage</span>');
  z1.push('<span style="color:#1B6B7B">Klick: diesen Tag im Verlauf zeigen</span>');
  return z1.join('<br>');
}

// Kurze Auswertung in Worten: auffälligstes Zeitfenster und Vorlesungszeit gegen übrige Zeit
export function zusammenfassung(erg) {
  let best = null, haeufig = null;
  const vl = { n: 0, summe: 0, n1000: 0 }, rest = { n: 0, summe: 0, n1000: 0 };
  erg.zellen.forEach((reihe, w) => reihe.forEach((z, h) => {
    const ziel = w < 5 && h >= 8 && h < 18 ? vl : rest;
    ziel.n += z.n; ziel.summe += z.summe; ziel.n1000 += z.n1000;
    if (z.n < MIN_STUNDEN) return;
    if (!best || z.mittel > best.z.mittel) best = { w, h, z };
    if (!haeufig || z.anteil > haeufig.z.anteil) haeufig = { w, h, z };
  }));
  if (!best) return null;
  let paar = 0, diff = 0;
  erg.zellen.forEach((reihe) => reihe.forEach((z) => { paar += z.nPaar; diff += z.diff; }));
  const fenster = (x) => `${TAGE[x.w]} ${zw(x.h)} bis ${zw((x.h + 1) % 24)} Uhr`;
  const block = (x) => (x.n ? `${fmtZahl(Math.round(x.summe / x.n))} ppm, ${Math.round((x.n1000 / x.n) * 100)} % der Stunden ab 1000 ppm` : 'keine Daten');
  return {
    spitze: `${fenster(best)} mit durchschnittlich ${fmtZahl(Math.round(best.z.mittel))} ppm (${best.z.n} Stunden)`,
    haeufig: haeufig.z.anteil > 0 ? `${fenster(haeufig)}: in ${Math.round(haeufig.z.anteil * 100)} % der Stunden ab 1000 ppm` : null,
    vorlesung: block(vl),
    rest: block(rest),
    differenz: paar ? { mittel: diff / paar, n: paar } : null,
  };
}

// Jüngste Stunde im Zeitraum, die auf Wochentag w und Stunde h fällt und einen Messwert hat
export function letzteStunde(ids, w, h) {
  if (!letzte) return null;
  const i0 = Math.round((letzte.von - state.ueb.start) / STUNDE);
  for (let i = Math.round((letzte.bis - state.ueb.start) / STUNDE) - 1; i >= i0; i--) {
    const t = state.ueb.start + i * STUNDE;
    const d = new Date(t);
    if (d.getUTCHours() === h && (d.getUTCDay() + 6) % 7 === w && raumWert(ids, i) != null) return t;
  }
  return null;
}

export const legende = (metrik) => SKALEN[metrik];
export const groesse = () => chart && chart.resize();
