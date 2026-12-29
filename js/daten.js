/*
 * Daten laden, gemeinsamer Zustand und Statusberechnung.
 * Zeiten: Die Serverzeit der Ampeln ist deutsche Ortszeit ohne Zeitzone. Sie wird überall
 * wie UTC behandelt (Date.UTC / getUTC… / ECharts useUTC), damit nichts verschoben wird.
 */
export const STUNDE = 3600e3;
export const TAG = 24 * STUNDE;

// Leitwerte des Umweltbundesamts (UBA 2008) für CO2 in der Innenraumluft
export const STUFEN = [
  { klasse: 'gruen', wort: 'Grün', bewertung: 'hygienisch unbedenklich' },
  { klasse: 'gelb', wort: 'Gelb', bewertung: 'hygienisch auffällig, lüften' },
  { klasse: 'rot', wort: 'Rot', bewertung: 'hygienisch inakzeptabel, sofort lüften' },
];
export const stufe = (v) => STUFEN[v < 1000 ? 0 : v <= 2000 ? 1 : 2];
export const FARBE = { gruen: '#5DBB7E', gelb: '#F2C14E', rot: '#E8736C', leer: '#9AA5AE' };

export const state = {
  meta: null, ueb: null, klima: null, plan: null,
  sensoren: new Map(),   // id -> Metadaten aus meta.json
  raeume: new Map(),     // Raum-id -> Raum aus raeume.json
  gebaeude: new Map(),   // Gebäude-id -> Gebäude
  ort: new Map(),        // Sensor-id -> { raum, position }
  letzter: new Map(),    // Sensor-id -> Int32Array: Index der letzten Stunde mit Messwert
  cache: new Map(),      // Sensor-id -> 15-Minuten-Daten
  t: null, start: null, ende: null, standard: null,
  auswahl: null, vergleich: null,
  zeitraum: 'woche', luecken: 'gestrichelt', etage: null, ansicht3d: false,
};

/* ---------- Formatierung ---------- */
const WT_KURZ = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];
export const zw = (n) => String(n).padStart(2, '0');
export const fmtDatum = (ms, mitTag = true) => {
  const d = new Date(ms);
  return (mitTag ? WT_KURZ[d.getUTCDay()] + ', ' : '') + `${zw(d.getUTCDate())}.${zw(d.getUTCMonth() + 1)}.${d.getUTCFullYear()}`;
};
export const fmtZeit = (ms) => { const d = new Date(ms); return `${zw(d.getUTCHours())}:${zw(d.getUTCMinutes())}`; };
export const fmtVoll = (ms) => `${fmtDatum(ms)}, ${fmtZeit(ms)} Uhr`;
export const fmtZahl = (n) => Number(n).toLocaleString('de-DE');
export const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
export const stundenBeginn = (ms) => Math.floor(ms / STUNDE) * STUNDE;
export const tagBeginn = (ms) => Math.floor(ms / TAG) * TAG;
export const etagenName = (e) => (e === 0 ? 'EG' : `${e}. OG`);
export const wochentag = (ms) => WT_KURZ[new Date(ms).getUTCDay()];

// Dauer seit dem letzten Messwert, z. B. "3 Std.", "9 Tagen", "14 Monaten"
export function dauerText(stunden) {
  if (stunden < 48) return `${stunden} Std.`;
  const tage = Math.floor(stunden / 24);
  if (tage < 60) return `${tage} Tagen`;
  const monate = Math.floor(tage / 30.44);
  if (monate < 24) return `${monate} Monaten`;
  return `${Math.floor(monate / 12)} Jahren`;
}

/* ---------- Laden ---------- */
const json = (pfad) => fetch(pfad).then((r) => { if (!r.ok) throw new Error(pfad); return r.json(); });

export async function ladeAlles() {
  const [meta, ueb, klima, plan] = await Promise.all([
    json('data/meta.json'), json('data/uebersicht.json'), json('data/klima.json'), json('data/raeume.json'),
  ]);
  Object.assign(state, { meta, ueb, klima, plan });
  meta.sensoren.forEach((s) => state.sensoren.set(s.id, s));
  plan.raeume.forEach((r) => state.raeume.set(r.id, { ...r, sensoren: [] }));
  plan.gebaeude.forEach((g) => state.gebaeude.set(g.id, g));
  for (const [id, o] of Object.entries(plan.sensoren)) {
    if (!state.sensoren.has(id)) continue;
    state.ort.set(id, o);
    state.raeume.get(o.raum).sensoren.push(id);
  }
  const laenge = ueb.werte[ueb.sensoren[0]].length;
  state.start = ueb.start;
  state.ende = ueb.start + (laenge - 1) * ueb.schritt;
  state.standard = stundenBeginn(meta.standardZeit);
  berechneLetzteWerte();
}

