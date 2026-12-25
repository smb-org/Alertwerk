---
name: Alertwerk
description: Dashboard „Stellwerk" für selbst betriebene Twitch-Alerts. Fünf Orte, Linienplan, ruhige Flächen.
colors:
  ground: "#10201f"
  deck: "#182c2b"
  raised: "#223a38"
  hover: "#2b4745"
  line: "#35514e"
  line-ctl: "#6b918b"
  ink: "#f1f5ee"
  muted: "#a3b8b2"
  signal: "#ffc93c"
  signal-hover: "#ffd666"
  signal-active: "#e9b42c"
  picked: "#4f7670"
  picked-ink: "#ffffff"
  danger: "#ff9b85"
  live: "#c8143c"
  live-text: "#ff7590"
  foreign: "#8fa3ff"
  foreign-bg: "#28305f"
  toast-error: "#b3361c"
  ev-raid: "#ff7a5c"
  ev-follow: "#4fd6c4"
  ev-sub: "#b69cff"
  ev-gift: "#ff8fc7"
  ev-bits: "#8fb8ff"
  ev-points: "#93d977"
  ev-hype: "#ffa14a"
  ev-chat: "#c9d3d0"
  ev-shoutout: "#f2dc6b"
  ev-stream: "#e8eee9"
  ev-test: "#c9d6d2"
  mask: "#000"
  scrim: "#10201fd9"
  scrim-soft: "#10201f52"
  shadow-toast: "#0008"
  shadow-popover: "#0009"
  shadow-dialog: "#000b"
  track-exit: "#4a3d22"
  share-2: "#8fa3ff"
  share-3: "#d98fd0"
  share-4: "#c9b27a"
  topfi-from: "#233d34"
  topfi-to: "#15231f"
  topfi-glow: "#516b5b"
  topfi-mint: "#d5efdc"
  topfi-avatar: "#c9d2c9"
  topfi-figure: "#51625b"
  topfi-shadow: "#0006"
  topfi-subtitle-bg: "#101411dc"
  topfi-subtitle-line: "#ffffff3d"
  topfi-subtitle-ink: "#f5fff6"
typography:
  display:
    fontFamily: "Schibsted Grotesk"
    fontSize: "32px"
    fontWeight: 800
    lineHeight: 1.1
    letterSpacing: "-0.015em"
  headline:
    fontFamily: "Schibsted Grotesk"
    fontSize: "26px"
    fontWeight: 800
    lineHeight: 1.2
  title:
    fontFamily: "Schibsted Grotesk"
    fontSize: "18px"
    fontWeight: 700
    lineHeight: 1.25
  body:
    fontFamily: "Schibsted Grotesk"
    fontSize: "14px"
    fontWeight: 400
    lineHeight: 1.45
  control:
    fontFamily: "Schibsted Grotesk"
    fontSize: "14px"
    fontWeight: 600
  label:
    fontFamily: "Schibsted Grotesk"
    fontSize: "13px"
    fontWeight: 600
  small:
    fontFamily: "Schibsted Grotesk"
    fontSize: "13px"
    fontWeight: 400
  micro:
    fontFamily: "Schibsted Grotesk"
    fontSize: "12px"
    fontWeight: 400
  mono:
    fontFamily: "Commit Mono"
    fontSize: "11px"
    fontWeight: 400
    lineHeight: 1
rounded:
  sm: "8px"
  md: "12px"
  pill: "99px"
spacing:
  xs: "4px"
  sm: "8px"
  md: "12px"
  lg: "16px"
  xl: "20px"
  page: "28px"
