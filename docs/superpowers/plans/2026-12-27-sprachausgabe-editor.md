# Ablauf der Sprachausgabe, Lieferschritt 3: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Im Alert-Editor ist wählbar, ob Ansage und Nachricht vor, zum oder nach dem Video sprechen. Zeitleiste und Vorschau zeigen denselben Ablauf wie das Overlay. Bestehende Alerts bleiben ohne bewusste Auswahl unverändert.

**Spec:** [docs/designs/sprachausgabe-ablauf.md](../../designs/sprachausgabe-ablauf.md), freigegeben. „Spec 7“ meint ihre Abschnitte, „K18“ ihr Kriterium 18, „Nr. 3“ die Zeile in 2.2. Vorgänger: [Schritt 1](2026-12-26-sprachausgabe-ablauf.md), [Schritt 2](2026-12-26-sprachausgabe-reihenfolgen.md).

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
| `holdLate: true` in `CanvasStage` | vorhanden. `renderScene` verbirgt damit auch das Video hinter einem Teil „vor“. `showTime` gibt Ebenen nach ihrem Fenster frei | nur richtige Fenster nötig; Effekte und Stummschaltung hängen noch an `after_voice` (Task 1) |
| Freie Zelle neben „Stimme“ (`AlertSettings.tsx`) | vorgesehen, reicht nicht für zwei Felder | eigene Zeile (Task 2) |
| Start am Video | an der Ebene und per Klammer in der Zeitleiste frei umschaltbar | sperren (Task 2) |
| `order_outdated` (`connection-data.ts`) | erscheint auch bei `tts.order`, der Text spricht nur von Ebenen | Text (Task 3) |
| `announcement_unavailable`, `message_unavailable` | im Event-Log als „Weitere Information (…)“ | Text (Task 3) |

**Maßstab ist das heutige Overlay, die Vorschau bildet es ab.** Overlay und Szenenformat bleiben gleich, OBS muss nicht neu geladen werden.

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
| E1 | Zwei beschriftete Balken in einer Zeile oder zwei Zeilen? | **Zwei Zeilen**, „Ansage · 2,0 s“ und „Nachricht · 3,0 s“. Auf schmalen Achsen passt „Nachricht“ nicht in den Balken. Nur gesprochene Teile haben eine Zeile. Alerts ohne `tts.order` behalten „Beispielstimme · 5,0 s“ |
| E2 | Welche Alerts zeigen zwei Zeilen? | Nur mit gültigem `tts.order`, wie Spec 7. Nr. 1 und Nr. 5 haben im Stream ein gemeinsames Audio und eine andere Kürzung |
| E3 | Was steht am gesperrten Start des Videos? | Was gilt: „Sofort“, „Nach der Ansage“, „Nach der Nachricht“ oder bei Nr. 1 „Nach der Sprachausgabe“. Der Anker allein hieße auch bei „vor, nach“ „Nach der Sprachausgabe“ |
| E4 | Wann schreibt der Editor den Anker am Video? | Nur bei einer Auswahl der beiden Felder, bei neuen oder gewechselten Medienebenen und beim Speichern, dort erst nach dem Vergleich auf Änderungen. Sonst ist er für die Anzeige abgeleitet. Lautstärke oder Name fassen ihn im Entwurf nicht an |
| E5 | Neue Video-Ebene bei Nr. 1 (kein `tts.order`) | Sie übernimmt den gemeinsamen Start der vorhandenen. Sonst entstünde „Gemischt“ ohne bewusste Auswahl. Bei „Gemischt“ startet sie sofort |
| E6 | Hinweis zu `{message}` in der Vorlage | nur, wenn die Nachricht vorgelesen wird |
| E7 | Hinweis „kann zu lang werden“ | mit angenommenen 15 s Sprache (Schätzung aus Spec 4.4) auf dem letzten eingestellten Teil, dem längsten Eintrag der Medienliste und dem Sound des Alerts. Er hängt nicht am Vorschauereignis und erscheint nur mit `tts.order`: Ohne das Feld wird keine Sprache abgeschnitten. Wird schon die Beispielstimme abgeschnitten, erscheint er auch |
| E8 | Vorgabe für neue Alerts | siehe „Offen“ |
| E9 | Sprache an der Grenze | Zeitleiste und Vorschau zeigen die vorsichtige Planung aus Spec 4.4: 56 s mit Startreserve, sonst 58 s. Ein Balken wird dort abgeschnitten, ein Teil dahinter entfällt samt Zeile. Das Overlay kann bis zu 2 s mehr spielen, wenn das Video sofort bereit ist. Das kommt als Satz in die Spec, der Editor baut die Reserve nicht nach |
| E10 | Wer entscheidet in der Vorschau, ob die Nachricht möglich ist? | Die Vorleseeinstellung des Alerts, auch wenn das Vorschauereignis keine Nachricht hat. Die Beispielteile nehmen die wirksame Einstellung als Eingabe an. Die heutigen Regelvorschauen sind stehende Bilder ohne Stimme und Zeiten, dort ändert sich nichts Sichtbares |

