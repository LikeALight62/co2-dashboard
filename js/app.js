'use strict';
/*
 * CO2-Ampeln HfT, Dashboard (Projektarbeit 3), Stand für das Kolloquium.
 * Verbindet die Bausteine: Zeitregler, Kacheln, Empfehlung, Sensorinfos, Karte und Verlauf.
 *   daten.js   Daten laden, Zustand, Status und Alarm
 *   karte.js   2D/3D-Karte mit MapLibre
 *   verlauf.js CO2-Verlauf mit ECharts, Lücken, Vergleich, Kennzahlen
 *   heatmap.js Wochenmuster: CO2 nach Wochentag und Uhrzeit
 */
import {
  state, STUNDE, TAG, stufe, status, raumStatus, stundenwert, temperatur, feuchte, verworfenImBereich,
  ladeAlles, ladeVerlauf, sensorName, ortText, ortVon, etagenName, fmtDatum, fmtZeit, fmtVoll, fmtZahl,
  esc, zw, stundenBeginn, tagBeginn,
} from './daten.js';
import { initKarte, aktualisiereKarte, setze3D, zeigeRaum } from './karte.js';
import { initVerlauf, zeichne, setzeStand, zeigeBereich, sichtbar, statistik } from './verlauf.js';
import { initHeatmap, berechne, zeichneHeatmap, zusammenfassung, raumZeitraum, letzteStunde, legende } from './heatmap.js';

const $ = (id) => document.getElementById(id);
let ladeNr = 0;
let programmZoom = false;
let verlaufBereit = false;
const hm = { metrik: 'mittel', vorgabe: 'gesamt', von: null, bis: null };

/* ---------- Zeitraum für Verlauf und Kennzahlen ---------- */
function zeitraumGrenzen(art, t) {
  const tag = tagBeginn(t);
  if (art === 'b1') return [tag + 8 * STUNDE, tag + 11 * STUNDE];
  if (art === 'b2') return [tag + 11 * STUNDE, tag + 14 * STUNDE];
  if (art === 'b3') return [tag + 14 * STUNDE, tag + 17 * STUNDE];
  if (art === 'tag') return [tag, tag + TAG];
  const montag = tag - ((new Date(tag).getUTCDay() + 6) % 7) * TAG;   // Woche von Montag bis Sonntag
  return [montag, montag + 7 * TAG];
}

function wendeZeitraumAn() {
  const [a, b] = zeitraumGrenzen(state.zeitraum === 'eigen' ? 'woche' : state.zeitraum, state.t);
  if (state.zeitraum === 'eigen') state.zeitraum = 'woche';
  programmZoom = true;
  zeigeBereich(a, b);
  setTimeout(() => { programmZoom = false; }, 0);
  knoepfe('zeitraeume', 'z', state.zeitraum);
  renderKennzahlen([a, b]);
}

// nach jedem Zoomen: Kennzahlen für den sichtbaren Bereich; eigenes Zoomen = eigener Ausschnitt
function beiZoom(bereich) {
  if (!programmZoom && state.zeitraum !== 'eigen') {
    const [a, b] = zeitraumGrenzen(state.zeitraum, state.t);
    if (Math.abs(bereich[0] - a) > 30 * 60e3 || Math.abs(bereich[1] - b) > 30 * 60e3) {
      state.zeitraum = 'eigen';
      knoepfe('zeitraeume', 'z', null);
    }
  }
  renderKennzahlen(bereich);
}

function knoepfe(gruppe, attr, wert) {
  for (const k of $(gruppe).querySelectorAll('button')) k.classList.toggle('aktiv', k.dataset[attr] === String(wert));
}

/* ---------- Zeitregler ---------- */
const isoTag = (ms) => { const d = new Date(ms); return `${d.getUTCFullYear()}-${zw(d.getUTCMonth() + 1)}-${zw(d.getUTCDate())}`; };

