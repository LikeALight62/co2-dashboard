/*
 * CO2-Verlauf mit Apache ECharts: 15-Minuten-Mittel, Farbbänder nach UBA, Stand-Linie,
 * Lücken wahlweise gestrichelt oder interpoliert, optional eine zweite Ampel zum Vergleich.
 */
import { state, STUNDE, stufe, fmtVoll, fmtZahl } from './daten.js';

const FARBE = { ink: '#13202B', text: '#4A5866', linie: '#D3D9D2', papier2: '#E8ECE6', akzent: '#1B6B7B', luecke: '#8A96A0', vergleich: '#6A4C93' };
const MAX_INTERPOLATION = 8;   // höchstens 8 fehlende Viertelstunden (2 Std.) werden geschätzt
const NACHBARN = 5;            // geschätzt wird mit dem Mittel der 5 nächsten echten Werte
const RAND = { links: 56, rechts: 24 };

let chart;
let beiZoom = () => {};

const BAENDER = [
  [{ yAxis: 0, itemStyle: { color: 'rgba(93,187,126,0.14)' } }, { yAxis: 1000 }],
  [{ yAxis: 1000, itemStyle: { color: 'rgba(242,193,78,0.20)' } }, { yAxis: 2000 }],
  [{ yAxis: 2000, itemStyle: { color: 'rgba(232,115,108,0.16)' } }, { yAxis: 100000 }],
];

function markLinien(t) {
  return [
    { xAxis: t, lineStyle: { color: FARBE.akzent, width: 2, type: 'solid' }, label: { formatter: 'Stand', color: FARBE.akzent, fontWeight: 'bold' } },
    { yAxis: 1000, lineStyle: { color: '#C99A1E', type: 'dashed', width: 1 }, label: { formatter: '1000 ppm', color: FARBE.text, position: 'insideStartTop' } },
    { yAxis: 2000, lineStyle: { color: '#C4524B', type: 'dashed', width: 1 }, label: { formatter: '2000 ppm', color: FARBE.text, position: 'insideStartTop' } },
  ];
}

export function initVerlauf(el, onZoom) {
  beiZoom = onZoom;
  chart = echarts.init(el);
  const wt = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];
  chart.setOption({
    useUTC: true,
    animation: false,
    grid: { left: RAND.links, right: RAND.rechts, top: 40, bottom: 70 },
    legend: { top: 0, right: 0, textStyle: { color: FARBE.text, fontSize: 12 } },
    tooltip: {
      trigger: 'axis',
      formatter: (punkte) => {
        const zeilen = punkte.filter((p) => p.value[1] != null).map((p) => {
          const v = p.value[1];
          return `${p.marker}${p.seriesName}: <b>${fmtZahl(Math.round(v))} ppm</b> (${stufe(v).wort})`;
        });
        return `${fmtVoll(punkte[0].value[0])}<br>${zeilen.length ? zeilen.join('<br>') : 'keine Daten'}`;
      },
    },
    xAxis: {
      type: 'time', min: state.start, max: state.ende + STUNDE,
      axisLine: { lineStyle: { color: FARBE.linie } },
      axisLabel: {
        color: FARBE.text, hideOverlap: true,
        formatter: (v) => {
          const d = new Date(v);
          const zw = (n) => String(n).padStart(2, '0');
          return d.getUTCHours() === 0 && d.getUTCMinutes() === 0
            ? `${wt[d.getUTCDay()]} ${zw(d.getUTCDate())}.${zw(d.getUTCMonth() + 1)}.`
            : `${zw(d.getUTCHours())}:${zw(d.getUTCMinutes())}`;
        },
      },
      splitLine: { show: false },
    },
    yAxis: {
      type: 'value', min: 300, max: (v) => Math.max(2500, Math.ceil(v.max / 500) * 500),
      name: 'ppm', nameTextStyle: { color: FARBE.text, align: 'right' },
      axisLabel: { color: FARBE.text, formatter: (v) => fmtZahl(v) },
      splitLine: { lineStyle: { color: FARBE.papier2 } },
    },
    // stufenloses Zoomen: Mausrad und Ziehen im Diagramm, dazu der Regler unten
    dataZoom: [
      { type: 'inside', filterMode: 'none' },
      { type: 'slider', filterMode: 'none', height: 22, bottom: 12, labelFormatter: '', borderColor: FARBE.linie },
    ],
    series: [],
  });
  chart.on('datazoom', () => beiZoom(sichtbar()));
  window.addEventListener('resize', () => chart.resize());
}

/* ---------- Datenreihen ---------- */
const zeitVon = (d, i) => d.start + i * d.schritt;

// echte Messwerte; jede fehlende Viertelstunde unterbricht die Linie
function echteWerte(d) {
  return d.co2.map((v, i) => [zeitVon(d, i), v]);
}

