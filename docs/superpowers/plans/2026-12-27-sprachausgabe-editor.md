# Ablauf der Sprachausgabe, Lieferschritt 3: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Im Alert-Editor ist wählbar, ob Ansage und Nachricht vor, zum oder nach dem Video sprechen. Zeitleiste und Vorschau zeigen denselben Ablauf wie das Overlay. Bestehende Alerts bleiben ohne bewusste Auswahl unverändert.

**Spec:** [docs/designs/sprachausgabe-ablauf.md](../../designs/sprachausgabe-ablauf.md), freigegeben. „Spec 7“ meint ihre Abschnitte, „K18“ ihr Abnahmekriterium 18, „Nr. 3“ die Zeile der Tabelle in 2.2. Vorgänger: [Schritt 1](2026-12-26-sprachausgabe-ablauf.md), [Schritt 2](2026-12-26-sprachausgabe-reihenfolgen.md).

Der Plan enthält bewusst keinen Code. Maßgeblich ist der Name, nicht die Zeile. Ausgangsstand ist `cd21f7c`, Rückweg `v0.7.0`.

## Ausgangslage

| Bereich | Stand | Zu tun |
|---|---|---|
| Server, Format, Ableitung, Overlay | alle Kombinationen, live | nichts |
| `deriveVideoAnchors`, `playableVoiceOrder`, `isVideoLayer` (`src/shared/voice-parts.ts`) | rein, im Browser nutzbar | im Editor verwenden |
| `voicePartsTiming` (`voice-parts-plan.ts`) | rechnet den Plan, behält aber Einsatz, Teil- und Videozeiten für sich (`playPlan` ist privat) | Zeiten herausgeben (Task 1) |
| `sceneSpans` (`voice-order.ts`), genutzt von `Timeline`, `CanvasStage`, `AlertEditor` | kennt nur `after_voice`. Eine Szene mit `voice_order` ergäbe falsche Fenster: späte Ebenen und das zurückgehaltene Video ab 0 | Task 1 |
| `resolveScene` | verwirft Sprachteile ohne Adresse, die Beispielstimme hat keine | Task 1 |
| `editorSampleVoiceMs` (`preview.ts`) | übergibt nur eine Länge: Ein Alert mit `tts.order` zeigt heute einen Balken am Anfang | Task 1 |
| `holdLate: true` in `CanvasStage` | vorhanden. `renderScene` verbirgt damit auch das Video hinter einem Teil „vor“. `showTime` gibt Ebenen nach ihrem Fenster frei | nur richtige Fenster nötig; Effekte und Stummschaltung hängen noch an `after_voice` (Task 4) |
| Freie Zelle neben „Stimme“ (`AlertSettings.tsx`) | vorgesehen, reicht nicht für zwei Felder | eigene Zeile (Task 3) |
| Start am Video | an der Ebene und per Klammer in der Zeitleiste frei umschaltbar | sperren (Task 3) |
| `order_outdated` (`connection-data.ts`) | erscheint auch bei `tts.order`, der Text spricht nur von Ebenen | Text (Task 5) |
| `announcement_unavailable`, `message_unavailable` | im Event-Log als „Weitere Information (…)“ | Text (Task 5) |

**Overlay und Szenenformat bleiben gleich, OBS muss nicht neu geladen werden.**

## Global Constraints

- Ein PR zu Issue #208, Branch `feat/sprachausgabe-editor`, mit `Closes #208`. **Agenten mergen nie und veröffentlichen kein Release.**
- **Nicht ändern:** `src/stage.ts`, `src/shared/voice-parts-run.ts`, `src/channel/`. Reicht das nicht, anhalten und melden.
- `src/shared/` ändert sich nur nach Task 1. Die Szenen des Servers bleiben Byte für Byte gleich: `voice-scene-baseline.test.ts` und `scene-baseline.test.ts` bleiben ohne Anpassung grün.
- Keine eigene Zeitrechnung unter `src/dashboard`. Zeiten kommen aus `src/shared/voice-parts*.ts` und `voice-order.ts`.
- Neue UI nach `DESIGN.md`: vorhandene Felder (`PropertyInput`), Farben und Abstände. Kein neuer Scrollbereich, nichts Klebendes, kein Querscrollen. Geprüft wird bei 1519 × 739 und 390 × 844 px mit klassischen Bildlaufleisten.
- Kein Schemawechsel, keine neue Abhängigkeit, keine Ziffernfolgen ab sechs Stellen.

