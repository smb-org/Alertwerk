# Ablauf im Alert (erst die Stimme, dann das Video): Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ebenen können nach der Sprachausgabe starten oder mit ihr enden, im Stream am tatsächlichen Ende der Stimme und im Editor mit einer Beispielstimme.

**Architecture:** Zwei optionale Felder an der Ebene. `sceneTiming` rechnet daraus für Server und Editor dieselben Zeiten und den Szenenblock `after_voice`. Das Overlay schließt die Stimme genau einmal ab und legt erst am Übergang das Ende fest. Szenen ohne den Block laufen durch den unveränderten Weg.

**Tech Stack:** Cloudflare Worker, Durable Object mit SQLite, TypeScript, React 19, Vitest (Worker, happy-dom), Playwright. Keine neue Abhängigkeit.

**Spec:** [docs/designs/alert-ablauf.md](../../designs/alert-ablauf.md), freigegeben, Issue #185. Die Spec gilt, der Plan ergänzt Namen, Verträge und Reihenfolge und enthält bewusst keinen Code.

## Global Constraints

- Branch `feat/alert-ablauf`, ein PR mit `Closes #185`. Agenten pushen nur auf Auftrag und mergen nie.
- Gates: `pnpm typecheck`, `pnpm lint`, `pnpm test`, `pnpm e2e` grün. `grep -rnE '[0-9]{6,}' src tests wrangler.jsonc .dev.vars.example` ohne neue Treffer außer Farbwerten.
- Ohne neue Felder ändert sich keine Szene, keine Frist und keine Wiedergabe. Die Festwerte aus Task 1 werden danach nie neu erzeugt.
- Feldwerte genau `start: "after_voice"` und `end: "with_voice"`. Der Standard wird nie gespeichert. Das Dokument bleibt bei `v: 2`, keine Migration.
- Zeiten: Frist höchstens 60 s, reguläres Ende höchstens 58 s, mit Startreserve 56 s sichtbar, Wartezeit 2 s, Mindestplatz 1 s, Beispielstimme 5 s.
- Neue Logik als freie Funktionen, `…ForTest` nur in `src/channel/test-hooks.ts`, keine Datei unter `src/channel*` über 2.000 Zeilen. `src/channel/admin.ts` liegt schon auf `main` mit 2.268 darüber und wird hier nicht angefasst. `src/topfi.ts` und `src/channel/topfi.ts` bleiben unverändert.
- `src/shared/catalog.ts` bleibt das einzige Vokabular für Ereignisse und Platzhalter; dieses Vorhaben braucht dort nichts Neues.
- Texte der Oberfläche wörtlich aus der Spec, Oberfläche nach DESIGN.md. Deutsch, Bezeichner englisch.
- Commits: Gitmoji plus Conventional Commits, letzte Zeile `Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>`.

## Review Focus

1. Die Stimme scheitert schon in der Startreserve, bevor die Uhr läuft: Der Übergang liegt bei 0, nichts startet doppelt. (Task 5)
2. Stopp oder ein neuer Alert, während nach der Stimme noch auf ein Video gewartet wird: Kein Video startet danach, es gibt genau ein `done`. (Task 5)
3. Die einzige späte Ebene fällt weg, weil ihr Medium gelöscht oder sie im Zustand unsichtbar ist: Der Alert läuft wie ohne Felder. (Task 3)
4. Neben lauter Ebenen mit „Mit der Sprachausgabe“ gibt es eine Sprechanzeige: Es bleibt keine leere Bühne von 2 s. (Task 3)
5. Ein Feld ist noch nicht übernommen, und man wechselt den Reiter: Der Wert geht nicht verloren. (Task 7)

## Festlegungen, wo die Spec Spielraum lässt

- **F1, weicht vom Wortlaut ab:** Bei „Feste Dauer“ ist `A` mit späten Ebenen null. Wörtlich zählte auch hier das längste sofortige Video; ein 30-s-Video würde die feste Dauer dann aushebeln, was es heute nicht tut. **Vor Task 3 bestätigen lassen.**
- **F2:** Sonst folgt `A` derselben Längenregel wie die späte Gruppe, angewandt auf die sofortigen Ebenen, die bis zum Schluss bleiben. Ohne sichtbares Video in dieser Gruppe ist `A` null, abgesehen von der Sound-Regel der Spec.
- **F3:** Der feste Sound zählt nie in die Länge der späten Gruppe, nur in `A` und `N`.
- **F4:** Sprechanzeigen zählen nicht bei „alle sichtbaren Ebenen enden mit der Stimme“.
- **F5:** Die Startreserve hängt nur an sofort startenden Videos. Nur so ergibt das Beispiel 25,5 s Frist.
- **F6:** `rest_ms` bleibt ungekürzt, auch wenn der Plan die späten Ebenen streicht. Endet die Stimme früher, kann das Overlay sie doch noch zeigen. „Weniger als 1 s“ meint den freien Platz bis zur Grenze, nicht die Länge der Gruppe.
- **F7:** Ohne genaue Dauer trägt eine Szene mit Block immer `audio_end_ms` (gleich `visible_ms`), damit alte Seiten bei langem Sound regulär enden. Neue Seiten ignorieren den Wert neben dem Block und stoppen den Sound mit dem Bild.
- **F8:** Ein Ladefehler der Stimme zählt sofort, auch vor ihrem geplanten Beginn, frühestens aber beim Start der Uhr.
- **F9:** Reiterwechsel beim Speichern gilt für Prüffehler. Netzfehler und Konflikte lassen den Reiter stehen.

