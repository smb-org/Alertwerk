---
name: Alertwerk
description: Regiepult für Twitch-Alerts, Regeln und Overlay
colors:
  bg: "#17181b"
  rail: "#141518"
  surface: "#1f2125"
  surface-raised: "#292c31"
  line: "#3b3f46"
  line-strong: "#6c7078"
  ink: "#ece9e2"
  muted: "#a6a39b"
  amber: "#e9a23b"
  amber-ink: "#17181b"
  ok: "#6fcf97"
  ok-line: "#2f5a42"
  danger: "#f28b7d"
  conflict-bg: "#2a2418"
  conflict-line: "#6a5428"
  track-exit: "#4a3d22"
  media-wave: "#c7c4bc"
  scrim: "#17181bd9"
  scrim-soft: "#17181b52"
  shadow-toast: "#0008"
  shadow-popover: "#0009"
  shadow-dialog: "#000b"
  mask: "#000"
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
  share-2: "#8fa3ff"
  share-3: "#d98fd0"
  share-4: "#c9b27a"
  foreign: "#8fa3ff"
  foreign-bg: "#28305f"
typography:
  display:
    fontFamily: "Schibsted Grotesk, Arial, sans-serif"
    fontSize: "28px"
    fontWeight: 700
    lineHeight: "34px"
    letterSpacing: "-0.02em"
  headline:
    fontFamily: "Schibsted Grotesk, Arial, sans-serif"
    fontSize: "20px"
    fontWeight: 700
    lineHeight: 1.2
  title:
    fontFamily: "Schibsted Grotesk, Arial, sans-serif"
    fontSize: "16px"
    fontWeight: 700
    lineHeight: "20px"
  body:
    fontFamily: "Schibsted Grotesk, Arial, sans-serif"
    fontSize: "14px"
    fontWeight: 400
    lineHeight: 1.45
  control:
    fontFamily: "Schibsted Grotesk, Arial, sans-serif"
    fontSize: "13px"
    fontWeight: 400
    lineHeight: 1.2
  label:
    fontFamily: "Schibsted Grotesk, Arial, sans-serif"
    fontSize: "13px"
    fontWeight: 700
    lineHeight: "18px"
    letterSpacing: "0.06em"
  small:
    fontFamily: "Schibsted Grotesk, Arial, sans-serif"
    fontSize: "12px"
    fontWeight: 400
    lineHeight: 1.35
  micro:
    fontFamily: "Schibsted Grotesk, Arial, sans-serif"
    fontSize: "11px"
    fontWeight: 400
    lineHeight: 1.3
  mono:
    fontFamily: "Commit Mono, ui-monospace, SFMono-Regular, monospace"
    fontSize: "12px"
    fontWeight: 400
    fontFeature: "tnum"
rounded:
  sm: "4px"
  md: "8px"
  pill: "999px"
spacing:
  xs: "4px"
  sm: "8px"
  md: "12px"
  lg: "16px"
  xl: "24px"
  page: "28px"
components:
  button:
    backgroundColor: "{colors.bg}"
    textColor: "{colors.ink}"
    typography: "{typography.control}"
    rounded: "{rounded.sm}"
    padding: "0 10px"
    height: "32px"
  button-primary:
    backgroundColor: "{colors.amber}"
    textColor: "{colors.amber-ink}"
    rounded: "{rounded.sm}"
    padding: "0 18px"
    height: "44px"
  button-quiet:
    backgroundColor: "transparent"
    textColor: "{colors.amber}"
    rounded: "{rounded.sm}"
  input:
    backgroundColor: "{colors.bg}"
    textColor: "{colors.ink}"
    typography: "{typography.control}"
    rounded: "{rounded.sm}"
    padding: "0 10px"
    height: "32px"
  card:
    backgroundColor: "{colors.surface}"
    rounded: "{rounded.md}"
    padding: "16px"
  chip:
    backgroundColor: "transparent"
    textColor: "{colors.muted}"
    typography: "{typography.small}"
    rounded: "{rounded.pill}"
    padding: "0 10px"
    height: "24px"
  nav-item:
    backgroundColor: "transparent"
    textColor: "{colors.muted}"
    rounded: "{rounded.sm}"
    padding: "0 12px"
    height: "36px"
  nav-item-active:
    backgroundColor: "{colors.surface-raised}"
    textColor: "{colors.ink}"
  savebar:
    backgroundColor: "{colors.surface}"
    padding: "12px 28px"
    height: "69px" # Mindesthöhe; bis 600 px 56 px, Innenabstand dort 5px 10px
  toast:
    backgroundColor: "{colors.surface-raised}"
    rounded: "{rounded.md}"
    padding: "12px 16px"
