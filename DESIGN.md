---
name: Alertwerk
description: Dashboard „Stellwerk" für selbst betriebene Twitch-Alerts. Acht Orte, Linienplan, ruhige Flächen.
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
  shadow: "#0009"
  float: "#31504c"
  float-line: "#7fa79f"
  float-rule: "#4f706b"
  float-hover: "#385853"
  float-muted: "#c2d3ce"
  float-danger: "#ffb8a8"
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

Diese Datei beschreibt die Oberfläche in `src/dashboard/`. Weicht sie vom Code ab, gilt der Code. Aktuelle Bilder des Dashboards liegen in `docs/screenshots/`.

## Overview

**Creative North Star: „Das Stellwerk"**

Ein Ereignis kommt herein, läuft seine Linie entlang und biegt an Weichen ab. Das Dashboard zeigt diesen Weg: welche Regel greift, was sie auslöst und wo es hakt. Es ist ein Arbeitsgerät neben dem laufenden Stream, dunkel, ruhig und ohne Erklärabsätze. Vorlage war der klickbare Entwurf in `docs/designs/mockups/stellwerk/`; Begründungen stehen in `docs/designs/ui-konzept-stellwerk.md`.

**Key Characteristics:**

- Acht Orte: Live, Regeln, Szenen, Alerts, Widgets, Material, Kanal, Änderungen. Jeder hat eine Adresse, ebenso jede Szene.
- Gefüllt ist nur, was gewählt ist, und die eine Hauptaktion. Alles andere trennen Text, Linie und Abstand.
- Die Farbe eines Ereignisses ist überall dieselbe und steht nie allein: Name oder Icon stehen dabei.
- Zwei Radien: 8px für Bedienelemente, 12px für Flächen.
- Nichts springt.

## Colors

### Primary

- **signal** `#ffc93c` (Hover `#ffd666`; `--color-signal-active` `#e9b42c` ist definiert, aber nirgends verwendet): Gelb. Erlaubt für die eine Hauptaktion, den aktiven Ort in der Leiste, den Tastaturfokus (samt Rahmen und Anfasser gewählter Ebenen auf der Bühne) und echte Warnungen (Overlay veraltet, fehlende Berechtigung, Warnzeichen).
- **picked** `#4f7670` mit **picked-ink** `#ffffff`: „Das ist gewählt" (Reiter, Segment, Regel, Kachel, Chip, Kanal in der Liste). Kein gelber Rand, Streifen, Bogen oder Unterstrich als Auswahlzeichen. Auf gewählten Flächen gelten `--muted`, `--live-text` und `--line-ctl` = `--ink`; Ereignis-Icons sind dort schlicht `--ink`, ohne Rand und ohne Fläche; nur Linie, Weichen und Stationsring der gewählten Regel behalten ihre Farbe mit dünnem Rand in `ground`.

### Neutral

- **ground** `#10201f`: Seitengrund und Eingabefelder.
- **deck** `#182c2b`: Leiste, Flächen, Dialoge.
- **raised** `#223a38`: Hover, gefüllter Neben-Knopf.
- **hover** `#2b4745`: Hover auf bereits Angehobenem.
- **line** `#35514e`: Trennlinien und der Rahmen neutraler Knöpfe, die auch ihre Fläche und Schrift erkennbar macht.
- **line-ctl** `#6b918b`: Rahmen von Feldern, Haken, Reglerspur und Hover.
- **ink** `#f1f5ee`: Text.
- **muted** `#a3b8b2`: Nebentext und unausgewählte Reiter. Auf `picked` wird es zu `ink`.

### Status

- **danger** `#ff9b85`: Fehler, Löschen, Sperren. Immer mit Wort.
- **Rot nur für Fehler.** Erfolg und Hinweis stehen nie in `danger`. Ein Fehler trägt immer ein Zeichen, Farbe nie allein. Toasts kennen drei Arten: Erfolg (Haken), Hinweis (i, bleibt 10s), Fehler (Warnzeichen, roter Rand).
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
| float-line gegen ground / deck / raised / float | 6,35 / 5,53 / 4,58 / 3,33 |
| ink / float-muted / float-danger auf float | 7,99 / 5,67 / 5,32 |
| signal / ev-points auf float | 5,74 / 5,22 |
| ink / float-muted / float-danger auf float-hover | 7,08 / 5,02 / 4,71 |
| ink auf ground (gewählt im Fenster) / ground gegen float | 15,25 / 1,91 |
| signal als Fokusring auf ground / deck / raised / picked | 10,95 / 9,53 / 7,90 / 3,29 |
| picked gegen ground | 3,33 |

Auf gewählten Flächen sind `--muted`, `--live-text` und `--line-ctl` gleich `--ink` (4,58). Ereignis-Icons sind dort `--ink`; Linie, Weichen und Stationsring der gewählten Regel behalten ihre Farbe auf einem dünnen Rand in `ground`, mindestens 6,56.

**Unter der Schwelle** (Bedienelemente und Grafik 3 : 1; alle Textpaare liegen über 4,5 : 1):

| Paar | Verhältnis | Wo |
|---|---|---|
| picked gegen deck | 2,90 | gewählte Reiter, Zeilen und Kacheln auf Flächen und Dialogen |
| picked gegen raised | 2,40 | Auswahl auf angehobenem Grund |
| line gegen ground / deck / raised | 1,95 / 1,70 / 1,41 | Trennlinien und Rahmen neutraler Knöpfe; kein Bedienelement ist nur daran erkennbar |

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
- **Leiste** links, 92px, unten darin „Suchen". **Kopf** 64px. Inhalt mit 20px 28px 12px Innenabstand, Abstand zwischen Blöcken 20px.
- **Höhe bis 800px:** Kopf 56px, Ortskopf 48px, Abstand 12px. Die Schrift wird nicht kleiner als oben beschrieben. Der Editor scrollt nie als Seite; Listen scrollen in sich.
- **1280 breit (auch 560 hoch):** bis 1400px Breite stehen lange Overlay-Stände („Keine Szene verbunden“, „1 von 3 Szenen verbunden“) in zwei Wortzeilen, der Knopf ist dann rund 139px breit; Nebenangaben in Werkzeugleisten fallen weg. Bis 1199px zeigt ein gesunder Stand nur sein Zeichen.
- **Bis 899px** (390 × 844): Leiste unten (68px), Kopf 100px mit eigener Zeile für den Live-Block und Suchknopf, Treffflächen 44px, eine Spalte.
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
| Personen je Regel („Video je Person“) | 3–10 | 30 | 100 |
| Videos je Person | 1–3 | 10 | 10 |
| Ebenen je Alert | | 12 | 24 |
| Alerts je Kanal | 6 | 30 | 100 |
| Medien je Kanal | 10 | 60 | 100 |
| Listen / Einträge | 3 / 20 | 15 / 500 | 100 / 5000 |