## Auslieferung und Test des Overlay-Codes

- `src/stage.ts` ist Worker-Code. `overlayScript` baut das Browserskript als Text: Funktionen kommen per `toString()` hinein und bekommen dort einen festen Namen, der Ablauf (`playAlert`) ist ein Textblock. Einen eigenen Browser-Build gibt es nicht. TypeScript und ESLint prüfen den Textblock nicht.
- Funktionen aus `src/shared` lassen sich ebenso einbetten, Vorbild ist `validateLayerFx`. Sie müssen in sich geschlossen sein: keine Modulkonstanten, keine Aufrufe anderer Modulfunktionen, Abhängigkeiten nur als Parameter. Sonst bricht erst das gebündelte Skript.
- Deshalb liegt jede Entscheidung über Zeiten als reine Funktion in `src/shared/voice-order.ts`. Der Textblock enthält nur Ereignisse, Timer und DOM.
- `tests/worker/stage-render.test.ts` prüft Textstellen des Skripts; die Zeilen für Szenen ohne Block bleiben wörtlich stehen. `scripts/test-overlay-bundle.mjs` (Teil von `pnpm test`) bündelt mit esbuild und führt das Skript mit steuerbarer Uhr aus. Darauf bauen Task 1 und 5 auf. Playwright ist für wenige Abläufe mit echten Medien da.

## Reihenfolge und Parallelisierung

| Task | Modell | Braucht | Parallel möglich mit |
|---|---|---|---|
| 1 Absicherung | sonnet | – | – |
| 2 Datenmodell | sonnet | 1 | 7 |
| 3 Zeitberechnung | opus | 2 | 6, 7 |
| 4 Renderer | opus | 3 | 6, 7 |
| 5 Wiedergabe | opus | 4 | 6, 7 (siehe unten), 8, 9 |
| 6 Fähigkeit und Hinweis | sonnet | 2 | 3, 4, 5, 7, 9 |
| 7 Reiter | sonnet | 1 | 2 bis 6 |
| 8 Felder „Start“/„Ende“ | sonnet | 2, 6, 7 | 5, 9 |
| 9 Zeitleiste und Vorschau | opus | 4, 7 | 5, 6, 8 |
| 10 E2E, Doku, Gesamtprüfung | sonnet | alle | – |

Die Absicherung steht vorn, weil sie den unveränderten Stand festhält. Danach kommen Dokument, Rechnung und Renderer, weil Overlay und Editor deren Verträge brauchen. Die Reiter hängen von nichts davon ab. Die Bedienfelder kommen erst danach, damit niemand etwas einstellt, das der Server ablehnt. Gemergt wird nur der ganze Branch.

Parallele Tasks laufen in eigenen Worktrees und kommen einzeln, mit erneuten Gates, auf den Branch. Gleichzeitige E2E-Läufe brauchen verschiedene Ports (`E2E_PORT`). CSS: Task 7 und 9 ändern `legacy.css` (nacheinander), Task 8 nur `app.css`. Task 5 und 7 berühren beide `tests/e2e/zuschnitt-abnahmen.spec.ts` an verschiedenen Stellen: Laufen sie doch gleichzeitig, passt Task 7 die Datei erst nach dem Zusammenführen von Task 5 an. Einfacher ist es, Task 7 vor Task 5 abzuschließen.

**Jeder Task endet gleich:** `pnpm typecheck && pnpm lint && pnpm test` grün, bei Task 5, 7, 8 und 9 auch `pnpm e2e`, dann der genannte Commit. Tests entstehen zuerst und müssen vor der Umsetzung aus dem erwarteten Grund scheitern; nur Task 1 ist von Anfang an grün.

---

### Task 1: Absicherung des heutigen Verhaltens

**Files:**
- Create: `tests/fixtures/scene-baseline.ts`, `tests/worker/scene-baseline.test.ts`, `scripts/overlay-harness.mjs`
- Modify: `scripts/test-overlay-bundle.mjs`

**Interfaces:**
- Consumes: `composeAlertScene(input, media)` aus `src/channel/scene-media.ts`, rein und ohne Datenbank aufrufbar.
- Produces: `createOverlayHarness()` mit `send(message)`, `advanceTo(ms)`, `now()`, `sent`, `canvas`, `video(layerId)`, `audio(url)`. Die Attrappen für Video und Audio lassen `readyState`, `seeking`, `duration`, `error` und die Ereignisse `playing`, `ended`, `error` von außen setzen, können `play()` ablehnen und protokollieren `play`, `pause`, Stummschaltung und `src` mit Zeit.

- [ ] Prüfstand aus `test-overlay-bundle.mjs` herauslösen. Alle vorhandenen Prüfungen laufen unverändert darüber.
- [ ] Test `keeps scene, deadline and trim record of documents without the new fields`: rund 20 benannte Fälle, die zusammen jede Ausprägung enthalten: ohne Stimme, 5 s, 70 s; ohne Sound, 1,5 s, 6 s; genau, ungenau, fest; Video, Bild, Liste mit Video und mit Bild; wiederholtes kurzes Video; Zuschnitt mit Start, mit offenem Ende und mit ungewissem Ende. Verglichen wird die ganze Rückgabe `{ scene, deadlineMs, trim }`.
- [ ] Im Prüfstand drei Bestandsszenen als Zeitprotokoll festhalten (Starts, Stopps, Sichtbarkeit, `done`): Sound mit Stimme ohne Reserve, Zuschnitt mit `audio_end_ms`, `early_end`.
- [ ] Festwerte auf unverändertem `src/` erzeugen, von Hand gegen Abschnitt 7.4 der alertwerk-spec prüfen, `git diff --stat src` ist leer.
- [ ] Commit: `🧪 test(scene): Szenen und Wiedergabe ohne Reihenfolge festhalten`