---

# Design System: Alertwerk

## Overview

**Creative North Star: "Das Regiepult"**

Alertwerk sieht aus wie das Pult neben dem Sendebild. Der Raum ist dunkel und gedämpft, damit OBS und das eigene Stream-Bild daneben nicht überstrahlt werden. Ein einziges warmes Bernstein-Signal markiert, was an ist, was ausgewählt ist und was gleich live geht. Alles andere bleibt in Graustufen mit leicht warmem Papierweiß als Schrift.

Die Dichte entspricht einem Werkzeug: 13-px-Bedienelemente, 8-px-Raster, Karten mit feinen Linien statt Schatten. Zahlen, URLs und Maße stehen in Commit Mono mit festen Ziffernbreiten, damit Werte beim Tippen nicht springen. Fest stehen die Navigation links, die Speichern-Leiste unten und die Toasts oben rechts. Die Inhalte dazwischen verschieben sich nie durch Meldungen.

Das Overlay selbst gehört nicht zum Pult. Es ist eine transparente Bühne, die die Gestaltung jedes Kanals aus dem Szenen-Editor abspielt. Das Dashboard zeigt es nur in Vorschauen auf einem Schachbrett-Hintergrund.

**Key Characteristics:**
- dunkel, warm-neutral, ein Akzent (Bernstein); Blau nur im Kopf eines fremden Kanals
- flach, Tiefe über Flächenstufen und 1-px-Linien
- dichte 13/14-px-Typografie, Mono für alles Messbare
- feste Ränder: Seitenleiste, Kopfzeile, Speichern-Leiste, Toast-Bereich
- Was ein Bereich zum Ansehen oder Ausprobieren hat, steht in einer Seitenspalte neben dem Inhalt: Vorschau, Test, Vorhören oder Status. Bereiche, die nur Listen und Tabellen füllen, haben keine.

## Colors

Eine warm-graue Nachtpalette mit einem einzigen Signalton.

### Primary
- **Regie-Bernstein** (`amber`): Hauptaktion („Test senden“, „Speichern“ bei Änderungen), aktive Schalter, ausgewählte Ebene, gewählter Reiter, Fokus-Umriss und der Punkt „ungespeicherte Änderungen“. Auf Bernstein steht immer `amber-ink`.

### Neutral
- **Sendeschwarz** (`bg`): Seitengrund und Grund von Eingabefeldern. Felder liegen dadurch eine Stufe *unter* der Karte.
- **Pultschiene** (`rail`): Grund der Seitenleiste und der Editor-Leinwandspalte, eine Stufe dunkler als die Seite.
- **Pultfläche** (`surface`): Karten, Speichern-Leiste, Editor-Spalten.
- **Gehobene Fläche** (`surface-raised`): aktiver Nav-Eintrag, ausgewählte Regelzeile, Toast, Popover.
- **Haarlinie** (`line`): alle Rahmen und Trenner. **Feste Linie** (`line-strong`) nur für Hover-Rahmen.
- **Papierweiß** (`ink`): Text. **Grauton** (`muted`): Beschreibungen, Labels, inaktive Navigation.