## Bedienung

Unter „Alert“ → „Sprachausgabe“, unter „Nachricht des Zuschauers vorlesen“:

```
Ansage                 Nachricht des Zuschauers
[Nach dem Video  ▾]    [Nach dem Video       ▾]
Erst das Video, dann die Ansage, dann die Nachricht.
(Hinweise, falls nötig)
```

Die Felder erscheinen wie „Stimme“ nur bei eingeschalteter Sprachausgabe. Hinweise stehen **unter** Feldern und Satz, damit sich die Felder beim Bedienen nicht verschieben; der vorhandene Hinweis zum Ton des Videos zieht dorthin um. Bricht eine Beschriftung um, bleiben beide Auswahlfelder unten bündig.

**Zusammenfassung:**

| Ansage, Nachricht | Satz |
|---|---|
| vor, vor | Erst die Ansage, dann die Nachricht, dann das Video. |
| vor, zum | Erst die Ansage, dann das Video mit der Nachricht. |
| vor, nach | Erst die Ansage, dann das Video, dann die Nachricht. |
| zum, vor | Erst die Nachricht, dann das Video mit der Ansage. |
| zum, zum | Ansage und Nachricht laufen nacheinander zum Video. |
| zum, nach | Erst das Video mit der Ansage, dann die Nachricht. |
| nach, vor | Erst die Nachricht, dann das Video, dann die Ansage. |
| nach, zum | Erst das Video mit der Nachricht, dann die Ansage. |
| nach, nach | Erst das Video, dann die Ansage, dann die Nachricht. |
| Vorlesen der Nachricht aus | Erst die Ansage, dann das Video. / Die Ansage läuft zum Video. / Erst das Video, dann die Ansage. Dazu „Nachricht: Wirkt nur, wenn die Nachricht vorgelesen wird.“ |
| gemischt | Die Videos starten zu verschiedenen Zeiten. |
| kein Video | Dieser Alert hat kein Video. Die Teile werden nacheinander gesprochen. |

## Entscheidungen

| Nr. | Frage | Entscheidung und Grund |
|---|---|---|
| E1 | Zwei beschriftete Balken in einer Zeile oder zwei Zeilen? | **Zwei Zeilen**, „Ansage · 2,0 s“ und „Nachricht · 3,0 s“, wie im Schaubild in Spec 2.2. In einer 18 px hohen Zeile passt „Nachricht“ auf schmalen Achsen nicht in den Balken. Nur gesprochene Teile haben eine Zeile. Alerts ohne `tts.order` behalten „Beispielstimme · 5,0 s“ |
| E2 | Welche Alerts zeigen zwei Zeilen? | Nur mit gültigem `tts.order`, wie Spec 7. Nr. 1 und Nr. 5 haben im Stream ein gemeinsames Audio und eine andere Kürzung |
| E3 | Was steht am gesperrten Start des Videos? | Was gilt: „Sofort“, „Nach der Ansage“, „Nach der Nachricht“ oder bei Nr. 1 „Nach der Sprachausgabe“. Der abgeleitete Anker allein hieße auch bei „vor, nach“ „Nach der Sprachausgabe“, das wäre falsch |
| E4 | Wer hält den Anker im Editor aktuell? | Der Speicher des Editors: Nach jeder echten Änderung in `mutate` läuft `deriveVideoAnchors`, im selben Schritt für Rückgängig. So stimmen auch neue Ebenen, Listen und Medienwechsel. Öffnen und Speichern ohne Änderung erzeugen keinen Schritt und kein „ungespeichert“ |
| E5 | Neue Video-Ebene bei Nr. 1 (kein `tts.order`) | Sie übernimmt den gemeinsamen Start der vorhandenen. Sonst entstünde „Gemischt“ ohne bewusste Auswahl, und an der Ebene ließe es sich nicht mehr beheben. Bei „Gemischt“ startet sie sofort |
| E6 | Hinweis zu `{message}` in der Vorlage | nur, wenn die Nachricht vorgelesen wird. Sonst behauptete er ein Vorlesen, das es nicht gibt |
| E7 | Hinweis „kann zu lang werden“ | mit angenommenen 15 s Sprache (Schätzung aus Spec 4.4) auf dem letzten eingestellten Teil, dem längsten Eintrag der Medienliste und dem Sound des Alerts. Er hängt nicht am Vorschauereignis und erscheint nur mit `tts.order`: Ohne das Feld wird keine Sprache abgeschnitten |
| E8 | Vorgabe für neue Alerts | bleibt „Zum Video“, das Feld fehlt also. Siehe „Offen“ |