components:
  button:
    backgroundColor: "transparent"
    textColor: "{colors.ink}"
    typography: "{typography.control}"
    rounded: "{rounded.sm}"
    padding: "0 14px"
    height: "36px"
  button-primary:
    backgroundColor: "{colors.signal}"
    textColor: "{colors.ground}"
    typography: "{typography.control}"
    rounded: "{rounded.sm}"
    padding: "0 14px"
    height: "36px"
  button-quiet:
    backgroundColor: "transparent"
    textColor: "{colors.muted}"
    typography: "{typography.control}"
    rounded: "{rounded.sm}"
    padding: "0 14px"
    height: "36px"
  input:
    backgroundColor: "{colors.ground}"
    textColor: "{colors.ink}"
    typography: "{typography.body}"
    rounded: "{rounded.sm}"
    padding: "6px 12px"
    height: "36px"
  card:
    backgroundColor: "{colors.deck}"
    textColor: "{colors.ink}"
    rounded: "{rounded.md}"
    padding: "20px"
  chip:
    backgroundColor: "transparent"
    textColor: "{colors.ink}"
    typography: "{typography.small}"
    rounded: "{rounded.sm}"
    padding: "2px 8px"
    height: "28px"
  nav-item:
    backgroundColor: "transparent"
    textColor: "{colors.muted}"
    rounded: "{rounded.sm}"
    height: "66px"
  nav-item-active:
    backgroundColor: "{colors.signal}"
    textColor: "{colors.ground}"
    rounded: "{rounded.sm}"
    height: "66px"
  savebar:
    backgroundColor: "transparent"
    textColor: "{colors.ink}"
    typography: "{typography.control}"
    rounded: "{rounded.sm}"
    padding: "0 3px 0 14px"
    height: "44px"
  toast:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.ground}"
    typography: "{typography.control}"
    rounded: "{rounded.sm}"
    padding: "6px 8px 6px 16px"
    height: "48px"
---

# Design System: Alertwerk

Diese Datei beschreibt den Zielzustand; bis zum Abschluss des Umbaus folgt das bestehende Dashboard der alten Fassung auf `main`.

## Overview

**Creative North Star: „Das Stellwerk"**

Ein Ereignis kommt herein, läuft seine Linie entlang und biegt an Weichen ab. Das Dashboard zeigt diesen Weg: welche Regel greift, was sie auslöst und wo es hakt. Es ist ein Arbeitsgerät neben dem laufenden Stream, dunkel, ruhig und ohne Erklärabsätze. Vorlage ist der klickbare Entwurf in `docs/designs/mockups/stellwerk/`; Begründungen stehen in `docs/designs/ui-konzept-stellwerk.md`.

**Key Characteristics:**

- Fünf Orte: Live, Regeln, Alerts, Material, Kanal. Jeder hat eine Adresse.
- Gefüllt ist nur, was gewählt ist, und die eine Hauptaktion. Alles andere trennen Text, Linie und Abstand.
- Die Farbe eines Ereignisses ist überall dieselbe und steht nie allein: Name oder Icon stehen dabei.
- Zwei Radien: 8px für Bedienelemente, 12px für Flächen.
- Nichts springt.

## Colors

### Primary

- **signal** `#ffc93c` (Hover `#ffd666`, gedrückt `#e9b42c`): Gelb. Erlaubt für die eine Hauptaktion, den aktiven Ort in der Leiste, den Tastaturfokus (samt Rahmen und Anfasser gewählter Ebenen auf der Bühne) und echte Warnungen (Overlay veraltet, fehlende Berechtigung, Warnzeichen).
- **picked** `#4f7670` mit **picked-ink** `#ffffff`: „Das ist gewählt" (Reiter, Segment, Regel, Kachel, Chip, Kanal in der Liste). Kein gelber Rand, Streifen, Bogen oder Unterstrich als Auswahlzeichen. Auf gewählten Flächen gelten `--muted`, `--live-text` und `--line-ctl` = `--ink`; Ereignis-Icons sind dort schlicht `--ink`, ohne Rand und ohne Fläche; nur Linie, Weichen und Stationsring der gewählten Regel behalten ihre Farbe mit dünnem Rand in `ground`.

### Neutral

- **ground** `#10201f`: Seitengrund und Eingabefelder.
- **deck** `#182c2b`: Leiste, Flächen, Dialoge.
- **raised** `#223a38`: Hover, gefüllter Neben-Knopf.
- **hover** `#2b4745`: Hover auf bereits Angehobenem.
- **line** `#35514e`: nur Trennlinien.
- **line-ctl** `#6b918b`: Rahmen von Bedienelementen (Felder, Haken, Reglerspur).
- **ink** `#f1f5ee`: Text.
- **muted** `#a3b8b2`: Nebentext und unausgewählte Reiter. Auf `picked` wird es zu `ink`.