function setzeZeit(ms) {
  const alterTag = state.t == null ? null : tagBeginn(state.t);
  const altesJahr = state.t == null ? null : new Date(state.t).getUTCFullYear();
  state.t = Math.min(Math.max(stundenBeginn(ms), state.start), state.ende);
  const stunde = new Date(state.t).getUTCHours();
  $('datum').value = isoTag(state.t);
  $('stunde').value = stunde;
  $('stundeText').textContent = `${zw(stunde)} Uhr`;
  $('zeitText').textContent = fmtVoll(state.t);
  $('standHinweis').textContent = `Werte = Stundenmittel ${fmtZeit(state.t)} bis ${fmtZeit(state.t + STUNDE)} Uhr`;
  renderListe();
  renderEmpfehlung();
  renderSensor();
  aktualisiereKarte();
  if (hm.vorgabe === 'jahr' && new Date(state.t).getUTCFullYear() !== altesJahr) renderHeatmap();
  if (!verlaufBereit) return;
  setzeStand(state.t);
  const [a, b] = sichtbar();
  // anderer Tag: Zeitraum neu anlegen; eigener Ausschnitt bleibt, solange der Stand darin liegt
  if ((state.zeitraum !== 'eigen' && tagBeginn(state.t) !== alterTag) || state.t < a || state.t > b) wendeZeitraumAn();
}

function zeitAusRegler() {
  const tag = $('datum').value;   // "JJJJ-MM-TT", leer bei ungültiger Eingabe
  if (!tag) return;
  const [j, m, d] = tag.split('-').map(Number);
  setzeZeit(Date.UTC(j, m - 1, d, Number($('stunde').value)));
}

/* ---------- Kacheln, gruppiert nach Gebäude und Etage ---------- */
function renderListe() {
  const t = state.t;
  const gruppen = new Map();
  const sortiert = [...state.sensoren.keys()].sort((x, y) => {
    const ox = ortVon(x), oy = ortVon(y);
    return (ox ? ox.raum.id : 'z' + x).localeCompare(oy ? oy.raum.id : 'z' + y) || x.localeCompare(y);
  });
  const z = { gruen: 0, gelb: 0, rot: 0, leer: 0 };
  let alarme = 0;
  for (const id of sortiert) {
    const o = ortVon(id);
    const schluessel = o ? `${o.gebaeude.name}, ${etagenName(o.raum.etage)}` : 'Ohne Raumzuordnung';
    const st = status(id, t);
    z[st.klasse]++;
    if (st.alarm) alarme++;
    if (!gruppen.has(schluessel)) gruppen.set(schluessel, []);
    const wert = st.wert != null ? `${fmtZahl(st.wert)}<small> ppm</small>` : '–';
    const zeile = st.alarm ? `keine Daten seit ${st.seit}` : st.wort;
    const klassen = ['kachel', st.klasse, st.alarm ? 'alarm' : '', id === state.auswahl ? 'aktiv' : '', id === state.vergleich ? 'vergleich' : ''].join(' ');
    gruppen.get(schluessel).push(`<button type="button" class="${klassen}" data-id="${esc(id)}"
      aria-label="${esc(sensorName(id))}: ${esc(zeile)}${st.wert != null ? `, ${st.wert} ppm` : ''}">
      <span class="k-name">${esc(o ? o.raum.name : id)}</span><span class="k-wert">${wert}</span>
      <span class="k-status">${esc(zeile)}</span><span class="k-id">${esc(id)}${o && o.raum.sensoren.length > 1 ? `, ${esc(o.position)}` : ''}</span></button>`);
  }
  $('kacheln').innerHTML = [...gruppen].map(([name, kacheln]) =>
    `<p class="gruppe">${esc(name)}</p><div class="gruppe-raster">${kacheln.join('')}</div>`).join('');
  const n = state.sensoren.size;
  $('listeTitel').textContent = `${n - z.leer} von ${n} Ampeln mit Messwert`;
  $('listeInfo').textContent = `${z.rot} rot · ${z.gelb} gelb · ${z.gruen} grün · ${z.leer} ohne Daten`;
  $('alarm').hidden = alarme === 0;
  $('alarmText').textContent = `${alarme} ${alarme === 1 ? 'Ampel' : 'Ampeln'} ohne Daten`;
}