## Verträge

### Zeiten (`src/shared/`, Task 1)

- **Ein Zeitplan:** Eine Funktion in `voice-parts-plan.ts` nennt zu einem Plan und seinen Teilen: Start und Ende jedes Teils, Start und Ende des Videos, Einsatz der anderen Ebenen, ob die späten noch spielen, und je Video-Ebene, wann sie stehen bleibt. `voicePartsTiming` rechnet selbst damit, es gibt keine zweite Fassung.
- **Stehenbleiben:** Eine Ebene bleibt an ihrem eigenen geplanten Ende stehen, spätestens am Ende „des Videos“. Das gilt auch für ein längeres Video neben der Medienliste und für eines über der Höchstdauer. Ein wiederholtes läuft ab dann stumm weiter. Entspricht `quiet` im Overlay.
- **Fenster:** Eine Funktion dort liefert die Fenster aller Ebenen für Szenen mit `voice_order` und reicht alle anderen an `sceneSpans` weiter. Die drei Aufrufer im Editor nutzen nur noch sie. Regeln wie `playVoiceParts`: Video ab seinem Start; späte Ebenen ab dem Einsatz oder `null`, wenn weniger als 1 s bleibt; „Mit der Sprachausgabe“ beginnt dort den Ausgang; der gemeinsame Ausgang beginnt nicht vor dem letzten Teil und, wenn Ebenen am Einsatz hängen, nicht vor ihm.
- **Beispielteile:** `resolveScene` nimmt Beispielteile aus Stelle und Länge ohne Adresse an, neben `sampleVoiceMs`. Der Weg des Servers (`voice`) verlangt weiter eine Adresse.
- **Sprechtext:** `speech-parts.ts` gibt die beiden geprüften und gekürzten Texte einzeln heraus; `alertSpeechParts` baut darauf auf und behält sein Ergebnis. Der Editor erkennt so auch bei gleicher Stelle, welche Teile zu hören sind.
- **Längen:** Ansage 2 s, Nachricht 3 s. An gleicher Stelle ein Teil von 5 s, in der Zeitleiste bei 2 s geteilt. Ohne Nachricht im Vorschauereignis nur 2 s. Nichts zu sagen: keine Stimme, wie heute.

### Einstellung (`src/dashboard/editor/voice-setting.ts`, neu, freie Funktionen)

- **Lesen:** gültiges `tts.order` zuerst. Sonst alle Ebenen „des Videos“ sofort: „zum, zum“; alle nach der Stimme: „vor, vor“; verschieden: gemischt. Ohne Video gilt das gespeicherte Feld, sonst „zum, zum“, beide Felder gesperrt.
- **Schreiben:** immer das Paar. „zum, zum“ und „vor, vor“ entfernen `tts.order` und setzen den Start aller Videos; bei „zum, zum“ bleibt ein vorhandenes `end: "with_voice"`. Alles andere schreibt `tts.order` und leitet ab. Aus „Gemischt“ steht das andere Feld danach auf „zum“. Jede Auswahl ist ein Schritt für Rückgängig, die erneute Wahl desselben Werts keiner.
- **Sperren:** Der Start „des Videos“ ist immer gesperrt, auch bei ausgeschalteter Sprachausgabe. Sein Ende ist nur bei „zum, zum“ wählbar. Andere Ebenen behalten beides samt heutiger Sperre. Text an Ebene und Klammer: „Richtet sich nach Alert → Sprachausgabe.“
- **Speichern:** Vor der Prüfung im Editor läuft dieselbe Ableitung über das eingereichte Dokument (K12).

## Grenzfälle