### Task 2: Datenmodell und Validierung

**Files:**
- Modify: `src/shared/types.ts`, `src/shared/compose.ts` (`validateComposition`)
- Test: `tests/worker/compose.test.ts`, `tests/worker/media-list.test.ts`, `tests/dashboard/media-selection.test.ts`, `tests/worker/config-transfer.test.ts`

**Interfaces:**
- Produces: `LayerBase.start?: "after_voice"`, `LayerBase.end?: "with_voice"`, dieselben Felder an `ResolvedLayer`; `SceneAfterVoice { voice_end_ms: number; wait_ms: number; min_visible_ms: number; rest_ms: number }`; `ResolvedScene.after_voice?: SceneAfterVoice`.

- [ ] Test `validates layer timing`: gültig ist jedes Feld einzeln an Video, Bild, Text, Avatar und Form, auch bei ausgeschalteter Stimme. Jeder andere Wert, auch `"immediate"`, `null` und ein vorhandener Schlüssel mit `undefined`, ergibt `layer_timing` am Pfad des Felds. Beide zusammen ergeben genau einen Fehler `layer_timing_conflict` am Pfad der Ebene. An der Sprechanzeige ergibt jedes Feld `unsupported`, ohne weiteren Fehler.
- [ ] Tests, dass `applyMediaChoice`, `setLayerMedia` (Bild zu Video und zurück), `prepareLayerCopy` und Export mit Import die Felder behalten. Erwartung: ohne Änderung an diesen Funktionen grün.
- [ ] Prüfung umsetzen. `resolveScene` gibt die Felder noch nicht weiter, die Festwerte bleiben grün.
- [ ] Commit: `✨ feat(compose): Felder für Start und Ende einer Ebene`

### Task 3: Zeitberechnung für Server und Editor

**Files:**
- Create: `src/shared/voice-order.ts`, `tests/worker/voice-order.test.ts`
- Modify: `src/shared/compose.ts`, `src/shared/media-list.ts` (`sceneDeadlineMs`), `src/shared/scene-trim.ts`, `src/channel/scene-media.ts`, `src/dashboard/editor/preview.ts`, `src/stage.ts` (nur `overlayTiming` umziehen und weiter exportieren)
- Test: dazu `tests/worker/compose.test.ts`, `tests/worker/media-list.test.ts` (bisher mit `ttsAt`)

**Interfaces (Produces):**

```ts
// voice-order.ts; die letzten drei Funktionen werden ins Overlay eingebettet und sind in sich geschlossen
voiceOrderLengths(input: VoiceOrderInput): { min_visible_ms: number; rest_ms: number; late: boolean } | null
overlayTiming(visibleMs, exits, notBeforeMs = 0): { visibleMs; exitWindowMs; exitStartMs }
voiceTransition(input: { order: SceneAfterVoice; visualMs: number; result: "spoken" | "failed";
  transitionMs: number; limitMs: number; hasLate: boolean; exitMs: number }): { endMs: number; playLate: boolean }
sceneSpans(scene, timing: typeof overlayTiming): Map<string, { startMs: number | null; endMs: number; exitStartMs: number }>
```

- `VoiceOrderInput` enthält das Dokument mit angewandter Wahl, die Wahl, den Zustand, die Kennungen der aufgelösten sichtbaren Ebenen und die Längen. Rückgabe `null` heißt: keine sichtbare Ebene trägt ein Feld.
- `SceneTimingInput` nimmt statt `tts` die Längen von Stimme und Sound sowie das Ergebnis von `voiceOrderLengths`. `SceneTiming` liefert zusätzlich den Beginn der Stimme und `after_voice`. `hasVideo` und `trimmedStart` zählen mit Reihenfolge nur sofortige Videos (F5).
- `ResolveSceneOptions`: `ttsAt` entfällt; neu sind `choice`, `clipLengths` (fehlt es, gelten die `mediaDurations` als sichere Längen) und `sampleVoiceMs` für den Editor.
- `resolveEditorScene(…, sampleVoiceMs = 0)` als letzter Parameter. Nur mit einem Wert über 0 entsteht `scene.tts`.
- `SceneTrim.after_voice: SceneAfterVoice | null`.

**Verträge und Grenzfälle:**
- Gruppen folgen den aufgelösten Ebenen, nicht dem Dokument. Ohne Stimme gibt es weder Block noch Felder an den Ebenen.
- Gruppenlänge: Dokument auf die Ebenen der Gruppe verkleinern, Sound weglassen (F3), dann `exactVisual`, `resolveDuration` oder die feste Dauer. Steckt der gewählte Listeneintrag in der Gruppe, zählt dort nur er.
- Frist mit Block: Reserve + größter Wert aus `min_visible_ms`, `visual_ms` und `voice_end_ms + wait_ms + rest_ms` + 2 s, höchstens 60 s. Der Zweig steht in `sceneDeadlineMs`, der alte Weg bleibt unberührt.
- `voiceTransition` setzt „Kein Platz mehr“ und die beiden Endregeln der Spec um. `limitMs` ist die Grenze in Szenenzeit.
- `sceneSpans` nutzt die berechneten Zeiten; ohne Block läuft jede Ebene von 0 bis `visible_ms`. `startMs: null` heißt entfällt. Ebenen mit „Mit der Sprachausgabe“ zählen nicht im gemeinsamen Ausblendfenster.
- `applySceneTrim` ersetzt den Block. Ist er im Datensatz `null` oder fehlt er, entfernt es Block und Ebenenfelder. Zeiten im Block sind ganze Zahlen ab 0 und dürfen über 60 s liegen; ein kaputter Block verwirft den Datensatz wie andere kaputte Werte.