/* ---------- Empfehlung: welcher Raum hat gerade die beste Luft? ---------- */
function renderEmpfehlung() {
  const raeume = [...state.raeume.values()].filter((r) => r.sensoren.length);
  const aktiv = raeume.map((r) => ({ r, st: raumStatus(r.id, state.t) })).filter((x) => x.st.wert != null)
    .sort((a, b) => a.st.wert - b.st.wert);
  $('empfehlungText').textContent = aktiv.length
    ? `${aktiv.length} von ${raeume.length} Räumen liefern zu diesem Zeitpunkt Messwerte. Sortiert nach dem niedrigsten CO2-Wert.`
    : 'Zu diesem Zeitpunkt liefert kein Raum Messwerte.';
  const eintrag = (x, platz) => {
    const g = state.gebaeude.get(x.r.gebaeude);
    return `<li><span class="e-platz">${platz}.</span>
      <span class="e-name">${esc(x.r.name)}<span class="e-ort">${esc(x.r.art)}, ${esc(g.name)}, ${etagenName(x.r.etage)}</span></span>
      <span class="e-wert"><span class="punkt ${x.st.klasse}"></span> ${fmtZahl(x.st.wert)} ppm</span>
      <span><button type="button" data-zeigen="${esc(x.st.sensor)}">Anzeigen</button>
      <button type="button" data-vergleich="${esc(x.st.sensor)}">Vergleichen</button></span></li>`;
  };
  $('empfehlung').innerHTML = aktiv.slice(0, 3).map((x, i) => eintrag(x, i + 1)).join('');
  const schlecht = aktiv.length > 3 ? aktiv.at(-1) : null;
  $('meiden').innerHTML = schlecht
    ? `Meiden: <b>${esc(schlecht.r.name)}</b> mit ${fmtZahl(schlecht.st.wert)} ppm (${stufe(schlecht.st.wert).wort}). <button type="button" data-zeigen="${esc(schlecht.st.sensor)}">Anzeigen</button>`
    : '';
}

/* ---------- Ausgewählter Sensor mit Metadaten ---------- */
function renderSensor() {
  const id = state.auswahl;
  if (!id) return;
  const s = state.sensoren.get(id);
  const o = ortVon(id);
  const st = status(id, state.t);
  $('sensorName').textContent = sensorName(id);
  $('sensorOrt').textContent = ortText(id);

  const box = $('sensorStatus');
  box.className = `status-gross ${st.klasse}${st.alarm ? ' alarm' : ''}`;
  const wert = st.wert != null ? `<span class="sg-wert">${fmtZahl(st.wert)}<span style="font-size:15px;font-weight:600"> ppm</span></span>` : '';
  let zeile = st.text;
  if (st.wert != null) zeile = `${st.text}, Stundenmittel ${fmtZeit(state.t)} bis ${fmtZeit(state.t + STUNDE)} Uhr`;
  if (st.alarm) zeile = `seit ${st.seit}, letzter Messwert ${fmtDatum(st.letzterWert)}, ${zw(new Date(st.letzterWert).getUTCHours())} Uhr`;
  box.innerHTML = `<span class="punkt ${st.klasse}" style="width:18px;height:18px"></span>${wert}
    <span class="sg-text"><b>${esc(st.alarm ? 'Keine Daten' : st.wort)}</b>${esc(zeile)}</span>`;

  const temp = temperatur(id, state.t), hum = feuchte(id, state.t);
  const signal = st.aktiv ? 'in dieser Stunde' : st.letzterWert != null ? `${fmtDatum(st.letzterWert)}, ${zw(new Date(st.letzterWert).getUTCHours())} Uhr` : 'noch keins';
  const zeilen = [
    ['Sensor', id + (o && o.raum.sensoren.length > 1 ? `, ${o.position}` : '')],
    ['Misst', s.misst.join(', ')],
    ['Temperatur', temp != null ? `${fmtZahl(temp)} °C` : 'keine Daten'],
    ['Luftfeuchte', hum != null ? `${fmtZahl(hum)} %` : 'keine Daten'],
    ['Status', st.aktiv ? 'aktiv' : st.alarm ? `ausgefallen, keine Daten seit ${st.seit}` : st.umstellung ? 'Stunde entfällt (Zeitumstellung)' : 'noch nicht in Betrieb'],
    ['Letztes Signal', signal],
    ['Messintervall', `ca. ${Math.max(1, Math.round(s.intervallSek / 60))} Min.`],
    ['Messzeitraum', `${fmtDatum(s.von, false)} bis ${fmtDatum(s.bis, false)}`],
    ['Bereinigt', `${fmtZahl(s.unmoeglich)} unmöglich, ${fmtZahl(s.ausreisser)} Ausreißer von ${fmtZahl(s.rohwerte)} Rohwerten`],
  ];
  $('sensorDaten').innerHTML = zeilen.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('');

  const andere = o ? o.raum.sensoren.filter((x) => x !== id) : [];
  $('nachbarn').innerHTML = andere.length
    ? `Weitere Sensoren in diesem Raum: ${andere.map((x) => `<button type="button" data-zeigen="${esc(x)}">${esc(sensorName(x))} (${esc(x)})</button>`).join(' ')}`
    : '';
}