### Status
- **Signalgrün** (`ok`): verbunden, gültig.
- **Warnrot** (`danger`): getrennt, nicht autorisiert, Fehler, Löschen.
- **Konflikt-Bernstein** (`conflict-bg` mit `conflict-line`): Hinweisflächen bei Revisionskonflikten und Box-Konflikten.
- **Fremdkanal-Blau** (`foreign-bg` mit `foreign`): der Kopf, solange man im Kanal eines anderen arbeitet. `foreign-bg` ist die Fläche, `foreign` die Unterkante, der Kreis mit dem Anfangsbuchstaben und der Rahmen von „Zu deinem Kanal“.

### Weitere Tokens
Alle weiteren Farben sind benannte Tokens und stehen in den Kopfdaten (`colors`). Sie sind nach Zweck gruppiert:
- **Status-Nebenfarben:** `ok-line` (Rahmen des Status-Chips „ok“), `conflict-bg` und `conflict-line` (Konflikte).
- **Zeitleiste und Medien:** `conflict-line` (Eingangsbalken), `track-exit` (Ausgangsbalken), `ok-line` (Sprachausgabe-Spur), `ok` (Linie am Sprachende), `line` (Sichtbarkeitsbalken), `ink` (Symbol am Anker), `muted` (Marken, beim Überfahren `amber`), `media-wave` (Wellenform der Audio-Vorschau).
- **Abdunkelungen:** `scrim` (hinter Namen und Abspielknopf, Schleier hinter einem Dialog), `scrim-soft` (Alert-Rahmen in der Szene), `mask` (deckender Teil von Masken).
- **Schatten:** `shadow-toast`, `shadow-popover`, `shadow-dialog` (Zuschneide-Warnung über der Szene, Dialog). Versatz und Weichzeichnung stehen je Stelle im Selektor.
- **Topfi-Vorschau:** `topfi-*` für Verlauf, Lichtschein, Ring, Avatar und Untertitel.
- **Regel-Vorschau:** Die Spalte der Regeln zeigt die gewählte Regel mit ihrem Entwurf in der Szene (Alert mit Beispielwerten oder Topfi-Vorschau), darunter bei mehreren Varianten „Variante 2 von 3 · 25 %“ und den Namen oder, nach „Regel prüfen“, den geprüften Text. Sie benutzt die Klassen der Alert-Vorschau und fügt keine eigenen Farben oder Maße hinzu.
- **Anteilsbalken der Regeln:** `share-2` bis `share-4` für die weiteren Varianten. Die erste nutzt `amber`.

### Named Rules
**Die Ein-Signal-Regel.** Bernstein bedeutet „an, gewählt oder gleich live“. Für Dekoration, Überschriften oder Links ohne Zustand wird es nie verwendet. Pro Ansicht gibt es höchstens eine gefüllte Bernstein-Schaltfläche.

**Die Fremdkanal-Regel.** Blau heißt „nicht dein Kanal“ und sonst nichts. Es gilt nur für den Kopf, nie für Knöpfe, Hinweise oder Links im Inhalt. Ob der Kanal der eigene ist, entscheidet das angemeldete Konto, nicht die Rolle: Auch für Super-Admins und Manager ist jeder andere Kanal fremd. Die Farbe steht nie allein, daneben steht immer „Fremder Kanal“. Ist das Konto nicht bekannt, bleibt der Kopf neutral und behauptet nichts. Status-Chips liegen dort auf `bg`, damit Grün und Rot ihren Kontrast behalten.

**Die Status-Chip-Regel.** Verbindungs- und Dienstzustände sind Pillen mit Punkt und Text in der Statusfarbe, etwa „Overlay getrennt“ oder „Teilweise verfügbar“. Farbe allein trägt nie die Bedeutung. Ist das Overlay getrennt, ist der Chip ein 32 px hoher Knopf, der ein Popover mit Overlay-URL und OBS-Maßen öffnet, in allen anderen Zuständen bleibt er reiner Text. Bis 600 px bleibt nur dieser Knopf sichtbar.

## Typography

