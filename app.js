'use strict';
// Kegelabend erfassen und abrechnen.
// Alle Daten liegen im localStorage des Geräts. Bei Änderungen APP_VERSION und CACHE in sw.js hochzählen.

const APP_VERSION = '15';
const SPEICHER_KEY = 'kegelabend-daten';
const SCHEMA = 8;
const SCHNELL_ANZAHL = 3;   // so viele Ereignisse stehen als Direktknopf in der Spielerzeile

// ---------- Daten ----------

// Seit Schema 3 in der Grundausstattung; ältere Speicherstände bekommen sie per Migration.
const NEUE_EREIGNISSE = [
  { id: 'hinterholz', name: 'Hinterholz', symbol: '🪵', preis: 0, aktiv: true },
  { id: 'durchlaeufer', name: 'Durchläufer', symbol: '➡️', preis: 0, aktiv: true },
];

// Regeln eines Spiels für die Punkte-Erfassung
const SPIEL_STANDARD = { wuerfe: 3, runden: 1, zaehlart: 'summe', eingabe: 'wurf', wertung: 'hoch' };
const STANDARD_VORLAGEN = [
  { name: 'In die Vollen' },
  { name: 'Abräumen' },
  { name: 'Hohe Hausnummer', zaehlart: 'hausnummer' },
  { name: 'Niedrige Hausnummer', zaehlart: 'hausnummer', wertung: 'niedrig' },
  { name: 'Tannenbaum', wuerfe: 1 },
  { name: 'Fuchsjagd' },
  { name: 'Kegelbillard' },
  { name: 'Elfern' },
].map((v) => ({ ...SPIEL_STANDARD, ...v }));

// Sonderstrafe: freier Grund und Betrag, wird wie ein Ereignis gezählt
const SONDER = { id: 'sonder', name: 'Sonderstrafe', symbol: '✍️', preis: 0, aktiv: false };

// Seit Schema 6 in der Grundausstattung
const KLINGEL = { id: 'klingel', name: 'Klingel', symbol: '🔔', preis: 0, aktiv: true };

function standardDaten() {
  return {
    schema: SCHEMA,
    verein: '',                // Vereinsname, wird in der App eingetragen
    logo: '',                  // Vereinslogo als Daten-URL, nur auf dem Gerät
    farbe: '',                 // Vereinsfarbe (#rrggbb), leer = Grundfarbe
    kasse: { betrag: 0, datum: '' },   // Kassenstand (Cent) an einem Tag; spätere Abende kommen dazu
    mitglieder: [],            // {id, name, aktiv}
    ereignisse: [              // {id, name, symbol, preis (Cent), aktiv}
      { id: 'pumpe', name: 'Pumpe', symbol: 'X', preis: 20, aktiv: true },
      { id: 'neuner', name: 'Alle Neune', symbol: '🎳', preis: 0, aktiv: true },
      { id: 'kranz', name: 'Kranz', symbol: '👑', preis: 0, aktiv: true },
      ...NEUE_EREIGNISSE,
      KLINGEL,
    ],
    spielPreise: { gewonnen: 0, verloren: 50 },   // Cent pro Spiel
    startgebuehr: 0,           // Cent pro Person und Abend (Bahn), wird beim Abendstart in den Abend übernommen
    spielVorlagen: STANDARD_VORLAGEN.map((v) => ({ ...v })),   // {name, wuerfe, runden, zaehlart, eingabe, wertung}
    kranzPunkte: 15,           // Holz für einen Kranz beim Würfe-Erfassen
    wuerfeProDurchgang: 3,     // nach so vielen Einzelwürfen ist der Nächste dran
    scoreAutoBuchen: true,     // beim Punkte-Erfassen: eine 9 bucht automatisch Alle Neune
    abende: [],                // {id, datum, erstellt, teilnehmer[], buchungen[], spiele[], abgeschlossen}
    aktuellerAbend: null,
    letzteSicherung: null,
  };
}

function migrieren(d) {
  const s = standardDaten();
  if (!d || typeof d !== 'object') return s;
  for (const k of Object.keys(s)) if (d[k] === undefined) d[k] = s[k];
  // Schema 3: neue Standard-Ereignisse ergänzen, falls es sie (auch unter gleichem Namen) noch nicht gibt
  if ((d.schema || 1) < 3) {
    for (const neu of NEUE_EREIGNISSE) {
      const da = d.ereignisse.some((e) => e.id === neu.id || e.name.toLowerCase() === neu.name.toLowerCase());
      if (!da) d.ereignisse.push({ ...neu });
    }
  }
  // Schema 4: Spielvorlagen von Namen zu Objekten mit Regeln
  if ((d.schema || 1) < 4) {
    d.spielVorlagen = (d.spielVorlagen || []).map((v) => (typeof v === 'string'
      ? { ...SPIEL_STANDARD, ...(STANDARD_VORLAGEN.find((s) => s.name === v) || {}), name: v }
      : v));
  }
  // Schema 5: Pumpe wird als X dargestellt (nur wenn noch das alte Zeichen gesetzt ist)
  if ((d.schema || 1) < 5) {
    const pumpe = d.ereignisse.find((e) => e.id === 'pumpe');
    if (pumpe && pumpe.symbol === '💨') pumpe.symbol = 'X';
  }
  // Schema 6: Klingel ergänzen; Punkte pro Spiel abgelöst durch Würfe des Abends
  if ((d.schema || 1) < 6) {
    if (!d.ereignisse.some((e) => e.id === KLINGEL.id || e.name.toLowerCase() === 'klingel')) d.ereignisse.push({ ...KLINGEL });
    for (const a of d.abende) delete a.laufendesSpiel;
  }
  // Schema 8: Bezahlt-Haken je Abend (a.bezahlt = {id: true}); schon beendete Abende gelten als bezahlt
  if ((d.schema || 1) < 8) {
    for (const a of d.abende) {
      if (a.bezahlt) continue;
      a.bezahlt = {};
      if (a.abgeschlossen) for (const [id, z] of auswerten([a])) if (z.betrag) a.bezahlt[id] = true;
    }
  }
  // Schema 7: Logo, Vereinsfarbe, Kassenstand (Vorgaben oben ergänzt), Sitzreihenfolge je Abend (a.reihe, optional)
  d.schema = SCHEMA;
  return d;
}

function laden() {
  try {
    const roh = localStorage.getItem(SPEICHER_KEY);
    if (roh) return migrieren(JSON.parse(roh));
  } catch (e) { console.warn('Laden fehlgeschlagen', e); }
  return standardDaten();
}

function speichern() {
  try {
    localStorage.setItem(SPEICHER_KEY, JSON.stringify(daten));
  } catch (e) {
    console.warn(e);
    hinweis('⚠️ Speichern fehlgeschlagen!');
  }
}

let daten = laden();

// Zustand der Oberfläche (wird nicht gespeichert)
const ui = {
  ansicht: 'abend',
  startAuswahl: null,     // Set der Mitglieder-IDs beim Abendstart
  startDatum: null,
  blatt: null,            // {art:'spieler', id} | {art:'teilnehmer'}
  spiel: null,            // {name, erg:{id:'g'|'v'|'n'}}
  verlaufAlle: false,
  abrechnungAbend: null,
  statJahr: 'alle',
};

// ---------- Hilfsfunktionen ----------

const $ = (sel, wurzel = document) => wurzel.querySelector(sel);
const neueId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const euroFmt = new Intl.NumberFormat('de-DE', { style: 'currency', currency: 'EUR' });
const euro = (cent) => euroFmt.format((cent || 0) / 100);
const preisText = (cent) => ((cent || 0) / 100).toFixed(2).replace('.', ',');

function parseEuro(text) {
  const n = parseFloat(String(text).replace(/[^\d,.-]/g, '').replace(',', '.'));
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) : 0;
}

function heute() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function datumKurz(iso) {
  const [j, m, t] = iso.split('-');
  return `${t}.${m}.${j}`;
}
function datumLang(iso) {
  return new Date(iso + 'T12:00:00').toLocaleDateString('de-DE', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
}
const uhrzeit = (ms) => new Date(ms).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });

const mitglied = (id) => daten.mitglieder.find((m) => m.id === id);
const mitgliedName = (id) => mitglied(id)?.name ?? '(gelöscht)';
const ereignis = (id) => (id === SONDER.id ? SONDER : daten.ereignisse.find((e) => e.id === id));
const vorlage = (name) => daten.spielVorlagen.find((v) => v.name === name);
const abendById = (id) => daten.abende.find((a) => a.id === id);
const aktuellerAbend = () => abendById(daten.aktuellerAbend) || null;
const nachName = (a, b) => mitgliedName(a).localeCompare(mitgliedName(b), 'de');
const abendeAbsteigend = () => [...daten.abende].sort((x, y) => y.datum.localeCompare(x.datum) || y.erstellt - x.erstellt);

function vibrieren() {
  try { navigator.vibrate?.(25); } catch (e) { /* egal */ }
}

// Zählt Ereignisse, Spiele und Beträge pro Person über die gegebenen Abende.
function auswerten(abende) {
  const r = new Map();
  const zeile = (id) => {
    if (!r.has(id)) r.set(id, leereZeile());
    return r.get(id);
  };
  for (const a of abende) {
    for (const t of a.teilnehmer) {
      const z = zeile(t);
      z.abende.add(a.id);
      z.start += a.startgebuehr || 0;
      z.betrag += a.startgebuehr || 0;
    }
    for (const b of a.buchungen) {
      const z = zeile(b.mitglied);
      z.ereignisse[b.ereignis] = (z.ereignisse[b.ereignis] || 0) + 1;
      z.betrag += b.preis;
    }
    for (const w of a.wuerfe || []) {
      const z = zeile(w.mitglied);
      z.holz += w.p;
      z.holzAbende.add(a.id);
      if (!w.summe) { z.wurfAnzahl++; z.holzEinzeln += w.p; }
    }
    for (const s of a.spiele) {
      for (const id of s.gewonnen) { const z = zeile(id); z.gewonnen++; z.betrag += s.preisGewonnen; }
      for (const id of s.verloren) { const z = zeile(id); z.verloren++; z.betrag += s.preisVerloren; }
    }
  }
  return r;
}
// Funktionsdeklaration, damit die Migration sie schon beim Laden nutzen kann
function leereZeile() {
  return {
    ereignisse: {}, gewonnen: 0, verloren: 0, betrag: 0, start: 0, abende: new Set(),
    holz: 0, wurfAnzahl: 0, holzEinzeln: 0, holzAbende: new Set(),
  };
}

// Ereignisse, die in den Abenden vorkommen, in der eingestellten Reihenfolge.
function benutzteEreignisse(abende) {
  const benutzt = new Set(abende.flatMap((a) => a.buchungen.map((b) => b.ereignis)));
  return [...daten.ereignisse, SONDER].filter((e) => benutzt.has(e.id));
}
const kasse = (ausw) => [...ausw.values()].reduce((s, z) => s + z.betrag, 0);
// Bezahlte bzw. offene Beträge eines Abends
// bezahltSumme: alles Bezahlte; kassenSumme: davon ohne Startgebühr (die geht an die Bahn, nicht in die Vereinskasse)
const bezahltSumme = (a, ausw = auswerten([a])) => [...ausw].reduce((s, [id, z]) => s + (a.bezahlt?.[id] ? z.betrag : 0), 0);
const kassenSumme = (a, ausw = auswerten([a])) => [...ausw].reduce((s, [id, z]) => s + (a.bezahlt?.[id] ? z.betrag - z.start : 0), 0);
const kassenAbende = () => daten.abende.filter((a) => !daten.kasse.datum || a.datum > daten.kasse.datum);
// Vereinskasse: eingetragener Stand plus alles, was an späteren Abenden bezahlt wurde
const kassenstand = () => daten.kasse.betrag + kassenAbende().reduce((s, a) => s + kassenSumme(a), 0);
const offenGesamt = () => daten.abende.reduce((s, a) => s + kasse(auswerten([a])) - bezahltSumme(a), 0);
// Sicherung fällig, wenn seit der letzten Sicherung ein Abend beendet wurde
const sicherungFaellig = () => daten.abende.some((a) => a.abgeschlossen && (a.beendet || 0) > Math.max(daten.letzteSicherung || 0, daten.sicherungSpaeter || 0));

// ---------- Kurzer Hinweis ----------