/* ---------- Verlauf und Kennzahlen ---------- */
async function renderVerlauf() {
  const nr = ++ladeNr;
  const [d1, d2] = await Promise.all([ladeVerlauf(state.auswahl), state.vergleich ? ladeVerlauf(state.vergleich) : null]);
  if (nr !== ladeNr) return;   // inzwischen etwas anderes gewählt
  zeichne({
    haupt: { name: sensorName(state.auswahl), daten: d1 },
    vergleich: d2 ? { name: sensorName(state.vergleich), daten: d2 } : null,
    t: state.t, modus: state.luecken,
  });
  verlaufBereit = true;
  if (state.zeitraum === 'eigen') renderKennzahlen(sichtbar());
  else wendeZeitraumAn();
}

const prozent = (x) => (x == null ? '–' : `${Math.round(x * 100)} %`);

function renderKennzahlen([von, bis]) {
  if (!state.auswahl || !state.cache.has(state.auswahl)) return;
  $('zeitraumText').textContent = `${state.zeitraum === 'eigen' ? 'Eigener Ausschnitt' : 'Zeitraum'}: ${fmtVoll(von)} bis ${fmtVoll(bis)}`;
  const spalten = [{ id: state.auswahl, klasse: '' }];
  if (state.vergleich && state.cache.has(state.vergleich)) spalten.push({ id: state.vergleich, klasse: 'v-name' });
  const werte = spalten.map((sp) => ({ ...sp, s: statistik(state.cache.get(sp.id), von, bis), aus: verworfenImBereich(sp.id, von, bis) }));
  const zeile = (titel, f) => `<tr><th>${titel}</th>${werte.map((w) => `<td>${f(w)}</td>`).join('')}</tr>`;
  $('kennzahlen').innerHTML =
    `<tr><th></th>${werte.map((w) => `<th class="${w.klasse}">${esc(sensorName(w.id))}</th>`).join('')}</tr>` +
    zeile('Durchschnitt', (w) => (w.s.mittel == null ? 'keine Daten' : `${fmtZahl(w.s.mittel)} ppm (${stufe(w.s.mittel).wort})`)) +
    zeile('Höchstwert', (w) => (w.s.max == null ? '–' : `${fmtZahl(w.s.max)} ppm`)) +
    zeile('Zeit ab 1000 ppm', (w) => prozent(w.s.anteil1000)) +
    zeile('Zeit über 2000 ppm', (w) => prozent(w.s.anteil2000)) +
    zeile('Messabdeckung', (w) => prozent(w.s.abdeckung)) +
    zeile('Ausreißer bereinigt', (w) => fmtZahl(w.aus));
  const aus = werte[0].aus;
  $('badge').textContent = `${fmtZahl(aus)} ${aus === 1 ? 'Ausreißer' : 'Ausreißer'} bereinigt`;
}

/* ---------- Wochenmuster (Heatmap) ---------- */
// alle Sensoren im Raum der Ampel (bei zwei Sensoren zählt je Stunde der höhere Wert)
const raumSensoren = (id) => state.ort.get(id) ? state.raeume.get(state.ort.get(id).raum).sensoren : [id];
const raumTitel = (id) => { const o = state.ort.get(id); return o ? state.raeume.get(o.raum).name : id; };