**Display Font:** Schibsted Grotesk (mit Arial, sans-serif), variabel 100–900, lokal aus `/fonts/`
**Body Font:** Schibsted Grotesk
**Label/Mono Font:** Commit Mono 400/700 (mit ui-monospace)

**Character:** Eine kantige, zeitungshafte Grotesk für alles Gesprochene. Dazu eine ruhige Mono für alles Gemessene. Beide Schriften stehen auch im Szenen-Editor als einzige Overlay-Schriften zur Wahl, damit Dashboard und Stream zusammenpassen.

### Hierarchy
- **Display** (700, 28/34 px, −0.02em): ein Seitentitel je Bereich („Regeln“, „Topfi“).
- **Headline** (700, 20 px): Titel des geöffneten Regel-Editors.
- **Title** (700, 16/20 px): Kartenköpfe („Twitch“, „Vorschau“, „Testen“).
- **Body** (400, 14/1.45): Fließtext, Regelsätze, Beschreibungen unter dem Seitentitel.
- **Control** (400, 13 px): Schaltflächen, Felder, Navigation.
- **Label** (700, 13 px, 0.06em, Versalien, `muted`): Abschnittsköpfe in Karten und Editor-Spalten („EBENEN“, „ZEITLEISTE“).
- **Small** (12 px): Chips, Hinweise, Tabellenzellen im Event-Log.
- **Micro** (11 px): enge Feldbeschriftungen, Maßfahnen und Hinweise im Editor, wo 12 px nicht mehr passt.
- **Mono** (12–13 px, tabellarische Ziffern): Zahlenfelder, Maße, URLs, Zähler, Zeitangaben.

### Named Rules
**Die Messwert-Regel.** Alles, was man zählen, messen oder kopieren kann, steht in Commit Mono: `input[type=number]`, Pixel, Prozent, Millisekunden, URLs und IDs. Alles, was man liest, steht in Schibsted Grotesk.

## Layout