- [ ] Tests für das Beispiel: Stimme 2 s, 8 s, 15 s ergibt sichtbar 15,5 s, 21,5 s, 28,5 s, das Video startet bei 3,5 s, 9,5 s, 16,5 s, immer mit `rest_ms` 12 s. Frist bei 8 s: 25,5 s, keine Startreserve.
- [ ] Tests für `R` und `A`, Stimme 5 s ohne Sound, wo nichts anderes steht:

| Fall | sichtbar |
|---|---|
| genau, spätes Bild, „Bilder und GIFs zeigen“ 6 s | 11 s |
| genau, später wiederholter 2-s-Ausschnitt; ebenso spätes Video ohne bekannte Länge | je 11 s |
| ungenau, 4 bis 15 s, spätes Video 12 s bzw. 20 s | 17 s bzw. 20 s |
| fest 8 s, spätes Video 12 s | 13 s |
| fest 8 s, späte Ebene, daneben sofortiges Video 30 s (F1) | 13 s |
| genau, später Ausschnitt von 2 s bis 8 s | 11 s |
| Sound 6 s (Stimme ab 4 s), spätes Bild 6 s | 15 s |
| späte Liste, gewählt Bild (6 s), daneben sofortiges Video 8 s | 11 s |
| späte Liste, gewählt Video 10 s | 15 s |
| späte Ebene 6 s, daneben sofortiges Video 20 s | 20 s |
| alle enden mit der Stimme, längster Ausgang 0,5 s, daneben Sprechanzeige | 5,5 s |
| Text endet mit der Stimme, sofortiges Video 20 s bis zum Schluss | 20 s |

- [ ] Tests zum Budget: `V` 9,5 s und fest 50 s ergibt sichtbar 58 s und Frist 60 s, mit Startreserve sichtbar 56 s. `V` 57,5 s mit spätem Video ergibt sichtbar 57,5 s, `sceneSpans` nennt für das Video `null`, `rest_ms` bleibt ungekürzt.
- [ ] Tests: Mit Feldern, aber ohne Stimme (aus, ausgefallen, neutral) gleicht die ganze Rückgabe von `composeAlertScene` der eines Dokuments ohne Felder. Dasselbe gilt mit Stimme, wenn das Medium der einzigen späten Ebene fehlt oder sie im Zustand unsichtbar ist.
- [ ] Tests: Szenen mit Block enthalten nie `end_uncertain` oder `early_end`, auch nicht in `render.trim`. Bestandsszenen behalten beides. `applySceneTrim(scene, trim)` gleicht der direkt aufgelösten Fassung, auch nach JSON hin und zurück. Ein alter Datensatz ohne Block ergibt eine Szene ohne Reihenfolge.
- [ ] Test der Gleichheit: `composeAlertScene` und `resolveEditorScene` mit gleicher Stimmlänge ergeben gleiche `visual_ms`, `visible_ms`, `start_wait_ms`, `after_voice`, denselben Beginn der Stimme und dieselben `sceneSpans`, für alle Fälle der Tabelle.
- [ ] Umsetzen. Die Festwerte aus Task 1 bleiben ohne Änderung grün.
- [ ] Commit: `✨ feat(scene): Zeiten für Ebenen nach und mit der Sprachausgabe`

### Task 4: Renderer für späte Ebenen

**Files:**
- Modify: `src/stage.ts` (`renderScene`, `createLayerEffectFactory`, `RenderSceneEffects`, Einbettung in `overlayScript`)
- Test: `tests/settings/editor-renderer.test.ts`, `tests/dashboard/stage-effects.test.tsx`, `tests/worker/stage-render.test.ts`

**Interfaces:**
- Consumes: `sceneSpans`, `overlayTiming`, `voiceTransition` aus Task 3.
- Produces: `RenderSceneClock.holdLate?: boolean`; `RenderSceneResult.seekEffects(elapsedMs, layerStartMs?: (layerId: string) => number | null)`.

**Verträge:**
- `holdLate` macht späte Ebenen über `visibility` ihres Elements unsichtbar, ihre Videos stumm und ohne `autoplay`. Sie laden trotzdem und springen an ihren Startpunkt. Ohne `holdLate`, also in Kacheln, Szenen- und Regel-Vorschau, sind alle Ebenen zu sehen.
- `seekEffects`: Die Effektzeit zählt ab dem Start der Ebene. `null` heißt noch nicht gestartet: Phase 0, und der Effekt gilt als nicht fertig, damit die Bildschleife weiterläuft. Ohne zweiten Parameter gilt für alle 0.
- Das Effektfenster folgt `sceneSpans`. Fabrik und Renderer bekommen die Funktionen als Parameter, wie heute `validate`.

- [ ] Tests: `hides and mutes a late video until it is released`; `shows every layer without holdLate`; `counts the effect of a late layer from its start` (Start 5 s: bei 6 s dieselbe Phase wie eine sofortige Ebene bei 1 s); `keeps the effect loop alive before the start`.
- [ ] Test: Das Skript enthält die eingebetteten Funktionen wörtlich, wie bei `videoStartReady`, und läuft gebündelt.
- [ ] Umsetzen, Festwerte bleiben grün.
- [ ] Commit: `✨ feat(stage): Renderer hält späte Ebenen bis zu ihrem Start`