function heatmapZeitraum(ids) {
  if (hm.vorgabe === 'gesamt') {
    const [a, b] = raumZeitraum(ids);
    return [tagBeginn(a), tagBeginn(b) + TAG];
  }
  if (hm.vorgabe === 'jahr') {
    const j = new Date(state.t).getUTCFullYear();
    return [Date.UTC(j, 0, 1), Date.UTC(j + 1, 0, 1)];
  }
  return [hm.von, hm.bis];
}

function renderHeatmap() {
  if (!state.auswahl) return;
  const ids = raumSensoren(state.auswahl);
  const vgl = state.vergleich ? raumSensoren(state.vergleich) : null;
  const gleicherRaum = vgl && vgl.every((id) => ids.includes(id));
  const differenzMoeglich = vgl && !gleicherRaum;
  if (hm.metrik === 'differenz' && !differenzMoeglich) hm.metrik = 'mittel';
  const knopf = $('hmMetrik').querySelector('[data-m="differenz"]');
  knopf.disabled = !differenzMoeglich;
  knopf.title = differenzMoeglich ? `Unterschied zu ${raumTitel(state.vergleich)}` : 'Erst einen Vergleichsraum in einem anderen Raum beim Verlauf wählen';
  knoepfe('hmMetrik', 'm', hm.metrik);
  knoepfe('hmVorgabe', 'p', hm.vorgabe);

  const [von, bis] = heatmapZeitraum(ids);
  hm.von = von; hm.bis = bis;
  $('hmVon').value = isoTag(von);
  $('hmBis').value = isoTag(bis - TAG);
  const erg = berechne(ids, differenzMoeglich ? vgl : null, von, bis);
  zeichneHeatmap(erg, hm.metrik);

  $('hmRaum').textContent = raumTitel(state.auswahl) + (ids.length > 1 ? ' (2 Sensoren)' : '') +
    (hm.metrik === 'differenz' ? ` gegen ${raumTitel(state.vergleich)}` : '');
  const g = erg.gesamt;
  $('hmText').textContent = g.moeglich
    ? `Ausgewertet: ${fmtDatum(erg.von, false)} bis ${fmtDatum(erg.bis - STUNDE, false)}, ${fmtZahl(g.n)} von ${fmtZahl(g.moeglich)} Stunden mit Messwert (${Math.round((g.n / g.moeglich) * 100)} %). Jedes Feld fasst alle Stunden dieses Wochentags und dieser Uhrzeit zusammen.`
    : 'In diesem Zeitraum hat der Raum keine Messwerte. Bitte einen anderen Zeitraum wählen.';

  const leg = legende(hm.metrik);
  $('hmLegTitel').textContent = leg.titel;
  $('hmLegende').innerHTML = leg.stufen.map((st) => `<li><span class="hm-feld" style="background:${st.farbe}"></span>${esc(st.text)}</li>`).join('');
  $('hmLegHinweis').textContent = leg.hinweis;

  const z = g.n ? zusammenfassung(erg) : null;
  $('hmAuswertung').innerHTML = z
    ? (hm.metrik === 'differenz'
      ? `<div><b>Unterschied im Mittel</b>${z.differenz ? `${z.differenz.mittel > 0 ? '+' : ''}${fmtZahl(Math.round(z.differenz.mittel))} ppm gegenüber ${esc(raumTitel(state.vergleich))}, aus ${fmtZahl(z.differenz.n)} gemeinsamen Stunden` : 'Die beiden Räume haben im Zeitraum keine gemeinsamen Messstunden.'}</div>`
      : '') +
      `<div><b>Höchster Durchschnitt</b>${esc(z.spitze)}</div>` +
      (z.haeufig ? `<div><b>Am häufigsten auffällig</b>${esc(z.haeufig)}</div>` : '') +
      `<div><b>Mo bis Fr, 8 bis 18 Uhr</b>${esc(z.vorlesung)}</div>` +
      `<div><b>Übrige Zeit</b>${esc(z.rest)}</div>`
    : '';
}