let hinweisTimer;
function hinweis(text, knopf) {
  const h = $('#hinweis');
  h.innerHTML = `<span>${esc(text)}</span>` + (knopf ? `<button type="button">${esc(knopf.text)}</button>` : '');
  if (knopf) h.querySelector('button').onclick = () => { h.hidden = true; knopf.tun(); };
  h.hidden = false;
  clearTimeout(hinweisTimer);
  hinweisTimer = setTimeout(() => { h.hidden = true; }, knopf ? 6000 : 2500);
}

// ---------- Logo und Vereinsfarbe ----------

const GRUNDFARBE = '#1f4d3a';

// Farbe heller (anteil > 0) oder dunkler (anteil < 0) machen
function farbeMischen(hex, anteil) {
  const n = parseInt(hex.slice(1), 16);
  const ziel = anteil > 0 ? 255 : 0;
  const k = (v) => Math.round(v + (ziel - v) * Math.abs(anteil));
  return '#' + [n >> 16, (n >> 8) & 255, n & 255].map((v) => k(v).toString(16).padStart(2, '0')).join('');
}

// Helligkeit 0..1, damit weiße Schrift auf der Vereinsfarbe lesbar bleibt
const helligkeit = (hex) => { const n = parseInt(hex.slice(1), 16); return (0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255; };

const dunkelModus = matchMedia('(prefers-color-scheme: dark)');
dunkelModus.addEventListener?.('change', () => farbeAnwenden());

// Leuchtende Fassung einer Farbe: hellster Kanal auf 225 (aus Logo-Grün wird Neongrün, nicht ganz grell)
function leuchtfarbe(hex) {
  const n = parseInt(hex.slice(1), 16);
  const k = [n >> 16, (n >> 8) & 255, n & 255];
  const f = 225 / Math.max(1, ...k);
  return '#' + k.map((v) => Math.round(v * f).toString(16).padStart(2, '0')).join('');
}

// Vereinsfarbe als Grund- und Akzentfarbe; Schrift darauf schwarz oder weiß je nach Helligkeit
function farbeAnwenden() {
  const stil = document.documentElement.style;
  const meta = document.querySelector('meta[name="theme-color"]');
  const namen = ['--gruen', '--gruen-hell', '--akzent', '--akzent-text', '--auf-gruen'];
  if (!/^#[0-9a-f]{6}$/i.test(daten.farbe || '')) {
    namen.forEach((n) => stil.removeProperty(n));
    meta.content = GRUNDFARBE;
    return;
  }
  const neon = leuchtfarbe(daten.farbe);
  const dunkel = dunkelModus.matches;
  // Im hellen Modus Schrift in kräftig dunkler Fassung, im dunklen Modus leuchtend
  let schrift = neon;
  if (!dunkel) for (let i = 0; i < 8 && helligkeit(schrift) > 0.4; i++) schrift = farbeMischen(schrift, -0.15);
  stil.setProperty('--gruen', neon);
  stil.setProperty('--auf-gruen', helligkeit(neon) > 0.5 ? '#111' : '#fff');
  stil.setProperty('--gruen-hell', schrift);
  stil.setProperty('--akzent', neon);
  stil.setProperty('--akzent-text', schrift);
  meta.content = neon;
}

// Logo verkleinern (max. 256 px), als Daten-URL speichern, Farbe aus dem Bild ableiten
function logoEinlesen(datei) {
  const url = URL.createObjectURL(datei);
  const bild = new Image();
  bild.onload = () => {
    const mass = Math.min(1, 256 / Math.max(bild.width, bild.height));
    const c = document.createElement('canvas');
    c.width = Math.round(bild.width * mass);
    c.height = Math.round(bild.height * mass);
    const ctx = c.getContext('2d');
    ctx.drawImage(bild, 0, 0, c.width, c.height);
    URL.revokeObjectURL(url);
    daten.logo = c.toDataURL('image/png');
    if (daten.logo.length > 400000) daten.logo = c.toDataURL('image/jpeg', 0.85);
    daten.farbe = bildFarbe(ctx, c.width, c.height) || daten.farbe;
    speichern();
    zeichnen();
    hinweis('Logo übernommen');
  };
  bild.onerror = () => { URL.revokeObjectURL(url); alert('Dieses Bild kann nicht gelesen werden.'); };
  bild.src = url;
}

// Kräftigste häufige Farbe des Bildes: bunte Pixel nach Farbton bündeln, größte Gruppe mitteln
function bildFarbe(ctx, b, h) {
  const px = ctx.getImageData(0, 0, b, h).data;
  const gruppen = new Map();
  for (let i = 0; i < px.length; i += 16) {
    const [r, g, bl, al] = [px[i], px[i + 1], px[i + 2], px[i + 3]];
    const max = Math.max(r, g, bl), min = Math.min(r, g, bl);
    if (al < 128 || max < 50 || max - min < 40) continue;   // durchsichtig, dunkel oder grau
    let ton = max === r ? (g - bl) / (max - min) : max === g ? 2 + (bl - r) / (max - min) : 4 + (r - g) / (max - min);
    const k = Math.round(((ton * 60 + 360) % 360) / 30);
    const gr = gruppen.get(k) || { n: 0, r: 0, g: 0, b: 0 };
    gr.n++; gr.r += r; gr.g += g; gr.b += bl;
    gruppen.set(k, gr);
  }
  const best = [...gruppen.values()].sort((x, y) => y.n - x.n)[0];
  if (!best) return '';
  return '#' + [best.r, best.g, best.b].map((v) => Math.round(v / best.n).toString(16).padStart(2, '0')).join('');
}

// ---------- Zeichnen ----------

function zeichnen() {
  document.querySelectorAll('.reiter button').forEach((b) => b.classList.toggle('aktiv', b.dataset.ziel === ui.ansicht));
  $('#vereinsname').textContent = daten.verein || 'Kegelabend';
  farbeAnwenden();
  const logo = $('#vereinslogo');
  logo.hidden = !daten.logo;
  if (daten.logo && logo.getAttribute('src') !== daten.logo) logo.src = daten.logo;
  // iPhone/iPad übernimmt beim „Zum Home-Bildschirm“ dieses Bild als Symbol; Android nimmt das Symbol aus dem Manifest
  const touch = document.querySelector('link[rel="apple-touch-icon"]');
  const touchZiel = daten.logo || 'icon-192.png';
  if (touch.getAttribute('href') !== touchZiel) touch.setAttribute('href', touchZiel);
  document.title = daten.verein || 'Kegelabend';
  const ansichten = { abend: ansichtAbend, abrechnung: ansichtAbrechnung, statistik: ansichtStatistik, einstellungen: ansichtEinstellungen };
  $('#inhalt').innerHTML = ansichten[ui.ansicht]();
  const laufend = aktuellerAbend();
  const leiste = ui.ansicht === 'abend' && !!laufend;
  $('#aktionsleiste').hidden = !leiste;
  if (leiste) {
    $('#aktionsleiste').innerHTML = `
      <button class="knopf haupt" data-aktion="wurf-oeffnen">🎯 Würfe</button>
      <button class="knopf" data-aktion="spiel-neu">🏁 Spiel</button>
      <button class="knopf" data-aktion="teilnehmer-oeffnen" aria-label="Person dazunehmen">＋</button>`;
  }
  document.body.classList.toggle('mit-aktion', leiste);
  if (ui.blatt) blattZeichnen();
  if (ui.spiel) spielZeichnen();
  if ($('#dlg-score').open) wurfZeichnen();
  bildschirmWachHalten();
}

// ----- Ansicht: Abend -----

function ansichtAbend() {
  const a = aktuellerAbend();
  return a ? laufenderAbend(a) : abendStart();
}

function abendStart() {
  const aktive = daten.mitglieder.filter((m) => m.aktiv).sort((x, y) => x.name.localeCompare(y.name, 'de'));
  if (!ui.startAuswahl) ui.startAuswahl = new Set(aktive.map((m) => m.id));
  const gewaehlt = aktive.filter((m) => ui.startAuswahl.has(m.id)).length;
  const offen = offenGesamt();
  const kassenKarte = (daten.kasse.datum || daten.kasse.betrag ? `
  <section class="karte kassenkarte">
    <span>💰 Vereinskasse</span><b>${euro(kassenstand())}</b>
  </section>` : '') + (offen > 0 ? `
  <button class="karte kassenkarte offen" data-aktion="offen-zeigen">
    <span>⏳ Noch nicht bezahlt</span><b>${euro(offen)}</b>
  </button>` : '') + (sicherungFaellig() ? `
  <section class="karte erinnerung">
    <p><b>💾 Abend beendet – jetzt sichern?</b><br><span class="leise">Die Daten liegen nur auf diesem Gerät. Schick die Sicherung z. B. per WhatsApp an dich selbst.</span></p>
    <div class="zeile">
      <button class="knopf haupt" data-aktion="export">📤 Sicherung senden</button>
      <button class="knopf" data-aktion="sicherung-spaeter">Später</button>
    </div>
  </section>` : '');
  return `
  ${daten.logo ? `<img class="logo-gross" src="${daten.logo}" alt="">` : ''}
  ${kassenKarte}
  <section class="karte">
    <h2>Neuer Kegelabend</h2>
    <label class="feld"><span>Datum</span>
      <input type="date" value="${esc(ui.startDatum || heute())}" data-aendern="start-datum">
    </label>
    ${aktive.length ? `
      <p class="leise">Wer ist heute dabei? Antippen zum An- oder Abwählen.</p>
      <div class="chips">
        ${aktive.map((m) => `<button class="chip ${ui.startAuswahl.has(m.id) ? 'an' : ''}" data-aktion="start-wahl" data-id="${m.id}">${esc(m.name)}</button>`).join('')}
      </div>` : `<p class="leer">Noch keine Mitglieder angelegt.<br>Trag unten den ersten Namen ein.</p>`}
    <div class="zeile abstand">
      <input type="text" id="neu-name-start" placeholder="Neues Mitglied" enterkeyhint="done" autocomplete="off" data-enter="mitglied-neu-start" style="flex:1">
      <button class="knopf" data-aktion="mitglied-neu-start">Hinzufügen</button>
    </div>
    <button class="knopf haupt breit abstand" data-aktion="abend-starten" ${gewaehlt ? '' : 'disabled'}>
      Abend starten (${gewaehlt} ${gewaehlt === 1 ? 'Person' : 'Personen'})
    </button>
  </section>`;
}

function laufenderAbend(a) {
  const ausw = auswerten([a]);
  const schnell = daten.ereignisse.filter((e) => e.aktiv).slice(0, SCHNELL_ANZAHL);
  const zeilen = sitzReihe(a).map((id) => {
    const z = ausw.get(id) || leereZeile();
    const direkt = (aktion, extra, symbol, n, text, klasse = '') => `
      <button class="direkt ${klasse}" data-aktion="${aktion}" data-id="${id}" ${extra} aria-label="${esc(text)} für ${esc(mitgliedName(id))}">
        <span class="symbol">${symbol}</span>
        <span class="anzahl ${n ? '' : 'null'}">${n || 0}</span>
      </button>`;
    return `
      <div class="spielerzeile">
        <button class="wer" data-aktion="spieler-oeffnen" data-id="${id}">
          <span class="name">${esc(mitgliedName(id))}</span>
          <span class="werte"><span class="holz">🎯 ${z.holz}</span><span class="betrag">${euro(z.betrag)}</span></span>
        </button>
        <div class="knopfreihe">
          ${schnell.map((e) => direkt('schnell-buchen', `data-ereignis="${e.id}"`, esc(e.symbol), z.ereignisse[e.id], e.name)).join('')}
          ${direkt('schnell-spiel', 'data-art="g"', '🏆', z.gewonnen, 'Spiel gewonnen', 'sieg')}
          ${direkt('schnell-spiel', 'data-art="v"', '👎', z.verloren, 'Spiel verloren', 'niederlage')}
          <button class="direkt mehr" data-aktion="spieler-oeffnen" data-id="${id}" aria-label="Alles für ${esc(mitgliedName(id))}">⋯</button>
        </div>
      </div>`;
  }).join('');

  const eintraege = [
    ...a.buchungen.map((b) => {
      const e = ereignis(b.ereignis);
      const was = b.ereignis === SONDER.id ? `${esc(b.grund)} (${euro(b.preis)})` : esc(e?.name ?? '?');
      return { typ: 'buchung', id: b.id, zeit: b.zeit, text: `${e?.symbol ?? ''} <b>${esc(mitgliedName(b.mitglied))}</b>: ${was}` };
    }),
    ...a.spiele.map((s) => (s.einzeln ? {
      typ: 'spiel', id: s.id, zeit: s.zeit,
      text: s.gewonnen.length ? `🏆 <b>${esc(mitgliedName(s.gewonnen[0]))}</b>: Spiel gewonnen` : `👎 <b>${esc(mitgliedName(s.verloren[0]))}</b>: Spiel verloren`,
    } : {
      typ: 'spiel', id: s.id, zeit: s.zeit,
      text: `${s.punkte ? '🎯' : '🏁'} <b>${esc(s.name || 'Spiel')}</b> – 🏆 ${esc(s.gewonnen.map((id) => mitPunkten(s, id)).join(', ') || '–')} · 👎 ${esc(s.verloren.map((id) => mitPunkten(s, id)).join(', ') || '–')}`,
    })),
  ].sort((x, y) => y.zeit - x.zeit);
  const sichtbar = ui.verlaufAlle ? eintraege : eintraege.slice(0, 12);

  return `
  <div class="abendkopf">
    <div class="datum">${esc(datumLang(a.datum))}</div>
    <div class="leise">${a.teilnehmer.length} dabei · ${((n) => `${n} ${n === 1 ? 'Spiel' : 'Spiele'} · `)(a.spiele.filter((x) => !x.einzeln).length)}heute ${euro(kasse(ausw))}</div>
  </div>
  <div class="spielerliste">${zeilen}</div>

  <section class="karte abstand">
    <h3 style="margin-top:0">Verlauf</h3>
    ${eintraege.length ? `
      <ul class="verlauf">
        ${sichtbar.map((v) => `
          <li>
            <span class="zeit">${uhrzeit(v.zeit)}</span>
            <span class="was">${v.text}</span>
            <button class="weg" data-aktion="eintrag-weg" data-typ="${v.typ}" data-id="${v.id}" aria-label="Eintrag löschen">✕</button>
          </li>`).join('')}
      </ul>
      ${eintraege.length > sichtbar.length ? `<button class="knopf breit abstand" data-aktion="verlauf-alle">Alle ${eintraege.length} Einträge zeigen</button>` : ''}
    ` : '<p class="leise">Noch nichts gebucht.</p>'}
  </section>

  <button class="knopf breit" data-aktion="ansicht" data-ziel="abrechnung">💶 Zur Abrechnung</button>`;
}

// ----- Blatt: Buchen für eine Person / Teilnehmer hinzufügen -----

function blattZeichnen() {
  const a = aktuellerAbend();
  const dlg = $('#dlg-spieler');
  if (!a || !ui.blatt) { if (dlg.open) dlg.close(); return; }
  const ziel = $('#dlg-spieler-inhalt');

  if (ui.blatt.art === 'teilnehmer') {
    const fehlend = daten.mitglieder.filter((m) => m.aktiv && !a.teilnehmer.includes(m.id)).sort((x, y) => x.name.localeCompare(y.name, 'de'));
    ziel.innerHTML = `
      <div class="blatt-kopf"><h2>Wer kommt dazu?</h2><button class="zu" data-aktion="blatt-zu" aria-label="Schließen">✕</button></div>
      <div class="blatt-koerper">
        ${fehlend.length ? `<div class="chips">${fehlend.map((m) => `<button class="chip" data-aktion="teilnehmer-dazu" data-id="${m.id}">${esc(m.name)}</button>`).join('')}</div>`
          : '<p class="leise">Alle Mitglieder sind schon dabei.</p>'}
        <div class="zeile abstand">
          <input type="text" id="neu-name-abend" placeholder="Neues Mitglied oder Gast" enterkeyhint="done" autocomplete="off" data-enter="mitglied-neu-abend" style="flex:1">
          <button class="knopf" data-aktion="mitglied-neu-abend">Hinzufügen</button>
        </div>
      </div>`;
    return;
  }

  const id = ui.blatt.id;
  const z = auswerten([a]).get(id) || leereZeile();
  const evs = daten.ereignisse.filter((e) => e.aktiv);
  const hatEintraege = (z.betrag - z.start) || z.gewonnen || z.verloren || z.holz || Object.keys(z.ereignisse).length;
  const vorschlaege = sonderVorschlaege();
  ziel.innerHTML = `
    <div class="blatt-kopf">
      <div><h2>${esc(mitgliedName(id))}</h2><div class="leise">bisher ${euro(z.betrag)}</div></div>
      <button class="zu" data-aktion="blatt-zu" aria-label="Schließen">✕</button>
    </div>
    <div class="blatt-koerper">
      <p class="leise">Tippen = eins dazu. <b>Gedrückt halten und ziehen</b> = Reihenfolge ändern; die ersten ${SCHNELL_ANZAHL} stehen als Knopf in der Zeile.</p>
      <div class="ereignisliste sortierbar">
        ${evs.map((e, i) => `
          <div class="ereignis ${i < SCHNELL_ANZAHL ? 'oben' : ''}" data-sort-id="${e.id}">
            <button class="plus" data-aktion="buchen" data-ereignis="${e.id}">
              <span class="symbol">${esc(e.symbol)}</span>
              <span class="bez">${esc(e.name)}<span class="preis">${e.preis ? euro(e.preis) : 'kostenlos'}${i < SCHNELL_ANZAHL ? ' · <span class="marke">in der Zeile</span>' : ''}</span></span>
              <span class="anzahl">${z.ereignisse[e.id] || 0}</span>
            </button>
            <button class="minus" data-aktion="buchung-minus" data-ereignis="${e.id}" ${z.ereignisse[e.id] ? '' : 'disabled'} aria-label="${esc(e.name)} eins weniger">−</button>
          </div>`).join('')}
      </div>
      ${evs.length ? '' : '<p class="leer">Keine Ereignisse aktiv. Lege welche unter Einstellungen an.</p>'}
      <div class="ereignisliste abstand">
        ${[['g', '🏆', 'Spiel gewonnen', daten.spielPreise.gewonnen, z.gewonnen], ['v', '👎', 'Spiel verloren', daten.spielPreise.verloren, z.verloren]].map(([art, sym, text, preis, n]) => `
          <div class="ereignis">
            <button class="plus" data-aktion="blatt-spiel" data-art="${art}">
              <span class="symbol">${sym}</span>
              <span class="bez">${text}<span class="preis">${preis ? euro(preis) : 'kostenlos'}</span></span>
              <span class="anzahl">${n}</span>
            </button>
            <button class="minus" data-aktion="spiel-minus" data-art="${art}" ${n ? '' : 'disabled'} aria-label="${text} eins weniger">−</button>
          </div>`).join('')}
      </div>
      <div class="sonder abstand">
        <p class="schritt">✍️ Sonderstrafe</p>
        ${vorschlaege.length ? `<div class="chips wischreihe">${vorschlaege.map((v) => `<button class="chip" data-aktion="sonder-vorschlag" data-grund="${esc(v.grund)}" data-preis="${v.preis}">${esc(v.grund)} · ${euro(v.preis)}</button>`).join('')}</div>` : ''}
        <input type="text" id="sonder-grund" class="abstand-klein" placeholder="Wofür? z. B. Handy am Tisch" autocomplete="off">
        <div class="zeile abstand-klein">
          <input type="text" id="sonder-betrag" inputmode="decimal" placeholder="Betrag in €" autocomplete="off" style="flex:1">
          <button class="knopf haupt" data-aktion="sonder-buchen">Buchen</button>
        </div>
        ${a.buchungen.filter((b) => b.mitglied === id && b.ereignis === SONDER.id).map((b) => `
          <div class="sonder-eintrag"><span>${esc(b.grund)}</span><b>${euro(b.preis)}</b>
            <button class="weg" data-aktion="eintrag-weg" data-typ="buchung" data-id="${b.id}" aria-label="Sonderstrafe löschen">✕</button></div>`).join('')}
      </div>
      ${hatEintraege ? '' : `<button class="knopf gefahr breit abstand" data-aktion="teilnehmer-raus">Heute doch nicht dabei</button>`}
    </div>`;
}

// ----- Blatt: Spielergebnis -----

function spielZeichnen() {
  const a = aktuellerAbend();
  const dlg = $('#dlg-spiel');
  if (!a || !ui.spiel) { if (dlg.open) dlg.close(); return; }
  const s = ui.spiel;
  const vorlagen = daten.spielVorlagen.map((v) => v.name);
  const namen = [...new Set(daten.abende.flatMap((x) => x.spiele.map((sp) => sp.name)).filter(Boolean))]
    .filter((n) => !vorlagen.includes(n)).sort((x, y) => x.localeCompare(y, 'de'));
  const eigenerName = vorlagen.includes(s.name) ? '' : s.name;
  // Meistgespielte zuerst (über alle Abende), sonst eingestellte Reihenfolge
  const gespielt = new Map();
  for (const x of daten.abende) for (const sp of x.spiele) if (!sp.einzeln && sp.name) gespielt.set(sp.name, (gespielt.get(sp.name) || 0) + 1);
  const reihe = vorlagen.map((n, i) => [n, i]).sort((x, y) => (gespielt.get(y[0]) || 0) - (gespielt.get(x[0]) || 0) || x[1] - y[1]).map(([n]) => n);
  const eigenesOffen = s.eigen || !!eigenerName;
  const zaehl = { g: 0, v: 0 };
  for (const w of Object.values(s.erg)) if (w in zaehl) zaehl[w]++;
  const p = daten.spielPreise;
  const seg = (id, wert, text) => `<button class="${wert} ${s.erg[id] === wert ? 'an' : ''}" data-aktion="spiel-setzen" data-id="${id}" data-wert="${wert}">${text}</button>`;

  const altePos = $('#dlg-spiel-inhalt .wischreihe')?.scrollLeft || 0;
  $('#dlg-spiel-inhalt').innerHTML = `
    <div class="blatt-kopf"><h2>Spiel eintragen</h2><button class="zu" data-aktion="spiel-zu" aria-label="Schließen">✕</button></div>
    <div class="blatt-koerper">
      <div class="schritt-zeile">
        <p class="schritt">1. Welches Spiel? <span class="leise">(seitlich wischen)</span></p>
        <button class="knopf wuerfel ${s.gewuerfelt ? 'rollt' : ''}" data-aktion="spiel-zufall" ${reihe.length ? '' : 'disabled'} aria-label="Spiel per Zufall auswählen" title="Spiel per Zufall"><span>🎲</span> Zufall</button>
      </div>
      <div class="chips wischreihe">
        ${reihe.map((n) => `<button class="chip ${s.name === n ? 'an' : ''}" data-aktion="spiel-vorlage" data-name="${esc(n)}">${esc(n)}</button>`).join('')}
        <button class="chip ${eigenesOffen ? 'an' : ''}" data-aktion="spiel-eigen">✏️ Anderes</button>
      </div>
      ${eigenesOffen ? `<input type="text" id="spiel-name" class="abstand-klein" list="spielnamen" value="${esc(eigenerName)}" placeholder="Name des Spiels eintippen" autocomplete="off">` : ''}
      <datalist id="spielnamen">${namen.map((n) => `<option value="${esc(n)}">`).join('')}</datalist>
      <p class="schritt">2. Wer hat gewonnen, wer verloren?</p>
      ${sitzReihe(a).map((id) => `
        <div class="ergebniszeile">
          <span class="name">${esc(mitgliedName(id))}</span>
          <div class="segment">${seg(id, 'g', '🏆')}${seg(id, 'v', '👎')}${seg(id, 'n', '–')}</div>
        </div>`).join('')}
      <div class="zeile abstand">
        <button class="knopf" data-aktion="spiel-rest" data-wert="v">Rest 👎 verloren</button>
        <button class="knopf" data-aktion="spiel-rest" data-wert="g">Rest 🏆 gewonnen</button>
      </div>
      <p class="leise">Gewonnen ${euro(p.gewonnen)}, verloren ${euro(p.verloren)} pro Spiel. „–“ = hat nicht mitgespielt.</p>
      <button class="knopf haupt breit" data-aktion="spiel-speichern" ${zaehl.g + zaehl.v ? '' : 'disabled'}>
        Speichern (🏆 ${zaehl.g} · 👎 ${zaehl.v})
      </button>
    </div>`;
  // Wischreihe nicht springen lassen, gewähltes Spiel aber immer ins Bild holen
  const reiheEl = $('#dlg-spiel-inhalt .wischreihe');
  if (reiheEl) {
    reiheEl.scrollLeft = altePos;
    const an = reiheEl.querySelector('.chip.an');
    if (an) {
      const l = an.offsetLeft - reiheEl.offsetLeft, r = l + an.offsetWidth;
      if (l < reiheEl.scrollLeft + 16) reiheEl.scrollLeft = l - 16;
      else if (r > reiheEl.scrollLeft + reiheEl.clientWidth - 16) reiheEl.scrollLeft = r - reiheEl.clientWidth + 16;
    }
  }
}

// ----- Würfe des Abends (Holz) -----

const mitPunkten = (s, id) => (s.punkte ? `${mitgliedName(id)} (${s.punkte[id] ?? 0})` : mitgliedName(id));

// Sondertasten im Zahlenfeld: Punkte und das Ereignis, das sie immer buchen
const WURF_TASTEN = {
  kranz: { ereignis: 'kranz', symbol: '👑', text: 'Kranz' },
  pumpe: { ereignis: 'pumpe', symbol: 'X', text: 'Pumpe' },
  durchlaeufer: { ereignis: 'durchlaeufer', symbol: '➡️', text: 'Durchläufer' },
};
// Zeichen einer Sondertaste: das in den Einstellungen gesetzte Symbol des Ereignisses
const tastenSymbol = (art) => ereignis(WURF_TASTEN[art].ereignis)?.symbol || WURF_TASTEN[art].symbol;
const wurfSymbol = (w) => (w.art ? tastenSymbol(w.art) : w.p);

// Sitz- und Wurfreihenfolge des Abends: gespeicherte Reihenfolge, neue Teilnehmer hinten (alphabetisch)
function sitzReihe(a) {
  const gemerkt = (a.reihe || []).filter((id) => a.teilnehmer.includes(id));
  return [...gemerkt, ...a.teilnehmer.filter((id) => !gemerkt.includes(id)).sort(nachName)];
}
const wurfReihe = sitzReihe;

// Wer ist dran, der wievielte Wurf im Durchgang, Einzelwurf oder Summe
function wurfStand(a) {
  a.wuerfe ||= [];
  if (!a.wurfStand || !a.teilnehmer.includes(a.wurfStand.id)) {
    a.wurfStand = { id: wurfReihe(a)[0], n: 0, modus: a.wurfStand?.modus || 'wurf' };
  }
  return a.wurfStand;
}

function naechsterWerfer(a) {
  const reihe = wurfReihe(a);
  const st = a.wurfStand;
  st.id = reihe[(reihe.indexOf(st.id) + 1) % reihe.length];
  st.n = 0;
}

// art: null (Zahl), 'kranz', 'pumpe' oder 'durchlaeufer'; summe = Zwischensumme statt Einzelwurf
function wurfEintragen(p, art, summe = false) {
  const a = aktuellerAbend();
  if (!a) return;
  const st = wurfStand(a);
  const w = { id: neueId(), zeit: Date.now(), mitglied: st.id, p, n: st.n };
  if (summe) w.summe = true;
  if (art) w.art = art;
  ui.wurfMeldung = '';
  if (!summe) {
    // Sondertasten buchen immer; eine 9 bucht Alle Neune nur, wenn eingeschaltet. Eine 0 bucht nichts.
    const eid = art ? WURF_TASTEN[art].ereignis : p === 9 && daten.scoreAutoBuchen ? 'neuner' : null;
    const e = eid && ereignis(eid);
    if (e && e.aktiv) {
      const b = { id: neueId(), zeit: Date.now(), mitglied: st.id, ereignis: e.id, preis: e.preis };
      a.buchungen.push(b);
      w.b = b.id;
      ui.wurfMeldung = `${e.symbol} ${e.name} für ${mitgliedName(st.id)} gebucht`;
    }
  }
  a.wuerfe.push(w);
  if (summe) naechsterWerfer(a);
  else if (++st.n >= daten.wuerfeProDurchgang) naechsterWerfer(a);
  speichern();
  vibrieren();
  zeichnen();
  wurfZeichnen();
}

function wurfZurueck() {
  const a = aktuellerAbend();
  if (!a) return;
  if (ui.wurfZahl) { ui.wurfZahl = ui.wurfZahl.slice(0, -1); wurfZeichnen(); return; }
  const w = a.wuerfe?.pop();
  if (!w) return;
  if (w.b) a.buchungen = a.buchungen.filter((b) => b.id !== w.b);
  const st = wurfStand(a);
  st.id = w.mitglied;
  st.n = w.n || 0;
  ui.wurfMeldung = `${w.summe ? 'Summe' : 'Wurf'} ${w.art ? WURF_TASTEN[w.art].text : w.p} von ${mitgliedName(w.mitglied)} gelöscht`;
  speichern();
  zeichnen();
  wurfZeichnen();
}

// Gewählten Knopf einer Wischreihe ins Bild holen, ohne die Reihe sonst springen zu lassen
function chipSichtbar(reiheEl, altePos) {
  if (!reiheEl) return;
  reiheEl.scrollLeft = altePos;
  const an = reiheEl.querySelector('.chip.an');
  if (!an) return;
  const l = an.offsetLeft - reiheEl.offsetLeft, r = l + an.offsetWidth;
  if (l < reiheEl.scrollLeft + 16) reiheEl.scrollLeft = l - 16;
  else if (r > reiheEl.scrollLeft + reiheEl.clientWidth - 16) reiheEl.scrollLeft = r - reiheEl.clientWidth + 16;
}

function wurfZeichnen() {
  const a = aktuellerAbend();
  const dlg = $('#dlg-score');
  if (!a) { if (dlg.open) dlg.close(); return; }
  const st = wurfStand(a);
  const proWurf = st.modus === 'wurf';
  const ausw = auswerten([a]);
  const holz = (id) => (ausw.get(id) || leereZeile()).holz;
  const n = daten.wuerfeProDurchgang;
  const aktuell = st.n ? a.wuerfe.filter((w) => w.mitglied === st.id && !w.summe).slice(-st.n) : [];
  const kaestchen = proWurf
    ? Array.from({ length: n }, (_, i) => `<span class="wurf ${i === st.n ? 'jetzt' : ''}">${aktuell[i] ? esc(wurfSymbol(aktuell[i])) : ''}</span>`).join('')
    : `<span class="wurf jetzt breit">${esc(ui.wurfZahl || '0')}</span>`;
  const taste = (w) => `<button class="taste" data-aktion="wurf-zahl" data-wert="${w}">${w}</button>`;
  const tasten = proWurf
    ? `${[1, 2, 3, 4, 5, 6, 7, 8, 9].map(taste).join('')}
       <button class="taste" data-aktion="wurf-taste" data-art="kranz">${esc(tastenSymbol('kranz'))}<small>Kranz (${daten.kranzPunkte})</small></button>
       ${taste(0)}
       <button class="taste zurueck" data-aktion="wurf-zurueck" aria-label="Letzten Wurf löschen">⌫</button>
       <button class="taste halb" data-aktion="wurf-taste" data-art="pumpe">${esc(tastenSymbol('pumpe'))}<small>Pumpe (0)</small></button>
       <button class="taste halb" data-aktion="wurf-taste" data-art="durchlaeufer">${esc(tastenSymbol('durchlaeufer'))}<small>Durchläufer (0)</small></button>`
    : `${[1, 2, 3, 4, 5, 6, 7, 8, 9].map(taste).join('')}
       <button class="taste zurueck" data-aktion="wurf-zurueck" aria-label="Löschen">⌫</button>
       ${taste(0)}
       <button class="taste ok" data-aktion="wurf-ok" ${ui.wurfZahl ? '' : 'disabled'}>✓</button>`;
  const reihe = wurfReihe(a);
  const altePos = $('#dlg-score-inhalt .wischreihe')?.scrollLeft || 0;
  const gesamt = reihe.reduce((s, id) => s + holz(id), 0);

  if (ui.reiheBearb) {
    $('#dlg-score-inhalt').innerHTML = `
      <div class="blatt-kopf">
        <div><h2>↕ Reihenfolge</h2><div class="leise">So sitzt ihr bzw. so wird geworfen</div></div>
        <button class="knopf haupt" data-aktion="reihe-fertig">✓ Fertig</button>
      </div>
      <div class="blatt-koerper">
        <p class="leise"><b>Gedrückt halten und ziehen</b>, um eine Person zu verschieben. Die Zeilen am Abend stehen dann genauso.</p>
        <div class="ereignisliste sortierbar" data-sortiert="reihe">
          ${reihe.map((id, i) => `
            <div class="ereignis" data-sort-id="${id}">
              <div class="plus"><span class="symbol">${i + 1}</span><span class="bez">${esc(mitgliedName(id))}</span><span class="griff" aria-hidden="true">☰</span></div>
            </div>`).join('')}
        </div>
      </div>`;
    return;
  }

  $('#dlg-score-inhalt').innerHTML = `
    <div class="blatt-kopf">
      <div><h2>🎯 Würfe</h2><div class="leise">Holz heute gesamt: ${gesamt}</div></div>
      <div class="kopf-knoepfe">
        <button class="knopf" data-aktion="reihe-bearb">↕ Reihenfolge</button>
        <button class="knopf haupt" data-aktion="wurf-zu">✓ Fertig</button>
      </div>
    </div>
    <div class="blatt-koerper">
      <div class="segment breit">
        <button class="${proWurf ? 'an g' : ''}" data-aktion="wurf-modus" data-wert="wurf">Jeder Wurf</button>
        <button class="${proWurf ? '' : 'an g'}" data-aktion="wurf-modus" data-wert="summe">Summe</button>
      </div>
      <div class="chips wischreihe abstand-klein">
        ${reihe.map((id) => `<button class="chip ${id === st.id ? 'an' : ''}" data-aktion="wurf-person" data-id="${id}">${esc(mitgliedName(id))} · ${holz(id)}</button>`).join('')}
      </div>
      <div class="dran">
        <div class="dran-name">${esc(mitgliedName(st.id))}</div>
        <div class="leise">${proWurf ? `Wurf ${st.n + 1} von ${n} · heute ${holz(st.id)} Holz` : `Summe eintippen, dann ✓ · heute ${holz(st.id)} Holz`}</div>
        <div class="wuerfe">${kaestchen}</div>
      </div>
      <p class="meldung">${esc(ui.wurfMeldung || '')}</p>
      <div class="tastatur">${tasten}</div>
      ${proWurf ? `
        <div class="regel abstand"><span>Würfe pro Durchgang</span>
          <div class="stepper">
            <button data-aktion="wurf-anzahl" data-wert="-1" aria-label="weniger">−</button><b>${n}</b>
            <button data-aktion="wurf-anzahl" data-wert="1" aria-label="mehr">＋</button>
          </div></div>` : ''}
      <p class="leise mitte">Jeder Wurf ist sofort gespeichert. Wer dran ist, oben antippen; die App springt ${proWurf ? `nach ${n} ${n === 1 ? 'Wurf' : 'Würfen'}` : 'nach jeder Summe'} zum Nächsten in der Reihenfolge.</p>
    </div>`;
  chipSichtbar($('#dlg-score-inhalt .wischreihe'), altePos);
}

// ----- Sonderstrafen -----

// Bisher benutzte Gründe mit zuletzt benutztem Betrag, häufigste zuerst
function sonderVorschlaege() {
  const m = new Map();
  for (const a of daten.abende) for (const b of a.buchungen) {
    if (b.ereignis !== SONDER.id || !b.grund) continue;
    const v = m.get(b.grund) || { grund: b.grund, n: 0, zeit: 0, preis: 0 };
    v.n++;
    if (b.zeit >= v.zeit) { v.zeit = b.zeit; v.preis = b.preis; }
    m.set(b.grund, v);
  }
  return [...m.values()].sort((x, y) => y.n - x.n || y.zeit - x.zeit).slice(0, 10);
}

// ----- Ansicht: Abrechnung -----

function abrechnungText(a) {
  const ausw = auswerten([a]);
  const evs = benutzteEreignisse([a]);
  const zeilen = [...ausw.keys()].sort(nachName).map((id) => {
    const z = ausw.get(id);
    const teile = evs.filter((e) => z.ereignisse[e.id] && e.id !== SONDER.id).map((e) => `${e.name} ${z.ereignisse[e.id]}`);
    const sonder = a.buchungen.filter((b) => b.mitglied === id && b.ereignis === SONDER.id);
    if (sonder.length) teile.push(`Sonderstrafe: ${sonder.map((b) => `${b.grund} ${euro(b.preis)}`).join(', ')}`);
    if (z.holz) teile.unshift(`${z.holz} Holz`);
    if (z.start) teile.unshift(`Start ${euro(z.start)}`);
    if (z.gewonnen) teile.push(`gewonnen ${z.gewonnen}`);
    if (z.verloren) teile.push(`verloren ${z.verloren}`);
    return `${mitgliedName(id)}: ${euro(z.betrag)}${teile.length ? ` (${teile.join(', ')})` : ''}${z.betrag && a.bezahlt?.[id] ? ' ✓ bezahlt' : ''}`;
  });
  return `${daten.verein ? daten.verein + ' – ' : ''}Kegelabend ${datumKurz(a.datum)}\n\n${zeilen.join('\n')}\n\nGesamt: ${euro(kasse(ausw))}`;
}

function ansichtAbrechnung() {
  const liste = abendeAbsteigend();
  if (!liste.length) return '<p class="leer">Noch kein Kegelabend erfasst.</p>';
  const a = abendById(ui.abrechnungAbend) || aktuellerAbend() || liste[0];
  ui.abrechnungAbend = a.id;
  const ausw = auswerten([a]);
  const evs = benutzteEreignisse([a]);
  const personen = [...new Set([...a.teilnehmer, ...ausw.keys()])].sort(nachName);
  const zelle = (n) => `<td class="${n ? '' : 'null'}">${n || 0}</td>`;
  const summe = (f) => personen.reduce((s, id) => s + f(ausw.get(id) || leereZeile()), 0);
  const laeuft = a.id === daten.aktuellerAbend;

  return `
  <section class="karte">
    <label class="feld"><span>Abend</span>
      <select data-aendern="abrechnung-abend">
        ${liste.map((x) => `<option value="${x.id}" ${x.id === a.id ? 'selected' : ''}>${datumKurz(x.datum)}${x.id === daten.aktuellerAbend ? ' (läuft)' : ''}</option>`).join('')}
      </select>
    </label>
    <div class="tabellenrahmen">
      <table>
        <thead><tr>
          <th>Name</th>
          ${evs.map((e) => `<th title="${esc(e.name)}">${esc(e.symbol)} ${esc(e.name)}</th>`).join('')}
          ${a.startgebuehr ? '<th>Start</th>' : ''}<th>🏆</th><th>👎</th><th>🎯 Holz</th><th>Betrag</th>
        </tr></thead>
        <tbody>
          ${personen.map((id) => {
            const z = ausw.get(id) || leereZeile();
            return `<tr><td>${esc(mitgliedName(id))}</td>${evs.map((e) => zelle(z.ereignisse[e.id])).join('')}${a.startgebuehr ? `<td class="${z.start ? '' : 'null'}">${euro(z.start)}</td>` : ''}${zelle(z.gewonnen)}${zelle(z.verloren)}${zelle(z.holz)}<td class="summe">${euro(z.betrag)}</td></tr>`;
          }).join('')}
        </tbody>
        <tfoot><tr>
          <td>Gesamt</td>
          ${evs.map((e) => `<td>${summe((z) => z.ereignisse[e.id] || 0)}</td>`).join('')}
          ${a.startgebuehr ? `<td>${euro(summe((z) => z.start))}</td>` : ''}<td>${summe((z) => z.gewonnen)}</td><td>${summe((z) => z.verloren)}</td><td>${summe((z) => z.holz)}</td><td>${euro(summe((z) => z.betrag))}</td>
        </tr></tfoot>
      </table>
    </div>
    ${personen.some((id) => (ausw.get(id) || leereZeile()).betrag) ? `
    <h3>Bezahlt? <span class="leise">(antippen zum Abhaken)</span></h3>
    <div class="chips">
      ${personen.filter((id) => (ausw.get(id) || leereZeile()).betrag).map((id) => `
        <button class="chip ${a.bezahlt?.[id] ? 'an' : ''}" data-aktion="bezahlt" data-id="${id}">${a.bezahlt?.[id] ? '✓ ' : ''}${esc(mitgliedName(id))} · ${euro(ausw.get(id).betrag)}</button>`).join('')}
    </div>
    <p class="leise">Bezahlt ${euro(bezahltSumme(a, ausw))} von ${euro(kasse(ausw))}${kasse(ausw) - bezahltSumme(a, ausw) > 0 ? ` · offen ${euro(kasse(ausw) - bezahltSumme(a, ausw))}` : ' · alles bezahlt ✓'}. Nur Bezahltes zählt zur Vereinskasse${a.startgebuehr ? ` (ohne Startgebühr ${euro(a.startgebuehr)}, die ist für die Bahn)` : ''}.</p>` : ''}
    <div class="zeile abstand">
      <button class="knopf" data-aktion="teilen">📤 Teilen / Kopieren</button>
      ${laeuft ? `<button class="knopf haupt" data-aktion="abend-beenden">✅ Abend beenden</button>` : ''}
      ${!laeuft && !daten.aktuellerAbend ? `<button class="knopf" data-aktion="abend-oeffnen">Wieder öffnen</button>` : ''}
      <button class="knopf gefahr" data-aktion="abend-loeschen">Abend löschen</button>
    </div>
  </section>`;
}

// ----- Ansicht: Statistik -----

function ansichtStatistik() {
  if (!daten.abende.length) return '<p class="leer">Noch kein Kegelabend erfasst.</p>';
  const jahre = [...new Set(daten.abende.map((a) => a.datum.slice(0, 4)))].sort().reverse();
  if (ui.statJahr !== 'alle' && !jahre.includes(ui.statJahr)) ui.statJahr = 'alle';
  const abende = abendeAbsteigend().filter((a) => ui.statJahr === 'alle' || a.datum.startsWith(ui.statJahr));
  const ausw = auswerten(abende);
  const evs = benutzteEreignisse(abende);
  const personen = [...ausw.keys()].sort(nachName);
  const quote = (z) => (z.gewonnen + z.verloren ? Math.round((100 * z.gewonnen) / (z.gewonnen + z.verloren)) : null);
  const schnittAbend = (z) => (z.holzAbende.size ? Math.round(z.holz / z.holzAbende.size) : null);
  const schnittWurf = (z) => (z.wurfAnzahl ? (z.holzEinzeln / z.wurfAnzahl).toFixed(1).replace('.', ',') : null);

  // Spitzenreiter je Kategorie (bei Gleichstand alle)
  const spitze = (titel, wert, format = (n) => n, minimum = 1) => {
    let best = -Infinity, wer = [];
    for (const id of personen) {
      const w = wert(ausw.get(id));
      if (w === null || w < minimum) continue;
      if (w > best) { best = w; wer = [id]; } else if (w === best) wer.push(id);
    }
    if (!wer.length) return '';
    return `<div class="karte"><div class="titel">${titel}</div><div class="wer">${esc(wer.map(mitgliedName).join(', '))}</div><div class="leise">${format(best)}</div></div>`;
  };
  const besten = [
    ...evs.map((e) => spitze(`${e.symbol} Meiste ${e.name}`, (z) => z.ereignisse[e.id] || 0)),
    spitze('🎯 Meiste Holz', (z) => z.holz, (n) => `${n} Holz`),
    spitze('📈 Bester Holz-Schnitt pro Abend', schnittAbend, (n) => `Ø ${n} Holz`),
    spitze('🏆 Meiste Siege', (z) => z.gewonnen),
    spitze('📈 Beste Siegquote (ab 5 Spielen)', (z) => (z.gewonnen + z.verloren >= 5 ? quote(z) : null), (n) => `${n} %`, 0),
    spitze('💶 Größter Kassenbeitrag', (z) => z.betrag - z.start, euro),
  ].join('');

  return `
  <section class="karte">
    <label class="feld"><span>Zeitraum</span>
      <select data-aendern="stat-jahr">
        <option value="alle" ${ui.statJahr === 'alle' ? 'selected' : ''}>Alle Abende</option>
        ${jahre.map((j) => `<option value="${j}" ${ui.statJahr === j ? 'selected' : ''}>${j}</option>`).join('')}
      </select>
    </label>
    <p class="leise">${abende.length} ${abende.length === 1 ? 'Abend' : 'Abende'} · Kasse gesamt ${euro(kasse(ausw))}</p>
    <div class="tabellenrahmen">
      <table>
        <thead><tr>
          <th>Name</th><th>Abende</th>
          ${evs.map((e) => `<th>${esc(e.symbol)} ${esc(e.name)}</th>`).join('')}
          <th>🏆</th><th>👎</th><th>Quote</th><th>🎯 Holz</th><th>Ø Abend</th><th>Ø Wurf</th><th>Betrag</th>
        </tr></thead>
        <tbody>
          ${personen.map((id) => {
            const z = ausw.get(id);
            const q = quote(z);
            return `<tr><td>${esc(mitgliedName(id))}</td><td>${z.abende.size}</td>${evs.map((e) => `<td class="${z.ereignisse[e.id] ? '' : 'null'}">${z.ereignisse[e.id] || 0}</td>`).join('')}<td>${z.gewonnen}</td><td>${z.verloren}</td><td>${q === null ? '–' : q + ' %'}</td><td>${z.holz}</td><td>${schnittAbend(z) ?? '–'}</td><td>${schnittWurf(z) ?? '–'}</td><td class="summe">${euro(z.betrag)}</td></tr>`;
          }).join('')}
        </tbody>
      </table>
    </div>
  </section>
  ${besten ? `<h3>Spitzenreiter</h3><div class="besten">${besten}</div>` : ''}
  <h3>Abende</h3>
  <section class="karte">
    <ul class="verlauf">
      ${abende.map((a) => `
        <li>
          <span class="was"><b>${datumKurz(a.datum)}</b>${a.id === daten.aktuellerAbend ? ' (läuft)' : ''} · ${a.teilnehmer.length} dabei · ${euro(kasse(auswerten([a])))}</span>
          <button class="knopf" data-aktion="abend-zeigen" data-id="${a.id}">Abrechnung</button>
        </li>`).join('')}
    </ul>
  </section>`;
}

// ----- Ansicht: Einstellungen -----

function ansichtEinstellungen() {
  const mitglieder = [...daten.mitglieder].sort((x, y) => (y.aktiv - x.aktiv) || x.name.localeCompare(y.name, 'de'));
  const sicherung = daten.letzteSicherung ? new Date(daten.letzteSicherung).toLocaleString('de-DE') : 'noch nie';
  return `
  <section class="karte">
    <h2>Verein</h2>
    <label class="feld"><span>Name (erscheint oben und in der Abrechnung)</span><input type="text" value="${esc(daten.verein)}" placeholder="Name eures Vereins" data-aendern="verein"></label>
    <h3>Logo und Farbe</h3>
    <div class="zeile logo-zeile">
      ${daten.logo ? `<img class="logo-vorschau" src="${daten.logo}" alt="Logo">` : ''}
      <label class="knopf">🖼 ${daten.logo ? 'Anderes Logo' : 'Logo wählen'}
        <input type="file" accept="image/*" data-aendern="logo" hidden>
      </label>
      ${daten.logo ? '<button class="klein" data-aktion="logo-weg" aria-label="Logo entfernen">🗑</button>' : ''}
    </div>
    <div class="zeile abstand-klein">
      <label class="feld farbfeld"><span>Vereinsfarbe</span><input type="color" value="${esc(daten.farbe || GRUNDFARBE)}" data-aendern="farbe"></label>
      ${daten.farbe ? '<button class="klein" data-aktion="farbe-weg">Grundfarbe</button>' : ''}
    </div>
    <p class="leise">Logo und Farbe bleiben nur auf diesem Gerät (und in der Sicherung). Beim Wählen eines Logos wird die Farbe daraus übernommen.</p>
    <h3>Vereinskasse</h3>
    <div class="zeile">
      <label class="feld" style="flex:1"><span>Kassenstand in €</span>
        <input type="text" inputmode="decimal" value="${preisText(daten.kasse.betrag)}" data-aendern="kasse-betrag"></label>
      <label class="feld" style="flex:1"><span>Stand vom</span>
        <input type="date" value="${esc(daten.kasse.datum)}" data-aendern="kasse-datum"></label>
    </div>
    <p class="leise">Alle Abende nach diesem Tag werden dazugerechnet. Jetzt in der Kasse: <b>${euro(kassenstand())}</b>. Nach Ausgaben einfach Stand und Datum neu eintragen.</p>
  </section>

  <section class="karte">
    <h2>Mitglieder</h2>
    <div class="liste-bearb">
      ${mitglieder.map((m) => `
        <div class="bearb ${m.aktiv ? '' : 'inaktiv'}">
          <input type="text" class="name" value="${esc(m.name)}" data-aendern="mitglied-name" data-id="${m.id}" aria-label="Name">
          <button class="klein" data-aktion="mitglied-aktiv" data-id="${m.id}">${m.aktiv ? 'aktiv' : 'inaktiv'}</button>
          <button class="klein" data-aktion="mitglied-weg" data-id="${m.id}" aria-label="Löschen">🗑</button>
        </div>`).join('') || '<p class="leise">Noch keine Mitglieder.</p>'}
    </div>
    <div class="zeile abstand">
      <input type="text" id="neu-name-einst" placeholder="Neues Mitglied" enterkeyhint="done" autocomplete="off" data-enter="mitglied-neu-einst" style="flex:1">
      <button class="knopf" data-aktion="mitglied-neu-einst">Hinzufügen</button>
    </div>
    <p class="leise">Inaktive Mitglieder erscheinen nicht mehr beim Abendstart, bleiben aber in der Statistik.</p>
  </section>

  <section class="karte">
    <h2>Ereignisse und Strafgelder</h2>
    <p class="leise">Symbol, Name, Strafgeld in €. 👁 hell = am Abend sichtbar, dunkel = ausgeblendet. Die ersten ${SCHNELL_ANZAHL} eingeschalteten stehen beim Abend als Direktknopf neben jedem Namen; mit ↑ nach vorne holen.</p>
    <div class="liste-bearb ereignisse">
      ${daten.ereignisse.map((e, i) => `
        <div class="bearb ${e.aktiv ? '' : 'inaktiv'}">
          <input type="text" class="symbol" value="${esc(e.symbol)}" data-aendern="ereignis-symbol" data-id="${e.id}" aria-label="Symbol">
          <input type="text" class="name" value="${esc(e.name)}" data-aendern="ereignis-name" data-id="${e.id}" aria-label="Name">
          <input type="text" class="preis" inputmode="decimal" value="${preisText(e.preis)}" data-aendern="ereignis-preis" data-id="${e.id}" aria-label="Preis in Euro">
          <div class="knoepfe">
            <button class="klein" data-aktion="ereignis-hoch" data-id="${e.id}" ${i ? '' : 'disabled'} aria-label="nach oben">↑</button>
            <button class="klein auge ${e.aktiv ? '' : 'aus'}" data-aktion="ereignis-aktiv" data-id="${e.id}" aria-label="${e.aktiv ? 'Am Abend sichtbar – zum Ausblenden tippen' : 'Ausgeblendet – zum Einblenden tippen'}">👁</button>
            <button class="klein" data-aktion="ereignis-weg" data-id="${e.id}" aria-label="Löschen">🗑</button>
          </div>
        </div>`).join('')}
    </div>
    <button class="knopf abstand" data-aktion="ereignis-neu">＋ Neues Ereignis</button>
    <h3>Spiele</h3>
    <div class="zeile">
      <label class="feld" style="flex:1"><span>Gewonnen (€ pro Spiel)</span>
        <input type="text" inputmode="decimal" value="${preisText(daten.spielPreise.gewonnen)}" data-aendern="spielpreis" data-art="gewonnen"></label>
      <label class="feld" style="flex:1"><span>Verloren (€ pro Spiel)</span>
        <input type="text" inputmode="decimal" value="${preisText(daten.spielPreise.verloren)}" data-aendern="spielpreis" data-art="verloren"></label>
    </div>
    <h3>Startgebühr</h3>
    <label class="feld"><span>Pro Person und Abend in € (für die Bahn)</span>
      <input type="text" inputmode="decimal" value="${preisText(daten.startgebuehr)}" data-aendern="startgebuehr"></label>
    <p class="leise">Wird beim Abendstart jedem Teilnehmer (auch später dazugekommenen) berechnet und steht in der Abrechnung. Sie zählt nicht zur Vereinskasse. Gilt ab dem nächsten Abend.</p>
    <p class="leise">Preisänderungen gelten nur für neue Buchungen; schon Gebuchtes behält seinen Preis.</p>
  </section>

  <section class="karte">
    <h2>Würfe erfassen</h2>
    <label class="feld"><span>Holz für einen Kranz</span>
      <input type="text" inputmode="numeric" value="${daten.kranzPunkte}" data-aendern="kranzpunkte"></label>
    <button class="knopf breit" data-aktion="score-auto">${daten.scoreAutoBuchen ? '✅' : '⬜'} Eine 9 bucht automatisch „Alle Neune“</button>
    <p class="leise">Die Tasten Kranz, Pumpe und Durchläufer im Zahlenfeld buchen immer das passende Ereignis. Eine normale 0 bucht nichts.</p>
  </section>

  <section class="karte">
    <h2>Spiele zur Auswahl</h2>
    <div class="liste-bearb">
      ${daten.spielVorlagen.map((v, i) => `
        <div class="bearb">
          <input type="text" class="name" value="${esc(v.name)}" data-aendern="vorlage-name" data-i="${i}" aria-label="Spielname">
          <div class="knoepfe">
            <button class="klein" data-aktion="vorlage-hoch" data-i="${i}" ${i ? '' : 'disabled'} aria-label="nach oben">↑</button>
            <button class="klein" data-aktion="vorlage-weg" data-i="${i}" aria-label="Löschen">🗑</button>
          </div>
        </div>`).join('')}
    </div>
    <div class="zeile abstand">
      <input type="text" id="neu-vorlage" placeholder="Neues Spiel" enterkeyhint="done" autocomplete="off" data-enter="vorlage-neu" style="flex:1">
      <button class="knopf" data-aktion="vorlage-neu">Hinzufügen</button>
    </div>
  </section>

  <section class="karte">
    <h2>Datensicherung</h2>
    <p class="leise">Die Daten liegen nur auf diesem Gerät. Nach jedem Abend eine Sicherung senden, z. B. per WhatsApp an dich selbst. Letzte Sicherung: ${esc(sicherung)}.</p>
    <div class="zeile">
      <button class="knopf haupt" data-aktion="export">📤 Sicherung senden</button>
      <label class="knopf">📂 Sicherung einlesen
        <input type="file" data-aendern="import" hidden>
      </label>
    </div>
    <p class="leise"><b>Auf ein anderes Gerät umziehen</b> (z. B. aufs Tablet an der Bahn): hier „Sicherung senden“ per WhatsApp an dich selbst. Auf dem anderen Gerät die Datei in WhatsApp antippen und speichern (landet in „Downloads“), dann in der App „Sicherung einlesen“ und die Datei wählen.</p>
    <button class="knopf gefahr abstand" data-aktion="alles-loeschen">Alle Daten löschen</button>
  </section>
  <p class="leise" style="text-align:center">Kegelabend · Version ${APP_VERSION}</p>`;
}

// ---------- Aktionen ----------

function mitgliedAnlegen(eingabeId) {
  const feld = document.getElementById(eingabeId);
  const name = feld?.value.trim();
  if (!name) { feld?.focus(); return null; }
  const vorhanden = daten.mitglieder.find((m) => m.name.toLowerCase() === name.toLowerCase());
  if (vorhanden) {
    vorhanden.aktiv = true;
    speichern();
    return vorhanden;
  }
  const m = { id: neueId(), name, aktiv: true };
  daten.mitglieder.push(m);
  speichern();
  return m;
}

// Ein Spielergebnis für eine einzelne Person (Direktknopf 🏆/👎).
function spielEinzeln(id, art) {
  const a = aktuellerAbend();
  if (!a) return null;
  const s = {
    id: neueId(), zeit: Date.now(), name: '', einzeln: true,
    gewonnen: art === 'g' ? [id] : [], verloren: art === 'v' ? [id] : [],
    preisGewonnen: daten.spielPreise.gewonnen, preisVerloren: daten.spielPreise.verloren,
  };
  a.spiele.push(s);
  speichern();
  return s;
}

function bildschirmWachHalten() {
  // Hält den Bildschirm an, solange ein Abend läuft (wo unterstützt).
  const soll = !!daten.aktuellerAbend && document.visibilityState === 'visible';
  if (soll && !wachSperre && 'wakeLock' in navigator) {
    navigator.wakeLock.request('screen').then((s) => {
      wachSperre = s;
      s.addEventListener('release', () => { wachSperre = null; });
    }).catch(() => {});
  } else if (!soll && wachSperre) {
    wachSperre.release().catch(() => {});
  }
}
let wachSperre = null;

const aktionen = {
  ansicht(el) {
    ui.ansicht = el.dataset.ziel;
    if (ui.ansicht === 'abrechnung' && daten.aktuellerAbend) ui.abrechnungAbend = daten.aktuellerAbend;
    zeichnen();
    window.scrollTo(0, 0);
  },

  // Abendstart
  'start-wahl'(el) {
    const id = el.dataset.id;
    ui.startAuswahl.has(id) ? ui.startAuswahl.delete(id) : ui.startAuswahl.add(id);
    zeichnen();
  },
  'mitglied-neu-start'() {
    const m = mitgliedAnlegen('neu-name-start');
    if (!m) return;
    ui.startAuswahl?.add(m.id);
    zeichnen();
    $('#neu-name-start')?.focus();
  },
  'abend-starten'() {
    const teilnehmer = [...ui.startAuswahl].filter((id) => mitglied(id)?.aktiv);
    if (!teilnehmer.length) return;
    const a = { id: neueId(), datum: ui.startDatum || heute(), erstellt: Date.now(), teilnehmer, buchungen: [], spiele: [], abgeschlossen: false, startgebuehr: daten.startgebuehr || 0 };
    daten.abende.push(a);
    daten.aktuellerAbend = a.id;
    ui.startAuswahl = null;
    ui.startDatum = null;
    ui.verlaufAlle = false;
    speichern();
    zeichnen();
    hinweis('Gut Holz! 🎳');
  },

  // Laufender Abend
  'spieler-oeffnen'(el) {
    ui.blatt = { art: 'spieler', id: el.dataset.id };
    blattZeichnen();
    $('#dlg-spieler').showModal();
  },
  'teilnehmer-oeffnen'() {
    ui.blatt = { art: 'teilnehmer' };
    blattZeichnen();
    $('#dlg-spieler').showModal();
  },
  'blatt-zu'() { $('#dlg-spieler').close(); },
  'schnell-buchen'(el) {
    const a = aktuellerAbend();
    const e = ereignis(el.dataset.ereignis);
    const id = el.dataset.id;
    if (!a || !e) return;
    const b = { id: neueId(), zeit: Date.now(), mitglied: id, ereignis: e.id, preis: e.preis };
    a.buchungen.push(b);
    speichern();
    vibrieren();
    zeichnen();
    hinweis(`${e.symbol} ${e.name} für ${mitgliedName(id)}`, {
      text: 'Rückgängig',
      tun: () => { a.buchungen = a.buchungen.filter((x) => x.id !== b.id); speichern(); zeichnen(); },
    });
  },
  'schnell-spiel'(el) {
    const id = el.dataset.id;
    const s = spielEinzeln(id, el.dataset.art);
    if (!s) return;
    vibrieren();
    zeichnen();
    hinweis(`${el.dataset.art === 'g' ? '🏆 Gewonnen' : '👎 Verloren'}: ${mitgliedName(id)}`, {
      text: 'Rückgängig',
      tun: () => { const a = aktuellerAbend(); if (a) { a.spiele = a.spiele.filter((x) => x.id !== s.id); speichern(); zeichnen(); } },
    });
  },
  'blatt-spiel'(el) {
    if (ui.blatt?.art !== 'spieler') return;
    if (spielEinzeln(ui.blatt.id, el.dataset.art)) { vibrieren(); zeichnen(); }
  },
  'spiel-minus'(el) {
    const a = aktuellerAbend();
    if (!a || ui.blatt?.art !== 'spieler') return;
    const id = ui.blatt.id;
    const feld = el.dataset.art === 'g' ? 'gewonnen' : 'verloren';
    // Letztes Spiel suchen, in dem die Person so gewertet ist, und sie dort herausnehmen
    for (let i = a.spiele.length - 1; i >= 0; i--) {
      const s = a.spiele[i];
      if (!s[feld].includes(id)) continue;
      s[feld] = s[feld].filter((x) => x !== id);
      if (!s.gewonnen.length && !s.verloren.length) a.spiele.splice(i, 1);
      break;
    }
    speichern();
    zeichnen();
  },
  'sonder-buchen'() {
    const a = aktuellerAbend();
    if (!a || ui.blatt?.art !== 'spieler') return;
    const grund = $('#sonder-grund').value.trim() || 'Sonderstrafe';
    const preis = parseEuro($('#sonder-betrag').value);
    if (!preis) { $('#sonder-betrag').focus(); hinweis('Bitte einen Betrag eintragen'); return; }
    a.buchungen.push({ id: neueId(), zeit: Date.now(), mitglied: ui.blatt.id, ereignis: SONDER.id, grund, preis });
    speichern();
    vibrieren();
    zeichnen();
  },

  'sonder-vorschlag'(el) {
    $('#sonder-grund').value = el.dataset.grund;
    $('#sonder-betrag').value = preisText(+el.dataset.preis);
  },

  // Würfe des Abends
  'wurf-oeffnen'() {
    if (!aktuellerAbend()) return;
    ui.wurfZahl = '';
    ui.wurfMeldung = '';
    wurfZeichnen();
    $('#dlg-score').showModal();
  },
  'wurf-zu'() { $('#dlg-score').close(); },
  'logo-weg'() { daten.logo = ''; speichern(); zeichnen(); },
  'farbe-weg'() { daten.farbe = ''; speichern(); zeichnen(); },
  'reihe-bearb'() { ui.reiheBearb = true; wurfZeichnen(); },
  'reihe-fertig'() { ui.reiheBearb = false; wurfZeichnen(); },
  'wurf-person'(el) {
    const st = wurfStand(aktuellerAbend());
    st.id = el.dataset.id;
    st.n = 0;
    ui.wurfZahl = '';
    ui.wurfMeldung = '';
    speichern();
    wurfZeichnen();
  },
  'wurf-modus'(el) {
    const st = wurfStand(aktuellerAbend());
    if (st.modus !== el.dataset.wert) { st.modus = el.dataset.wert; st.n = 0; }
    ui.wurfZahl = '';
    speichern();
    wurfZeichnen();
  },
  'wurf-anzahl'(el) {
    daten.wuerfeProDurchgang = Math.min(9, Math.max(1, daten.wuerfeProDurchgang + +el.dataset.wert));
    speichern();
    wurfZeichnen();
  },
  'wurf-zahl'(el) {
    const st = wurfStand(aktuellerAbend());
    if (st.modus === 'summe') {
      ui.wurfZahl = ((ui.wurfZahl || '') + el.dataset.wert).replace(/^0+(?=\d)/, '').slice(0, 4);
      wurfZeichnen();
    } else {
      wurfEintragen(+el.dataset.wert, null);
    }
  },
  'wurf-taste'(el) {
    const art = el.dataset.art;
    wurfEintragen(art === 'kranz' ? (+daten.kranzPunkte || 0) : 0, art);
  },
  'wurf-ok'() {
    if (!ui.wurfZahl) return;
    const n = parseInt(ui.wurfZahl, 10) || 0;
    ui.wurfZahl = '';
    wurfEintragen(n, null, true);
  },
  'wurf-zurueck'() { wurfZurueck(); },

  buchen(el) {
    const a = aktuellerAbend();
    const e = ereignis(el.dataset.ereignis);
    if (!a || !e || ui.blatt?.art !== 'spieler') return;
    a.buchungen.push({ id: neueId(), zeit: Date.now(), mitglied: ui.blatt.id, ereignis: e.id, preis: e.preis });
    speichern();
    vibrieren();
    zeichnen();
  },
  'buchung-minus'(el) {
    const a = aktuellerAbend();
    if (!a || ui.blatt?.art !== 'spieler') return;
    for (let i = a.buchungen.length - 1; i >= 0; i--) {
      const b = a.buchungen[i];
      if (b.mitglied === ui.blatt.id && b.ereignis === el.dataset.ereignis) { a.buchungen.splice(i, 1); break; }
    }
    speichern();
    zeichnen();
  },
  'teilnehmer-dazu'(el) {
    const a = aktuellerAbend();
    if (a && !a.teilnehmer.includes(el.dataset.id)) a.teilnehmer.push(el.dataset.id);
    speichern();
    zeichnen();
  },
  'mitglied-neu-abend'() {
    const m = mitgliedAnlegen('neu-name-abend');
    const a = aktuellerAbend();
    if (!m || !a) return;
    if (!a.teilnehmer.includes(m.id)) a.teilnehmer.push(m.id);
    speichern();
    zeichnen();
  },
  'teilnehmer-raus'() {
    const a = aktuellerAbend();
    if (!a || ui.blatt?.art !== 'spieler') return;
    a.teilnehmer = a.teilnehmer.filter((id) => id !== ui.blatt.id);
    speichern();
    $('#dlg-spieler').close();
    zeichnen();
  },
  'eintrag-weg'(el) {
    const a = aktuellerAbend();
    if (!a) return;
    const liste = el.dataset.typ === 'spiel' ? a.spiele : a.buchungen;
    const i = liste.findIndex((x) => x.id === el.dataset.id);
    if (i < 0) return;
    if (el.dataset.typ === 'spiel' && !confirm('Dieses Spiel löschen?')) return;
    const [weg] = liste.splice(i, 1);
    speichern();
    zeichnen();
    hinweis('Eintrag gelöscht', {
      text: 'Rückgängig',
      tun: () => { liste.splice(Math.min(i, liste.length), 0, weg); speichern(); zeichnen(); },
    });
  },
  'verlauf-alle'() { ui.verlaufAlle = true; zeichnen(); },

  // Spiele
  'spiel-neu'() {
    const a = aktuellerAbend();
    if (!a) return;
    ui.spiel = { name: '', erg: Object.fromEntries(a.teilnehmer.map((id) => [id, 'n'])) };
    spielZeichnen();
    $('#dlg-spiel').showModal();
  },
  'spiel-zu'() { $('#dlg-spiel').close(); },
  'spiel-vorlage'(el) {
    ui.spiel.name = ui.spiel.name === el.dataset.name ? '' : el.dataset.name;
    ui.spiel.eigen = false;
    spielZeichnen();
  },
  // Würfel: zufälliges Spiel aus der Auswahl, heute noch nicht gespielte bevorzugt, nie dasselbe zweimal hintereinander
  'spiel-zufall'() {
    const a = aktuellerAbend();
    const alle = daten.spielVorlagen.map((v) => v.name).filter((n) => n !== ui.spiel.name);
    if (!a || !alle.length) return;
    const heute = new Set(a.spiele.filter((sp) => !sp.einzeln).map((sp) => sp.name));
    const neu = alle.filter((n) => !heute.has(n));
    const topf = neu.length ? neu : alle;
    ui.spiel.name = topf[Math.floor(Math.random() * topf.length)];
    ui.spiel.eigen = false;
    ui.spiel.gewuerfelt = true;
    spielZeichnen();
    ui.spiel.gewuerfelt = false;
  },
  'spiel-eigen'() {
    ui.spiel.eigen = true;
    if (vorlage(ui.spiel.name)) ui.spiel.name = '';
    spielZeichnen();
    $('#spiel-name')?.focus();
  },
  'spiel-setzen'(el) {
    ui.spiel.erg[el.dataset.id] = el.dataset.wert;
    spielZeichnen();
  },
  'spiel-rest'(el) {
    for (const id of Object.keys(ui.spiel.erg)) if (ui.spiel.erg[id] === 'n') ui.spiel.erg[id] = el.dataset.wert;
    spielZeichnen();
  },
  'spiel-speichern'() {
    const a = aktuellerAbend();
    const s = ui.spiel;
    if (!a || !s) return;
    const nach = (w) => Object.keys(s.erg).filter((id) => s.erg[id] === w);
    const gewonnen = nach('g'), verloren = nach('v');
    if (!gewonnen.length && !verloren.length) return;
    a.spiele.push({
      id: neueId(), zeit: Date.now(), name: s.name.trim(), gewonnen, verloren,
      preisGewonnen: daten.spielPreise.gewonnen, preisVerloren: daten.spielPreise.verloren,
    });
    speichern();
    $('#dlg-spiel').close();
    zeichnen();
    hinweis('Spiel gespeichert 🏁');
  },

  // Abrechnung
  async teilen() {
    const a = abendById(ui.abrechnungAbend);
    if (!a) return;
    const text = abrechnungText(a);
    try {
      if (navigator.share) { await navigator.share({ title: 'Kegelabend', text }); return; }
    } catch (e) {
      if (e.name === 'AbortError') return;
    }
    try {
      await navigator.clipboard.writeText(text);
      hinweis('Abrechnung kopiert – jetzt z. B. in WhatsApp einfügen');
    } catch (e) {
      prompt('Text kopieren:', text);
    }
  },
  'abend-beenden'() {
    const a = aktuellerAbend();
    if (!a || !confirm('Abend beenden? Er bleibt in Abrechnung und Statistik und kann wieder geöffnet werden.')) return;
    a.abgeschlossen = true;
    a.beendet = Date.now();
    daten.aktuellerAbend = null;
    ui.ansicht = 'abend';   // Startseite zeigt die Erinnerung an die Sicherung
    speichern();
    zeichnen();
  },
  'offen-zeigen'() {
    // Neuester Abend, an dem noch jemand nicht bezahlt hat
    const a = abendeAbsteigend().find((x) => kasse(auswerten([x])) > bezahltSumme(x));
    if (a) ui.abrechnungAbend = a.id;
    ui.ansicht = 'abrechnung';
    zeichnen();
  },
  bezahlt(el) {
    const a = abendById(ui.abrechnungAbend);
    if (!a) return;
    a.bezahlt ||= {};
    if (a.bezahlt[el.dataset.id]) delete a.bezahlt[el.dataset.id]; else a.bezahlt[el.dataset.id] = true;
    speichern();
    vibrieren();
    zeichnen();
  },
  'sicherung-spaeter'() {
    // Erinnerung bis zum nächsten beendeten Abend ausblenden
    daten.sicherungSpaeter = Date.now();
    speichern();
    zeichnen();
  },
  'abend-oeffnen'() {
    const a = abendById(ui.abrechnungAbend);
    if (!a || daten.aktuellerAbend) return;
    a.abgeschlossen = false;
    daten.aktuellerAbend = a.id;
    speichern();
    ui.ansicht = 'abend';
    zeichnen();
  },
  'abend-loeschen'() {
    const a = abendById(ui.abrechnungAbend);
    if (!a || !confirm(`Abend vom ${datumKurz(a.datum)} mit allen Buchungen endgültig löschen?`)) return;
    daten.abende = daten.abende.filter((x) => x.id !== a.id);
    if (daten.aktuellerAbend === a.id) daten.aktuellerAbend = null;
    ui.abrechnungAbend = null;
    speichern();
    zeichnen();
  },
  'abend-zeigen'(el) {
    ui.abrechnungAbend = el.dataset.id;
    ui.ansicht = 'abrechnung';
    zeichnen();
    window.scrollTo(0, 0);
  },

  // Einstellungen
  'mitglied-neu-einst'() {
    if (mitgliedAnlegen('neu-name-einst')) { zeichnen(); $('#neu-name-einst')?.focus(); }
  },
  'mitglied-aktiv'(el) {
    const m = mitglied(el.dataset.id);
    if (!m) return;
    m.aktiv = !m.aktiv;
    if (ui.startAuswahl) m.aktiv ? ui.startAuswahl.add(m.id) : ui.startAuswahl.delete(m.id);
    speichern();
    zeichnen();
  },
  'mitglied-weg'(el) {
    const id = el.dataset.id;
    const benutzt = daten.abende.some((a) => a.teilnehmer.includes(id) || a.buchungen.some((b) => b.mitglied === id)
      || a.spiele.some((s) => s.gewonnen.includes(id) || s.verloren.includes(id))
      || (a.wuerfe || []).some((w) => w.mitglied === id));
    if (benutzt) { alert('Dieses Mitglied kommt in gespeicherten Abenden vor. Setz es stattdessen auf „inaktiv“.'); return; }
    if (!confirm(`${mitgliedName(id)} löschen?`)) return;
    daten.mitglieder = daten.mitglieder.filter((m) => m.id !== id);
    ui.startAuswahl?.delete(id);
    speichern();
    zeichnen();
  },
  'vorlage-neu'() {
    const feld = $('#neu-vorlage');
    const name = feld?.value.trim();
    if (!name) { feld?.focus(); return; }
    if (!vorlage(name)) daten.spielVorlagen.push({ ...SPIEL_STANDARD, name });
    speichern();
    zeichnen();
    $('#neu-vorlage')?.focus();
  },
  'vorlage-hoch'(el) {
    const i = +el.dataset.i, v = daten.spielVorlagen;
    if (i > 0) [v[i - 1], v[i]] = [v[i], v[i - 1]];
    speichern();
    zeichnen();
  },
  'vorlage-weg'(el) {
    const name = daten.spielVorlagen[+el.dataset.i]?.name;
    if (!confirm(`„${name}“ aus der Auswahl nehmen? Schon gespielte Spiele bleiben erhalten.`)) return;
    daten.spielVorlagen.splice(+el.dataset.i, 1);
    speichern();
    zeichnen();
  },
  'score-auto'() {
    daten.scoreAutoBuchen = !daten.scoreAutoBuchen;
    speichern();
    zeichnen();
  },
  'ereignis-neu'() {
    const e = { id: neueId(), name: 'Neues Ereignis', symbol: '⭐', preis: 0, aktiv: true };
    daten.ereignisse.push(e);
    speichern();
    zeichnen();
    const feld = document.querySelector(`[data-aendern="ereignis-name"][data-id="${e.id}"]`);
    feld?.focus();
    feld?.select();
  },
  'ereignis-hoch'(el) {
    const i = daten.ereignisse.findIndex((e) => e.id === el.dataset.id);
    if (i > 0) [daten.ereignisse[i - 1], daten.ereignisse[i]] = [daten.ereignisse[i], daten.ereignisse[i - 1]];
    speichern();
    zeichnen();
  },
  'ereignis-aktiv'(el) {
    const e = ereignis(el.dataset.id);
    if (!e) return;
    e.aktiv = !e.aktiv;
    speichern();
    zeichnen();
  },
  'ereignis-weg'(el) {
    const e = ereignis(el.dataset.id);
    if (!e) return;
    if (daten.abende.some((a) => a.buchungen.some((b) => b.ereignis === e.id))) {
      alert('Dieses Ereignis wurde schon gebucht. Schalte es stattdessen auf „aus“.');
      return;
    }
    if (!confirm(`„${e.name}“ löschen?`)) return;
    daten.ereignisse = daten.ereignisse.filter((x) => x.id !== e.id);
    speichern();
    zeichnen();
  },
  async export() {
    const name = `kegelabend-sicherung-${heute()}.json`;
    const inhalt = JSON.stringify({ ...daten, letzteSicherung: Date.now() });
    // Handy: über das Teilen-Menü senden (WhatsApp, Mail, Drive …)
    const datei = new File([inhalt], name, { type: 'application/json' });
    if (navigator.canShare?.({ files: [datei] })) {
      try {
        await navigator.share({ files: [datei], title: 'Kegelabend-Sicherung' });
        daten.letzteSicherung = Date.now();
        speichern();
        zeichnen();
        hinweis('Sicherung gesendet ✓');
        return;
      } catch (e) {
        if (e.name === 'AbortError') return;
      }
    }
    const blob = new Blob([inhalt], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = name;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    daten.letzteSicherung = Date.now();
    speichern();
    zeichnen();
    hinweis('Sicherung in „Downloads“ gespeichert ✓');
  },
  'alles-loeschen'() {
    if (!confirm('Wirklich ALLE Daten (Mitglieder, Abende, Einstellungen) auf diesem Gerät löschen?')) return;
    if (!confirm('Ganz sicher? Das lässt sich nicht rückgängig machen.')) return;
    daten = standardDaten();
    speichern();
    ui.startAuswahl = null;
    zeichnen();
  },
};

const aenderungen = {
  'start-datum'(el) { ui.startDatum = el.value || heute(); },
  'abrechnung-abend'(el) { ui.abrechnungAbend = el.value; zeichnen(); },
  'stat-jahr'(el) { ui.statJahr = el.value; zeichnen(); },
  verein(el) { daten.verein = el.value.trim(); speichern(); zeichnen(); },
  'mitglied-name'(el) {
    const m = mitglied(el.dataset.id);
    if (!m) return;
    if (el.value.trim()) m.name = el.value.trim();
    speichern();
    zeichnen();
  },
  'vorlage-name'(el) {
    const n = el.value.trim();
    if (n && daten.spielVorlagen[+el.dataset.i]) daten.spielVorlagen[+el.dataset.i].name = n;
    speichern();
    zeichnen();
  },
  'ereignis-symbol'(el) { const e = ereignis(el.dataset.id); if (e) { e.symbol = el.value.trim() || '•'; speichern(); zeichnen(); } },
  'ereignis-name'(el) { const e = ereignis(el.dataset.id); if (e) { e.name = el.value.trim() || e.name; speichern(); zeichnen(); } },
  'ereignis-preis'(el) { const e = ereignis(el.dataset.id); if (e) { e.preis = parseEuro(el.value); speichern(); zeichnen(); } },
  'kasse-betrag'(el) {
    daten.kasse.betrag = parseEuro(el.value);
    if (!daten.kasse.datum) daten.kasse.datum = heute();
    speichern();
    zeichnen();
  },
  'kasse-datum'(el) { daten.kasse.datum = el.value; speichern(); zeichnen(); },
  farbe(el) { daten.farbe = el.value; speichern(); zeichnen(); },
  logo(el) {
    const datei = el.files?.[0];
    el.value = '';
    if (datei) logoEinlesen(datei);
  },
  kranzpunkte(el) { daten.kranzPunkte = Math.max(0, parseInt(el.value, 10) || 0); speichern(); zeichnen(); },
  startgebuehr(el) {
    daten.startgebuehr = parseEuro(el.value);
    // Läuft ein Abend ohne Buchungen, gleich mit übernehmen
    const a = aktuellerAbend();
    if (a && !a.buchungen.length && !a.spiele.length) a.startgebuehr = daten.startgebuehr;
    speichern();
    zeichnen();
  },
  spielpreis(el) { daten.spielPreise[el.dataset.art] = parseEuro(el.value); speichern(); zeichnen(); },
  import(el) {
    const datei = el.files?.[0];
    if (!datei) return;
    const leser = new FileReader();
    leser.onload = () => {
      try {
        const neu = JSON.parse(leser.result);
        if (!Array.isArray(neu.mitglieder) || !Array.isArray(neu.abende)) throw new Error('kein Speicherstand');
        if (!confirm(`Sicherung mit ${neu.mitglieder.length} Mitgliedern und ${neu.abende.length} Abenden einlesen? Die jetzigen Daten auf diesem Gerät werden ersetzt.`)) return;
        daten = migrieren(neu);
        speichern();
        ui.startAuswahl = null;
        zeichnen();
        hinweis('Sicherung eingelesen');
      } catch (e) {
        alert('Diese Datei ist keine gültige Kegelabend-Sicherung.');
      }
    };
    leser.readAsText(datei);
    el.value = '';
  },
};

// ---------- Ereignisse verdrahten ----------

document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-aktion]');
  if (!el || el.disabled) return;
  if (Date.now() - klickSperreBis < 0) return;   // Loslassen nach dem Ziehen ist kein Tipp
  aktionen[el.dataset.aktion]?.(el, e);
});
document.addEventListener('change', (e) => {
  const el = e.target.closest('[data-aendern]');
  if (el) aenderungen[el.dataset.aendern]?.(el);
});
document.addEventListener('input', (e) => {
  if (e.target.id === 'spiel-name' && ui.spiel) ui.spiel.name = e.target.value;
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && e.target.dataset?.enter) {
    e.preventDefault();
    aktionen[e.target.dataset.enter]?.(e.target);
  }
});