### Task 5: Wiedergabe im Overlay

**Files:**
- Modify: `src/stage.ts` (Textblock in `overlayScript`, `caps` im `hello`), `scripts/run-tests.mjs`, `tests/e2e/zuschnitt-abnahmen.spec.ts` (erwartet `caps` genau `["trim"]`)
- Create: `scripts/test-overlay-after-voice.mjs`, `tests/worker/after-voice-stage.test.ts`

**Interfaces:**
- Consumes: Prüfstand aus Task 1, Funktionen aus Task 3, `holdLate` und `seekEffects` aus Task 4.
- Produces: `hello.caps` ist `["trim", "after_voice"]`.

**Ablauf, nur mit `scene.after_voice`:**
1. Empfang: Empfangszeit merken, Stimme laden, Fehler merken (F8). Die Startreserve wartet nur auf sofortige Videos.
2. Uhr läuft: sofortige Ebenen, Sound und Stimme wie geplant, noch kein reguläres Ende. Grenze ist `deadline_ms` minus 2 s minus verbrauchte Wartezeit.
3. Abschluss genau einmal nach der Tabelle der Spec. „Zu hören“ ist das Ereignis `playing`. Danach Stimme stoppen, Sprechanzeige verbergen, ausstehenden Ton genau einmal abziehen. Eine Ablehnung von `play()` durch das eigene Stoppen zählt nicht.
4. Bei „gesprochen“ beginnt der Ausgang der Ebenen mit „Mit der Sprachausgabe“, auch ohne Animation. Ein wartender Eingang entfällt. Danach Ebene unsichtbar, Video angehalten.
5. Warten, bis die späten Videos nach `videoStartReady` bereit sind, höchstens 2 s, nie über `V` + 2 s oder die Grenze hinaus.
6. Übergang: `voiceTransition` liefert Ende und ob die späten Ebenen laufen. Sie starten gemeinsam, Ton nach `layer.audio`, Eingang ab jetzt. Das Ausblendfenster beginnt frühestens am Übergang. Bei „ausgefallen“ zählen auch die Ebenen mit „Mit der Sprachausgabe“ darin mit.
7. Der Sound endet mit dem Bild (F7). `teardown` räumt alle neuen Timer und Listener ab.

Die Szenen im Prüfstand entstehen über `composeAlertScene`, nicht von Hand. Je Fall werden Übergang, Ende und `done.reason` (immer `ok`) geprüft, Toleranz ein Uhrschritt:

| Nr. | Aufbau | Übergang | Ende |
|---|---|---|---|
| S1 | Beispiel (Sound 1,5 s, Stimme 8 s, spätes Video 12 s), wie berechnet | 9,5 s | 21,5 s |
| S2 | S1, Stimme endet 1 s früher | 8,5 s | 20,5 s |
| S3 | S1, Stimme endet 1,5 s später | 11 s | 23 s |
| S4 | S1, Stimme hängt nach dem Beginn | 11,5 s | 23,5 s |
| S5 | S1, Ladefehler der Stimme bei 1,5 s | 1,5 s | 13,5 s |
| S6 | S1, Stimme beginnt nie, kein Ereignis | 3,5 s | 15,5 s |
| S7 | S1, spätes Video lädt nie, kein Ereignis | 11,5 s | 23,5 s |
| S8 | `V` 9,5 s, fest 50 s | 9,5 s | 58 s |
| S9 | S8, Stimme hängt nach dem Beginn | 11,5 s | 58 s |
| S10 | `V` 57,5 s, spätes Video | entfällt | 57,5 s |
| S11 | Stimme 5 s, alle Ebenen enden mit ihr, `N` 6 s | 5 s | 5 s |
| S12 | S11, Stimme hängt nach dem Beginn | 7 s | 7 s |
| S13 | S11, Stimme beginnt nie | 2 s | 6 s |
| S14 | Stimme 5 s, defektes spätes 10-s-Video neben spätem Text | 5 s | 15 s, Text bis zuletzt |
| S15 | Stimme 5 s, spätes 1-s-Video mit 4 s Ausblendung | 5 s | 6 s, Ausblendung ab 5 s |
| S16 | Seite nur mit `trim`: Stimme 5 s, sofortiges 12-s-Video, später Ausschnitt geschätzt 10 s, wirklich 3 s; erste Zustellung und Replay | keiner | 15 s |

S16 bildet die alte Seite nach: Block und Ebenenfelder werden vor dem Senden entfernt, denn eine alte Seite liest sie nicht. Task 1 belegt, dass dieser Weg unverändert ist.