Ab etwa vier Regeln wird der Plan dicht, groß bleibt nur die gewählte. Suche ab acht Einträgen. Ab 50 Einträgen nachladen.

## Elevation & Depth

Flach. Tiefe entsteht durch `ground` → `deck` → `raised`. Nur Schwebendes hat eine eigene Fläche, damit ein Fenster nie wie ein Auswahlfeld aussieht.

### Schwebende Fenster (`styles/float.css`)

- **`.float`:** Fläche `float` `#31504c`, Rand 1px `float-line` `#7fa79f` (mindestens 3 : 1 gegen die Seite), Schatten `--shadow`, 12px Radius, 16px Innenabstand, Titel oder erster Satz in Größe `title`.
- **`.float.float-menu`:** reine Auswahlliste (Zeilenmenü, Vorlagen, Kanalmenü, Leistenmenü, Teamliste, Bausteine, Ausrichten): 6px, 8px Radius, ohne Titel.
- **Töne im Fenster:** `muted`, `danger`, `line`, `line-ctl`, `deck`, `raised`, `hover` und `picked` zeigen dort auf die `float-…`-Stufen. Gewählt ist eine Fläche in `ground` mit Schrift `ink` und Haken, ohne Rand; Felder sind `ground` mit Rand `float-line`.
- **Auslöser:** 8px Abstand. `.float-trigger` steht in `picked`, solange sein Fenster offen ist (`aria-expanded` oder offenes `<details>`); in der gewählten Regelzeile in `ground`. Ohne Unterstrich, mit 8px Radius und normalem Innenabstand, an derselben Stelle wie geschlossen. Die Kante des Fensters steht an der Kante des Auslösers, solange es ins Bild passt. Kein Zipfel, Streifen, gelber Rahmen oder Abdunkeln. Escape schließt und führt zum Auslöser zurück.
- **Fenster schließen:** Jedes schwebende Fenster schließt mit Escape und mit einem Klick daneben; der Klick wirkt weiter (`shell/close-details.tsx`, `data-window-scope` für zugehörige Knöpfe). Fenster mit Inhalt haben oben rechts `CloseButton` („Schließen“, 32px, schmal 44px), der Fokus geht zum Auslöser zurück. Reine Auswahllisten haben keinen Knopf.
- **Dialoge** (abgedunkelter Hintergrund) behalten `deck` und bekommen Rand und Schatten aus derselben Regel. Die Speicherleiste schwebt nur am Handy und sieht dann wie ein Fenster aus.

### Shadow Vocabulary

- **overlay** `0 18px 40px -12px, 0 2px 8px` in `shadow` `#0009` (`--shadow`): nur Dialog, Fenster, Menü, Meldung. Keine eigenen Schattenwerte.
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

### Logo

„Stellhebel“: Der Hebel im Stellwerk steht in einer Raststellung, rechts begrenzt der Anschlag den Weg; so stellt eine Regel den Weg eines Ereignisses.