// Klick auf ein Feld: jüngsten passenden Tag im Verlauf zeigen
function beiHeatmapKlick(w, h) {
  const t = letzteStunde(raumSensoren(state.auswahl), w, h);
  if (t == null) return;
  state.zeitraum = 'tag';
  setzeZeit(t);
  if (verlaufBereit) wendeZeitraumAn();
  document.querySelector('.verlauf-panel').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

/* ---------- Auswahl ---------- */
function waehle(id) {
  if (!state.sensoren.has(id)) return;
  state.auswahl = id;
  if (state.vergleich === id) state.vergleich = null;
  state.etage = state.ansicht3d ? state.etage : null;   // 2D folgt der Etage der gewählten Ampel
  renderListe();
  renderSensor();
  renderEtagen();
  renderVergleichsListe();
  aktualisiereKarte();
  const o = state.ort.get(id);
  if (o) zeigeRaum(o.raum);
  renderVerlauf();
  renderHeatmap();
}

function vergleicheMit(id) {
  state.vergleich = id && id !== state.auswahl ? id : null;
  $('vergleich').value = state.vergleich || '';
  renderListe();
  renderVerlauf();
  renderHeatmap();
}

function renderVergleichsListe() {
  const ids = [...state.sensoren.keys()].filter((id) => id !== state.auswahl)
    .sort((a, b) => sensorName(a).localeCompare(sensorName(b), 'de'));
  $('vergleich').innerHTML = '<option value="">keinem Raum</option>' +
    ids.map((id) => `<option value="${esc(id)}">${esc(sensorName(id))} (${esc(id)})</option>`).join('');
  $('vergleich').value = state.vergleich || '';
}

function interessantesterSensor(t) {
  // höchster Wert unter den Ampeln, die in den letzten 7 Tagen zu mindestens 80 % Daten geliefert haben
  let best = null, bestWert = -1;
  for (const id of state.sensoren.keys()) {
    const wert = stundenwert(id, t);
    if (wert == null) continue;
    let n = 0;
    for (let k = 0; k < 168; k++) if (stundenwert(id, t - k * STUNDE) != null) n++;
    if (n / 168 >= 0.8 && wert > bestWert) { best = id; bestWert = wert; }
  }
  return best || [...state.sensoren.keys()].find((id) => stundenwert(id, t) != null) || [...state.sensoren.keys()][0];
}

/* ---------- Karte: Ansicht und Etagen ---------- */
function renderEtagen() {
  const max = Math.max(...state.plan.gebaeude.map((g) => g.etagen));
  const knoepfe = [`<button type="button" data-e="alle" ${state.ansicht3d ? '' : 'disabled title="In 2D wird immer eine Etage gezeigt"'}>Alle</button>`];
  for (let e = 0; e < max; e++) knoepfe.push(`<button type="button" data-e="${e}">${etagenName(e)}</button>`);
  $('etagen').innerHTML = knoepfe.join('');
  const aktiv = state.etage !== null ? String(state.etage)
    : state.ansicht3d ? 'alle' : String(state.raeume.get(state.ort.get(state.auswahl)?.raum)?.etage ?? 0);
  for (const k of $('etagen').querySelectorAll('button')) k.classList.toggle('aktiv', k.dataset.e === aktiv);
}

/* ---------- Start ---------- */
function verbinde() {
  $('datum').min = isoTag(state.start);
  $('datum').max = isoTag(state.ende);
  $('datum').addEventListener('change', zeitAusRegler);
  $('stunde').addEventListener('input', zeitAusRegler);
  $('zurueck').addEventListener('click', () => setzeZeit(state.standard));

  document.body.addEventListener('click', (e) => {
    const k = e.target.closest('[data-id], [data-zeigen], [data-vergleich]');
    if (!k) return;
    if (k.dataset.vergleich) vergleicheMit(k.dataset.vergleich);
    else waehle(k.dataset.id || k.dataset.zeigen);
  });
  $('vergleich').addEventListener('change', (e) => vergleicheMit(e.target.value));

  $('zeitraeume').addEventListener('click', (e) => {
    const k = e.target.closest('button');
    if (!k) return;
    state.zeitraum = k.dataset.z;
    wendeZeitraumAn();
  });
  $('lueckenModus').addEventListener('click', (e) => {
    const k = e.target.closest('button');
    if (!k) return;
    state.luecken = k.dataset.m;
    knoepfe('lueckenModus', 'm', state.luecken);
    const bereich = sichtbar();
    renderVerlauf().then(() => { programmZoom = true; zeigeBereich(...bereich); setTimeout(() => { programmZoom = false; }, 0); });
  });

  $('ansicht2d').addEventListener('click', () => schalteAnsicht(false));
  $('ansicht3d').addEventListener('click', () => schalteAnsicht(true));
  $('etagen').addEventListener('click', (e) => {
    const k = e.target.closest('button');
    if (!k || k.disabled) return;
    state.etage = k.dataset.e === 'alle' ? null : Number(k.dataset.e);
    renderEtagen();
    aktualisiereKarte();
  });

  $('hmMetrik').addEventListener('click', (e) => {
    const k = e.target.closest('button');
    if (!k || k.disabled) return;
    hm.metrik = k.dataset.m;
    renderHeatmap();
  });
  $('hmVorgabe').addEventListener('click', (e) => {
    const k = e.target.closest('button');
    if (!k) return;
    hm.vorgabe = k.dataset.p;
    renderHeatmap();
  });
  const ausEingabe = () => {
    const a = $('hmVon').value, b = $('hmBis').value;
    if (!a || !b) return;
    const [j1, m1, d1] = a.split('-').map(Number);
    const [j2, m2, d2] = b.split('-').map(Number);
    const von = Date.UTC(j1, m1 - 1, d1), bis = Date.UTC(j2, m2 - 1, d2) + TAG;
    if (bis <= von) return;
    Object.assign(hm, { vorgabe: 'eigen', von, bis });
    renderHeatmap();
  };
  $('hmVon').addEventListener('change', ausEingabe);
  $('hmBis').addEventListener('change', ausEingabe);
  $('hmVon').min = $('hmBis').min = isoTag(state.start);
  $('hmVon').max = $('hmBis').max = isoTag(state.ende);

  $('ubaKnopf').addEventListener('click', () => {
    const offen = $('ubaInfo').hidden;
    $('ubaInfo').hidden = !offen;
    $('ubaKnopf').setAttribute('aria-expanded', String(offen));
  });
}

function schalteAnsicht(an3d) {
  $('ansicht2d').classList.toggle('aktiv', !an3d);
  $('ansicht3d').classList.toggle('aktiv', an3d);
  setze3D(an3d);
  renderEtagen();
}

async function start() {
  try {
    await ladeAlles();
  } catch (err) {
    console.error(err);
    $('fussText').textContent = 'Daten konnten nicht geladen werden. Bitte über einen Webserver öffnen (siehe README), nicht per Doppelklick.';
    return;
  }
  $('planHinweis').textContent = `${state.plan.hinweis} Klick auf einen Raum wählt seine Ampel.`;
  $('fussText').textContent =
    `Datenbasis: CSV-Export der HfT-CO2-Ampeln, ${state.sensoren.size} Ampeln, ${fmtDatum(state.start, false)} bis ${fmtDatum(state.ende, false)}. ` +
    'Ampelstufen nach UBA (2008). Alarm, wenn eine Ampel eine volle Stunde lang keinen Messwert schickt. Karte: © OpenStreetMap-Mitwirkende.';

  verbinde();
  initVerlauf($('verlauf'), beiZoom);
  initHeatmap($('heatmap'), beiHeatmapKlick);
  state.t = null;
  state.auswahl = interessantesterSensor(state.standard);
  setzeZeit(state.standard);
  waehle(state.auswahl);
  try {
    await initKarte($('karte'), waehle);
    aktualisiereKarte();
  } catch (err) {
    console.error(err);
    $('karte').innerHTML = '<p class="karte-hinweis">Die Karte braucht WebGL und konnte in diesem Browser nicht gestartet werden.</p>';
  }
}

start();
