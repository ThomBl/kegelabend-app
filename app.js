'use strict';
// Kegelabend erfassen und abrechnen.
// Alle Daten liegen im localStorage des Geräts. Bei Änderungen APP_VERSION und CACHE in sw.js hochzählen.

const APP_VERSION = '4';
const SPEICHER_KEY = 'kegelabend-daten';
const SCHEMA = 3;
const SCHNELL_ANZAHL = 3;   // so viele Ereignisse stehen als Direktknopf in der Spielerzeile

// ---------- Daten ----------

// Seit Schema 3 in der Grundausstattung; ältere Speicherstände bekommen sie per Migration.
const NEUE_EREIGNISSE = [
  { id: 'hinterholz', name: 'Hinterholz', symbol: '🪵', preis: 0, aktiv: true },
  { id: 'durchlaeufer', name: 'Durchläufer', symbol: '➡️', preis: 0, aktiv: true },
];

function standardDaten() {
  return {
    schema: SCHEMA,
    verein: '',                // Vereinsname, wird in der App eingetragen
    mitglieder: [],            // {id, name, aktiv}
    ereignisse: [              // {id, name, symbol, preis (Cent), aktiv}
      { id: 'pumpe', name: 'Pumpe', symbol: '💨', preis: 20, aktiv: true },
      { id: 'neuner', name: 'Alle Neune', symbol: '🎳', preis: 0, aktiv: true },
      { id: 'kranz', name: 'Kranz', symbol: '👑', preis: 0, aktiv: true },
      ...NEUE_EREIGNISSE,
    ],
    spielPreise: { gewonnen: 0, verloren: 50 },   // Cent pro Spiel
    spielVorlagen: [           // Auswahl beim Spiel eintragen, in den Einstellungen pflegbar
      'In die Vollen', 'Abräumen', 'Hohe Hausnummer', 'Niedrige Hausnummer',
      'Tannenbaum', 'Fuchsjagd', 'Kegelbillard', 'Elfern',
    ],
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
const ereignis = (id) => daten.ereignisse.find((e) => e.id === id);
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
    if (!r.has(id)) r.set(id, { ereignisse: {}, gewonnen: 0, verloren: 0, betrag: 0, abende: new Set() });
    return r.get(id);
  };
  for (const a of abende) {
    for (const t of a.teilnehmer) zeile(t).abende.add(a.id);
    for (const b of a.buchungen) {
      const z = zeile(b.mitglied);
      z.ereignisse[b.ereignis] = (z.ereignisse[b.ereignis] || 0) + 1;
      z.betrag += b.preis;
    }
    for (const s of a.spiele) {
      for (const id of s.gewonnen) { const z = zeile(id); z.gewonnen++; z.betrag += s.preisGewonnen; }
      for (const id of s.verloren) { const z = zeile(id); z.verloren++; z.betrag += s.preisVerloren; }
    }
  }
  return r;
}
const leereZeile = () => ({ ereignisse: {}, gewonnen: 0, verloren: 0, betrag: 0, abende: new Set() });

// Ereignisse, die in den Abenden vorkommen, in der eingestellten Reihenfolge.
function benutzteEreignisse(abende) {
  const benutzt = new Set(abende.flatMap((a) => a.buchungen.map((b) => b.ereignis)));
  return daten.ereignisse.filter((e) => benutzt.has(e.id));
}
const kasse = (ausw) => [...ausw.values()].reduce((s, z) => s + z.betrag, 0);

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

// ---------- Zeichnen ----------