### Status

- **danger** `#ff9b85`: Fehler, Löschen, Sperren. Immer mit Wort.
- **live** `#c8143c`: Fläche „Stream läuft". **live-text** `#ff7590` ist dasselbe Signal als Schrift auf dunklem Grund.
- **foreign** `#8fa3ff` auf **foreign-bg** `#28305f`: nur „nicht dein Kanal".
- **toast-error** `#b3361c`: Fehler-Icon auf der hellen Meldung.

### Ereignisfarben (Linienfarben)

| Familie | Token | Wert | Ereignisse |
|---|---|---|---|
| Raid | ev-raid | `#ff7a5c` | `raid` |
| Follower | ev-follow | `#4fd6c4` | `follow`, `wave` |
| Sub | ev-sub | `#b69cff` | `sub`, `resub` |
| Verschenkte Subs | ev-gift | `#ff8fc7` | `gift` |
| Bits | ev-bits | `#8fb8ff` | `bits`, `cheer` |
| Kanalpunkte | ev-points | `#93d977` | `points` |
| Hype Train | ev-hype | `#ffa14a` | `hype`, `hyperun`, `hypeend` |
| Chatnachricht | ev-chat | `#c9d3d0` | `chat` |
| Shoutout | ev-shoutout | `#f2dc6b` | `shoutout`, `shoutoutin` |
| Stream | ev-stream | `#e8eee9` | `online`, `stream`, `offline` (keine Linie) |
| Test | ev-test | `#c9d6d2` | `test` |

### Kontraste (gemessen, WCAG 2)

| Paar | Verhältnis |
|---|---|
| ink auf ground / deck / raised / hover | 15,25 / 13,27 / 11,00 / 9,11 |
| muted auf ground / deck / raised / hover | 8,06 / 7,01 / 5,81 / 4,81 |
| picked-ink / ink auf picked | 5,05 / 4,58 |
| ground auf signal | 10,95 |
| danger auf ground / deck / raised | 8,23 / 7,17 / 5,94 |
| live-text auf ground / deck / raised | 6,57 / 5,72 / 4,74 |
| Weiß auf live | 5,80 |
| ink / muted / foreign auf foreign-bg | 11,34 / 5,99 / 5,27 |
| ground auf ink (Meldung) | 15,25 |
| line-ctl auf ground / deck / raised | 4,84 / 4,22 / 3,50 |
| signal als Fokusring auf ground / deck / raised / picked | 10,95 / 9,53 / 7,90 / 3,29 |
| picked gegen ground | 3,33 |

Auf gewählten Flächen sind `--muted`, `--live-text` und `--line-ctl` gleich `--ink` (4,58). Ereignis-Icons sind dort `--ink`; Linie, Weichen und Stationsring der gewählten Regel behalten ihre Farbe auf einem dünnen Rand in `ground`, mindestens 6,56.

**Unter der Schwelle** (Bedienelemente und Grafik 3 : 1; alle Textpaare liegen über 4,5 : 1):

| Paar | Verhältnis | Wo |
|---|---|---|
| picked gegen deck | 2,90 | gewählte Reiter, Zeilen und Kacheln auf Flächen und Dialogen |
| picked gegen raised | 2,40 | Auswahl auf angehobenem Grund |
| line gegen ground / deck / raised | 1,95 / 1,70 / 1,41 | Trennlinien; kein Bedienelement hängt daran |

### Named Rules

**Ein-Signal-Regel.** Pro Ansicht höchstens ein gelber Hauptknopf. Gelb ist nie Schmuck.

**Füll-Regel.** Gefüllt sind Auswahl und Hauptaktion. Ein Neben-Knopf bekommt nur dann eine Fläche (`raised`), wenn er sonst nicht als Knopf erkennbar wäre.

**Fremdkanal-Regel.** Blau heißt „nicht dein Kanal" und sonst nichts. Ob der Kanal der eigene ist, entscheidet das angemeldete Konto, nicht die Reihenfolge der Kanäle; daneben steht immer „Fremder Kanal". Ist das Konto nicht bekannt, bleibt der Kopf neutral.

**Status-in-Worten-Regel.** Kein Zustand allein durch Farbe oder Punkt: immer Icon und Wort.