- [ ] S1 bis S16 schreiben, Skript in `run-tests.mjs` eintragen.
- [ ] Test: Vor dem Übergang ist das Video unsichtbar, stumm und angehalten. Danach läuft es mit Ton ab 0 bzw. ab seinem Zuschnittsbeginn über die volle Länge.
- [ ] Tests: Eingangsverzögerung und Effekt einer späten Ebene zählen ab dem Übergang; der Ausgang mit der Stimme verdrängt einen wartenden Eingang, auch ohne Ausgangsanimation; bei ausgefallener Stimme bleibt die Ebene bis zum Schluss; ein Sound von 30 s endet mit dem Bild.
- [ ] Tests aus dem Review Focus: Fehler der Stimme in der Startreserve ergibt Übergang 0; Stopp und neuer Alert vor dem Übergang sowie in der Wartezeit auf das Video ergeben genau ein `done` mit `stopped`, danach kein `play`.
- [ ] Worker-Tests in `after-voice-stage.test.ts` nach dem Vorbild von `media-trim-stage.test.ts`: Replay sendet Block und Felder der gespeicherten Szene, mit und ohne Zuschnitt, auch wenn der Alert inzwischen anders eingestellt ist. Der Topfi-Ersatz-Alert sendet dieselbe Reihenfolge. Das Replay mit fehlender Sprachdatei läuft im Prüfstand wie S5 mit Fehler bei 0: Übergang 0, Ende 12 s, mit Zuschnitt entsprechend der Ausschnittlänge.
- [ ] Umsetzen. Das Zeitprotokoll aus Task 1 und `stage-render.test.ts` bleiben grün.
- [ ] Commit: `✨ feat(stage): Video startet am tatsächlichen Ende der Stimme`

### Task 6: Fähigkeit `after_voice` und Hinweis

**Files:**
- Modify: `src/channel/overlay-caps.ts`, `src/channel.ts` und `src/index.ts` (nur Statusfeld), `src/dashboard/sections/connection-data.ts`, `src/dashboard/shell/OverlayStatus.tsx`, `src/dashboard/sections/ConnectionSection.tsx`
- Test: `tests/worker/overlay-caps.test.ts`, `tests/dashboard/overlay-status.test.tsx`, `tests/dashboard/voice-topfi-connection.test.tsx`

**Interfaces:**
- Produces: `overlayOrderOutdated(sql, owner): boolean`, `overlay_socket.order_outdated: boolean` in `GET /status`. `overlayOutdated(...)` gilt für beide Gründe, eine Funktion daneben liefert die passenden Hinweistexte.

- [ ] Worker-Tests: wahr nur bei verbundenem Besitzer ohne `after_voice` und mindestens einem Alert mit einem der Felder; falsch ohne Besitzer, ohne Felder, mit Fähigkeit und wenn nur ein Alert-Text die Zeichenfolge `"start":"after_voice"` enthält. Eine Seite nur mit `trim` löst den neuen Hinweis aus, nicht den alten. Die Fähigkeit übersteht den Ruhezustand.
- [ ] Dashboard-Tests: Kopf und „Verbindung und Status“ zeigen den neuen Text, bei beiden Gründen beide Texte. Fehlt das Feld (älterer Worker), erscheint nichts.
- [ ] Hinweistext: „Die Overlay-Seite in OBS kennt den Ablauf nach der Sprachausgabe noch nicht. Lade die Browserquelle in OBS neu, bis dahin starten alle Ebenen mit dem Alert.“
- [ ] Commit: `✨ feat(overlay): Hinweis bei Overlay-Seiten ohne Reihenfolge`

### Task 7: Reiter „Ebene“ und „Alert“

**Files:**
- Create: `src/dashboard/editor/AlertSettings.tsx`, `tests/dashboard/inspector-tabs.test.tsx`
- Modify: `src/dashboard/editor/Inspector.tsx`, `store.ts`, `LayerList.tsx`, `AlertsSection.tsx`, `MediaChecklist.tsx`, `src/dashboard/styles/legacy.css`
- Test: dazu `tests/dashboard/store.test.ts`, `media-checklist.test.tsx`, `editor-regressions.test.tsx`, die E2E-Helfer, die heute „Alert-Einstellungen“ aufklappen (`composition-editor`, `settings`, `zuschnitt-abnahmen`), und Maße in `capture-settings-shots`

**Interfaces:**
- Produces: `EditorSnapshot.panelTab: "layer" | "alert"`, `actions.setPanelTab(tab)`, `actions.setSelectedLayer(id, options?: { keepTab?: boolean })`. Ohne `keepTab` wechselt jede Auswahl auf „Ebene“, auch die der schon gewählten.

**Verträge:**
- `setDocument` setzt „Alert“ für einen neuen Alert, sonst „Ebene“. Speichern, Rückgängig und Wiederholen lassen den Reiter stehen. `panelTab` geht nicht in Verlauf, `dirty` oder das Dokument ein.
- `keepTab` nutzen „Haupttext anlegen“ und das Einfügen einer Vorlage, denn dort wählt niemand eine Ebene an.
- `data-properties` bleibt der eine Scrollbereich und enthält beide Bereiche; der inaktive ist `hidden`, bleibt aber eingehängt. Die Scrollposition je Reiter wird gemerkt und nach dem Wechsel gesetzt. `data-has-checklist` hängt weiter an der gewählten Ebene, damit die Höhe auf dem Handy nicht springt. Die Raster- und Flex-Regeln, die heute direkt am Scrollbereich hängen, gelten danach für die Bereiche.
- `useTabStrip` erledigt nur das Scrollen der Leiste. Pfeiltasten, Pos1, Ende und den wandernden `tabIndex` setzt der Inspector selbst, wie in `RulesSection.tsx`.
- „Bilder und GIFs zeigen“ steht nur noch unter „Alert“, für jede gewählte Ebene genau einmal.
- Text unter dem Textfeld: „Jede Regel kann einen eigenen Text haben: Regel → „Erweitert“ → „Eigener Text“. Er ersetzt den angezeigten und den gesprochenen Text.“