| Fall | Verhalten |
|---|---|
| Letztes Video entfernt oder durch ein einzelnes Bild ersetzt | `tts.order` bleibt, Felder gesperrt. Ein abgeleiteter Start bleibt an der Bildebene und ist dort sichtbar und änderbar, wie heute beim Wechsel der Art. Kommt ein Video zurück, gilt die Einstellung wieder |
| Bild mit eigenem Anker wird zum Video | mit `tts.order` abgeleitet. Ohne das Feld folgt es den anderen Videos (E5), allein behält es seinen Start, die Felder zeigen ihn |
| Medienliste | gilt als Video, auch wenn die Vorschau ein Bild zeigt. Das Videoende folgt dem gezeigten Eintrag |
| Video nur in „Neutral“ sichtbar | Felder bedienbar; die Vorschau „Normal“ reiht die Teile direkt aneinander |
| Sprachausgabe aus, „Neutral“, gesperrter Text | keine Stimme, keine Sprachzeilen, keine Klammern, alles sofort, wie heute |
| Länge des Videos unbekannt | geplant mit der Anzeigezeit, wie auf dem Server. Das Overlay folgt dem echten Ende (Spec 2.3) |
| Haupttext | behält seinen Anker. Eine Auswahl verändert ihn nie, der Hinweis aus Spec 7 nennt den Fall |
| Feste Dauer mit abgeleitetem Start am Video | „Zählt ab dem Ende der Sprachausgabe“ erscheint nur noch für andere späte Ebenen und bei Nr. 1 |
| Änderung während der Wiedergabe | Uhr und Sound laufen weiter, nur betroffene Videos springen, wie heute |

## Review Focus

1. Nr. 6 ohne Nachricht: Die Ansage endet bei 2 s, die Linie „Sprachende“ steht am Videoende. (1, 4)
2. Alert aus `v0.4.0` mit falschem Anker öffnen: nicht „ungespeichert“, die Vorschau stimmt trotzdem, die erste Änderung gleicht ihn im selben Schritt an. (2)
3. Medienliste mit Bild neben einem längeren Video: Das zweite Video friert am Ende des Bildes ein. (1, 4)
4. „Gemischt“, dann nur den Namen ändern und speichern: Das Dokument bleibt gleich. (2, 3)

## Reihenfolge

1 → 2 → 3 → 4 → 5 → 6. Task 3 und 4 berühren beide die Zeitleiste und laufen nicht gleichzeitig. Je Task: Test rot sehen, umsetzen, grün, `pnpm typecheck`, `pnpm lint`, Commit.

### Task 1: Gemeinsame Zeiten und Beispielteile

**Modell:** opus · **Dateien:** `src/shared/voice-parts-plan.ts`, `compose.ts`, `speech-parts.ts`; `src/dashboard/editor/preview.ts`; Tests `voice-parts-plan.test.ts`, `voice-parts-speak.test.ts`, `tests/settings/editor-renderer.test.ts`, neue Tabelle `tests/fixtures/voice-order-times.ts`

- [ ] Die Tabelle aus Spec 2.2 als gemeinsame Vorlage: neun Kombinationen, mit und ohne Nachricht, 10 s Video, 3 s und 5 s Sprache.
- [ ] Rote Tests, K18: Zeitplan und Fenster treffen die Tabelle. Für dasselbe Dokument und dieselben Längen sind die Zeiten aus `composeAlertScene` und aus der Editor-Szene gleich, je mit Zuschnitt, Medienliste, wiederholtem Video, Sound 1,5 s und 6 s, fester Dauer.
- [ ] Rote Tests: Fenster bei K6 (Einsatz 18, 13, 15 und 10 s), Ausgang nicht vor dem Einsatz, späte Ebene entfällt an der Grenze, Stehenbleiben (Review Focus 3).
- [ ] Rote Tests: Beispielteile mit 2 s und 3 s, gleiche Stelle, ohne Nachricht, nichts zu sagen, KI-Text. Ohne `tts.order` bleibt die Szene des Editors gleich.
- [ ] `node scripts/test-overlay-voice-parts.mjs` und beide Baseline-Tests grün. Commit: `✨ feat(editor): Zeiten der Sprachteile für die Vorschau bereitstellen`

### Task 2: Einstellung, Rückgängig und Speichern

**Modell:** opus · **Dateien:** `voice-setting.ts` (neu), `store.ts`, `AlertsSection.tsx` (nur Ableitung vor der Prüfung), `layer-order.ts`; Tests `tests/dashboard/voice-setting.test.ts` (neu), `store.test.ts`, `media-selection.test.ts`

- [ ] Rote Tests: Lesen und Schreiben aller neun Paare, hin und zurück; gemischt; ohne Video; „zum, zum“ behält das Ende am Video, die anderen entfernen es.
- [ ] Rote Tests: je Auswahl genau ein Schritt, Rückgängig stellt Anker und Enden vollständig her. Video hinzufügen, duplizieren und in eine Liste umwandeln: abgeleitet im selben Schritt (E4), bei Nr. 1 übernommen (E5).
- [ ] Rote Tests: Review Focus 2 und 4. Jedes geschriebene Dokument besteht `validateComposition`.
- [ ] Commit: `✨ feat(editor): Zeitpunkte von Ansage und Nachricht verwalten`