## Typography

**Display Font:** Schibsted Grotesk (400–900), lokal ausgeliefert, Ersatz `system-ui`.
**Body:** Schibsted Grotesk. **Mono:** Commit Mono (400/700), Ersatz `ui-monospace`. Das Overlay nutzt dieselben Schriften.

### Hierarchy

| Stufe | Größe / Gewicht | Einsatz |
|---|---|---|
| display | 32 / 800 | Ortsname |
| headline | 26 / 800 | Kopf einer Detailansicht |
| title | 18 / 700 | Flächen- und Dialogtitel |
| body | 14 / 400, Zeile 1,45 | Fließtext, Felder |
| control | 14 / 600 | Knöpfe |
| label | 13 / 600, muted | Feldnamen, Reiter |
| small | 13 / 400 | Nebentext |
| micro | 12 / 400 | Achsen, Marken, Leistenbeschriftung |
| mono | 11 | Tastenkürzel |

`h1` wird bei Fensterhöhe bis 800px und bis 899px Breite 28px. Nebentext ist mindestens 12px groß; nur Tastenkürzel stehen in 11px.

### Named Rules

**Zahlen-Regel.** Commit Mono ist nur für Adressen, Koordinaten und Tastenkürzel. Alle anderen Zahlen stehen in der Textschrift mit `tabular-nums`.

## Layout

- **Hauptziel 1519 × 739** (4K bei 250 %). Jeder Ort ist dort ohne seitliches Scrollen bedienbar.
- **Leiste** links, 92px. **Kopf** 64px. Inhalt mit 20px 28px 12px Innenabstand, Abstand zwischen Blöcken 20px.
- **Höhe bis 800px:** Kopf 56px, Ortskopf 48px, Abstand 12px. Die Schrift wird nicht kleiner als oben beschrieben. Der Editor scrollt nie als Seite; Listen scrollen in sich.
- **1280 breit (auch 560 hoch):** bis 1400px Breite schrumpft der Overlay-Stand auf 72px mit zwei Wortzeilen; Nebenangaben in Werkzeugleisten fallen weg.
- **Bis 899px** (390 × 844): Leiste unten (68px), Kopf 56px, Treffflächen 44px, eine Spalte.
- **1920 und breiter:** ab 1600 × 801 werden die Seitenspalten des Editors breiter und die Kacheln mindestens 232px; Lesespalten bleiben begrenzt (Kanalliste 880px, lange Listen bis 1600px). Höhere Auflösung zeigt mehr auf einmal, nicht größer.

### Stabiles Layout

- Meldungen, Fehler, Ladezustände und Ergebnisse schieben nichts: Toast, reservierte Zeile oder Überlagerung.
- Kopfbausteine mit wechselndem Inhalt haben feste Breite (Live-Block 236 × 44px).
- Aktionen, Filter, Suche und Zählstand stehen über wachsenden Listen, nie darunter.
- Kein Scrollen im Scrollen. Lange Namen enden mit Auslassung; voll bei Hover und Fokus.

### Mengen

| Was | typisch | voll entworfen | Grenze |
|---|---|---|---|
| Bedingungen je Regel | 1–2 | 5 | 12 (Sub 13) |
| Ausgänge je Regel | 1–3 | 20 in der Anzeige (ab 5 als Tabelle) | 8 anlegbar; Server 10 |
| Weitere Aktionen je Ausgang | 0–2 | 4 | 8 |
| Regeln je Ereignis | 1–4 | 15 | 100 |
| Ersatzmedien je Alert (eines wird gezogen) | 1–3 | 20 | 100 |
| Ebenen je Alert | | 12 | 24 |
| Alerts je Kanal | 6 | 30 | 100 |
| Medien je Kanal | 10 | 60 | 100 |
| Listen / Einträge | 3 / 20 | 15 / 500 | 100 / 5000 |

Ab etwa vier Regeln wird der Plan dicht, groß bleibt nur die gewählte. Suche ab acht Einträgen. Ab 50 Einträgen nachladen.

## Elevation & Depth

Flach. Tiefe entsteht durch `ground` → `deck` → `raised`.

### Shadow Vocabulary