// 15-Minuten-Werte einer Ampel, erst beim ersten Anklicken geladen und dann gemerkt
export async function ladeVerlauf(id) {
  if (!state.cache.has(id)) state.cache.set(id, await json(`data/sensoren/${id}.json`));
  return state.cache.get(id);
}

/* ---------- Werte zum Zeitpunkt ---------- */
export const stundenIndex = (t) => Math.floor((t - state.ueb.start) / state.ueb.schritt);

function ausReihe(reihe, t) {
  const i = stundenIndex(t);
  return reihe && i >= 0 && i < reihe.length ? reihe[i] : null;
}
export const stundenwert = (id, t) => ausReihe(state.ueb.werte[id], t);
export const temperatur = (id, t) => ausReihe(state.klima.temp[id], t);
export const feuchte = (id, t) => ausReihe(state.klima.feuchte[id], t);

// Für jede Ampel einmal vorberechnen, wann sie zuletzt gemessen hat (schnell beim Zeitregler)
function berechneLetzteWerte() {
  for (const id of state.ueb.sensoren) {
    const reihe = state.ueb.werte[id];
    const letzter = new Int32Array(reihe.length);
    let j = -1;
    for (let k = 0; k < reihe.length; k++) {
      if (reihe[k] != null) j = k;
      letzter[k] = j;
    }
    state.letzter.set(id, letzter);
  }
}

// Zeitumstellung Ende März: Die Stunde von 02:00 bis 03:00 Uhr gibt es in der Serverzeit nicht
function istSprungStunde(ms) {
  const d = new Date(ms);
  return d.getUTCMonth() === 2 && d.getUTCDay() === 0 && d.getUTCDate() >= 25 && d.getUTCHours() === 2;
}

// Status einer Ampel zum Zeitpunkt t: Wert und Stufe, Alarm oder noch nicht in Betrieb
export function status(id, t) {
  const wert = stundenwert(id, t);
  if (wert != null) {
    const st = stufe(wert);
    return { klasse: st.klasse, wort: st.wort, wert, text: st.bewertung, aktiv: true };
  }
  const i = stundenIndex(t);
  const j = i > 0 ? state.letzter.get(id)[Math.min(i, state.letzter.get(id).length) - 1] : -1;
  if (j < 0) return { klasse: 'leer', wort: 'noch keine Daten', text: 'Die Ampel hat zu diesem Zeitpunkt noch nicht gemessen' };
  const letzterWert = state.ueb.start + j * state.ueb.schritt;
  if (istSprungStunde(t)) {
    return { klasse: 'leer', wort: 'keine Daten', umstellung: true, letzterWert, text: 'Stunde fällt wegen der Zeitumstellung aus' };
  }
  // Alarm: In der ganzen Stunde kam kein Messwert, die Ampel hat aber vorher schon gesendet
  return {
    klasse: 'leer', wort: 'keine Daten', alarm: true, seit: dauerText(i - j),
    letzterWert, text: 'seit über 60 Minuten kein Messwert',
  };
}

// Raum: Bei mehreren Sensoren zählt der höchste aktuelle Wert (vorsichtige Einstufung)
export function raumStatus(raumId, t) {
  const raum = state.raeume.get(raumId);
  let sensor = null, wert = null;   // sensor: die Ampel, von der der höchste Wert stammt
  for (const id of raum.sensoren) {
    const v = stundenwert(id, t);
    if (v != null && (wert == null || v > wert)) { sensor = id; wert = v; }
  }
  if (wert == null) return { klasse: 'leer', wert: null, sensor: null };
  return { klasse: stufe(wert).klasse, wert, sensor };
}

// Wie viele Werte wurden im Zeitraum [von, bis) bereinigt (physikalisch unmöglich oder Ausreißer)?
export function verworfenImBereich(id, von, bis) {
  const i0 = stundenIndex(von), i1 = stundenIndex(bis);
  let n = 0;
  for (const [i, anzahl] of state.ueb.verworfen[id] || []) if (i >= i0 && i < i1) n += anzahl;
  return n;
}

/* ---------- Namen ---------- */
export function ortVon(id) {
  const o = state.ort.get(id);
  if (!o) return null;
  const raum = state.raeume.get(o.raum);
  return { ...o, raum, gebaeude: state.gebaeude.get(raum.gebaeude) };
}
export function sensorName(id) {
  const o = ortVon(id);
  if (!o) return id;
  return o.raum.sensoren.length > 1 ? `${o.raum.name}, ${o.position}` : o.raum.name;
}
export function ortText(id) {
  const o = ortVon(id);
  return o ? `${o.gebaeude.name}, ${etagenName(o.raum.etage)}, ${o.raum.art}` : 'ohne Raumzuordnung';
}