- **Desktop (ab 1280 px):** Seitenleiste von 200 px, klebende Kopfzeile von 64 px, Arbeitsbereich mit 24/28 px Rand. Regeln, Topfi, Stimme und Verbindung und Status haben zwei Spalten: Inhalt und eine Seitenspalte von 300–360 px. Alerts, Szene, Event-Log sowie Listen, Zähler und Medien haben keine Seitenspalte und nutzen die volle Breite.
- **Seitenspalte je Bereich:** Jeder Bereich füllt sie mit dem, was zu ihm gehört, und sonst nichts. Regeln: Vorschau und Test. Topfi: die Szene mit dem Widget und „In der Szene platzieren“, „Verbindung prüfen“ mit letztem Verbindungsstatus und die letzte Delegation. Stimme: Vorhören. Verbindung und Status: OBS-Hilfe, Test, Warteschlange und letzter Alert. Was schon auf der Seite steht, steht nicht noch einmal in der Spalte. Dringendes steht nie allein dort, denn die Spalte kann zugeklappt sein: Der Topfi-Zustand bleibt neben dem Schalter, die Overlay-Warnung im Kopf.
- **Spalte neben dem Inhalt:** Ab 1280 px gehen Überschrift, Unterzeile und Ereignis-Reiter über die volle Breite. Darunter beginnen die erste Karte des Inhalts und die erste Karte der Spalte auf derselben Höhe. Die Struktur dafür ist `panel-head` und `panel-body` im Bereich, kein fester Abstand. Beide scrollen gemeinsam mit der Seite, die Spalte hat keine eigene Bildlaufleiste.
- **Szene:** Die Platzierungsliste neben der Bühne ist so hoch wie ihr Inhalt und scrollt mit der Seite. Die Markierung der gewählten Platzierung ragt rundum 8 px (auf dem Handy 6 px) über deren Inhalt hinaus; Überschrift und Inhalt stehen auf einer Kante, und beim Auswählen springt nichts. Die Höhe der Bühne richtet sich nach dem Fenster, nicht nach der Liste.
- **Listen:** Regelliste, eigene Listen, Mitglieder und Manager sind so hoch wie ihr Inhalt und scrollen in jeder Breite mit der Seite. Eine zu breite Tabelle scrollt in sich nur waagerecht. Eingabezeilen, Suche und Seitenwechsel stehen über der Liste. „Bearbeiten“, „+ Regel hinzufügen“ und eine Vorlage holen den Regel-Editor unter der Liste ohne Animation in den sichtbaren Bereich, wenn sein Kopf nicht schon zu sehen ist, und setzen den Fokus dorthin. Eine Zeile nur auszuwählen verschiebt nichts.
- **Volle Breite mit Grenzen:** In Bereichen ohne Spalte füllen Karten, Tabellen und Medienraster die Breite. Eingabefelder wachsen nicht mit: Textfelder höchstens 520 px, Zahlenfelder höchstens 160 px, Fließtext höchstens 57ch (rund 78 Zeichen). Ein Knopf steht direkt neben seinem Feld, nicht am Kartenrand.
- **Klebender Rand oben:** Der Kopf bleibt in jeder Breite beim Scrollen stehen. Seine Höhe steht in `--header-height`, zusammen mit der Reiterleiste in `--shell-top`. Was darunter klebt, rechnet mit diesen Werten.
- **Verdeckte Ränder:** `scroll-padding` am Wurzelelement hält Tastaturfokus und Sprungziele von Kopf, Reiterleiste und Speichern-Leiste fern. Einzelne Elemente brauchen dafür kein eigenes `scroll-margin`.
- **Editor offen:** Die Seite wird zur Arbeitsfläche ohne Seiten-Scroll. Links liegen die Ebenen, in der Mitte die Leinwand, rechts die Eigenschaften und darunter die Zeitleiste. Unter 1280 px schrumpft der Kopf auf ein Band von 32 px, das nur den Kanal nennt.
- **Unter 1280 px:** Die Navigation wird zur horizontal scrollenden Reiterleiste (52 px) mit Bernstein-Unterstrich. Die Seitenspalte steht unter dem Inhalt und klappt als `details` zusammen, mit einer Aufklappzeile je Bereich („Vorschau und Test“, „Vorschau, Verbindung und letzte Delegation“, „Vorhören“, „OBS-Hilfe, Test und Status“). Zu Beginn ist nur die Spalte der Stimme offen, weil Vorhören dort die einzige Aktion ist. Jeder Bereich merkt sich bis zum Neuladen, ob der Nutzer sie geöffnet hat. Umgeschaltet wird nur beim Überschreiten von 1280 px, nicht bei jeder Größenänderung, denn auf dem Handy löst schon die Bildschirmtastatur eine aus.
- **Fremder Kanal unter 1100 px:** Der Kopf ist 84 px hoch: oben der Kanal über die ganze Breite, darunter die Knöpfe. So verdrängt nichts Namen und Rolle, auch wenn alle Chips sichtbar sind. „Live seit“ entfällt in jedem Kanal bis 760 px.
- **Unter 600 px:** Ränder von 10–16 px, Regelzeilen ohne Aktionsspalte. Die Speichern-Leiste ist nur noch mindestens 56 px hoch, und in der Regelkarte stehen die Aktionen unter dem Titel. Im Kopf entfällt „Abmelden“, der Weg führt über „Kanäle“.
- **Rhythmus:** 8 px ist der Grundschritt, 4/12/16/24 px sind Zwischenwerte. Abstände in Gruppen betragen 8 px, zwischen Karten 16–24 px.
- **Feste Ränder:** Die Speichern-Leiste (mindestens 69 px, bis 600 px mindestens 56 px) liegt fest am unteren Rand. Ihre gemessene Höhe steht in `--savebar-height`, und Seiten haben darunter einen Abstand von Leistenhöhe plus 27 px (96 px am Desktop). Toasts liegen fest oben rechts in einem mindestens 52 px hohen reservierten Bereich und schieben nichts. Unter 1280 px stehen sie unter Kopf und Reiterleiste, weil sie sonst den Kanalnamen verdecken. Im offenen Editor liegen sie dort unter dem Band auf den Reitern, bei offenem Overlay-Popover über der Speichern-Leiste.