## Verträge

### Zeiten (`src/shared/`, Task 1)

- **Ein Zeitplan:** Eine Funktion in `voice-parts-plan.ts` nennt zu einem Plan und seinen Teilen: Start und Ende jedes Teils, Start und Ende des Videos, Einsatz der anderen Ebenen, ob die späten noch spielen, und je Video-Ebene getrennt, wann ihr Bild anhält und wann ihr Ton endet. `voicePartsTiming` rechnet selbst damit, es gibt keine zweite Fassung.
- **Anhalten und Ton,** wie `dropClip` und `endVideo` im Overlay: Ein nicht wiederholtes Video hält an seinem eigenen geplanten Ende an und wird dort stumm, spätestens am **gemeinsamen Videoende**. Das gilt auch für ein längeres neben der Medienliste oder über der Höchstdauer. Ein **wiederholtes** hält nie an und wird erst am gemeinsamen Videoende stumm, auch wenn seine eigene Länge früher erreicht ist.
- **Fenster:** Eine Funktion dort liefert die Fenster aller Ebenen für Szenen mit `voice_order` und reicht alle anderen an `sceneSpans` weiter. Die drei Aufrufer im Editor nutzen nur noch sie. Regeln wie `playVoiceParts`: Video ab seinem Start; späte Ebenen ab dem Einsatz oder `null`, wenn weniger als 1 s bleibt; „Mit der Sprachausgabe“ beginnt dort den Ausgang; der gemeinsame Ausgang beginnt nicht vor dem letzten Teil und, wenn Ebenen am Einsatz hängen, nicht vor ihm.
- **Beispielteile:** `resolveScene` nimmt Beispielteile aus Stelle und Länge ohne Adresse an, neben `sampleVoiceMs`. Der Weg des Servers (`voice`) verlangt weiter eine Adresse.
- **Sprechtext:** `speech-parts.ts` gibt die beiden geprüften und gekürzten Texte einzeln heraus; `alertSpeechParts` baut darauf auf und behält sein Ergebnis. Der Editor erkennt so auch bei gleicher Stelle, welche Teile zu hören sind.
- **Längen:** Ansage 2 s, Nachricht 3 s. An gleicher Stelle ein Teil von 5 s, in der Zeitleiste bei 2 s geteilt. Ohne Nachricht im Vorschauereignis nur 2 s. Nichts zu sagen: keine Stimme, wie heute.

### Einstellung (`src/dashboard/editor/voice-setting.ts`, neu, freie Funktionen)

- **Lesen:** gültiges `tts.order` zuerst. Sonst alle Ebenen „des Videos“ sofort: „zum, zum“; alle nach der Stimme: „vor, vor“; verschieden: gemischt. Ohne Video gilt das gespeicherte Feld, sonst „zum, zum“, beide Felder gesperrt.
- **Schreiben:** immer das Paar. „zum, zum“ und „vor, vor“ entfernen `tts.order` und setzen den Start aller Videos; bei „zum, zum“ bleibt ein vorhandenes `end: "with_voice"`. Alles andere schreibt `tts.order` und leitet ab. Aus „Gemischt“ steht das andere Feld danach auf „zum“. Jede Auswahl ist ein Schritt für Rückgängig, die erneute Wahl desselben Werts keiner.
- **Sperren:** Der Start „des Videos“ ist immer gesperrt, auch bei ausgeschalteter Sprachausgabe. Sein Ende ist nur bei „zum, zum“ wählbar. Andere Ebenen behalten beides samt heutiger Sperre. Text an Ebene und Klammer: „Richtet sich nach Alert → Sprachausgabe.“
- **Speichern:** erst der Vergleich auf Änderungen, dann die Ableitung am eingereichten Dokument, dann die Prüfung (K12). Danach steht der abgeleitete Stand im Editor.
- **Medienebenen:** Hinzufügen, Baustein, Duplizieren und Medienwahl schließen im selben Schritt mit einer gemeinsamen Funktion ab: Videos bekommen den abgeleiteten Start, ohne `tts.order` gilt E5.
- **Video wird Bild:** Das Bild bekommt den **wirksamen** Start des Videos: „Nach der Sprachausgabe“, wenn ein Teil davor steht, sonst „Sofort“. Mit `tts.order` zählt dafür nur dieses Feld, nicht der gespeicherte Anker.