// ---------- Sortieren per Gedrückthalten und Ziehen ----------

let zug = null;
let klickSperreBis = 0;
const HALTEZEIT_MS = 450;

document.addEventListener('pointerdown', (e) => {
  const zeile = e.target.closest('.sortierbar .ereignis');
  if (!zeile || e.target.closest('.minus') || zug) return;
  zug = { zeile, startX: e.clientX, startY: e.clientY, aktiv: false };
  zug.timer = setTimeout(zugStarten, HALTEZEIT_MS);
});
document.addEventListener('pointermove', (e) => {
  if (!zug) return;
  if (!zug.aktiv) {
    // Wer vor Ablauf der Haltezeit bewegt, will scrollen
    if (Math.hypot(e.clientX - zug.startX, e.clientY - zug.startY) > 10) zugEnde(false);
    return;
  }
  e.preventDefault();
  zugBewegen(e.clientY);
});
document.addEventListener('pointerup', () => { if (zug) zugEnde(true); });
document.addEventListener('pointercancel', () => { if (zug) zugEnde(false); });
// Während des Ziehens nicht scrollen und kein Kontextmenü
document.addEventListener('touchmove', (e) => { if (zug?.aktiv) e.preventDefault(); }, { passive: false });
document.addEventListener('contextmenu', (e) => { if (e.target.closest('.sortierbar')) e.preventDefault(); });