function zeichnen() {
  document.querySelectorAll('.reiter button').forEach((b) => b.classList.toggle('aktiv', b.dataset.ziel === ui.ansicht));
  $('#vereinsname').textContent = daten.verein || 'Kegelabend';
  document.title = daten.verein || 'Kegelabend';
  const ansichten = { abend: ansichtAbend, abrechnung: ansichtAbrechnung, statistik: ansichtStatistik, einstellungen: ansichtEinstellungen };
  $('#inhalt').innerHTML = ansichten[ui.ansicht]();
  const leiste = ui.ansicht === 'abend' && !!aktuellerAbend();
  $('#aktionsleiste').hidden = !leiste;
  document.body.classList.toggle('mit-aktion', leiste);
  if (ui.blatt) blattZeichnen();
  if (ui.spiel) spielZeichnen();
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
  return `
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
  const zeilen = [...a.teilnehmer].sort(nachName).map((id) => {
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
          <span class="betrag">${euro(z.betrag)}</span>
        </button>
        <div class="knopfreihe">
          ${schnell.map((e) => direkt('schnell-buchen', `data-ereignis="${e.id}"`, esc(e.symbol), z.ereignisse[e.id], e.name)).join('')}
          ${direkt('schnell-spiel', 'data-art="g"', '🏆', z.gewonnen, 'Spiel gewonnen', 'sieg')}
          ${direkt('schnell-spiel', 'data-art="v"', '❌', z.verloren, 'Spiel verloren', 'niederlage')}
          <button class="direkt mehr" data-aktion="spieler-oeffnen" data-id="${id}" aria-label="Alles für ${esc(mitgliedName(id))}">⋯</button>
        </div>
      </div>`;
  }).join('');
  const legende = [...schnell.map((e) => `${esc(e.symbol)} ${esc(e.name)}`), '🏆 gewonnen', '❌ verloren'].join(' · ');

  const eintraege = [
    ...a.buchungen.map((b) => {
      const e = ereignis(b.ereignis);
      return { typ: 'buchung', id: b.id, zeit: b.zeit, text: `${e?.symbol ?? ''} <b>${esc(mitgliedName(b.mitglied))}</b>: ${esc(e?.name ?? '?')}` };
    }),
    ...a.spiele.map((s) => (s.einzeln ? {
      typ: 'spiel', id: s.id, zeit: s.zeit,
      text: s.gewonnen.length ? `🏆 <b>${esc(mitgliedName(s.gewonnen[0]))}</b>: Spiel gewonnen` : `❌ <b>${esc(mitgliedName(s.verloren[0]))}</b>: Spiel verloren`,
    } : {
      typ: 'spiel', id: s.id, zeit: s.zeit,
      text: `🏁 <b>${esc(s.name || 'Spiel')}</b> – 🏆 ${esc(s.gewonnen.map(mitgliedName).join(', ') || '–')} · ❌ ${esc(s.verloren.map(mitgliedName).join(', ') || '–')}`,
    })),
  ].sort((x, y) => y.zeit - x.zeit);
  const sichtbar = ui.verlaufAlle ? eintraege : eintraege.slice(0, 12);

  return `
  <div class="abendkopf">
    <div class="datum">${esc(datumLang(a.datum))}</div>
    <div class="leise">${a.teilnehmer.length} dabei · ${((n) => `${n} ${n === 1 ? 'Spiel' : 'Spiele'} · `)(a.spiele.filter((x) => !x.einzeln).length)}Kasse ${euro(kasse(ausw))}</div>
  </div>
  <p class="leise">${legende ? `Knopf antippen = eins dazu (${legende}). ` : ''}Name oder ⋯ antippen = alles andere.</p>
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
  const hatEintraege = z.betrag || z.gewonnen || z.verloren || Object.keys(z.ereignisse).length;
  ziel.innerHTML = `
    <div class="blatt-kopf">
      <div><h2>${esc(mitgliedName(id))}</h2><div class="leise">bisher ${euro(z.betrag)}</div></div>
      <button class="zu" data-aktion="blatt-zu" aria-label="Schließen">✕</button>
    </div>
    <div class="blatt-koerper">
      <div class="ereignisliste">
        ${evs.map((e) => `
          <div class="ereignis">
            <button class="plus" data-aktion="buchen" data-ereignis="${e.id}">
              <span class="symbol">${esc(e.symbol)}</span>
              <span class="bez">${esc(e.name)}<span class="preis">${e.preis ? euro(e.preis) : 'kostenlos'}</span></span>
              <span class="anzahl">${z.ereignisse[e.id] || 0}</span>
            </button>
            <button class="minus" data-aktion="buchung-minus" data-ereignis="${e.id}" ${z.ereignisse[e.id] ? '' : 'disabled'} aria-label="${esc(e.name)} eins weniger">−</button>
          </div>`).join('')}
      </div>
      ${evs.length ? '' : '<p class="leer">Keine Ereignisse aktiv. Lege welche unter Einstellungen an.</p>'}
      <div class="ereignisliste abstand">
        ${[['g', '🏆', 'Spiel gewonnen', daten.spielPreise.gewonnen, z.gewonnen], ['v', '❌', 'Spiel verloren', daten.spielPreise.verloren, z.verloren]].map(([art, sym, text, preis, n]) => `
          <div class="ereignis">
            <button class="plus" data-aktion="blatt-spiel" data-art="${art}">
              <span class="symbol">${sym}</span>
              <span class="bez">${text}<span class="preis">${preis ? euro(preis) : 'kostenlos'}</span></span>
              <span class="anzahl">${n}</span>
            </button>
            <button class="minus" data-aktion="spiel-minus" data-art="${art}" ${n ? '' : 'disabled'} aria-label="${text} eins weniger">−</button>
          </div>`).join('')}
      </div>
      ${hatEintraege ? '' : `<button class="knopf gefahr breit" data-aktion="teilnehmer-raus">Heute doch nicht dabei</button>`}
    </div>`;
}

// ----- Blatt: Spielergebnis -----

function spielZeichnen() {
  const a = aktuellerAbend();
  const dlg = $('#dlg-spiel');
  if (!a || !ui.spiel) { if (dlg.open) dlg.close(); return; }
  const s = ui.spiel;
  const vorlagen = daten.spielVorlagen || [];
  const namen = [...new Set(daten.abende.flatMap((x) => x.spiele.map((sp) => sp.name)).filter(Boolean))]
    .filter((n) => !vorlagen.includes(n)).sort((x, y) => x.localeCompare(y, 'de'));
  const eigenerName = vorlagen.includes(s.name) ? '' : s.name;
  const zaehl = { g: 0, v: 0 };
  for (const w of Object.values(s.erg)) if (w in zaehl) zaehl[w]++;
  const p = daten.spielPreise;
  const seg = (id, wert, text) => `<button class="${wert} ${s.erg[id] === wert ? 'an' : ''}" data-aktion="spiel-setzen" data-id="${id}" data-wert="${wert}">${text}</button>`;

  $('#dlg-spiel-inhalt').innerHTML = `
    <div class="blatt-kopf"><h2>Spiel eintragen</h2><button class="zu" data-aktion="spiel-zu" aria-label="Schließen">✕</button></div>
    <div class="blatt-koerper">
      <p class="schritt">1. Welches Spiel?</p>
      <div class="chips">
        ${vorlagen.map((n) => `<button class="chip ${s.name === n ? 'an' : ''}" data-aktion="spiel-vorlage" data-name="${esc(n)}">${esc(n)}</button>`).join('')}
      </div>
      <input type="text" id="spiel-name" class="abstand-klein" list="spielnamen" value="${esc(eigenerName)}" placeholder="… oder anderes Spiel eintippen" autocomplete="off">
      <datalist id="spielnamen">${namen.map((n) => `<option value="${esc(n)}">`).join('')}</datalist>
      <p class="schritt">2. Wer hat gewonnen, wer verloren?</p>
      ${[...a.teilnehmer].sort(nachName).map((id) => `
        <div class="ergebniszeile">
          <span class="name">${esc(mitgliedName(id))}</span>
          <div class="segment">${seg(id, 'g', '🏆')}${seg(id, 'v', '❌')}${seg(id, 'n', '–')}</div>
        </div>`).join('')}
      <div class="zeile abstand">
        <button class="knopf" data-aktion="spiel-rest" data-wert="v">Rest ❌ verloren</button>
        <button class="knopf" data-aktion="spiel-rest" data-wert="g">Rest 🏆 gewonnen</button>
      </div>
      <p class="leise">Gewonnen ${euro(p.gewonnen)}, verloren ${euro(p.verloren)} pro Spiel. „–“ = hat nicht mitgespielt.</p>
      <button class="knopf haupt breit" data-aktion="spiel-speichern" ${zaehl.g + zaehl.v ? '' : 'disabled'}>
        Speichern (🏆 ${zaehl.g} · ❌ ${zaehl.v})
      </button>
    </div>`;
}

// ----- Ansicht: Abrechnung -----

function abrechnungText(a) {
  const ausw = auswerten([a]);
  const evs = benutzteEreignisse([a]);
  const zeilen = [...ausw.keys()].sort(nachName).map((id) => {
    const z = ausw.get(id);
    const teile = evs.filter((e) => z.ereignisse[e.id]).map((e) => `${e.name} ${z.ereignisse[e.id]}`);
    if (z.gewonnen) teile.push(`gewonnen ${z.gewonnen}`);
    if (z.verloren) teile.push(`verloren ${z.verloren}`);
    return `${mitgliedName(id)}: ${euro(z.betrag)}${teile.length ? ` (${teile.join(', ')})` : ''}`;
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
          <th>🏆</th><th>❌</th><th>Betrag</th>
        </tr></thead>
        <tbody>
          ${personen.map((id) => {
            const z = ausw.get(id) || leereZeile();
            return `<tr><td>${esc(mitgliedName(id))}</td>${evs.map((e) => zelle(z.ereignisse[e.id])).join('')}${zelle(z.gewonnen)}${zelle(z.verloren)}<td class="summe">${euro(z.betrag)}</td></tr>`;
          }).join('')}
        </tbody>
        <tfoot><tr>
          <td>Gesamt</td>
          ${evs.map((e) => `<td>${summe((z) => z.ereignisse[e.id] || 0)}</td>`).join('')}
          <td>${summe((z) => z.gewonnen)}</td><td>${summe((z) => z.verloren)}</td><td>${euro(summe((z) => z.betrag))}</td>
        </tr></tfoot>
      </table>
    </div>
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
    spitze('🏆 Meiste Siege', (z) => z.gewonnen),
    spitze('📈 Beste Siegquote (ab 5 Spielen)', (z) => (z.gewonnen + z.verloren >= 5 ? quote(z) : null), (n) => `${n} %`, 0),
    spitze('💶 Größter Kassenbeitrag', (z) => z.betrag, euro),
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
          <th>🏆</th><th>❌</th><th>Quote</th><th>Betrag</th>
        </tr></thead>
        <tbody>
          ${personen.map((id) => {
            const z = ausw.get(id);
            const q = quote(z);
            return `<tr><td>${esc(mitgliedName(id))}</td><td>${z.abende.size}</td>${evs.map((e) => `<td class="${z.ereignisse[e.id] ? '' : 'null'}">${z.ereignisse[e.id] || 0}</td>`).join('')}<td>${z.gewonnen}</td><td>${z.verloren}</td><td>${q === null ? '–' : q + ' %'}</td><td class="summe">${euro(z.betrag)}</td></tr>`;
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
    <p class="leise">Symbol, Name, Strafgeld in €. Die ersten ${SCHNELL_ANZAHL} eingeschalteten stehen beim Abend als Direktknopf neben jedem Namen; mit ↑ nach vorne holen.</p>
    <div class="liste-bearb ereignisse">
      ${daten.ereignisse.map((e, i) => `
        <div class="bearb ${e.aktiv ? '' : 'inaktiv'}">
          <input type="text" class="symbol" value="${esc(e.symbol)}" data-aendern="ereignis-symbol" data-id="${e.id}" aria-label="Symbol">
          <input type="text" class="name" value="${esc(e.name)}" data-aendern="ereignis-name" data-id="${e.id}" aria-label="Name">
          <input type="text" class="preis" inputmode="decimal" value="${preisText(e.preis)}" data-aendern="ereignis-preis" data-id="${e.id}" aria-label="Preis in Euro">
          <div class="knoepfe">
            <button class="klein" data-aktion="ereignis-hoch" data-id="${e.id}" ${i ? '' : 'disabled'} aria-label="nach oben">↑</button>
            <button class="klein" data-aktion="ereignis-aktiv" data-id="${e.id}">${e.aktiv ? 'an' : 'aus'}</button>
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
    <p class="leise">Preisänderungen gelten nur für neue Buchungen; schon Gebuchtes behält seinen Preis.</p>
  </section>

  <section class="karte">
    <h2>Spiele zur Auswahl</h2>
    <div class="liste-bearb">
      ${(daten.spielVorlagen || []).map((n, i) => `
        <div class="bearb">
          <input type="text" class="name" value="${esc(n)}" data-aendern="vorlage-name" data-i="${i}" aria-label="Spielname">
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
    <p class="leise">Die Daten liegen nur auf diesem Gerät. Nach jedem Abend eine Sicherung speichern, z. B. per Teilen an dich selbst oder in die Cloud. Letzte Sicherung: ${esc(sicherung)}.</p>
    <div class="zeile">
      <button class="knopf haupt" data-aktion="export">💾 Sicherung speichern</button>
      <label class="knopf">📂 Sicherung einlesen
        <input type="file" accept="application/json,.json" data-aendern="import" hidden>
      </label>
    </div>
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

// Ein Spielergebnis für eine einzelne Person (Direktknopf 🏆/❌).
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
    const a = { id: neueId(), datum: ui.startDatum || heute(), erstellt: Date.now(), teilnehmer, buchungen: [], spiele: [], abgeschlossen: false };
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
    hinweis(`${el.dataset.art === 'g' ? '🏆 Gewonnen' : '❌ Verloren'}: ${mitgliedName(id)}`, {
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
    spielZeichnen();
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
    daten.aktuellerAbend = null;
    speichern();
    zeichnen();
    hinweis('Abend beendet. Denk an die Sicherung!', { text: 'Jetzt sichern', tun: () => aktionen.export() });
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
      || a.spiele.some((s) => s.gewonnen.includes(id) || s.verloren.includes(id)));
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
    daten.spielVorlagen = daten.spielVorlagen || [];
    if (!daten.spielVorlagen.includes(name)) daten.spielVorlagen.push(name);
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
    const name = daten.spielVorlagen[+el.dataset.i];
    if (!confirm(`„${name}“ aus der Auswahl nehmen? Schon gespielte Spiele bleiben erhalten.`)) return;
    daten.spielVorlagen.splice(+el.dataset.i, 1);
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
  export() {
    const blob = new Blob([JSON.stringify(daten, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `kegelabend-sicherung-${heute()}.json`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    daten.letzteSicherung = Date.now();
    speichern();
    if (ui.ansicht === 'einstellungen') zeichnen();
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
    if (n) daten.spielVorlagen[+el.dataset.i] = n;
    speichern();
    zeichnen();
  },
  'ereignis-symbol'(el) { const e = ereignis(el.dataset.id); if (e) { e.symbol = el.value.trim() || '•'; speichern(); zeichnen(); } },
  'ereignis-name'(el) { const e = ereignis(el.dataset.id); if (e) { e.name = el.value.trim() || e.name; speichern(); zeichnen(); } },
  'ereignis-preis'(el) { const e = ereignis(el.dataset.id); if (e) { e.preis = parseEuro(el.value); speichern(); zeichnen(); } },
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

for (const dlg of document.querySelectorAll('dialog')) {
  // Tippen auf den abgedunkelten Rand schließt das Blatt
  dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
}
$('#dlg-spieler').addEventListener('close', () => { ui.blatt = null; });
$('#dlg-spiel').addEventListener('close', () => { ui.spiel = null; });
document.addEventListener('visibilitychange', bildschirmWachHalten);

// Offline-Fähigkeit und Updates
if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
  let hatteSteuerung = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.register('sw.js').catch((e) => console.warn('Service Worker', e));
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (hatteSteuerung) hinweis('Neue Version da', { text: 'Neu laden', tun: () => location.reload() });
    hatteSteuerung = true;
  });
}
navigator.storage?.persist?.().catch(() => {});

zeichnen();