- **Raster:** 16×16, ein Pfad, Schiene und Schaft 3, Griff 7 Durchmesser. Favicon `assets/favicon.svg`, in der Anwendung `shell/Logo.tsx` (beide mit demselben Pfad).
- **Farben:** einfarbig; auf dunklem Grund `signal` (#ffc93c), auf hellem `ground` (#10201f). Das Favicon folgt `prefers-color-scheme`.
- **Größe und Abstand:** mindestens 16px; Freiraum ringsum mindestens eine Schienenstärke (3/16 der Breite).
- **Nicht:** verzerren, zweite Farbe, Verlauf, Schatten, Rahmen.

### Buttons

- Meist 32px oder 36px hoch (Touch 44px), 8px, transparent; Hover mit Fläche oder Rahmen. Die Grundregel setzt `raised` und 1px `line`, die Seiten-CSS nimmt beides meist zurück.
- **Hauptaktion:** `signal`, Schrift `ground`, 700, 36px oder 44px. Höchstens eine.
- **Hauptaktion bei Hover:** Die Schrift bleibt `ground`, auf Gelb steht nie helle Schrift.
- **Gefahr:** Schrift `danger`.
- **Icon-Knopf:** quadratisch, `muted`, immer mit `aria-label`; gedrückt (`aria-pressed`) `picked`.
- **Deaktiviert:** Schrift `muted`, ohne Fläche, `not-allowed`.
- Keine Pfeile oder Winkel auf Knöpfen.

### Textaktionen

Steht eine Aktion allein im Inhalt, ist sie Text mit feinem Unterstrich (1px, `muted`, Versatz 4px; bei Hover in Schriftfarbe), bündig mit der Textkante; die Trefferfläche ragt 6px darüber hinaus. **Ohne** Unterstrich: in Kopf, Leisten, Werkzeugleisten, Menüs, Meldungen und Dialogfüßen.

### Chips

Mindestens 24px (bedienbar 32px, Touch 44px), 12–13px, ohne Fläche. Gewählt: `picked`. Chips sind Wahl oder Status, keine Verzierung.

### Cards

Fläche `deck`, 12px, Innenabstand = Blockabstand. Nur um Dinge, die zusammen bewegt, gewählt oder gelesen werden. Keine Karten in Karten, keine Kartenraster aus gleichen Knöpfen.

### Inputs

36px, Grund `ground`, 1px Rahmen (`line-ctl`, in vielen Feldern noch `line`), 8px. Hover-Rahmen `muted`, Fokus `signal`. Feldname darüber (13/600, muted, 6px Abstand). Zahlen im Satz oder in der Ausgangstabelle tragen nur eine Unterlinie. Ein Wert steht nie ohne Einheit. Jede neue Einstellung ist mit Vorschau oder „Test senden" prüfbar.

**Farbfeld** (`color/ColorField.tsx`): Hexwert und daneben die Farbe auf Karomuster, überall mit demselben Farbwähler. Er steht unter oder über seinem Feld, nie auf der Bühne, solange Platz ist: Sättigung und Helligkeit, Farbton, Deckkraft, darunter „Im Alert benutzt“. Ein Zug ist ein Schritt für Rückgängig, Escape verwirft ihn, ein zweites Mal schließt. Beim Tippen im Feld schließt Escape nur ihn, das zweite verwirft den Text. Er ist nie höher als das Bild und rollt nur in niedrigen Fenstern; ist dort kein Platz neben dem Feld, bleibt er beim Tippen verborgen.

**Fehlerplatz.** Unter Feldern und im Dialogfuß ist eine Zeile für den Fehler reserviert (18 bis 36px), damit nichts springt. Ungültige Felder tragen `aria-invalid`.

**Bildauswahl** (`widgets/ImagePicker.tsx`): Vorschau und Name, darunter „Ändern“ und „Entfernen“, ohne Bild „Bild wählen“; ein fehlendes Bild heißt „Bild fehlt“ und trägt das Warnzeichen. Sie öffnet ein schwebendes Fenster unter dem Feld, sonst darüber, 252 bis 320px breit und bündig mit dem Feld, bis 899px in voller Breite mit Titel und Schließen: „Kein Bild“, die Bilder mit Vorschau nach Namen, Suche ab acht Bildern, unten der Weg zu „Material“. Nur die Liste rollt („weiter unten mehr“), und beim Suchen bleibt das Fenster stehen. Pfeile, Pos1, Ende und Eingabe wählen, Escape, „Zurück“ und ein Klick daneben schließen.

### Kopf

Reihenfolge: Kanal, Live-Block, im fremden Kanal „Zu deinem Kanal", dann Speicherstand und Overlay-Stand. Die Suche steht in der Leiste, bis 899px als Knopf im Kopf.

- **Kanal:** Profilbild, Name 15/700, darunter die Rolle. Ein Klick öffnet die Kanalliste (300px, gewählter Kanal `picked`).
- **Fremder Kanal:** ganzer Kopf `foreign-bg` mit Unterkante `foreign`, „Fremder Kanal · …", Knopf „Zu deinem Kanal", Tab-Titel beginnt mit „Fremd: ". Unter 1100px bekommt der Kanal eine eigene Zeile.
- **Live-Block:** „Stream läuft" mit „seit 20:15, 1 Std. 12 Min.", „Stream nicht live" oder „Live-Status unbekannt".
- **Overlay-Stand in Worten:** mit einer Szene „Overlay verbunden" (mit Anzahl der Seiten), ab zwei Szenen „1 von 3 Szenen verbunden"; dazu „Keine Szene verbunden", „Overlay nicht bereit" (eine Seite ist offen, kann aber nicht abspielen) und „Overlay veraltet". Eine einzelne nicht geöffnete Szene warnt nicht. Diese drei Stände öffnen ein Aufklappfeld, das den Inhalt überlagert, mit dem Weg zu „Verbindung und Status": ohne verbundene Szene bei nur einer mit ihrer Adresse und Größe, ab zwei mit „Zu den Szenen", nicht bereit und veraltet mit dem Hinweis, die Browserquelle neu zu laden.
- **Speicherstand:** „Alle Änderungen gespeichert" (kurz „Gespeichert"), „Speichert …" oder „Ungespeicherte Änderungen" (auch „in Alerts", „in einem anderen Bereich") mit „Verwerfen" und „Speichern". In „Szenen" nennt er die Szene („Ungespeichert: Gaming"). Ohne Änderungen sind die Knöpfe weg, bis 899px der ganze Block. Mit Änderungen schwebt er dort über der unteren Leiste, der Inhalt hält dafür Platz frei.

### Schnellsuche

- Strg+K, Cmd+K oder „Suchen". Am Mac löscht Strg+K in Textfeldern weiter bis zum Zeilenende. Bei offenem Dialog passiert nichts.
- Dialog, bis 640px breit, feste Höhe (bis 560px): Eingabe 44px, Treffer in Gruppen (Seiten, Linien, Regeln, Alerts, Medien, Zähler, Listen, Einstellungen), Zeilen 44px, gewählte Zeile `picked`.
- Höchstens 60 Treffer, bei mehreren Gruppen 8 je Gruppe; die Fußzeile nennt „12 Treffer", „60 von 90 Treffern …", „Keine Treffer" oder was nicht geladen wurde.
- Pfeiltasten wählen, Enter springt, Escape schließt.

### Navigation

- **Leiste:** Icon und Wort je Ort, 66px (flach 58px). Ab 900px Breite und bis 619px Fensterhöhe rücken die Einträge auf 44px zusammen, und „Suchen“ ist 36px hoch und nur ein Symbol: So passt alles ab 470px Höhe. Aktiver Ort: `signal` mit `ground`, 800.
- **Hover-Menü:** öffnet bei Hover und Fokus neben der Leiste mit den Unterzielen des Orts; Pfeiltasten wandern, es schließt 250ms nach Verlassen. Jedes Ziel ist auch ohne Menü erreichbar. Warnwerte stehen mit Icon.
- **Reiter und Segmente:** Text ohne Rahmen, 32px, 13/600 muted. Gewählt: `picked`, `picked-ink`, kräftiger.

### Strecke (Verbindung, Topfi)

Station 28px: erledigt gefüllt in `ev-points` mit dunklem Haken, offen Ring in `danger` mit Ausrufezeichen, unbekannt leerer Ring in `line-ctl`; die Linie trägt je zur Hälfte die Farbe ihrer Nachbarn und läuft immer ohne Lücke durch. Hakt es nur auf dem Weg zwischen zwei erledigten Stationen, trägt sie dessen Farbe.

### Regeln: Linienplan