## Elevation & Depth

Das Pult ist flach. Tiefe entsteht über vier Flächenstufen: `rail` → `bg` → `surface` → `surface-raised`. Dazu kommen 1-px-Linien in `line`. Eingabefelder liegen bewusst dunkler als ihre Karte, also eingelassen statt aufgesetzt.

### Shadow Vocabulary
- **Schwebend** (`box-shadow: 0 8px 30px var(--color-shadow-toast)`): nur für den Toast.
- **Popover** (`box-shadow: 0 12px 28px var(--color-shadow-popover)`): Menüs und Einstellungs-Popover im Editor (Rahmen, Box, Ebene hinzufügen) sowie das Overlay-Popover im Kopf.
- **Dialog** (`box-shadow: 0 12px 28px var(--color-shadow-dialog)`): die Warnung beim Zuschneiden des Rahmens über der Szene und modale Dialoge wie „Video zuschneiden“. Beide liegen über allem und brauchen den kräftigeren Schatten.
- **Auswahlkante** (`box-shadow: inset 3px 0 var(--color-amber)`): ausgewählte Regelzeile. Mobil wird daraus der Reiter-Unterstrich `inset 0 -2px`.

### Named Rules
**Die Flach-Regel.** Ruhende Flächen haben keinen Schatten. Schatten bekommt nur, was über anderem schwebt (Toast, Popover, Dialog). Auswahl wird über eine Bernstein-Kante gezeigt, nicht über einen Schatten.

## Shapes

Leicht gerundete Ecken, kein weiches Konsumenten-UI.
- **4 px:** Bedienelemente (Schaltflächen, Felder, Selects, Nav-Einträge).
- **8 px:** Behälter (Karten, Toast, Leinwand, Popover).
- **Pille (999 px):** Chips, Status-Chips, Schalter.
- **Kreis:** Avatare, Statuspunkte, Schalterknopf.
- **Ausnahmen:** Zierformen von 1 und 2 px (Ziehgriff, Farbfeld im Regelsatz) und die Figur der Topfi-Vorschau.

Linien sind immer 1 px durchgezogen. Nur die Szenen-Platzierung nutzt eine gestrichelte Bernstein-Linie für den Szenenrahmen.

## Components

### Buttons
- **Shape:** 4 px Radius, 32 px hoch (klein) oder 44 px (Hauptaktion, Speichern-Leiste).
- **Standard:** Grund `bg`, 1-px-Rahmen `line`, Text `ink`. Bei Hover wird der Rahmen zu `line-strong`. Übergänge dauern 150 ms für Farbe und Rahmen.
- **Primär:** Bernstein gefüllt, Text `amber-ink`, fett. Höchstens eine je Ansicht.
- **Feld mit Knopf:** Eingabezeilen aus Feld und Knopf („Anlegen“, „Einladen“, „Zähler anlegen“) nutzen einen Standardknopf, beide 32 px hoch und unten bündig.
- **Leise:** transparent ohne Rahmen, Text Bernstein. Für Hinzufügen-Aktionen im Fluss („+ Bedingung“).
- **Fokus:** 2-px-Bernstein-Umriss mit Abstand, für alle Bedienelemente gleich.
- **Deaktiviert (Speichern):** transparent, Text `muted`, Rahmen `line`.

### Chips
- **Style:** Pille von 24 px, Rahmen `line`, Text `muted` 12 px.
- **Status-Chip:** Punkt von 8 px plus Text in der Statusfarbe, Rahmen in der Statusfarbe.

### Cards / Containers
- **Corner Style:** 8 px.
- **Background:** `surface`, Rahmen 1 px `line`, Innenabstand 16 px.
- **Kopf:** mindestens 44 px, Titel links und Aktionen rechts, darunter eine Trennlinie mit 12 px Abstand. In der Regelkarte stehen die Aktionen bis 600 px unter dem Titel.