- [ ] Tests zu Rollen, Beschriftung (`tabpanel` „Ebene“ trägt den Namen der Ebene), Tastatur und Fokus. Auswahl in Liste, Leinwand und Zeitleiste wechselt, auch bei schon gewählter Ebene, und lässt den Fokus stehen.
- [ ] Tests: neuer Alert öffnet „Alert“, vorhandener „Ebene“; erstes Speichern wechselt nicht; ohne Ebene steht der Text der Spec; Prüffehler einer Ebene, lokal und vom Server, wählt sie und öffnet „Ebene“, andere öffnen „Alert“ (F9).
- [ ] Tests: Reiterwechsel macht den Alert nicht „geändert“; ein offener Wert in einem Feld ist nach Klick oder Tastaturwechsel übernommen; jeder Reiter behält seine Scrollposition.
- [ ] Umsetzen, Überschrift, Aufklappblock und zugehöriges CSS entfernen.
- [ ] Commit: `✨ feat(editor): Reiter „Ebene“ und „Alert“ statt Aufklappblock`

### Task 8: Felder „Start“ und „Ende“

**Files:**
- Modify: `src/dashboard/editor/Inspector.tsx`, `AlertSettings.tsx`, `PropertyInput.tsx` (gesperrte Optionen, Beschreibung, falls noch nicht möglich), `media-selection.ts`, `AlertsSection.tsx` (Status nach dem Speichern neu holen), `src/dashboard/styles/app.css`
- Test: `tests/dashboard/layer-order-fields.test.tsx` (neu), `tests/dashboard/media-checklist.test.tsx`, `media-selection.test.ts`

**Interfaces:**
- Consumes: Felder aus Task 2, Reiter aus Task 7, `refreshConnectionStatus` aus `connection-data.ts`.
- Produces: `speaksOverVideo(doc): boolean` für den Hinweis „Die Stimme spricht über den Ton des Videos.“; `hasAudibleVideo` behält seine Bedeutung für die Regel „nur ein hörbares Video“.

- [ ] Tests: Die Gruppe „Ablauf“ steht direkt über „Animation“ und fehlt bei der Sprechanzeige. Die Auswahl speichert genau die zwei Werte; zurück auf den Standard entfernt den Schlüssel, das Dokument gleicht dem gespeicherten und gilt nicht als geändert. Rückgängig stellt den Wert wieder her.
- [ ] Tests: Steht ein Feld auf der Stimme, ist die passende Option im anderen gesperrt und nichts stellt sich um. Bei ausgeschalteter Stimme bleiben beide bedienbar; der Hinweis steht in einer immer reservierten Zeile und ist beiden Feldern als Beschreibung zugeordnet.
- [ ] Tests: „Zählt ab dem Ende der Sprachausgabe.“ nur bei „Feste Dauer“ mit mindestens einer späten Ebene. Der Hinweis zum Ton des Videos nur, wenn das hörbare Video sofort startet.
- [ ] Test: Alle Alert-Einstellungen, auch „Bilder und GIFs zeigen“, stehen nur unter „Alert“.
- [ ] Umsetzen; nach erfolgreichem Speichern erscheint der Hinweis aus Task 6 ohne Wartezeit.
- [ ] Commit: `✨ feat(editor): Start und Ende einer Ebene einstellen`

### Task 9: Zeitleiste und Vorschau

**Files:**
- Modify: `src/dashboard/editor/Timeline.tsx`, `CanvasStage.tsx`, `AlertEditor.tsx`, `video-clip.ts`, `preview.ts`, `src/shared/media-trim.ts` (`clipTimeSeconds`), `src/dashboard/styles/legacy.css`
- Test: `tests/dashboard/scene-timeline.test.tsx`, `canvas-stage.test.tsx`, `tests/worker/media-trim.test.ts`, die Prüfung der Sprachspur in `tests/e2e/composition-editor.spec.ts` (Länge ändert sich durch die Beispielstimme)

**Interfaces:**
- Consumes: `sceneSpans`, `overlayTiming`, `resolveEditorScene(…, sampleVoiceMs)`, `holdLate`, `seekEffects(elapsedMs, layerStartMs)`.
- Produces: `EDITOR_SAMPLE_VOICE_MS = 5_000` und `editorSampleVoiceMs(doc, state): number` in `preview.ts`. Der Wert ist 0, wenn die Stimme aus ist, der Zustand neutral ist oder weder Haupttext noch gesprochener Text da ist, denn dann spricht auch der Server nicht.

**Verträge:**
- Zeitleiste, Leinwand und Abspielen lösen die Szene mit derselben Beispielstimme auf und nehmen alle Zeiten aus `sceneSpans`. Eigene Formeln und der Rückfallwert 1,2 s entfallen. Kacheln, Szenen- und Regel-Vorschau bekommen keine Beispielstimme.
- `clipTimeSeconds` rechnet Wiederholung und Halten am Ende auch ohne Zuschnitt, sobald das Dateiende bekannt ist. Die Aufrufer übergeben dafür „Video wiederholen“ und die Länge auch bei ungeschnittenen Videos. Ein vorhandener Sollwert ohne Zuschnitt ändert sich dadurch bewusst (wiederholtes 1-s-Video bei 1,5 s: 0,5 s statt 1,5 s).
- Die Startphase der Vorschau wartet nur auf sofortige Videos. Späte Videos starten am Übergang, nach einem Sprung hinter ihn sofort an der richtigen Stelle, und stehen nach jedem Durchlauf der Schleife wieder am Startpunkt.
- Steht der Kopf bei 0 und läuft nichts, sind alle Ebenen zu sehen. Sonst bleibt von einer gewählten, gerade unsichtbaren Ebene nur Umriss samt Griffen; sie bleibt anfassbar.
- Ziehen eines Balkens ändert weiter nur Verzögerung und Dauer, gerechnet ab dem Start der Ebene. Entfällt eine späte Ebene, hat ihre Spur keinen Balken.