## Grenzfälle

| Fall | Verhalten |
|---|---|
| Letztes Video entfernt oder durch ein einzelnes Bild ersetzt | `tts.order` bleibt, Felder gesperrt. Den Start des Bildes regelt „Video wird Bild“, er ist dort sichtbar und änderbar. Mit einem neuen Video gilt die Einstellung wieder |
| Bild mit eigenem Anker wird zum Video | mit `tts.order` abgeleitet, sonst wie E5. Als einziges Video behält es seinen Start |
| Medienliste | gilt als Video, auch wenn die Vorschau ein Bild zeigt. Das Videoende folgt dem gezeigten Eintrag |
| Video nur in „Neutral“ sichtbar | Felder bedienbar; die Vorschau „Normal“ reiht die Teile direkt aneinander |
| Sprachausgabe aus, „Neutral“, gesperrter Text | keine Stimme, keine Sprachzeilen, keine Klammern, alles sofort, wie heute |
| Länge des Videos unbekannt | geplant mit der Anzeigezeit, wie auf dem Server. Das Overlay folgt dem echten Ende (Spec 2.3) |
| Haupttext | behält seinen Anker. Eine Auswahl verändert ihn nie, der Hinweis aus Spec 7 nennt den Fall |
| Feste Dauer mit abgeleitetem Start am Video | „Zählt ab dem Ende der Sprachausgabe“ erscheint nur noch für andere späte Ebenen und bei Nr. 1 |

## Review Focus

1. Nr. 6, Vorlesen an, Ereignis ohne Nachricht: Die Ansage endet bei 2 s, die Linie „Sprachende“ steht am Videoende. Mit Vorlesen aus steht sie bei 2 s. (1)
2. Wiederholtes 6-s-Video neben einem 10-s-Video: hörbar bis Sekunde 10, nicht bis 6. (1)
3. Alter Alert mit falschem Anker: Lautstärke ändern, dann Video durch ein Bild ersetzen, ergibt dasselbe wie der direkte Wechsel. (2)
4. „Gemischt“, dann nur den Namen ändern und speichern: Die Anker bleiben gleich. (2)

## Reihenfolge

1 → 2 → 3, nacheinander. Je Task: Test rot sehen, umsetzen, grün, `pnpm typecheck`, `pnpm lint`, Commit.

### Task 1: Zeiten, Zeitleiste und Wiedergabe

**Modell:** opus · **Dateien:** `src/shared/voice-parts-plan.ts`, `compose.ts`, `speech-parts.ts`; in `src/dashboard/editor/`: `preview.ts`, `Timeline.tsx`, `CanvasStage.tsx`, `AlertEditor.tsx`, `layer-state.ts`, `playback.ts`, `video-clip.ts`; `styles/editor.css`; `scripts/test-overlay-voice-parts.mjs`; Tests `voice-parts-plan.test.ts`, `voice-parts-speak.test.ts`, `editor-renderer.test.ts`, `scene-timeline.test.tsx`, `canvas-stage.test.tsx`, `preview-sound.test.tsx`, neue Tabelle `tests/fixtures/voice-order-times.ts`

**Vertrag der Anzeige:** Linie „Sprachende“ und Rauten stehen am Einsatz; liegt er an der Grenze, entfallen sie. Die Sprechanzeige ist während **jedes** Teils sichtbar und dazwischen nicht, `visibleSpan` liefert dafür mehrere Abschnitte. Welche Videos warten, sagen die Fenster, nicht `layer.start`: Ein von einem Teil „vor“ zurückgehaltenes Video hat in der Szene keinen Anker. Effekte bekommen auch bei `voice_order` die echten Fenster.