- **overlay** `0 18px 40px -12px rgb(0 0 0 / .6), 0 2px 8px rgb(0 0 0 / .35)` (`--shadow`): nur Dialog, Menü, Popover, Meldung.
- **Innenrahmen** `inset 0 0 0 1.5px`: Umriss ohne Maßänderung (Schalter aus, Warnstand).

### Named Rules

**Flach-Regel.** Was zur Seite gehört, hat keinen Schatten. Keine Fläche in einer Fläche.

## Shapes

- **8px:** Knöpfe, Felder, Chips, Reiter, Meldung, Balken.
- **12px:** Flächen, Dialoge, Kacheln, Stationen.
- **Kreis:** nur Profilbilder (auch Initialen), Stationen und Weichen des Plans samt Endpunkt einer Zählerlinie, Schalter und Reglerknöpfe. Inhalte der Bühne (Topfi, Alert-Ebenen) folgen dem Alert, nicht der Oberfläche.
- **Kapsel (99px):** allein der Schalter.
- **0:** Kanten an Rändern, Linien, Anfasser der Szene.

Stehen mehrere runde Elemente nebeneinander, werden sie zu Text mit Linie oder Abstand.

## Components

### Buttons

- 36px hoch (Touch 44px), 0 14px, 8px, Gewicht 600, transparent; Hover `raised`, gedrückt `line`.
- **Hauptaktion:** `signal`, Schrift `ground`, 700. Höchstens eine.
- **Gefahr:** Schrift `danger`, 1px Innenrahmen `rgb(255 155 133 / .5)`.
- **Icon-Knopf:** quadratisch, `muted`, immer mit `aria-label`; gedrückt (`aria-pressed`) `picked`.
- **Deaktiviert:** Deckkraft 0,45; der Grund steht daneben (etwa „höchstens 8").
- Keine Pfeile oder Winkel auf Knöpfen.

### Textaktionen

Steht eine Aktion allein im Inhalt, ist sie Text mit feinem Unterstrich (1px, `muted`, Versatz 4px; bei Hover in Schriftfarbe), bündig mit der Textkante; die Trefferfläche ragt 6px darüber hinaus. **Ohne** Unterstrich: in Kopf, Leisten, Werkzeugleisten, Menüs, Meldungen und Dialogfüßen.

### Chips

28px (bedienbar 32px, Touch 44px), 13px, ohne Fläche. Gewählt: `picked`. Chips sind Wahl oder Status, keine Verzierung.

### Cards

Fläche `deck`, 12px, Innenabstand = Blockabstand. Nur um Dinge, die zusammen bewegt, gewählt oder gelesen werden. Keine Karten in Karten, keine Kartenraster aus gleichen Knöpfen.

### Inputs

36px, Grund `ground`, 1px `line-ctl`, 8px. Hover-Rahmen `muted`, Fokus `signal`. Feldname darüber (13/600, muted, 6px Abstand). Zahlen im Satz oder in der Ausgangstabelle tragen nur eine Unterlinie. Ein Wert steht nie ohne Einheit. Jede neue Einstellung ist mit Vorschau oder „Test senden" prüfbar.

### Kopf

Reihenfolge: Kanal, Live-Block, Suche, Overlay-Stand, Speicherblock.

- **Kanal:** Profilbild, Name 15/700, darunter die Rolle. Ein Klick öffnet die Kanalliste (300px, Zeilen ab 52px, gewählter Kanal `picked`). Links, nie bei den Meldungen.
- **Fremder Kanal:** ganzer Kopf `foreign-bg` mit 3px Unterkante `foreign`, Profilbild 38px, Name 19/800, „Fremder Kanal · du bist Manager", Knopf „Zu deinem Kanal", Tab-Titel beginnt mit „Fremd: …". Sofort speichernde Aktionen nennen den Kanal. Unter 1100px bekommt der Kanal eine eigene Zeile.
- **Live-Block:** „Stream läuft" mit „seit 20:15, 1 Std. 12 Min.", „Stream nicht live" oder „Live-Status unbekannt" mit Grund.
- **Overlay-Stand in Worten:** „Overlay verbunden" (bei mehreren mit Anzahl), „Overlay getrennt", „Overlay veraltet", „Verbindung wird geprüft", „nicht verfügbar".
- **Speicherblock:** „Gespeichert", „Speichert sofort", „Ungespeichert: <Bereiche>" oder „Speichert …", mit Verwerfen und Speichern. Ohne Änderungen nur leiser Text, die Knöpfe sind weg; auf dem Handy steht dann auch kein Text. Ab 900px abwärts schwebt er über der unteren Leiste; der Inhalt hält dafür Platz frei.
- **Hinweis:** bekommt eine eigene 36px-Zeile im Kopf (zweizeilig gekürzt) und überdeckt nichts.

### Navigation

- **Leiste:** Icon und Wort je Ort, 66px (flach 58px). Aktiver Ort: `signal` mit `ground`, 800.
- **Hover-Menü:** öffnet bei Hover und Fokus neben der Leiste mit den Unterzielen des Orts; Pfeiltasten wandern, es schließt 250ms nach Verlassen. Jedes Ziel ist auch ohne Menü erreichbar. Warnwerte stehen mit Icon.
- **Reiter und Segmente:** Text ohne Rahmen, 32px, 13/600 muted. Gewählt: `picked`, `picked-ink`, kräftiger.

### Regeln: Linienplan

- **Linie:** 6px in Ereignisfarbe (Hover 9px). Eine Familie ist eine Linie, jede Ereignisart ein Gleis mit eigenen Regeln und eigenem „Sonst".
- **Station** (Regel): Ring 26px mit 5px Rand in Ereignisfarbe, Name, Regelsatz, Schalter. Reihenfolge von oben nach unten ist die Prüfreihenfolge; Ziehen hat eine Tastatur-Alternative. Gewählt oder getroffen: Fläche `picked`, ohne Rand.
- **Weiche:** verzweigt zu den Ausgängen. Sehr viele Regeln sammelt ein Knoten („+11 Regeln"), weitere Ausgänge „+3".
- **Anteilsbalken:** 44px, außen 8px, Segmente in abgestuften Farben, mit Griffen und Zahlenfeldern als Alternative zum Ziehen.
- **Ausgangstabelle:** ab fünf Ausgängen Zeilen mit Farbmarke, Name, Anteil und Aktion; gewählte Zeile `raised`.

### Regelsatz

Die Regel liest sich als Satz („wenn … und … dann …"). Werte sind unterstrichene Textblöcke, keine Kästen; linke Kante bündig, „und" steht davor. Klick öffnet die Auswahl (gewählte Kachel `picked`). Fehler stehen in einer reservierten Zeile.

### Alerts: Editor und Szene

- Galerie mit Vorschaubildern; Editor mit Ebenen links, Bühne mitte, Eigenschaften rechts, Zeitleiste unten. Die Bühne ist mindestens 560px breit (Hauptziel).
- Zeitleiste: Ein- und Ausgänge liegen als Balken auf dem Sichtbarkeitsbalken der Ebene, die Sprachausgabe ist eine grüne Spur mit gestrichelter Linie an ihrem Ende. Klammern von 16px vor und hinter jedem Balken schalten Start und Ende der Ebene um, eine Raute zeigt den Anker am Sprachende.
- Die rechte Spalte hat die Reiter „Ebene“ und „Alert“; sie stehen über ihrem einzigen Scrollbereich.
- Anfasser der Ebene behalten einen gelben Rahmen (Fokus und Griff). Auge und Schloss sind Editorzustände, nicht Teil des Alerts.
- **Szene:** ganzer Bildschirm im Zielformat mit Seitenspalte 320px (Liste, X/Y/Breite als Zahlen neben dem Ziehen). Andere Alerts stehen stark abgeblendet. Hinweise haben eine feste 40px-Zeile.

### Listen, Zähler, Medien

- **Listen:** Kopfzeile mit Name, Stand und Suche über den Einträgen; Einträge in Spalten ab 240px.
- **Zähler:** große Zahl (28px) mit plus/minus, Ziel als 6px-Balken in `ink`.
- **Medien:** Kacheln mit Vorschau und Name; Abspielen ist ein Knopf, nichts startet von selbst. Upload-Fortschritt, Kontingent und Verwendung sind sichtbar.

### Dialoge, Rückfragen, Meldungen

- **Dialog:** natives `<dialog>`, bis 520px, 12px, `deck`; Kopf und Fuß fest, Mitte scrollt, passt in 739px Höhe. Fokus beginnt im ersten Feld, kehrt zum Auslöser zurück, Escape ist „Abbrechen", Fehler in reservierter Zeile.
- **Live-Rückfrage:** genau eine vor allem, was sofort im laufenden Stream wirkt. Titel „Stream läuft gerade" oder „Live-Status unbekannt", ein Satz mit dem Kanalnamen. Keine doppelte Frage.
- **Meldung:** unten rechts, hell (`ink` mit `ground`), höchstens drei, 4s, mit Aktion 6s, Hover hält sie an; Fehler mit `role="alert"` und Icon.
- **Rückgängig:** Löschen und Massenaktionen antworten mit einer Meldung und „Rückgängig"; die Aktion wirkt nur im Kanal, in dem sie entstand.

### Zustände

- **Leer:** ein Satz, was fehlt, und die eine Aktion, die es füllt.
- **Laden:** Platzhalter in ungefährer Form (Kacheln 190px, Zeilen 48px).
- **Fehler:** an Ort und Stelle mit Ursache und „Neu laden"; vorhandene Eingaben bleiben.
- **Konflikt:** Dialog; hat jemand anderes gespeichert, wird nichts still überschrieben, der Weg heißt „Neu laden".
- **Verlassen mit Änderungen** und **abgelaufene Anmeldung** fragen nach, bevor etwas verloren geht.
- **Eingeladen, gesperrt, nicht gefunden:** eigene Hinweise, Aktionen mit Grund gesperrt.

### Motion

- Eine Hauptbewegung: das Signal läuft die Linie entlang, wenn geprüft oder getestet wird.
- Sonst 120–180ms mit `cubic-bezier(.2, .8, .2, 1)`; Einblenden `sw-up` 140–180ms. Nur Deckkraft, Farbe und Verschiebung, nie Maße.
- `prefers-reduced-motion`: keine Animationen und Übergänge, das Signal steht sofort am Ergebnis.

### Zugänglichkeit

- Fokus: 2px Umriss `signal`, 2px Abstand; Felder färben den Rahmen.
- Alles per Tastatur, auch Ziehen und Größe ändern. Treffflächen 36px, Touch 44px.
- Meldungen über `aria-live`, ohne Fokus zu stehlen. Offene Kontraste stehen unter „Unter der Schwelle".

### Wortwahl

Deutsch, du-Form, kurz. Knöpfe nennen die Handlung („Speichern", „Zu deinem Kanal"). Namen sind echt und sprechend, keine Füllwörter. Keine Erklärabsätze: was nötig ist, steht am Feld in einem Satz. Zustände heißen überall gleich.

## Do's and Don'ts

### Do:

- **Do** Auswahl mit `picked` füllen und Gelb für Hauptaktion, aktiven Ort, Fokus und Warnung aufheben.
- **Do** allein stehende Aktionen als bündigen, unterstrichenen Text setzen.
- **Do** Platz reservieren und Aktionen über wachsende Listen stellen.
- **Do** jeden Zustand in Worten sagen.
- **Do** bei Fremdkanal den ganzen Kopf blau zeigen und den Kanal in sofort wirkenden Aktionen nennen.

### Don't:

- **Don't** Winkel oder Pfeile auf Knöpfe setzen.
- **Don't** farbige Seitenstreifen, Bögen oder Unterstriche als Auswahl- oder Schmuckzeichen verwenden.
- **Don't** Kästen in Kästen stapeln.
- **Don't** auf gewählten Flächen ein dunkles Quadrat hinter Icons legen.
- **Don't** viele einzelne runde Elemente nebeneinander setzen.
- **Don't** Erklärabsätze oder Formular-plus-Text statt Gestaltung liefern.
- **Don't** Kartenraster mit gleichen Knöpfen oder sinnlose Füllnamen verwenden.
- **Don't** Gelb als Schmuck, Blau außerhalb des Fremdkanals oder helle Seitenflächen einsetzen.
- **Don't** etwas einschieben, das den Inhalt verschiebt.