- [ ] Tests zur Zeitleiste: Spur „Sprachausgabe (Beispiel)“ von ihrem Beginn bis 5 s danach; ohne Sound beginnt sie bei 0; Balken einer späten Ebene ab dem Übergang; Ausgang mit der Stimme an deren Ende; ohne sprechbaren Text keine Spur.
- [ ] Tests, dass Abspielen, Vorspulen und Schleife an denselben Stellen dieselben sichtbaren Ebenen und Videostellen zeigen. Ein wiederholtes 3-s-Video ohne Zuschnitt steht 5 s nach seinem Start überall bei 2 s. Der zweite Durchlauf beginnt wie der erste.
- [ ] Test: Das 1-s-Video mit 4 s Ausblendung beginnt sie in Zeitleiste und Vorschau erst am Übergang.
- [ ] Tests zum Bearbeiten bei 0, zum Umriss an anderen Stellen und zur Sprechanzeige nur während der Stimme.
- [ ] Umsetzen, danach im Browser einmal abspielen, vorspulen und in Schleife ansehen.
- [ ] Commit: `✨ feat(editor): Zeitleiste und Vorschau zeigen die echte Reihenfolge`

### Task 10: E2E, Dokumentation und Gesamtprüfung

**Files:**
- Create: `tests/e2e/alert-ablauf.spec.ts`
- Modify: `docs/designs/alertwerk-spec.md` (7.1, 7.4, 7.5, 7.6 und Editor), `docs/designs/medienliste-und-geschenke.md` (Hinweis zur Stimme über dem Videoton), `DESIGN.md` (Reiter im Panel), `AGENTS.md` (`voice-order.ts` in der Landkarte), `docs/designs/alert-ablauf.md` (nur erledigte Testpunkte abhaken)

- [ ] E2E im Editor: Alert mit Sound, Text und Video anlegen, beide Felder setzen, speichern, neu laden; Werte, Zeitleiste und Vorschau stimmen.
- [ ] E2E im Overlay mit echtem kurzem Video und kurzer Audiodatei: Das Video bleibt bis zum Ende der Stimme unsichtbar und beginnt dann von vorn, `done` mit `ok`. Ein zweiter Fall mit Zuschnitt und 404 der Sprachdatei.
- [ ] Prüfung bei 1519 × 739 px und 360 px Breite, als E2E-Messung und mit Bildschirmfotos: genau ein Scrollbereich im Panel, kein waagerechtes Scrollen, beide Reiter bedienbar. Bei 1519 × 739 px sind Reiter und „Ablauf“ ohne Scrollen zu sehen, auch mit dem 300 px breiten Panel. Passt „Ablauf“ nicht, Abstände oder Reihenfolge der Gruppen darüber vorschlagen und melden, nichts festkleben.
- [ ] Doku nachziehen, zeitlos formuliert: Felder, Block, `audio_end_ms` (F7), Frist, Fähigkeit, `order_outdated`, `render.trim`.
- [ ] Gates einzeln ausführen und Ausgaben festhalten: `pnpm typecheck`, `pnpm lint`, `pnpm test`, `pnpm e2e`, `grep -rnE '[0-9]{6,}' src tests wrangler.jsonc .dev.vars.example`. Dazu `git diff origin/main --stat -- src/topfi.ts src/channel/topfi.ts src/channel/admin.ts` leer und die Festwerte aus Task 1 seit ihrem Commit unverändert.
- [ ] Plan entfernen, sobald alles umgesetzt ist (so hielt es das Repo bisher mit Plänen).
- [ ] Commits: `🧪 test(e2e): Ablauf im Alert`, `📝 docs(spec): Ablauf im Alert`

## Zuordnung der Testpunkte

| Testpunkt der Spec | Task |
|---|---|
| Ohne neue Felder dieselbe Szene und Frist | 1 |
| Ungültige Werte, beide Felder, Sprechanzeige | 2 |
| Felder ohne Stimme gleichen Dokument ohne Felder | 3 |
| Beispiel 21,5 s, dazu 2 s und 15 s Stimme | 3 |
| Dauer-Einstellungen, Medienliste, Zuschnitt, Sound unter und über 4 s | 3 |
| Wiederholter Ausschnitt und unbekannte Länge je 11 s | 3 |
| Nie `early_end` mit Block, Bestand behält es | 3 |
| Alle enden mit der Stimme, längeres sofortiges Video | 3 |
| Zeitbudget und Frist 25,5 s | 3 |
| Server und Editor gleich | 3 |
| Zustand des Videos vor und nach dem Übergang | 5 |
| Sollzeiten, alle 16 Zeilen | 5 (S1 bis S16) |
| Verzögerung, Effekte, verdrängter Eingang | 5 |
| Stopp, Replay mit und ohne Sprachdatei, mit Zuschnitt | 5 |
| Topfi-Ersatz-Alert | 5 |
| Hinweis bei Seite ohne `after_voice` | 6 |
| Reiter | 7 |
| Einstellungen nur unter „Alert“, Standard nicht gespeichert | 8 |
| Zeitleiste, Abspielen, Vorspulen, Schleife, 3-s-Video | 9 |
| 1-s-Video mit 4 s Ausblendung im Editor | 9 |
| 1519 × 739 px und 360 px | 10 |