### Inputs / Fields
- **Style:** 32 px hoch, Grund `bg`, Rahmen `line`, 4 px Radius, 13 px Schrift. Zahlenfelder in Mono.
- **Label:** über dem Feld, `muted`, 12–13 px. Einheiten (`ms`) stehen klein im Feld.
- **Focus:** Bernstein-Umriss. Native Kontrollen erben `accent-color: amber`.

### Kanal im Kopf
Links über dem Inhalt stehen ein Kreis mit dem Anfangsbuchstaben, „Dein Kanal“ und der Name. In einem fremden Kanal steht dort „Fremder Kanal · du bist Manager“, der Name ist größer, und „Zu deinem Kanal“ führt zurück. Der Knopf fehlt, wenn es keinen eigenen Kanal gibt, der sich öffnen lässt. Ab 1280 px erscheinen rechts im Kopf die Toasts, deshalb steht der Kanal nie dort. Der Browsertab nennt den Kanal ebenfalls („Fremd: Beispielkanal · Alertwerk“). Was in einem fremden Kanal sofort gespeichert wird, nennt ihn am Knopf und in der Rückmeldung („Zugangsdaten für Beispielkanal speichern“).

### Navigation
- **Seitenleiste:** Einträge von 36 px, `muted`. Der aktive Eintrag hat den Grund `surface-raised`, Text `ink` und ist halbfett. Mobil wird daraus eine Reiterleiste mit Bernstein-Unterstrich.
- **Ereignis-Reiter (Regeln):** Text mit Zähler in Mono, der aktive Reiter ist mit Bernstein unterstrichen.
- **Scrollende Reiterleisten:** Ein weicher Verlauf von 24 px zeigt nur auf der Seite, auf der es weitergeht, und der aktive Reiter ist nach jedem Wechsel ganz sichtbar. Beides erledigt der Hook `useTabStrip` (`shell/tab-strip.ts`), jede neue Reiterleiste nutzt ihn.

### Speichern-Leiste (Signatur)
Sie liegt fest am unteren Rand. Links steht der Zustand („Alle Änderungen gespeichert“, bei Änderungen in Bernstein mit Punkt, auch wenn sie in einem anderen Bereich liegen). Bis 600 px steht dort „Gespeichert“ oder „Ungespeichert“, der lange Text bleibt für Screenreader. Rechts „Verwerfen“ und „Speichern“. Sie gilt für alle Bereiche mit gesammelten Änderungen einschließlich Editor, zusammen mit Rückgängig und Wiederholen. In Verbindung, Event-Log und Medien sind „Verwerfen“ und „Speichern“ gesperrt: Ein Mediumname hat eigene Knöpfe auf seiner Karte, die Leiste zeigt aber einen offenen Namen als ungespeicherte Änderung, und in anderen Bereichen steht „Ungespeicherte Änderungen in einem anderen Bereich“.

### Regelzeile und Regelsatz (Signatur)
Eine Regelzeile hat Griff, Schalter, Name mit Satz-Zusammenfassung und Aktionen. Die feste Zeile „Sonst“ steht immer am Ende. Im Editor wird die Regel als Satz gelesen: „Bei **Raid**: ■ **Alert ‚Standard‘**. Danach **ohne Pause**.“ Darunter folgen die Abschnitte „Wann?“ und „Was passiert?“. Die Bedienelemente einer Zeile stehen auf einer Höhe, auch wenn einzelne eine Beschriftung tragen. Auf dem Handy stehen Griff, Schalter und Text in einer Zeile, die Knöpfe darunter; über dem Schalter bleibt kein Leerraum. Wird die Liste schmal, rutschen Chips und Knöpfe auch auf breiteren Fenstern unter Name und Satz, damit diese mindestens 200 px behalten. Hinweise, Platzhalter und Wochentage stehen darunter in der Spalte ihres Feldes.