- **Linie:** 6px in Ereignisfarbe (Hover 9px). Eine Familie ist eine Linie, jede Ereignisart ein Gleis mit eigenen Regeln und eigenem „Sonst".
- **Station** (Regel): Ring 26px mit 5px Rand in Ereignisfarbe, Name, Regelsatz, Schalter. Reihenfolge von oben nach unten ist die Prüfreihenfolge; Ziehen hat eine Tastatur-Alternative. Gewählt oder getroffen: Fläche `picked`, ohne Rand.
- **Weiche:** verzweigt zu den Ausgängen. Sehr viele Regeln sammelt ein Knoten („+11 Regeln"), weitere Ausgänge „+3".
- **Anteilsbalken:** 44px, außen 8px, Segmente in abgestuften Farben, mit Griffen und Zahlenfeldern als Alternative zum Ziehen.
- **Ausgangstabelle:** ab fünf Ausgängen Zeilen mit Farbmarke, Name, Anteil und Aktion; gewählte Zeile `raised`.

### Regelsatz

Die Regel liest sich als Satz („wenn … und … dann …"). Werte sind unterstrichene Textblöcke, keine Kästen; linke Kante bündig, „und" steht davor. Klick öffnet die Auswahl (gewählte Kachel `picked`). Fehler stehen in einer reservierten Zeile.

Ausnahme zu „Aktionen stehen über wachsenden Listen“: Bei „Video je Person“ stehen Namensfeld und „Hinzufügen“ unter den Zeilen, weil die neue Zeile direkt darüber entsteht, wie bei „+ Bedingung“. „Person suchen“ steht über der Liste.

### Alerts: Editor

- Galerie mit Vorschaubildern; Editor mit Ebenen links, Bühne mitte, Eigenschaften rechts, Zeitleiste unten.
- **Szenen in der Galerie:** ab zwei Szenen nennt jede Kachel unter den Regeln, wo der Alert an ist („in Gaming, IRL“, ab drei „in 3 Szenen“), die Kachel von Topfi, in welcher Szene Topfi liegt. Ein Alert, der in keiner Szene an ist, bekommt auch mit nur einer Szene die Warnung „Liegt in keiner Szene, spielt nirgends“ oder „In keiner Szene eingeschaltet, spielt nirgends“ mit „Zu den Szenen“; die Reihe der Kacheln zieht in der Höhe mit. Dieselbe Warnung steht im Regel-Editor unter der Wahl des Alerts, im Alert-Editor bei den Hinweisen (breit unter den Eigenschaften, bis 899px in der Werkzeugleiste) und im Pult unter „Test senden“: höchstens zwei Alerts aus eingeschalteten Regeln, der Rest als Zahl.
- Zeitleiste: Ein- und Ausgänge liegen als Balken auf dem Sichtbarkeitsbalken der Ebene, die Sprachausgabe ist eine grüne Spur, mit eingestelltem Ablauf je eine für Ansage und Nachricht, mit gestrichelter Linie am Sprachende. Hängt eine Ebene am Sprachende, beginnt oder endet ihr Balken an dieser Linie; eingestellt wird das nur unter „Ebene“ → „Ablauf“. Ein Klick auf die Zeile wählt die Ebene, ein Klick auf eine Zeile der Sprachausgabe öffnet ihr Feld unter „Alert“ → „Sprachausgabe“. Kommt das Video vor dem Ende des Alerts zur Ruhe, steht dort eine zweite gestrichelte Linie „Videoende“, und der Rest seines Balkens ist schwächer: Dort steht das letzte Bild.
- Die rechte Spalte hat die Reiter „Ebene“ und „Alert“; sie stehen über ihrem einzigen Scrollbereich.
- Mehrere gewählte Ebenen haben je einen gelben Rahmen ohne Anfasser. Zusammengehörige Ebenen nennt die Ebenenliste in der zweiten Zeile („Gruppe 1“), ohne Farbe oder Streifen.
- Anfasser der Ebene behalten einen gelben Rahmen (Fokus und Griff). Auge und Schloss sind Editorzustände, nicht Teil des Alerts.

### Szenen

- **Liste:** je Szene eine Zeile mit Name, Größe, Inhalt, „verbunden“, „nicht geöffnet“ oder „unbekannt“, „URL kopieren“, „Bearbeiten“ und bei weiteren Szenen „Löschen“ in `danger`; die Spalten bleiben bündig, bis 899px bricht die Zeile um. Die Hauptaktion ist „Szene hinzufügen“, darunter steht in einem Satz der Weg nach OBS.
- **Kopf des Editors:** links der Weg zurück und der Name, rechts „Gespeicherten Stand zeigen“ und „Testen“. Alles andere steht dort, wofür es gilt.
- **Drei Spalten:** links „In dieser Szene“ (256px), in der Mitte die Bühne, rechts die Einstellungen (280px); ab 1800px Breite 288 und 340px, von 1100 bis 1279px 224 und 256px. Der Editor füllt das Fenster: Die Seite rollt nicht, jede Seitenspalte rollt für sich unter ihrem Kopf. Je ein Knopf über der Bühne klappt eine Seitenspalte ein und aus, der Browser merkt es sich. Von 900 bis 1099px ist höchstens eine offen. Bis 899px Breite oder 559px Höhe stehen Bühne, Liste und Einstellungen untereinander, und nur die Seite rollt; „Einstellungen“ an der gewählten Zeile und unter der Bühne führt hinunter, ebenso die Eingabetaste auf einer Zeile, „Zurück zur Liste“ wieder hinauf.
- **Bühne:** im Format der Szene, in Breite und Höhe eingepasst und mittig; hohe Formate schmal höchstens 70 % der Fensterhöhe. Sie zeigt, was an ist, je mit 1px Rahmen in der Farbe seines Ereignisses. Darüber steht eine feste Zeile mit Größe und Verbindung oder dem, was gerade gilt („Noch nicht gespeichert …“), darunter Hintergrund, „Nur Gewähltes“, Tastenhinweise und Hilfe. Reicht der Platz nicht, fallen erst die Hinweise weg, dann wird der Hintergrund zur Auswahlliste.
- **Nichts gewählt** ist ein eigener Zustand, auch beim Öffnen: Escape oder ein Klick auf die leere Bühne führt dorthin. Rechts stehen dann Name mit „Umbenennen“, Format und Größe, Adresse und „Szene löschen“ in `danger`. Ist das Löschen gesperrt, steht der Grund mit dem Ausweg darunter; in der ersten Szene steht statt des Knopfs, dass sie sich nicht löschen lässt, solange es weitere gibt.
- **Gewähltes (rechte Spalte):** Kopf wie bei der Szene mit Zeichen, Name und darunter Art, beim Alert „Alert · <Auslöser>“; die Spalte heißt wie das Gewählte. Gruppen mit Überschrift, durch Linien getrennt: „In dieser Szene“ mit Schalter in Worten („Spielt hier“, „Spielt hier nicht“, „An in dieser Szene“, „Aus in dieser Szene“), „Entfernen“ und X, Y, Breite; darunter beim Alert eine kleine Zeichnung, die auslösende Regel, die anderen Szenen und „Im Alert-Editor bearbeiten“, beim Widget „Inhalt“ (unten), bei Topfi ohne Schalter und „Entfernen“ der Satz zur Grenze und „Topfi einstellen“. Gesperrt sind die Felder `disabled`, Schalter und Knöpfe bleiben mit `aria-disabled` fokussierbar.
- **Inhalt eines Widgets** (rechte Spalte, unter „In dieser Szene“): zuerst der Satz, wo er noch gilt, dann die Felder der Art, dieselben wie unter „Widgets“. Oft Gebrauchtes steht offen, der Rest in Gruppen, die zugeklappt in einer Zeile ihren Stand nennen („Eintrag 1 · Schibsted Grotesk · Mittel“) und offen bleiben, solange die Szene offen ist; ein Fehler öffnet seine Gruppe. Die Bühne zeichnet von „Text und Bild“ den rechts gewählten Eintrag; eine kleine Vorschau steht rechts nur, wenn die Bühne das Widget nicht zeigt oder in einer Spalte darüber liegt. „Neue Adresse“ ist immer leer und nennt den eingetragenen Host. Hält „Widgets“ Eingaben zu diesem Widget, sind die Felder gesperrt, mit einem Satz und dem Weg dorthin; umgekehrt ebenso. Eine unbekannte Art hat hier keine Felder, nur „Unter ‚Widgets‘ einstellen“.
- **Liste der Szene:** nur, was hier liegt: Widgets, Topfi, Alerts, die Überschriften bündig mit „Mehrere wählen“. Darüber stehen „Hinzufügen“ als einzige Hauptaktion und die Suche. Eine Zeile ist 40px hoch: Zeichen, Name, darunter der Zustand in Worten („an“, „aus“, „spielt hier“, „aus · spielt nirgends“), rechts Auge und ✕. Sie ist für die Tabulatortaste ein Ziel: Pfeile wählen, Leertaste schaltet, Entf entfernt, Eingabe führt zu den Einstellungen; nur auf der Bühne verschieben die Pfeile.
- **Hinzufügen:** Der Knopf am Kopf der Liste (ist sie eingeklappt, neben ihrem Knopf über der Bühne) öffnet ein Fenster von 660 × 480px, gleich groß bei wenigen wie bei vielen Einträgen, in niedrigeren Fenstern so hoch wie das Sichtbare, bis 899px über die volle Breite. Titel, Suche und Spaltenköpfe stehen fest, die Einträge rollen je Spalte: links „Vorhandenes dazuholen“ mit dem Filter Alle, Widgets, Alerts, rechts „Neu anlegen“ mit „Alert · Mit Vorlage und Auslöser“ und je einem Eintrag je Widget-Art; bis 899px zeigt ein Umschalter eine der beiden. Ein Widget, das auch woanders liegt, hat dort zusätzlich „Als Kopie“. Ein gesperrter Eintrag bleibt fokussierbar und nennt den Grund.
- **Formular „Neuer Alert“:** Ersetzt rechts im Fenster die Arten durch Name, Vorlage „Banner“ oder „Karte“ und „Ausgelöst durch“. „Noch nichts“ ist voreingestellt. Je Auftrag gehen höchstens 10 neue Auslöser; ruhende zählen mit. Bei 10 ausstehenden Regeln ist die Auslöserwahl gesperrt, ein Alert ohne Auslöser lässt sich weiter anlegen. Beide Vorlagen sind vollständige Alerts mit eigenem `frame`, Stimme und KI aus. Mit Auslöser sagt die Hilfe, dass die Regel erst mit „Speichern“ entsteht und bis dahin der bisherige Alert spielt. „Verschenkte Subs“ werden nach der Regelauswertung vor Sub-Regeln geprüft, die Geschenke einschließen; wenn es solche Regeln gibt, nennt die Hilfe das. Ist die Szene in OBS nicht geöffnet, sagen rechte Spalte und Live-Rückfrage, dass der Alert nicht zu sehen ist, solange das so ist. Das ist keine Sperre.
- **Hier als Kopie:** Steht rechts neben „Inhalt“, wenn das Widget in einer weiteren Szene liegt. Es legt sofort ein eigenes Widget an und ändert den Szenenentwurf: Die Kopie übernimmt Platz, Auge und geänderten Inhalt, das Original wird hier zum Entfernen vorgemerkt. Mit „Verwerfen“ bleibt das Original in der Szene; die Kopie bleibt unter „Widgets“.
- **Neu anlegen:** Die Wahl legt das Widget sofort an, nimmt es in den Entwurf, schließt das Fenster und setzt den Fokus in sein erstes Feld; die Meldung sagt, dass es in der Szene erst mit „Speichern“ gilt. Solange ist das Fenster gesperrt, auch gegen Escape und „Zurück“, höchstens 15 Sekunden ohne Antwort. Ist der Ausgang unklar, bleibt es offen, sagt das und übernimmt nichts von selbst. „Verwerfen“ meldet, dass das Widget unter „Widgets“ bleibt, mit Weg dorthin.
- **Auge:** schaltet Alerts und Widgets nur für diese Szene, mit „Speichern“. Ein gesperrtes Auge bleibt fokussierbar und nennt den Grund; zurück auf den gespeicherten Stand geht es immer. Ist ein Widget erst im Entwurf an und lässt sich nicht mehr zeigen, etwa ohne Eintrag, bleibt das Auge an, nennt den Grund und sperrt „Speichern“, bis es aus ist oder wieder etwas zeigt. Was aus ist, fehlt auf der Bühne; sein Umriss (1px, weiß gestrichelt, mit Schild „aus“) steht dort nur, solange Zeiger oder Fokus auf seiner Zeile oder einem seiner Platzfelder ist, bis 899px nur beim Fokus.
- **Testen:** Der Knopf im Kopf öffnet „Alert testen“, so breit wie die Einstellungen und über ihnen; sind sie eingeklappt, gehen sie mit auf. Das Szenenbild bleibt frei, und der Editor bleibt bedienbar: Das Fenster ist nicht modal und schließt nicht beim Klick daneben, nur mit ✕, Escape oder dem Knopf. Was es in den Einstellungen verdeckt, überspringt die Tabulatortaste; was darunter zu sehen ist, bleibt bedienbar. Bis 899px liegt es direkt unter dem Bild über dem, was folgt. Darin stehen die Alerts der Szene (Ausgeschaltetes mit „aus“), der Haken „Auch in OBS abspielen“, ein Satz, was „Abspielen“ tut, und der Knopf; der Satz hat festen Platz, damit nichts springt. Gespielt wird im Szenenbild am Platz aus dem Entwurf, mit Ton und Stimme: Über der Bühne steht, was wo spielt, andere Alerts und Topfi sind so lange weg, Rahmen und Anfasser auch. „Anhalten“ und Escape gelten nur hier; in OBS läuft ein Test zu Ende. Blockiert der Browser den Ton, läuft das Bild weiter und die Meldung bietet „Noch einmal“.
- **Entfernen:** ✕ nimmt das Element aus der Szene, nicht aus seiner Bibliothek. Bis zum Speichern bleibt die Zeile durchgestrichen mit „Zurückholen“ stehen, rechts steht, was daraus wird. Hat jemand anderes ein hier geändertes Element entfernt, nennt seine Zeile das, mit „Wieder hinzufügen“ und „Änderung verwerfen“.
- **Spielt dann nirgends:** Verliert ein Alert mit dem Entwurf seinen letzten eingeschalteten Platz, steht das in `signal` an seiner Zeile und als Zahl über der Bühne. Gespeichert werden kann trotzdem.
- **Zum Inhalt:** Ein Doppelklick auf der Bühne öffnet beim Alert den Alert-Editor; beim Widget setzt er den Fokus in sein erstes Feld rechts und verlässt die Szene nicht. Wer aus Galerie, Widgets oder Regeln zu etwas springt, das nicht hier liegt, landet im Fenster „Hinzufügen“ auf seinem Eintrag.
- **Ungespeichertes:** Was sich beim Speichern ändert, steht in Worten in der Unterzeile („kommt dazu“, „wird entfernt“, „wird eingeschaltet“, „neuer Platz“, „Inhalt geändert“, „zieht hierher“; mehrere als „+1“), markiert wie „Entwurf" bei Regeln, nicht nur durch Farbe. Die feste Zeile über der Bühne sagt „Noch nicht gespeichert: Im Stream gilt der alte Stand." Im Kopf zeigt „Gespeicherten Stand zeigen" (`aria-pressed`), was jetzt gilt; dabei ist Ändern gesperrt.
- **Hier und nebenan geändert:** Zwischen der festen Zeile und der Bühne steht ein Hinweis auf `deck`, der je Element den fremden Wert nennt („Raid liegt nebenan bei X 40, Y 10“), rechts „Meine Werte behalten“ und „Stand von nebenan übernehmen“ für alles zusammen. Bis dahin ist „Speichern“ gesperrt, die Zeilen tragen „nebenan geändert“. Der Hinweis ist mindestens 72px hoch, die Bühne wird um so viel kleiner; ist die Mitte schmaler als 800px, stehen die Knöpfe darunter.
- **Inhalt nebenan geändert:** Felder, die nur nebenan geändert sind, werden übernommen. Haben beide dasselbe Feld geändert, nennt der Hinweis über der Bühne das Widget („Einträge nebenan geändert“), und oben in „Inhalt“ steht ein zweiter, der je Feld den fremden Wert zeigt (bei der Adresse nur den Host), mit „Meine Eingaben behalten“ und „Stand von nebenan übernehmen“. Bis dahin ist „Speichern“ gesperrt.
- **Mehrere Alerts:** Umschalt-Klick oder „Mehrere wählen“. Rechts stehen Anzahl, Namen, „Hier einschalten“ oder „Hier ausschalten“ (beide nur bei gemischter Auswahl), „Entfernen“ für alle und der Satz zum gemeinsamen Ziehen.
- **Anderswo:** Mit nur einer Szene zeigen Galerie, Widgets, Pult und Topfi keine Szenennamen. **Verbindung** führt je Szene eine Zeile mit Name und Zustand, darunter „Zu den Szenen“ und den Weg nach OBS; ihre Adresse gibt es nur unter „Szenen“, die Goal-Adresse bleibt dort. **Topfi** nennt ab zwei Szenen die seine („So erscheint Topfi in „IRL““) und zeigt sie in deren Format; ist nur diese nicht geöffnet, hakt die Station „Overlay“ und nennt sie. Der Verlauf und das Ereignisdetail nennen Szenen beim Namen, eine gelöschte als „gelöschte Szene“.

### Listen, Zähler, Medien

- **Listen:** Kopfzeile mit Name, Stand und Suche über den Einträgen; Einträge in Spalten ab 240px.
- **Zähler:** große Zahl (28px) mit plus/minus, Ziel als 6px-Balken in `ink`.
- **Medien:** Kacheln mit Vorschau und Name; Abspielen ist ein Knopf, nichts startet von selbst. Upload-Fortschritt, Kontingent und Verwendung sind sichtbar.

### Widgets

- **Seite:** „Widget hinzufügen“ steht im Kopf, ohne Widget unter „Noch kein Widget.“. Eine Art, von der so viele da sind, wie gehen, bleibt mit Grund gesperrt im Menü. Ab zwei Widgets steht links die Liste aller (240px, Name und „Eingeblendet“ oder „Ausgeblendet“; bis 899px darüber in zwei Spalten), rechts das gewählte; nur die Seite rollt, nichts klebt. Wer mit ungespeicherter Eingabe wechselt oder anlegt, wird gefragt. Neben dem Namen stehen „In der Szene platzieren“ und „Widget löschen“ als Text. Ab zwei Szenen weicht der erste Sprung einer Zeile „Platzieren in“ mit einem Link je Szene, in der das Widget liegt. Darunter steht „Hinzufügen zu“ mit einem umrandeten Knopf je übriger Szene, auch wenn es nirgends liegt: Er öffnet die Szene mit dem Widget im Entwurf; gespeichert wird erst dort.
- **Text und Bild:** Name, Format, Zeitplan als Satz und ab zwei Einträgen der Wechsel, darunter die Vorschau des gewählten Eintrags, gezeichnet wie im Overlay auf Karomuster. Die Einträge sind eine Reihe von Segmenten (Nummer und Text oder Bildname, ein unvollständiger mit Warnzeichen); darunter die Felder des gewählten. Umgeordnet wird mit „Nach vorn“ und „Nach hinten“, nicht durch Ziehen.
- **Fremde Seite:** Name, Adresse und Größe als „Breite × Höhe Pixel“. Die gespeicherte Adresse zeigt die Oberfläche nie: Das Feld ist leer, mit eingetragener heißt es „Neue Adresse“ und nennt darunter den Host. Unter dem Formular steht, dass Alertwerk nicht erkennt, ob die Seite erscheint. Ohne Adresse ist das Einblenden gesperrt („Adresse fehlt.“).
- **Schalter** (Seite und Pult): „Einblenden“ oder „Ausblenden“, immer gleich breit, daneben der Zustand in Worten („Ausgeblendet · Chat verbunden“). Ist das Einblenden gesperrt, steht dort der Grund. Ausblenden geht immer und fragt nie nach. Der Schalter gilt für alle Szenen, in denen das Widget liegt; ab zwei Szenen nennt der Zustand sie („Ausgeblendet · liegt in Gaming, IRL“, „Eingeblendet seit 20:15 in 1 von 2 Szenen (Gaming)“), und läuft es nur in einem Teil, steht daneben „Überall einblenden“. Dieser Link behält den Fokus, bis er nach dem Einblenden verschwindet; erst dann geht der Fokus auf den Schalter.
- **Einstellungen:** zwei Spalten, bis 899px eine, neben der Liste schon bis 1199px. Listen von Wörtern sind Chips unter ihrem Eingabefeld. Gespeichert wird über den Speicherstand im Kopf.
- **In der Szene:** Das Widget steht unter den Alerts, gezeichnet wie im Overlay. Ein Namensschild hat es nicht: Hot Words zeigt seinen Namen und Beispieldaten selbst, Text und Bild den ersten Eintrag, beim gewählten Widget den rechts gewählten. Ohne Eintrag steht dort ein Rahmen mit dem Namen. Eine fremde Seite ist immer ein solcher Rahmen mit Name und darunter Host oder „Adresse fehlt“, lange Werte gekürzt mit Titel, ohne Schild „ausgeblendet“; das Dashboard lädt sie nie.
- **Pult:** eine Zeile je Widget mit Schalter und Zustand, mit Zeitplan auch diesem. Bis zu zwei Widgets stehen als Letztes unter dem Ereignisstrom, der dafür nur ab 1100px Breite Höhe abgibt. Ab drei stehen sie über die ganze Breite unter Bühne und Strom, in Spalten ab 560px: Dann rollt die Seite, und der Strom behält seine Höhe. Darüber rückt nichts. Ohne Widget fehlt der Block. Lange Szenennamen kürzt die Zeile auf eine Zeile, bis 599px auf zwei; der volle Text steht im Titel.
- **Bühne im Pult:** ab zwei Szenen darunter die Wahl „Szene“ (gilt je Kanal für den Tab, voreingestellt die erste) und „spielt in allen Szenen des Alerts“ zu „Nochmal abspielen“, das dann in der Live-Rückfrage auch so heißt. Der Rahmen bleibt 16:9; eine Szene anderen Formats steht darin mittig mit Karomuster und Kontur. Gezeigt wird das letzte Ereignis, das in dieser Szene lief, sonst „In dieser Szene lief zuletzt nichts.“; ist sie nicht geöffnet, sagt das eine Marke unten rechts über dem Bild.

### Dialoge, Rückfragen, Meldungen

- **Dialog:** natives `<dialog>`, bis 520px, 12px, `deck`, Rand `float-line`, Schatten `--shadow`; Escape ist „Abbrechen", Fehler in reservierter Zeile. Einfache Fragen (Regeländerungen verwerfen, Liste ohne Regel löschen, Manager entfernen) nutzen `window.confirm`.
- **Verlassen mit Ungespeichertem** (`shell/LeaveDialog.tsx`): wer eine Szene mit ungespeicherten Änderungen verlässt, liest „<Szene> hat ungespeicherte Änderungen“ und das Ziel. „Abbrechen“ steht links und hat den Fokus, rechts „Verwerfen“ und „Speichern“; ist „Speichern“ gesperrt, steht der Grund darüber. „Zurück“ im Browser ist „Abbrechen“. Gewechselt wird erst nach „Verwerfen“ oder gelungenem Speichern, und dann geschieht, was angeklickt war. Der Alert-Editor fragt mit `window.confirm`.
- **Live-Rückfrage** (`shell/live-ask.tsx`): kommt vor allem, was sofort in den laufenden Stream wirken kann, also bei laufendem Stream oder unbekanntem Status. Titel „Stream läuft gerade" oder „Live-Status unbekannt", ein Satz mit dem Kanalnamen, „Abbrechen" und „Trotzdem …".
  - Ist der Status noch nicht da, sperrt der Dialog sofort, wird aber erst nach 400ms sichtbar („Live-Status wird geprüft …"). Nach 8s gilt der Status als unbekannt.
  - Eine Frage je Aktion: Ein zweiter Auslöser, während sie steht, zählt nicht.
- **Testzeile der Regel:** Ein Text sagt, womit getestet wird, in Worten statt in Feldern: „Kim · Neuer Sub · Stufe 1". Er ist der einzige Weg zu den Testwerten und trägt deshalb ihr Regler-Symbol im selben Knopf. Der Name der Regel steht nur in Titel und `aria-label`. Daneben steht immer von selbst, ob die Regel damit greift: „würde greifen", „greift nicht: ab 100 Bits" (die erste Bedingung, die nicht passt, dazu „und 2 weitere"), ohne Bedingungen „greift immer", mit der Tabelle „Video je Person" allein „greift bei den Personen der Liste"; mit Cooldown steht statt „immer" dahinter „außer im Cooldown". Stehen eingeschaltete Regeln darüber, folgt „wenn keine Regel darüber passt"; eine ausgeschaltete Regel sagt „ist aus". Haken, Kreuz oder Info-Zeichen stehen davor. Nach einer Änderung bleibt der Text gedämpft und mit Uhr stehen, bis die neue Antwort da ist; Meldungen, Fokuswechsel und Aufklappen gibt es dabei nicht. Lässt sich nicht prüfen, steht dort, warum („Zum Prüfen fehlt ein Name", „Entwurf unvollständig") oder „nicht prüfbar", dann versucht es ein Klick erneut. Ein Klick auf ein geprüftes Ergebnis klappt die Einzelheiten auf: jede Bedingung, der erzeugte Text, der Vergleich mit echten Ereignissen, der erst jetzt geladen wird und so lange „wird geprüft …" zeigt. Eine Antwort ohne Prüfung ist reiner Text. Rechts steht „In OBS abspielen", darunter sein Hinweis „Zum Abspielen erst speichern" oder, wenn nur der Zufall über Topfi entscheidet und der Haken „Zusatzaktionen ausführen" fehlt, „Fällt die Wahl auf Topfi, spielt der Ersatz-Alert". Wird es eng, kürzen erst die Testwerte (zuerst der Name), dann die Antwort; der volle Text steht im Titel. Am Handy steht die Antwort unter den Testwerten neben dem Knopf und darf umbrechen.
- **Testwerte:** ein Dialog für Pult, Regel und Alert-Editor. In Pult und Alert-Editor öffnet ihn der Regler-Knopf neben dem Testknopf, an der Regel der Text mit den Testwerten. Im Pult schließt er mit „Abbrechen" und „Test senden" und trägt den Haken, an Regel und Alert-Editor mit „Zurücksetzen" und „Fertig". „Zurück" im Browser schließt ihn. Leere Felder zeigen die Vorgabe. An einer Regel stehen dort alle Einstellungen des Tests, jede einmal: oben „Testen als" und bei Subs „Neuer Sub" oder „Resub", bei einer Tabelle „Video je Person" die Person anstelle des Namens, unter den Feldern „Variante" und „Zusatzaktionen ausführen" (nur wenn das, was der Test spielt, welche hat oder der Zufall bei Topfi landen kann). Der Hinweis darunter nennt Topfi nur, wenn der Haken darüber entscheidet. Im Pult nennt er Topfi, und unter dem Haken steht „Ohne Haken spielt statt Topfi der Ersatz-Alert", sobald eine eingeschaltete Regel Topfi spielen kann. „Zurücksetzen" setzt alles davon zurück. Im Alert-Editor gelten die Werte je Ereignisart unter „Vorschau mit:" für Bühne, Stimme und „In OBS abspielen", übernommen beim Schließen; bei „Test" fehlt der Regler, weil der Alert davon nichts zeigt. Nichts davon wird gespeichert.
- **Meldung:** unten rechts, hell (`ink` mit `ground`), immer nur eine; die neue ersetzt die alte. 4s; bleibende Fehler nur dort, wo sie ausdrücklich so gesendet werden. Fehler mit `role="alert"` und rotem Innenrahmen.
- **Rückgängig:** im Alert-Editor für ungespeicherte Schritte, in der Meldung nach dem Löschen für Gespeichertes (siehe „Änderungen“). Diese Meldung steht 10 s und bleibt bei Zeiger oder Fokus stehen.

### Zustände

- **Leer:** ein Satz, was fehlt, und die eine Aktion, die es füllt.
- **Laden:** Platzhalter in ungefährer Form (Zeilen 44 bis 56px) oder eine reservierte Textzeile.
- **Fehler:** an Ort und Stelle mit Ursache und „Neu laden"; vorhandene Eingaben bleiben.
- **Konflikt:** hat jemand anderes gespeichert, wird nichts still überschrieben, der Weg heißt „Neu laden".
- **Verlassen mit Änderungen** und **abgelaufene Anmeldung** fragen nach, bevor etwas verloren geht.
- **Eingeladen, gesperrt, nicht gefunden:** eigene Hinweise, Aktionen mit Grund gesperrt.

### Motion

- Kurze Übergänge (150ms) für Farbe und Deckkraft. Animiert sind nur die Vorschaukacheln der Ein- und Ausgänge und das verzögerte Erscheinen der Live-Rückfrage.
- `prefers-reduced-motion`: Animationen und Übergänge dauern 0,01ms.

### Zugänglichkeit

- Fokus: 2px Umriss `signal`, 2px Abstand; Felder färben den Rahmen.
- Alles per Tastatur, auch Ziehen und Größe ändern. Treffflächen 36px, Touch 44px.
- Meldungen über `aria-live`, ohne Fokus zu stehlen. Offene Kontraste stehen unter „Unter der Schwelle".

### Wortwahl

Deutsch, du-Form, kurz. Knöpfe nennen die Handlung („Speichern", „Zu deinem Kanal"). Namen sind echt und sprechend, keine Füllwörter. Keine Erklärabsätze: was nötig ist, steht am Feld in einem Satz. Zustände heißen überall gleich.

### Änderungen

Der Verlauf ist der achte Ort der Leiste; am Handy öffnet ihn das Uhr-Symbol im Kopf. Liste und Einzelheiten stehen nebeneinander, unter 1200 px nacheinander mit „Zurück“. Kopf und Fuß beider Spalten bleiben stehen, nur der Inhalt rollt.

- **Zeile:** Zeit, Art-Symbol, was passiert ist, wer mit Rolle, Restzeit. Einen Haken hat nur, was zurückgeholt werden kann. „Zurückholen“ steht nur an Zeilen mit Gelöschtem, als Textlink. Die gezeigte Zeile liegt auf `--picked`.
- **Vorher und Nachher:** geänderte Felder in Worten, der alte Wert durchgestrichen, der neue unterstrichen. Regeln als Satz, Alerts als Vorschau.
- **Prüfansicht:** Zahlen für vollständig, mit Einschränkung und nicht möglich, jede Einschränkung mit ihrem Grund als Satz. Die eine gelbe Schaltfläche nennt die Zahl; der Platz für ihre Fehlerzeile ist fest reserviert.
- **Danach:** Das Ergebnis kommt als Toast. Nach dem Löschen trägt der Toast „Rückgängig“.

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