- [x] Die Tabelle aus Spec 2.2 als Vorlage (neun Kombinationen, mit und ohne Nachricht, Video 10 s, Sprache 3 s und 5 s). Rote Tests, K18: Zeitplan und Fenster treffen sie. Bei gleichen Längen stimmen Editor-Szene und `composeAlertScene` überein, je mit Medienliste, wiederholtem Video, Sound 1,5 s und 6 s, fester Dauer. Mit Zuschnitt zählt die Fassung nach `applySceneTrim`.
- [x] Rote Tests: Einsatz bei K6 (18, 13, 15 und 10 s); Nr. 6 ohne Nachricht für beide Vorleseeinstellungen (Review Focus 1); Ausgang nicht vor dem Einsatz; späte Ebene entfällt an der Grenze.
- [x] Overlay-Prüfstand gegen den Zeitplan, mit dem die Vorschau rechnet, Anhalten und Ton je Video: zwei Videos (Review Focus 2) und ein Bild aus der Medienliste neben einem wiederholten und einem längeren Video.
- [x] Grenze (E9): 57 s feste Dauer, 2 s Ansage danach. Die Vorschau endet bei 56 s ohne die Ansage. Der Prüfstand spricht sie ohne verbrauchte Reserve bei 57 bis 58 s und lässt sie bei voll verbrauchter weg. Dazu ein Teil, den die Grenze abschneidet.
- [x] Rote Tests: Beispielteile mit 2 s und 3 s, gleiche Stelle, ohne Nachricht, nichts zu sagen, KI-Text. Ohne `tts.order` bleibt die Szene des Editors gleich.
- [x] Rote Tests: Zeilen, Beschriftung und Vorlesenamen (Teil, Start, Ende) für Nr. 3, 6, 7 und 9.
- [x] Rote Tests je für Abspielen, Vorspulen, Schleife und Pfeiltasten: Bei Nr. 3 ist das Video bis zu seinem Start verborgen, stumm und angehalten und beginnt dann von vorn. Bei Nr. 9 bleibt das letzte Bild ohne Ton stehen. Zurückspulen vor das Videoende bringt Bild und Ton zurück. Der Abspielkopf bei 0 zeigt zum Bearbeiten alle Ebenen. Bei einem neuen Ablauf während der Wiedergabe laufen Uhr und Sound weiter.
- [x] `node scripts/test-overlay-voice-parts.mjs` und beide Baseline-Tests grün. Commit: `✨ feat(editor): Ablauf der Sprachteile in Zeitleiste und Vorschau zeigen`

### Task 2: Einstellung, Felder und Sperren

**Modell:** opus · **Dateien** in `src/dashboard/editor/`: `voice-setting.ts` (neu), `AlertSettings.tsx`, `Inspector.tsx`, `TimelineAnchor.tsx`, `AlertsSection.tsx` (nur Speichern), `LayerList.tsx`, `layer-actions.ts`, `layer-order.ts`, `media-selection.ts`; `styles/editor.css`; Tests `voice-setting.test.ts` und `voice-order-fields.test.tsx` (neu), `media-selection.test.ts`, `layer-order-fields.test.tsx`, `timeline-anchors.test.tsx`, `tests/e2e/sprachausgabe-editor.spec.ts` (neu, Gruppe `d` in `scripts/e2e-groups.json`)

- [ ] Durchgehender Test im Browser, nur mit der Tastatur: Startfall wählen, Start am Video ist gesperrt, Rückgängig stellt Anker und Ende her, Wiederholen, Speichern, Neuladen, Auswahl steht noch. Rückgängig kommt vor dem Speichern, weil Speichern den Verlauf leert.
- [ ] Rote Tests: alle neun Paare lesen und schreiben; gemischt; ohne Video; je Auswahl ein Schritt; „zum, zum“ behält das Ende am Video. Jedes geschriebene Dokument besteht `validateComposition`.
- [ ] Rote Tests mit altem falschem Anker, je getrennt: Öffnen (nicht „ungespeichert“, Anzeige stimmt), unverändert speichern (keine Anfrage), Umbenennen und speichern (abgeleitet gesendet, danach nicht „ungespeichert“). Dazu Review Focus 3 und 4.
- [ ] Rote Tests: Video hinzufügen, duplizieren, in eine Liste umwandeln, durch ein Bild ersetzen und zurück, je mit „vor“, ohne „vor“ und bei Nr. 1 (E5).
- [ ] Rote Tests: Felder, Sätze und Sperren aus „Bedienung“. „Gemischt“ steht nur bei gemischtem Bestand in der Liste und ist nicht wählbar. Satz und Feldhinweis sind per `aria-describedby` verbunden.
- [ ] Rote Tests: vier Hinweise aus Spec 7 mit E6 und E7, je mit und ohne Anlass; keiner sperrt das Speichern. Der Ton-Hinweis erscheint, wenn ein gesprochener Teil „Zum Video“ steht und ein Video Ton hat.
- [ ] Rote Tests: Start am Video an Ebene und Klammer gesperrt mit Grund (E3), Ende nur bei „zum, zum“ frei. Klick, Enter und Leertaste ändern dort nichts. Die Klammer bleibt per Tab erreichbar.
- [ ] Vorhandene Tests, die den Start eines Videos umschalten, nutzen eine andere Ebene oder die neuen Felder. Ihre Aussage bleibt.
- [ ] Commit: `✨ feat(editor): Ansage und Nachricht vor, zum oder nach dem Video wählen`