### Task 3: Felder, Hinweise und Sperren

**Modell:** sonnet · **Dateien:** `AlertSettings.tsx`, `Inspector.tsx`, `TimelineAnchor.tsx`, `media-selection.ts` (`speaksOverVideo`), `styles/editor.css`; Tests `tests/dashboard/voice-order-fields.test.tsx` (neu), `layer-order-fields.test.tsx`, `timeline-anchors.test.tsx`, `media-selection.test.ts`

- [ ] Rote Tests: Felder, Sätze und Sperren aus „Bedienung“. „Gemischt“ steht nur bei gemischtem Bestand in der Liste und ist nicht wählbar. Satz und Feldhinweis sind per `aria-describedby` verbunden.
- [ ] Rote Tests: vier Hinweise aus Spec 7 mit E6 und E7, je Anlass vorhanden und ohne ihn nicht; keiner sperrt das Speichern. Der Ton-Hinweis erscheint, wenn ein gesprochener Teil „Zum Video“ steht und ein Video mit Ton läuft.
- [ ] Rote Tests: Start am Video an Ebene und Klammer gesperrt mit Grund (E3), Ende nur bei „zum, zum“ frei. Klick, Enter und Leertaste ändern dort nichts. Die Klammer bleibt per Tab erreichbar und nennt den Grund.
- [ ] Vorhandene Tests, die den Start eines Videos umschalten, nutzen dafür eine andere Ebene oder die neuen Felder. Ihre Aussage bleibt erhalten.
- [ ] Commit: `✨ feat(editor): Ansage und Nachricht vor, zum oder nach dem Video wählen`

### Task 4: Zeitleiste, Leinwand und Wiedergabe

**Modell:** opus · **Dateien:** `Timeline.tsx`, `CanvasStage.tsx`, `AlertEditor.tsx`, `layer-state.ts`, `playback.ts`, `video-clip.ts`, `styles/editor.css`; Tests `scene-timeline.test.tsx`, `canvas-stage.test.tsx`, `preview-sound.test.tsx`

**Vertrag:** Linie „Sprachende“ und Rauten stehen am Einsatz. Die Sprechanzeige ist während **jedes** Teils sichtbar und dazwischen nicht; ihre Zeile zeigt entsprechend viele Balken. `visibleSpan` liefert dafür mehrere Abschnitte. Welche Videos warten, sagen die Fenster, nicht `layer.start`: Ein von einem Teil „vor“ zurückgehaltenes Video hat in der Szene keinen Anker. Effekte bekommen auch bei `voice_order` die echten Fenster.

- [ ] Rote Tests: Zeilen, Zeiten und Beschriftung für Nr. 3, 6, 7 und 9, mit und ohne Nachricht (Review Focus 1). Die Vorlesenamen nennen Teil, Start und Ende.
- [ ] Rote Tests je für Abspielen, Vorspulen, Schleife und Pfeiltasten: Bei Nr. 3 ist das Video bis zu seinem Start verborgen, stumm und angehalten und beginnt dann von vorn. Bei Nr. 9 bleibt das letzte Bild stehen, ohne Ton. Wiederholtes Video läuft stumm weiter. Zurückspulen vor das Videoende bringt Bild und Ton zurück.
- [ ] Rote Tests: Abspielkopf bei 0 zeigt zum Bearbeiten weiter alle Ebenen; das Startwarten mit Zuschnitt gilt nur ohne Teil „vor“; Auswahl eines anderen Ablaufs während der Wiedergabe.
- [ ] Commit: `✨ feat(editor): Ablauf der Sprachteile in Zeitleiste und Vorschau zeigen`

### Task 5: Texte an anderer Stelle

**Modell:** haiku · **Dateien:** `src/dashboard/labels.ts`, `sections/connection-data.ts`; Tests `event-log.test.tsx`, `overlay-status.test.tsx`, `voice-topfi-connection.test.tsx`