### Szenen-Editor (Signatur)
Leinwand auf Schachbrett in `rail`. Die ausgewählte Ebene hat einen 1,5-px-Bernstein-Umriss mit Maßfahne („Panel · 76,0 × 26,0 %“). Die Zeitleiste zeigt Ein- und Ausgänge als Bernstein-Balken auf dem Sichtbarkeitsbalken der Ebene und die Sprachausgabe als grüne Spur mit gestrichelter Linie an ihrem Ende. Klammern von 16 px vor und hinter jedem Balken schalten Start und Ende der Ebene um, eine Raute zeigt den Anker am Sprachende. Das Panel rechts hat die Reiter „Ebene“ und „Alert“; sie stehen über seinem einzigen Scrollbereich.

### Belegung
Eine Zeile in Mono nennt Belegtes, Grenze und Freies mit Einheit, darunter liegt ein Balken von 6 px auf `line`. Er ist `muted` gefüllt. Ab 90 % wird er Bernstein, und ein Hinweis sagt dasselbe in Worten.

### Dialog
Ein modaler Dialog (natives `<dialog>`) für eine abgeschlossene Aufgabe, die sofort speichert, etwa „Video zuschneiden“. Fläche `surface`, Rahmen 1 px `line`, Radius 8 px, Innenabstand 16 px, Schatten „Dialog“, dahinter ein Schleier in `scrim`. Breite `min(640px, calc(100vw - 32px))`, Höhe höchstens das Fenster minus 32 px; bei 1519 × 739 passt er ohne eigenen Scroll, nur in sehr niedrigen Fenstern scrollt er in sich. Oben Titel (16 px) und darunter der Gegenstand in `muted`, unten links eine Nebenaktion („Zurücksetzen“), rechts „Abbrechen“ und die einzige gefüllte Bernstein-Schaltfläche. Fehler stehen in einer reservierten Zeile über den Knöpfen, damit nichts springt. Der Fokus beginnt im ersten Feld und kehrt beim Schließen zum auslösenden Knopf zurück; Escape schließt wie „Abbrechen“, Tastendrücke verlassen den Dialog nicht. Unter 600 px Breite stehen Feldgruppen untereinander.

### Toggle
Ein Schalter von 36 × 20 px. Aus heißt `line`-Grund mit hellem Knopf, an heißt Bernstein-Grund mit dunklem Knopf. Der Knopf gleitet in 150 ms.

## Do's and Don'ts

### Do:
- **Do** Farben nur über die Tokens (`--color-*`) setzen. Sie stehen im Block `@theme static` in `app.css`; neue Zustände bekommen dort ein benanntes Token und einen Eintrag in den Kopfdaten, keinen Hex-Wert im Selektor. Ausgenommen sind Inhaltsfarben (Standardfarben neuer Alert-Ebenen, Szenen-Hintergründe, Beispiel-Avatar), die gespeichert oder im Overlay gezeigt werden. Ein Test in `tests/dashboard` hält das fest.
- **Do** Zahlen, Maße, URLs und Zeiten in Commit Mono mit tabellarischen Ziffern setzen.
- **Do** Meldungen als Toast oder in einem reservierten festen Bereich zeigen. Nichts schiebt den Inhalt nach unten.
- **Do** jede neue Einstellung mit Vorschau oder „Test senden“ prüfbar machen.
- **Do** Radien auf 4 px (Bedienelement), 8 px (Behälter) und Pille beschränken, Schriftgrößen auf 11, 12, 13, 14, 16, 20 und 28 px.

### Don't:
- **Don't** Bernstein für Dekoration, Überschriften oder mehrere gefüllte Schaltflächen nebeneinander verwenden.
- **Don't** ruhenden Karten Schatten geben.
- **Don't** weitere Schriften einführen. Overlay und Dashboard teilen Schibsted Grotesk und Commit Mono.
- **Don't** helle Flächen oder weiße Karten im Dashboard verwenden. Sie überstrahlen OBS daneben.
- **Don't** Rohwerte ohne Einheit zeigen (Sekunden, Pixel, Prozent).