### Task 3: Texte, Browser, Doku, Abschluss

**Modell:** sonnet · **Dateien:** `src/dashboard/labels.ts`, `sections/connection-data.ts` samt Tests (`event-log`, `overlay-status`, `voice-topfi-connection`); `sprachausgabe-editor.spec.ts`, `alert-ablauf.spec.ts`; `docs/designs/` (`alertwerk-spec.md`, `sprachausgabe-ablauf.md`, `alert-ablauf.md`), `DESIGN.md`

- [ ] Gründe im Event-Log: „Ansage nicht verfügbar“, „Nachricht nicht verfügbar“. `order_outdated`: „Die Overlay-Seite in OBS kennt den eingestellten Ablauf der Sprachausgabe noch nicht. Lade die Browserquelle in OBS neu. Bis dahin spricht die Stimme am Anfang, und manche Ebenen erscheinen zu früh.“ Commit: `💄 fix(dashboard): Texte zum Ablauf der Sprachausgabe`
- [ ] E2E: Nr. 3 abspielen, das Video beginnt nach der Ansage von vorn. Ein Alert ohne `tts.order` und ein gemischter überstehen Umbenennen und Speichern mit gleichem Dokument.
- [ ] E2E bei 1519 × 739, 1420 × 739, 390 × 844 und 360 × 740: kein Querscrollen, nur der vorhandene Bereich im Panel scrollt, Auswahlfelder bündig, gesperrter Start ohne Scrollen sichtbar (1519), Fokusrahmen ganz zu sehen. Bilder ansehen, nicht nur messen.
- [ ] Nachweis „OBS nicht neu laden“: ausgeliefertes Overlay-Skript aus `v0.7.0` und Branch byteweise vergleichen.
- [ ] Doku: 7.x der Hauptspec (Eigenschaften, Timeline, Vorschau); in der Spec 7 mit E1, E3 bis E7 und E10, in 4.4 der Satz aus E9; in `alert-ablauf.md` der Verweis für den Start am Video; Zeile „Zeitleiste“ in `DESIGN.md`. Commit: `📝 docs(alerts): Bedienung des Ablaufs der Sprachausgabe beschreiben`
- [ ] Gates: `pnpm typecheck`, `pnpm lint`, `pnpm test`, `pnpm e2e`, `grep -rnE '[0-9]{6,}' src tests wrangler.jsonc .dev.vars.example` ohne neue Treffer. Danach Zweitmeinung nach den Projektregeln und PR, nicht mergen.

## Rückweg

`v0.7.0` speichert, spielt und exportiert alle Kombinationen. Dort zeigt der Editor die Felder nicht, die Vorschau zeigt die Stimme am Anfang, und ein am Video geänderter Start wird beim Speichern neu abgeleitet.

## Mögliche Konflikte

PR #247 (Sätze von `{event}`) ändert `preview.ts`, `compose.ts` und `types.ts`. Vor Task 1 auf den aktuellen `main` nachziehen. Die Oberfläche stammt von smb (#194); laufende Arbeit unter `src/dashboard/editor` vor Task 1 prüfen.

## Prüfung in OBS nach dem Release (Nutzer)

OBS nicht neu laden. Startfall und „vor, nach“ im Editor einstellen, jeweils Vorschau ansehen, speichern und „Testen“, einmal mit Resub (Nachricht) und einmal mit neuem Sub. Die Reihenfolge und das stehende letzte Bild müssen der Vorschau entsprechen.

## Offen

**Vorgabe für neue Alerts (E8), entscheidet der Nutzer:** „Zum Video“ (das Feld fehlt, so geplant) oder Video → Ansage → Nachricht (`newAlertDocument` trägt „nach, nach“). Beides ändert nur diese Stelle, bestehende Alerts bleiben unberührt. Ein Test in Task 2 fügt einem neuen Dokument beider Formen ein Video hinzu.

## Abdeckung

K16 (Editorseite) und K18 in Task 1 und 3; K12 im Editor und „Widersprüchliche Kombinationen sind nicht wählbar“ aus dem Issue in Task 2; K13 (Hinweistext) in Task 3.