- [ ] „Ansage nicht verfügbar“ und „Nachricht nicht verfügbar“ für die beiden Gründe.
- [ ] `order_outdated`: „Die Overlay-Seite in OBS kennt den eingestellten Ablauf der Sprachausgabe noch nicht. Lade die Browserquelle in OBS neu. Bis dahin spricht die Stimme am Anfang, und manche Ebenen erscheinen zu früh.“
- [ ] Commit: `💄 fix(dashboard): Texte zum Ablauf der Sprachausgabe`

### Task 6: Browser, Doku, Abschluss

**Modell:** sonnet · **Dateien:** `tests/e2e/sprachausgabe-editor.spec.ts` (neu, Gruppe `d` in `scripts/e2e-groups.json`), `tests/e2e/alert-ablauf.spec.ts`, `docs/designs/alertwerk-spec.md`, `docs/designs/sprachausgabe-ablauf.md`, `docs/designs/alert-ablauf.md`, `DESIGN.md`, `AGENTS.md` (nur, wenn die Landkarte nicht mehr stimmt)

- [ ] E2E: Startfall nur mit der Tastatur einstellen, speichern, neu laden, rückgängig machen; die Zeitleiste zeigt Video, Ansage, Nachricht. Nr. 3 abspielen: Das Video beginnt nach der Ansage von vorn.
- [ ] E2E bei 1519 × 739, 1420 × 739, 390 × 844 und 360 × 740: kein Querscrollen, nur der vorhandene Bereich im Panel scrollt, Auswahlfelder bündig, gesperrter Start ohne Scrollen sichtbar (1519). Fokusrahmen nicht abgeschnitten. Bilder ansehen, nicht nur messen.
- [ ] Bestand: Ein Alert ohne `tts.order` und ein gemischter überstehen Öffnen, Umbenennen und Speichern mit gleichem Dokument.
- [ ] Nachweis „OBS nicht neu laden“: ausgeliefertes Overlay-Skript aus `v0.7.0` und Branch byteweise vergleichen. Weicht es ab, die Ursache benennen, sie kann auch in anderen Commits seit `v0.7.0` liegen.
- [ ] Doku: 7.x der Hauptspec (Eigenschaften, Timeline, Vorschau), Spec 7 mit E1, E3, E5 bis E7 nachziehen, in `alert-ablauf.md` den Verweis für den Start am Video, Zeile „Zeitleiste“ in `DESIGN.md`.
- [ ] Gates: `pnpm typecheck`, `pnpm lint`, `pnpm test`, `pnpm e2e`, `grep -rnE '[0-9]{6,}' src tests wrangler.jsonc .dev.vars.example` ohne neue Treffer. Danach Zweitmeinung nach den Projektregeln und PR, nicht mergen.
- [ ] Commit: `📝 docs(alerts): Bedienung des Ablaufs der Sprachausgabe beschreiben`

## Rückweg

`v0.7.0` speichert, spielt und exportiert alle Kombinationen. Dort zeigt der Editor die Felder nicht, die Vorschau zeigt die Stimme am Anfang, und ein am Video geänderter Start wird beim Speichern neu abgeleitet. Daten gehen nicht verloren.

## Mögliche Konflikte

PR #247 (Sätze von `{event}`) ändert `preview.ts`, `compose.ts` und `types.ts`. Vor Task 1 auf den aktuellen `main` nachziehen. Die Oberfläche stammt von smb (#194); laufende Arbeit unter `src/dashboard/editor` vor Task 3 prüfen.

## Prüfung in OBS nach dem Release (Nutzer)

OBS nicht neu laden. Startfall und „vor, nach“ im Editor einstellen, jeweils Vorschau ansehen, speichern und „Testen“, einmal mit Resub (Nachricht) und einmal mit neuem Sub. Reihenfolge und stehendes letztes Bild müssen der Vorschau entsprechen; die Zeiten unterscheiden sich um die echte Länge der Sprache.

## Offen

**Vorgabe für neue Alerts (E8):** Soll ein neuer Alert gleich auf Video → Ansage → Nachricht stehen? Die Spec legt nur den Bestand fest. Der Plan lässt „Zum Video“. Mit der neuen Vorgabe trüge `newAlertDocument` das Feld „nach, nach“, bestehende Alerts blieben unberührt.

## Abdeckung

K16 (Editorseite) und K18 in Task 1, 4 und 6; K12 im Editor in Task 2; K13 (Hinweistext) in Task 5. „Widersprüchliche Kombinationen sind nicht wählbar“ aus dem Issue: Task 2 und 3.