// alle Lücken zwischen zwei echten Werten (Anfang, Ende, Länge in Viertelstunden)
function luecken(d) {
  const liste = [];
  let letzter = -1;
  for (let i = 0; i < d.co2.length; i++) {
    if (d.co2[i] == null) continue;
    if (letzter >= 0 && i - letzter > 1) liste.push({ a: letzter, b: i, laenge: i - letzter - 1 });
    letzter = i;
  }
  return liste;
}

// gestrichelte Verbindung über Lücken: zeigt "hier fehlt etwas", ohne Werte zu erfinden
function striche(d, nurLaengerAls = 0) {
  const punkte = [];
  for (const l of luecken(d)) {
    if (l.laenge <= nurLaengerAls) continue;
    punkte.push([zeitVon(d, l.a), d.co2[l.a]], [zeitVon(d, l.b), d.co2[l.b]], [zeitVon(d, l.b) + 1, null]);
  }
  return punkte;
}

// kurze Lücken schätzen: Mittel der 5 zeitlich nächsten echten Werte (links und rechts gesucht)
function geschaetzt(d) {
  const punkte = [];
  for (const l of luecken(d)) {
    if (l.laenge > MAX_INTERPOLATION) continue;
    punkte.push([zeitVon(d, l.a), d.co2[l.a]]);
    for (let i = l.a + 1; i < l.b; i++) {
      const nachbarn = [];
      for (let abstand = 1; nachbarn.length < NACHBARN && abstand < 200; abstand++) {
        for (const j of [i - abstand, i + abstand]) {
          if (nachbarn.length < NACHBARN && j >= 0 && j < d.co2.length && d.co2[j] != null) nachbarn.push(d.co2[j]);
        }
      }
      punkte.push([zeitVon(d, i), nachbarn.reduce((s, v) => s + v, 0) / nachbarn.length]);
    }
    punkte.push([zeitVon(d, l.b), d.co2[l.b]], [zeitVon(d, l.b) + 1, null]);
  }
  return punkte;
}

const linie = (name, data, farbe, art = 'solid', breite = 1.6) => ({
  type: 'line', name, data, showSymbol: false, connectNulls: false, sampling: undefined,
  lineStyle: { width: breite, color: farbe, type: art }, itemStyle: { color: farbe },
});

// zeichnet die gewählte Ampel (und optional eine zweite) neu
export function zeichne({ haupt, vergleich, t, modus }) {
  const reihen = [];
  const h = linie(haupt.name, echteWerte(haupt.daten), FARBE.ink);
  h.markArea = { silent: true, data: BAENDER };
  h.markLine = { symbol: 'none', silent: true, data: markLinien(t) };
  reihen.push(h);
  if (modus === 'interpoliert') {
    reihen.push(linie('geschätzt (Mittel der 5 nächsten Werte)', geschaetzt(haupt.daten), FARBE.akzent, 'dotted', 2.2));
    reihen.push(linie('Lücke über 2 Std.', striche(haupt.daten, MAX_INTERPOLATION), FARBE.luecke, 'dashed', 1.2));
  } else {
    reihen.push(linie('Lücke (keine Messung)', striche(haupt.daten), FARBE.luecke, 'dashed', 1.2));
  }
  if (vergleich) reihen.push(linie(vergleich.name, echteWerte(vergleich.daten), FARBE.vergleich, 'solid', 1.4));
  chart.setOption({ series: reihen }, { replaceMerge: ['series'] });
}

export function setzeStand(t) {
  chart.setOption({ series: [{ markLine: { symbol: 'none', silent: true, data: markLinien(t) } }] });
}

export function zeigeBereich(a, b) {
  chart.dispatchAction({ type: 'dataZoom', startValue: a, endValue: b });
}

// Zeitbereich, den das Diagramm gerade zeigt (Werte am linken und rechten Rand)
export function sichtbar() {
  return [
    chart.convertFromPixel({ xAxisIndex: 0 }, RAND.links),
    chart.convertFromPixel({ xAxisIndex: 0 }, chart.getWidth() - RAND.rechts),
  ];
}

/* ---------- Kennzahlen für einen Zeitraum ---------- */
export function statistik(d, von, bis) {
  const i0 = Math.max(0, Math.ceil((von - d.start) / d.schritt));
  const i1 = Math.min(d.co2.length, Math.ceil((bis - d.start) / d.schritt));
  const slots = Math.max(0, Math.round((bis - von) / d.schritt));
  let n = 0, summe = 0, max = null, ueber1000 = 0, ueber2000 = 0;
  for (let i = i0; i < i1; i++) {
    const v = d.co2[i];
    if (v == null) continue;
    n++; summe += v;
    if (max == null || v > max) max = v;
    if (v >= 1000) ueber1000++;
    if (v > 2000) ueber2000++;
  }
  return {
    n, mittel: n ? Math.round(summe / n) : null, max,
    anteil1000: n ? ueber1000 / n : null, anteil2000: n ? ueber2000 / n : null,
    abdeckung: slots ? n / slots : 0,
  };
}