function zugStarten() {
  if (!zug) return;
  const elemente = [...zug.zeile.parentElement.querySelectorAll(':scope > .ereignis')];
  const r0 = elemente[0].getBoundingClientRect();
  const r1 = elemente[1]?.getBoundingClientRect();
  Object.assign(zug, {
    aktiv: true, elemente,
    index: elemente.indexOf(zug.zeile),
    schritt: r1 ? r1.top - r0.top : r0.height,
  });
  zug.ziel = zug.index;
  zug.zeile.classList.add('gezogen');
  vibrieren();
}

function zugBewegen(y) {
  const dy = y - zug.startY;
  const n = zug.elemente.length;
  zug.ziel = Math.max(0, Math.min(n - 1, zug.index + Math.round(dy / zug.schritt)));
  zug.elemente.forEach((el, i) => {
    if (el === zug.zeile) { el.style.transform = `translateY(${dy}px)`; return; }
    const verschieben = (i > zug.index && i <= zug.ziel) ? -zug.schritt : (i < zug.index && i >= zug.ziel) ? zug.schritt : 0;
    el.style.transform = verschieben ? `translateY(${verschieben}px)` : '';
  });
}

function zugEnde(uebernehmen) {
  const z = zug;
  zug = null;
  clearTimeout(z.timer);
  if (!z.aktiv) return;
  klickSperreBis = Date.now() + 400;
  z.elemente.forEach((el) => { el.style.transform = ''; });
  z.zeile.classList.remove('gezogen');
  if (uebernehmen && z.ziel !== z.index) {
    const ids = z.elemente.map((el) => el.dataset.sortId);
    const [weg] = ids.splice(z.index, 1);
    ids.splice(z.ziel, 0, weg);
    if (z.zeile.parentElement.dataset.sortiert === 'reihe') {
      // Sitzreihenfolge des Abends
      const a = aktuellerAbend();
      if (a) a.reihe = ids;
    } else {
      // Neue Reihenfolge der sichtbaren (aktiven) Ereignisse, ausgeschaltete hinten anhängen
      const neu = ids.map((id) => ereignis(id)).filter(Boolean);
      daten.ereignisse = [...neu, ...daten.ereignisse.filter((e) => !ids.includes(e.id))];
    }
    speichern();
    zeichnen();
  }
}

for (const dlg of document.querySelectorAll('dialog')) {
  // Tippen auf den abgedunkelten Rand schließt das Blatt
  if (dlg.id === 'dlg-score') continue;   // Würfe-Erfassung nicht aus Versehen schließen
  dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
}
$('#dlg-spieler').addEventListener('close', () => { ui.blatt = null; });
$('#dlg-spiel').addEventListener('close', () => { ui.spiel = null; });
$('#dlg-score').addEventListener('close', () => { ui.wurfZahl = ''; ui.reiheBearb = false; zeichnen(); });
document.addEventListener('visibilitychange', bildschirmWachHalten);

// Offline-Fähigkeit und Updates
if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
  let hatteSteuerung = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' })
    .then((reg) => document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') reg.update().catch(() => {}); }))
    .catch((e) => console.warn('Service Worker', e));
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    // Neue Version übernommen: gleich neu laden, außer gerade ist ein Fenster offen
    if (hatteSteuerung) {
      if (![...document.querySelectorAll('dialog')].some((d) => d.open)) location.reload();
      else hinweis('Neue Version da', { text: 'Neu laden', tun: () => location.reload() });
    }
    hatteSteuerung = true;
  });
}
navigator.storage?.persist?.().catch(() => {});

zeichnen();
