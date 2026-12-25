# Ablauf im Alert (erst die Stimme, dann das Video): Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ebenen können nach der Sprachausgabe starten oder mit ihr enden, im Stream am tatsächlichen Ende der Stimme und im Editor mit einer Beispielstimme. Einstellen lässt sich das im Panel und an Marken auf der Zeitleiste.

**Architecture:** Zwei optionale Felder an der Ebene. `sceneTiming` rechnet daraus für Server und Editor dieselben Zeiten und den Szenenblock `after_voice`. Das Overlay schließt die Stimme genau einmal ab und legt erst am Übergang das Ende fest. Szenen ohne den Block laufen durch den unveränderten Weg.

**Tech Stack:** Cloudflare Worker, Durable Object mit SQLite, TypeScript, React 19, Vitest (Worker, happy-dom), Playwright. Keine neue Abhängigkeit.

**Spec:** [docs/designs/alert-ablauf.md](../../designs/alert-ablauf.md), freigegeben, Issue #185. Die Spec gilt für alles Verhalten samt Sollzeiten S1 bis S23. Der Plan ergänzt Namen, Verträge und Reihenfolge und enthält bewusst keinen Code.

## Global Constraints

- Branch `feat/alert-ablauf`, ein PR mit `Closes #185`. Agenten pushen nur auf Auftrag und mergen nie.
- Gates: `pnpm typecheck`, `pnpm lint`, `pnpm test`, `pnpm e2e` grün. `grep -rnE '[0-9]{6,}' src tests wrangler.jsonc .dev.vars.example` ohne neue Treffer außer Farbwerten.
- Ohne neue Felder ändert sich keine Szene, keine Frist und keine Wiedergabe. Die Festwerte aus Task 1 werden danach nie neu erzeugt. Auch gespeicherte `render.trim`-Datensätze ohne Reihenfolge bleiben bytegleich.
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
6. Ein Animationsbalken grenzt an eine Anker-Marke: Ziehen ändert nur Verzögerung oder Dauer, ein Klick auf die Marke nur den Anker, und beides sind getrennte Schritte im Verlauf. (Task 9b)
7. Eine Änderung während der Wiedergabe: Sound, Videos und Abspielkopf bleiben beieinander. (Task 9 und 9b)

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
| 9b Anker-Marken | sonnet | 8, 9 | 5, 6 |
| 10 E2E, Doku, Gesamtprüfung | sonnet | alle | – |

Die Absicherung steht vorn, weil sie den unveränderten Stand festhält. Danach kommen Dokument, Rechnung und Renderer, weil Overlay und Editor deren Verträge brauchen. Die Reiter hängen von nichts davon ab. Die Bedienfelder kommen erst danach, damit niemand etwas einstellt, das der Server ablehnt. Gemergt wird nur der ganze Branch.

Parallele Tasks laufen in eigenen Worktrees und kommen einzeln, mit erneuten Gates, auf den Branch. Gleichzeitige E2E-Läufe brauchen verschiedene Ports (`E2E_PORT`). CSS: Task 7, 9 und 9b ändern `legacy.css` (nacheinander), Task 8 nur `app.css`. Task 5 und 7 berühren beide `tests/e2e/zuschnitt-abnahmen.spec.ts` an verschiedenen Stellen: Laufen sie doch gleichzeitig, passt Task 7 die Datei erst nach dem Zusammenführen von Task 5 an. Einfacher ist es, Task 7 vor Task 5 abzuschließen.

**Jeder Task endet gleich:** `pnpm typecheck && pnpm lint && pnpm test` grün, bei Task 5, 7, 8, 9 und 9b auch `pnpm e2e`, dann der genannte Commit. Tests entstehen zuerst und müssen vor der Umsetzung aus dem erwarteten Grund scheitern; nur Task 1 ist von Anfang an grün.

---

### Task 1: Absicherung des heutigen Verhaltens

**Files:**
- Create: `tests/fixtures/scene-baseline.ts`, `tests/worker/scene-baseline.test.ts`, `scripts/overlay-harness.mjs`
- Modify: `scripts/test-overlay-bundle.mjs`

**Interfaces:**
- Consumes: `composeAlertScene(input, media)` aus `src/channel/scene-media.ts`, rein und ohne Datenbank aufrufbar.
- Produces: `createOverlayHarness({ entry? })` mit `send(message)`, `advanceTo(ms)`, `now()`, `sent`, `canvas`, `video(layerId)`, `audio(url)`. Die Attrappen für Video und Audio lassen `readyState`, `seeking`, `duration`, `error` und die Ereignisse `playing`, `ended`, `error` von außen setzen, können `play()` ablehnen und protokollieren `play`, `pause`, Stummschaltung und `src` mit Zeit. `entry` ist der Pfad zu `stage.ts`, Vorgabe ist der eigene Stand; damit läuft in Task 5 auch die Seite von `origin/main`.

- [ ] Prüfstand aus `test-overlay-bundle.mjs` herauslösen. Alle vorhandenen Prüfungen laufen unverändert darüber.
- [ ] Test `keeps scene, deadline and trim record of documents without the new fields`: rund 20 benannte Fälle, die zusammen jede Ausprägung enthalten: ohne Stimme, 5 s, 70 s; ohne Sound, 1,5 s, 6 s; genau, ungenau, fest; Video, Bild, Liste mit Video und mit Bild; wiederholtes kurzes Video; Zuschnitt mit Start, mit offenem Ende und mit ungewissem Ende. Verglichen wird die ganze Rückgabe `{ scene, deadlineMs, trim }` als JSON-Text, damit auch ein zusätzliches Feld mit `null` auffällt.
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
// voice-order.ts; overlayTiming, lateWaitUntil, voiceTransition und sceneSpans werden ins Overlay eingebettet und sind in sich geschlossen
voiceOrderLengths(input: VoiceOrderInput): { min_visible_ms: number; rest_ms: number; late: boolean } | null
overlayTiming(visibleMs, exits, notBeforeMs = 0): { visibleMs; exitWindowMs; exitStartMs }
lateWaitUntil(input: { order: SceneAfterVoice; completedMs: number; limitMs: number }): number | null
voiceTransition(input: { order: SceneAfterVoice; visualMs: number; result: "spoken" | "failed";
  transitionMs: number; limitMs: number; hasLate: boolean; exitMs: number }): { endMs: number; playLate: boolean }
interface LayerWindow { startMs: number; exitStartMs: number | null; endMs: number | null }  // null: steht noch nicht fest
sceneSpans(scene, timing: typeof overlayTiming): Map<string, LayerWindow | null>             // null: Ebene entfällt
```

- `VoiceOrderInput` enthält das Dokument mit angewandter Wahl, die Wahl, den Zustand, die Kennungen der aufgelösten sichtbaren Ebenen und die Längen. Rückgabe `null` heißt: keine sichtbare Ebene trägt ein Feld.
- `SceneTimingInput` nimmt statt `tts` die Längen von Stimme und Sound sowie das Ergebnis von `voiceOrderLengths`. `SceneTiming` liefert zusätzlich den Beginn der Stimme und `after_voice`. `hasVideo` und `trimmedStart` zählen mit Reihenfolge nur sofortige Videos.
- `ResolveSceneOptions`: `ttsAt` entfällt; neu sind `choice`, `clipLengths` (fehlt es, gelten die `mediaDurations` als sichere Längen) und `sampleVoiceMs` für den Editor.
- `resolveEditorScene(…, sampleVoiceMs = 0)` als letzter Parameter. Nur mit einem Wert über 0 entsteht `scene.tts`.
- `SceneTrim.after_voice?: SceneAfterVoice`. Ohne Reihenfolge fehlt der Schlüssel, er steht nie auf `null`.

**Verträge und Grenzfälle:**
- Gruppen folgen den aufgelösten Ebenen, nicht dem Dokument. Ohne Stimme gibt es weder Block noch Felder an den Ebenen.
- Gruppenlänge: Dokument auf die Ebenen der Gruppe verkleinern, Sound weglassen, dann unverändert `exactVisual`, `resolveDuration` oder die feste Dauer. `exactVisual` nutzt die Standbilddauer nur, wenn kein Video die Länge bestimmt; das gilt auch in gemischten Gruppen. Steckt der gewählte Listeneintrag in der Gruppe, zählt dort nur er. `A` nutzt dieselbe Funktion, bei fester Dauer mit späten Ebenen ist es 0.
- Frist nach der Spec, als eigener Zweig in `sceneDeadlineMs`; der alte Weg bleibt unberührt. Der Beginn der Stimme und die längste Ausgangsanimation kommen aus der Szene, die Funktion braucht dafür deren `tts` und `layers`.
- `lateWaitUntil` prüft den Mindestplatz beim Abschluss der Stimme: `null` heißt, die späten Ebenen entfallen und niemand wartet, sonst ist es das späteste Ende der Wartezeit. `voiceTransition` prüft den Platz am Übergang erneut und setzt die beiden Endregeln der Spec um. `limitMs` ist die Grenze in Szenenzeit.
- `sceneSpans` nutzt die berechneten Zeiten; ohne Block läuft jede Ebene von 0 bis `visible_ms`. `exitStartMs` ist der Beginn des Ausblendfensters ohne die Verzögerung der Ebene, bei „Mit der Sprachausgabe“ das Ende der Stimme. Diese Ebenen zählen nicht im gemeinsamen Ausblendfenster.
- `applySceneTrim` ersetzt den Block. Fehlt er im Datensatz, entfernt es Block und Ebenenfelder. Neue Datensätze enthalten weiter alle bisherigen Pflichtfelder, `end_uncertain` und `early_end` als `null`: Der Parser auf `origin/main` lehnt ein fehlendes `end_uncertain` ab und ignoriert unbekannte Schlüssel. Zeiten im Block sind ganze Zahlen ab 0 und dürfen über 60 s liegen; ein kaputter Block verwirft den Datensatz wie andere kaputte Werte.

- [ ] Tests für das Beispiel: Stimme 2 s, 8 s, 15 s ergibt sichtbar 15,5 s, 21,5 s, 28,5 s, das Video startet bei 3,5 s, 9,5 s, 16,5 s, immer mit `rest_ms` 12 s. Frist bei 8 s: 25,5 s, keine Startreserve.
- [ ] Tests für `R` und `A`, Stimme 5 s ohne Sound, wo nichts anderes steht:

| Fall | sichtbar |
|---|---|
| genau, spätes Bild, „Bilder und GIFs zeigen“ 6 s | 11 s |
| genau, später wiederholter 2-s-Ausschnitt; ebenso spätes Video ohne bekannte Länge | je 11 s |
| ungenau, 4 bis 15 s, spätes Video 12 s bzw. 20 s | 17 s bzw. 20 s |
| fest 8 s, spätes Video 12 s | 13 s |
| spätes Bild 6 s neben spätem, nicht wiederholtem 2-s-Video, genau | 7 s |
| spätes Bild, daneben sofortiges Video 30 s: fest 8 s / ungenau 4 bis 15 s / genau 6 s | 13 s / 15 s / 30 s |
| genau, spätes 12-s-Video, Ausschnitt von 2 s bis 8 s: zugeschnitten / ungeschnitten | 11 s / 17 s |
| Sound 6 s bzw. 20 s (Stimme ab 4 s), kein Video, spätes Bild 6 s | 15 s bzw. 20 s |
| späte Liste, gewählt Bild (6 s), daneben sofortiges Video 8 s | 11 s |
| späte Liste, gewählt Video 10 s | 15 s |
| sofortige Liste, spätes Bild 6 s: gewählt Video 14 s / gewählt Bild, daneben sofortiges Video 20 s | 14 s / 11 s |
| späte Ebene 6 s, daneben sofortiges Video 20 s | 20 s |
| alle enden mit der Stimme, längster Ausgang 0,5 s, daneben Sprechanzeige | 5,5 s |
| Text endet mit der Stimme, sofortiges Video 20 s bis zum Schluss | 20 s |

- [ ] Tests zum Budget: `V` 9,5 s und fest 50 s ergibt sichtbar 58 s und Frist 60 s, mit Startreserve sichtbar 56 s. `V` 57,5 s mit spätem Video ergibt sichtbar 57,5 s, `sceneSpans` nennt für das Video `null`, `rest_ms` bleibt ungekürzt. S20 hat 9 s Frist, S12 ebenfalls 9 s, S21 25 s.
- [ ] Tests `lateWaitUntil`: `V` 9,5 s, Abschluss bei 9,5 s ergibt 11,5 s, Abschluss bei 11,5 s ergibt 11,5 s; Grenze 58 s: Abschluss bei 56,5 s ergibt 57 s, bei 57 s ergibt 57 s, bei 57,5 s `null`.
- [ ] Tests: Mit Feldern, aber ohne Stimme (aus, ausgefallen, neutral) gleicht die ganze Rückgabe von `composeAlertScene` der eines Dokuments ohne Felder. Dasselbe gilt mit Stimme, wenn das Medium der einzigen späten Ebene fehlt oder sie im Zustand unsichtbar ist.
- [ ] Tests: Szenen mit Block haben weder `end_uncertain` noch `early_end`, ihr Datensatz führt beide als `null`. Bestandsszenen behalten beides, ihr Datensatz bleibt als JSON-Text gleich. Jedes bisherige Feld eines neuen Datensatzes liegt im bisherigen Wertebereich. `applySceneTrim(scene, trim)` gleicht der direkt aufgelösten Fassung, auch nach JSON hin und zurück. Ein alter Datensatz ohne Block ergibt eine Szene ohne Reihenfolge. Einmalig von Hand: Der Parser aus `git show origin/main:src/shared/scene-trim.ts` nimmt drei neue Datensätze an und liefert die zugeschnittenen Zeiten.
- [ ] Test der Gleichheit: Verglichen wird `resolveEditorScene` mit der Szene für Seiten mit `trim`, also `applySceneTrim(scene, trim)`, ohne Zuschnitt `scene`. Bei gleicher Stimmlänge ergeben beide gleiche `visual_ms`, `visible_ms`, `start_wait_ms`, `after_voice`, denselben Beginn der Stimme und dieselben `sceneSpans`, für alle Fälle der Tabelle. Die ungeschnittene Fassung hat eigene Sollwerte.
- [ ] Umsetzen. Die Festwerte aus Task 1 bleiben ohne Änderung grün.
- [ ] Commit: `✨ feat(scene): Zeiten für Ebenen nach und mit der Sprachausgabe`

### Task 4: Renderer für späte Ebenen

**Files:**
- Modify: `src/stage.ts` (`renderScene`, `createLayerEffectFactory`, `RenderSceneEffects`, Einbettung in `overlayScript`)
- Test: `tests/settings/editor-renderer.test.ts`, `tests/dashboard/stage-effects.test.tsx`, `tests/worker/stage-render.test.ts`

**Interfaces:**
- Consumes: `sceneSpans`, `overlayTiming`, `voiceTransition` aus Task 3.
- Produces: `RenderSceneClock.holdLate?: boolean`; `RenderSceneResult.seekEffects(elapsedMs, windowOf?: (layerId: string) => LayerWindow | null)`.

**Verträge:**
- `holdLate` macht späte Ebenen über `visibility` ihres Elements unsichtbar, ihre Videos stumm und ohne `autoplay`. Sie laden trotzdem und springen an ihren Startpunkt. Ohne `holdLate`, also in Kacheln, Szenen- und Regel-Vorschau, sind alle Ebenen zu sehen.
- Ohne `windowOf` bleibt das heutige Fenster, das die Fabrik beim Aufbau aus `visual_ms` und `visible_ms` festlegt. Mit `windowOf` gilt bei jedem Bild das übergebene: Der Effekt beginnt am Start der Ebene plus Eingangsverzögerung und endet am Beginn ihres Ausgangs (`exitStartMs` plus Verzögerung), ohne Ausgangsanimation bei `endMs`.
- `null` für die Ebene heißt noch nicht gestartet: Phase 0. `null` im Ende heißt noch offen. In beiden Fällen gilt der Effekt als nicht fertig, die Bildschleife läuft weiter. In Szenen mit Block baut die Fabrik den Effekt auch auf, wenn das geplante Fenster leer ist, denn das tatsächliche steht erst später fest.
- Overlay und Editor nutzen dieselbe Schnittstelle: Das Overlay liefert die tatsächlichen Fenster, der Editor die aus `sceneSpans`. Fabrik und Renderer bekommen die Funktionen als Parameter, wie heute `validate`.

- [ ] Tests: `hides and mutes a late video until it is released`; `shows every layer without holdLate`; `counts the effect of a late layer from its start` (Start 5 s: bei 6 s dieselbe Phase wie eine sofortige Ebene bei 1 s); `keeps the effect loop alive before the start and while the end is open`; `freezes the effect at the real exit start` (geplant 21 s, dann auf 22,5 s verschoben: bei 22 s läuft er noch, ab 22,5 s steht er; auf 15 s vorgezogen: ab 15 s steht er).
- [ ] Test: Das Skript enthält die eingebetteten Funktionen wörtlich, wie bei `videoStartReady`, und läuft gebündelt.
- [ ] Umsetzen, Festwerte bleiben grün.
- [ ] Commit: `✨ feat(stage): Renderer hält späte Ebenen bis zu ihrem Start`

### Task 5: Wiedergabe im Overlay

**Files:**
- Modify: `src/stage.ts` (Textblock in `overlayScript`, `caps` im `hello`), `scripts/run-tests.mjs`; `tests/worker/stage-render.test.ts` und `tests/e2e/zuschnitt-abnahmen.spec.ts` (beide erwarten `caps` genau `trim`)
- Create: `scripts/test-overlay-after-voice.mjs`, `tests/worker/after-voice-stage.test.ts`

**Interfaces:**
- Consumes: Prüfstand aus Task 1, Funktionen aus Task 3, `holdLate` und `seekEffects(…, windowOf)` aus Task 4.
- Produces: `hello.caps` ist `["trim", "after_voice"]`.

**Ablauf, nur mit `scene.after_voice`:**
1. Empfang: Empfangszeit merken, Stimme laden, Fehler merken. Die Startreserve wartet nur auf sofortige Videos.
2. Uhr läuft: sofortige Ebenen, Sound und Stimme wie geplant, noch kein reguläres Ende. Grenze ist `deadline_ms` minus 2 s minus verbrauchte Wartezeit.
3. Abschluss genau einmal nach der Tabelle der Spec. „Zu hören“ ist das Ereignis `playing`. Danach Stimme stoppen, Sprechanzeige verbergen, ausstehenden Ton genau einmal abziehen. Eine Ablehnung von `play()` durch das eigene Stoppen zählt nicht.
4. Bei „gesprochen“ beginnt der Ausgang der Ebenen mit „Mit der Sprachausgabe“, auch ohne Animation. Ein wartender Eingang entfällt. Danach Ebene unsichtbar, Video angehalten.
5. `lateWaitUntil`: Bei `null` endet der Alert ohne die späten Ebenen. Sonst warten, bis die späten Videos nach `videoStartReady` bereit sind, längstens bis zu diesem Zeitpunkt. Läuft die Wartezeit ab, gilt er als Übergang, nicht der etwas spätere Aufruf des Timers, sonst verwirft die zweite Platzprüfung die Ebenen zufällig.
6. Übergang: `voiceTransition` liefert Ende und ob die späten Ebenen laufen. Sie starten gemeinsam, Ton nach `layer.audio`, Eingang ab jetzt. Auch ein noch nicht bereites Video bekommt hier sein `play()` und läuft an, sobald es kann; das Ende bleibt. Das Ausblendfenster beginnt frühestens am Übergang. Bei „ausgefallen“ zählen auch die Ebenen mit „Mit der Sprachausgabe“ darin mit. Ab jetzt steht das Fenster jeder Ebene für die Effekte fest, bei Ebenen mit „Mit der Sprachausgabe“ schon seit Schritt 4.
7. Der Sound endet mit dem Bild, `audio_end_ms` zählt neben dem Block nicht. `teardown` räumt alle neuen Timer und Listener ab.

Die Szenen im Prüfstand entstehen über `composeAlertScene`, nicht von Hand. Je Zeile S1 bis S23 der Spec werden Übergang, Ende und `done.reason` geprüft, Toleranz ein Uhrschritt.

Alte Seiten (S16, S21 bis S23) bildet der dauerhafte Test nach: Block und Ebenenfelder werden vor dem Senden entfernt, bei S23 auch `audio_end_ms`. Task 1 belegt, dass dieser Weg unverändert ist. Zusätzlich laufen S16, S21 und S22 einmalig mit der unveränderten Szene gegen die echte Seite von `origin/main` (Checkout im Scratchpad, `entry` des Prüfstands).

- [ ] S1 bis S23 schreiben, Skript in `run-tests.mjs` eintragen. Den einmaligen Lauf gegen `origin/main` im Bericht des Tasks festhalten.
- [ ] Test: Vor dem Übergang ist das Video unsichtbar, stumm und angehalten. Danach läuft es mit Ton ab 0 bzw. ab seinem Zuschnittsbeginn über die volle Länge.
- [ ] Tests: Eingangsverzögerung und Effekt einer späten Ebene zählen ab dem Übergang; der Ausgang mit der Stimme verdrängt einen wartenden Eingang, auch ohne Ausgangsanimation; bei ausgefallener Stimme bleibt die Ebene bis zum Schluss; ein Sound von 30 s endet mit dem Bild. In S3 und S6 steht der Effekt einer sofortigen Ebene ab dem tatsächlichen Beginn ihres Ausgangs (mit 0,5 s Ausblendung: 22,5 s und 15 s), vorher läuft er.
- [ ] Tests aus dem Review Focus: Fehler der Stimme in der Startreserve ergibt Übergang 0; Stopp und neuer Alert vor dem Übergang sowie in der Wartezeit auf das Video ergeben genau ein `done` mit `stopped`, danach kein `play`.
- [ ] Worker-Tests in `after-voice-stage.test.ts` nach dem Vorbild von `media-trim-stage.test.ts`: Replay sendet Block und Felder der gespeicherten Szene, mit und ohne Zuschnitt, auch wenn der Alert inzwischen anders eingestellt ist. Der Topfi-Ersatz-Alert sendet dieselbe Reihenfolge. Das Replay mit fehlender Sprachdatei läuft im Prüfstand wie S5 mit Fehler bei 0: Übergang 0, Ende 12 s, mit Zuschnitt entsprechend der Ausschnittlänge.
- [ ] Umsetzen. Das Zeitprotokoll aus Task 1 bleibt grün, in `stage-render.test.ts` ändert sich nur die Zeile mit `caps`.
- [ ] Commit: `✨ feat(stage): Video startet am tatsächlichen Ende der Stimme`

### Task 6: Fähigkeit `after_voice` und Hinweis

**Files:**
- Modify: `src/channel/overlay-caps.ts`, `src/channel.ts` und `src/index.ts` (nur Statusfeld), `src/dashboard/sections/connection-data.ts`, `src/dashboard/shell/OverlayStatus.tsx`, `src/dashboard/sections/ConnectionSection.tsx`
- Test: `tests/worker/overlay-caps.test.ts`, `tests/worker/channel.test.ts` (acht Vergleiche des ganzen `overlay_socket` samt Typ bekommen `order_outdated: false`), `tests/dashboard/overlay-status.test.tsx`, `tests/dashboard/voice-topfi-connection.test.tsx`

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
- [ ] Tests: neuer Alert öffnet „Alert“, vorhandener „Ebene“; erstes Speichern wechselt nicht; ohne Ebene steht der Text der Spec; Prüffehler einer Ebene, lokal und vom Server, wählt sie und öffnet „Ebene“, andere öffnen „Alert“; Netzfehler und Konflikte lassen den Reiter stehen.
- [ ] Tests: Reiterwechsel macht den Alert nicht „geändert“; ein offener Wert in einem Feld ist nach Klick oder Tastaturwechsel übernommen; jeder Reiter behält seine Scrollposition.
- [ ] Umsetzen, Überschrift, Aufklappblock und zugehöriges CSS entfernen.
- [ ] Commit: `✨ feat(editor): Reiter „Ebene“ und „Alert“ statt Aufklappblock`

### Task 8: Felder „Start“ und „Ende“

**Files:**
- Create: `src/dashboard/editor/layer-order.ts`
- Modify: `src/dashboard/rules/RulesSection.tsx` (nur der Satz unter „Erweitert“), `src/dashboard/editor/Inspector.tsx`, `AlertSettings.tsx`, `PropertyInput.tsx` (gesperrte Optionen, Beschreibung, falls noch nicht möglich), `media-selection.ts`, `AlertsSection.tsx` (Status nach dem Speichern neu holen), `src/dashboard/styles/app.css`
- Test: `tests/dashboard/layer-order-fields.test.tsx` (neu), `tests/dashboard/media-checklist.test.tsx`, `media-selection.test.ts`, `rules-section.test.tsx`

**Interfaces:**
- Consumes: Felder aus Task 2, Reiter aus Task 7, `refreshConnectionStatus` aus `connection-data.ts`.
- Produces: `speaksOverVideo(doc): boolean` für den Hinweis „Die Stimme spricht über den Ton des Videos.“; `hasAudibleVideo` behält seine Bedeutung für die Regel „nur ein hörbares Video“.
- Produces in `layer-order.ts`, für Panel und Task 9b, mit `edge: "start" | "end"`: `isAnchored(layer, edge): boolean`; `anchorLocked(layer, edge): boolean`, wahr, wenn die andere Seite verankert ist; `setLayerAnchor(layer, edge, anchored): void` für den Aufruf in `mutate`. Der Standard entfernt den Schlüssel. Gesperrte Seite und Sprechanzeige bleiben unverändert.

- [ ] Tests: Die Gruppe „Ablauf“ steht direkt über „Animation“ und fehlt bei der Sprechanzeige. Die Auswahl speichert genau die zwei Werte; zurück auf den Standard entfernt den Schlüssel, das Dokument gleicht dem gespeicherten und gilt nicht als geändert. Rückgängig stellt den Wert wieder her.
- [ ] Tests: Steht ein Feld auf der Stimme, ist die passende Option im anderen gesperrt und nichts stellt sich um. Bei ausgeschalteter Stimme bleiben beide bedienbar; der Hinweis steht in einer immer reservierten Zeile und ist beiden Feldern als Beschreibung zugeordnet.
- [ ] Tests: „Zählt ab dem Ende der Sprachausgabe.“ nur bei „Feste Dauer“ mit mindestens einer späten Ebene. Der Hinweis zum Ton des Videos nur, wenn das hörbare Video sofort startet.
- [ ] Test `setLayerAnchor writes, removes and refuses`: beide Seiten setzen und entfernen, gesperrte Seite und Sprechanzeige ohne Änderung.
- [ ] Test zur Regel unter „Erweitert“: „Ob der Alert spricht, stellst du im Alert-Editor im Reiter „Alert“ ein.“, das Wort „Alert-Einstellungen“ kommt dort nicht mehr vor.
- [ ] Test: Alle Alert-Einstellungen, auch „Bilder und GIFs zeigen“, stehen nur unter „Alert“.
- [ ] Umsetzen; nach erfolgreichem Speichern erscheint der Hinweis aus Task 6 ohne Wartezeit.
- [ ] Commit: `✨ feat(editor): Start und Ende einer Ebene einstellen`

### Task 9: Zeitleiste und Vorschau

Zeigt Balken, Linie und Symbole. Die Marken zum Umschalten folgen in Task 9b.

**Files:**
- Modify: `src/dashboard/editor/Timeline.tsx`, `CanvasStage.tsx`, `AlertEditor.tsx`, `video-clip.ts`, `preview.ts`, `src/shared/media-trim.ts` (`clipTimeSeconds`), `src/voice.ts` und `src/channel/stage.ts` (nur Sprechtext, siehe unten), `src/dashboard/styles/legacy.css`
- Create: `src/shared/speech.ts`, `tests/worker/speech.test.ts`
- Test: `tests/dashboard/scene-timeline.test.tsx`, `canvas-stage.test.tsx`, `tests/dashboard/preview-sound.test.tsx` (neu), `tests/worker/media-trim.test.ts`, `tests/worker/voice.test.ts` (bleibt unverändert grün), die Prüfung der Sprachspur in `tests/e2e/composition-editor.spec.ts` (Länge ändert sich durch die Beispielstimme)

**Interfaces:**
- Consumes: `sceneSpans`, `overlayTiming`, `resolveEditorScene(…, sampleVoiceMs)`, `holdLate`, `seekEffects(elapsedMs, windowOf)`.
- Produces: `EDITOR_SAMPLE_VOICE_MS = 5_000` und `editorSampleVoiceMs(doc, { type, state, blockTerms }): number` in `preview.ts`. Der Wert ist 0, wenn `alertSpeech` nichts zu sprechen findet. Die gesperrten Begriffe kommen aus `snapshot.box.blockTerms`.
- Produces: `alertSpeech(input): SpeechPolicyResult | null` in `src/shared/speech.ts`. Eingaben sind Dokument, Platzhalter, Ereignisphrase, `neutral`, KI-Text, Textvorgabe und Zuschauertext-Vorgabe der Regel sowie gesperrte Begriffe. `null` heißt: Dieser Alert spricht nicht (Stimme aus, neutral, weder Haupttext noch gesprochener Text).

**Verträge:**
- Zeitleiste, Leinwand und Abspielen lösen die Szene mit derselben Beispielstimme auf und nehmen alle Zeiten aus `sceneSpans`. Eigene Formeln und der Rückfallwert 1,2 s entfallen. Kacheln, Szenen- und Regel-Vorschau bekommen keine Beispielstimme.
- `clipTimeSeconds` rechnet Wiederholung und Halten am Ende auch ohne Zuschnitt, sobald das Dateiende bekannt ist. Die Aufrufer übergeben dafür „Video wiederholen“ und die Länge auch bei ungeschnittenen Videos. Ein vorhandener Sollwert ohne Zuschnitt ändert sich dadurch bewusst (wiederholtes 1-s-Video bei 1,5 s: 0,5 s statt 1,5 s).
- Die Startphase der Vorschau wartet nur auf sofortige Videos. Späte Videos starten am Übergang, nach einem Sprung hinter ihn sofort an der richtigen Stelle, und stehen nach jedem Durchlauf der Schleife wieder am Startpunkt.
- Steht der Kopf bei 0 und läuft nichts, sind alle Ebenen zu sehen. Sonst bleibt von einer gewählten, gerade unsichtbaren Ebene nur Umriss samt Griffen; sie bleibt anfassbar.
- Ziehen eines Balkens ändert weiter nur Verzögerung und Dauer, gerechnet ab dem Start der Ebene. Entfällt eine späte Ebene (`null` in `sceneSpans`) oder fehlt eine Ebene in der Szene, hat ihre Spur keinen Balken.
- Je Ebene ein Sichtbarkeitsbalken aus `startMs` und `endMs`, auch neben Animationsbalken; heute gibt es ihn nur ohne Animation. Er nimmt keine Zeigeraktionen an. Kurze Animationsbalken und Überstände nach der Spec: Gekappt wird nur die Anzeige, nie der gespeicherte Wert.
- Die Sprechanzeige ist die Ausnahme: Ihr Balken folgt der Beispielstimme (`scene.tts`), nicht `sceneSpans`, ihre Animationsbalken folgen `sceneSpans` und werden nicht gekappt.
- Die Linie „Sprachende“ steht bei `scene.tts.start_ms + scene.tts.ms`, denn ohne verankerte Ebene fehlt der Block `after_voice`. Balken, Linie, Symbole und Abspielkopf teilen eine Achse: `.timeline-track-column` bekommt außen je 16 px Rand, ihr Rechteck bleibt die Achse. Die Zeilen bleiben 22 px, die Spuren 18 px hoch.
- „Eine Achse“ heißt: Eine Funktion liefert das Rechteck von `.timeline-track-column`, und jede Umrechnung zwischen Zeiger und Zeit nutzt sie, auch der Zug am Balken, der heute die Spur misst. Der durchsichtige Rahmen von 1 px an `.timeline-track` entfällt, denn Prozentwerte zählen innerhalb des Rahmens, das Rechteck außerhalb. Die gewählte Zeile zeigt weiter ihr `outline`.
- Überdecken sich die gezeichneten Balken von Eingang und Ausgang einer Ebene, bekommt jeder die halbe Höhe: Eingang oben, Ausgang unten. Das gilt für Zeichnung und Trefferfläche. Der Griff für die Dauer ist höchstens halb so breit wie sein Balken.
- **Sprechtext:** `speakPolicy` samt reiner Helfer zieht aus `src/voice.ts` nach `src/shared/speech.ts`, `src/voice.ts` exportiert es weiter. Die Auswahl des Texts, die heute in `src/channel/stage.ts` steht (Vorgabe der Regel, gesprochener Text, Haupttext, KI-Text wörtlich, Zuschauertext), wird zu `alertSpeech`; Server und Editor rufen dieselbe Funktion. Am Verhalten des Servers ändert sich nichts. Der Editor übergibt `examplePlaceholdersForType(type, true)`, also nur Werte, die das Ereignis liefert, dazu die Ereignisphrase wie in der Vorschau und bei eingeschalteter KI den Beispieltext. Die fertige Task 3 bleibt unberührt: `resolveEditorScene` nimmt die Länge schon als Parameter.
- **Änderung während der Wiedergabe:** Heute hängt der Wiedergabe-Effekt in `AlertEditor.tsx` am Dokument, räumt bei jeder Änderung den Ton ab und startet ihn bei 0. Künftig überlebt das Audioelement eine Änderung, solange Sound, Tonschalter und Durchlauf gleich bleiben; nur Lautstärke, geplantes Ende und der Zeitpunkt der Schleife werden nachgeführt. Ein neues Element entsteht bei Start, neuer Runde oder anderem Sound und beginnt an der Stelle des Abspielkopfs, hinter dem Dateiende gar nicht. Mehr am Ton ändert diese Task nicht.
- Ändert sich dabei `startMs` einer Ebene, springt ihr Video auf seine neue lokale Zeit, vor dem Start auf den Startpunkt und bleibt dort still. Videos ohne geänderten Start werden nicht angefasst.
- Ausgeblendete Ebenen (`hiddenLayers`) ändern an der Zeitleiste nichts, wie heute.
- Der Zusatz „TTS ab … s“ entfällt an beiden Stellen, an denen die Anzeige gesetzt wird.

- [ ] Tests zur Zeitleiste: Spur „Beispielstimme · 5,0 s“ von ihrem Beginn bis 5 s danach, mit `aria-label` und ohne „TTS ab“ in der Anzeige; ohne Sound beginnt sie bei 0; Balken einer späten Ebene ab dem Übergang; Ausgang mit der Stimme an deren Ende; ohne sprechbaren Text keine Spur.
- [ ] Test `shows one visibility bar per layer`: sofortig, spät, mit der Stimme endend (mit und ohne Ausgangsanimation), Sprechanzeige, im Zustand unsichtbare Ebene ohne Balken.
- [ ] Test `marks the end of the voice across all rows`: Linie auch ohne verankerte Ebene, Beschriftung rechts und hinter 70 % links, Symbol nur an verankerten Seiten.
- [ ] Test `shows every layer in full without a voice`: Stimme aus, neutral und ohne sprechbaren Text ergeben keine Spur, keine Linie, kein Symbol und volle Balken, auch bei gesetzten Feldern; das Dokument bleibt gleich.
- [ ] Test `keeps animation bars inside the visibility bar`: Ausgang länger als die Ebene, Eingang mit Verzögerung hinter dem Ende; Ziehen ändert weiter die echten Werte.
- [ ] Test `splits the row when enter and exit overlap`: spätes 1-s-Video mit je 4 s Ein- und Ausblendung; beide Balken halb hoch und getrennt, ohne Überdeckung volle Höhe. E2E `drags enter and exit of the same short clip` bei 360 px: Verzögerung und Dauer von beiden einzeln ziehen, geprüft an den Werten im Panel. Dafür so weit ziehen, dass die 5-s-Grenze und die gekappte Anzeige nichts verdecken.
- [ ] E2E `uses one axis for bars, line, playhead and pointer` bei 360 px: linke und rechte Kante eines vollen Balkens, Abspielkopf bei 0 und am Ende sowie die Linie an ihrer Zeit liegen auf höchstens 0,5 px an der Achse. Eine gemessene Zugstrecke ergibt für Balken und Abspielkopf die berechnete Zeit im Raster von 50 ms.
- [ ] Tests `alertSpeech` im Worker: jede Textquelle und ihr Vorrang, KI-Text wörtlich, neutral, Stimme aus, gesperrter Begriff, `{message}` mit und ohne Zuschauertext. Die vorhandenen Tests zu Sprache und Alerts bleiben unverändert grün.
- [ ] Test `has no example voice when nothing would be spoken`: `tts.text` gleich `{message}` bei ausgeschaltetem Vorlesen; dasselbe mit Vorlesen bei einem Ereignis ohne Nachricht (Raid), dagegen Stimme beim Resub; Text nur aus einem gesperrten Begriff. Erwartet: volle Balken, keine Linie, gespeicherte Anker unverändert. Ein Wechsel des Vorschauereignisses wirkt sofort auf Zeitleiste, Leinwand und Abspielen.
- [ ] Test `keeps the sound running when the document changes`: Änderung und Balkenzug während der Wiedergabe erzeugen kein neues Audioelement und setzen `currentTime` nicht. Neue Runde und Neustart bei 0 beginnen von vorn, Start bei 3 s beginnt bei 3 s, hinter dem Dateiende bleibt es still.
- [ ] Test `moves only videos whose start changed`: neuer Start vor und hinter dem Abspielkopf; ein sofortiges Video daneben läuft ohne Sprung weiter.
- [ ] Tests, dass Abspielen, Vorspulen und Schleife an denselben Stellen dieselben sichtbaren Ebenen und Videostellen zeigen. Ein wiederholtes 3-s-Video ohne Zuschnitt steht 5 s nach seinem Start überall bei 2 s. Der zweite Durchlauf beginnt wie der erste.
- [ ] Test: Das 1-s-Video mit 4 s Ausblendung beginnt sie in Zeitleiste und Vorschau erst am Übergang.
- [ ] Tests zum Bearbeiten bei 0, zum Umriss an anderen Stellen und zur Sprechanzeige nur während der Stimme.
- [ ] Umsetzen, danach im Browser einmal abspielen, vorspulen und in Schleife ansehen.
- [ ] Commit: `✨ feat(editor): Zeitleiste und Vorschau zeigen die echte Reihenfolge`

### Task 9b: Anker-Marken auf der Zeitleiste

Eigene Task nach Task 9, damit dort nur die Anzeige und hier nur die Bedienung geprüft wird.

**Files:**
- Modify: `src/dashboard/editor/Timeline.tsx`, `store.ts` (nur `isDragging`), `src/dashboard/styles/legacy.css`
- Create: `src/dashboard/editor/TimelineAnchor.tsx` (eine Marke), `tests/dashboard/timeline-anchors.test.tsx`
- Test: dazu `tests/dashboard/store.test.ts`, `tests/e2e/composition-editor.spec.ts` (Ziehen an und neben einer Marke)

**Interfaces:**
- Consumes: `isAnchored`, `anchorLocked`, `setLayerAnchor` aus Task 8; Balken, Achse mit 16 px Rand und Beispielstimme aus Task 9; `actions.mutate` mit Verlauf `"push"`.
- Produces: `EditorStore.isDragging(): boolean`, wahr, solange eine Verlaufstransaktion oder ein Zug auf der Leinwand offen ist.
- Produces: Marken als `button` mit `data-timeline-anchor="start" | "end"` und `data-timeline-anchor-layer`.

**Verträge:**
- Verhalten, Maße, Texte und Grenzfälle stehen in der Spec unter „Anker auf der Zeitleiste“.
- Die Marke trägt weder `data-timeline-layer` noch `data-timeline-field`, sonst hält `onTimelinePointerDown` sie für einen Animationsbalken. Ein Druck auf sie beginnt keinen Zug und keine Verlaufstransaktion. Ein Zug, der an einem Balken beginnt und über einer Marke endet, schaltet nicht um.
- Umschalten läuft über den Klick des nativen Knopfs, der Enter und Leertaste schon abdeckt; Tastenwiederholung wird unterdrückt. Die Marke merkt sich beim Druck die Stelle; hat sich der Zeiger bis zum Loslassen einmal mehr als 4 px davon entfernt, wird der folgende Klick verworfen, auch nach der Rückkehr auf dieselbe Marke. Der nächste Druck oder Tastendruck beginnt neu. Der Klick steigt nicht bis zur Spur auf, denn die wählt die Ebene an und wechselt den Reiter.
- Bei `isDragging()` ist jeder Klick auf eine Marke wirkungslos, auch per Tastatur oder zweitem Finger; nichts wird nachgeholt. Sonst schriebe das Umschalten den halben Zug mit in seinen Schritt und der Abschluss des Zugs denselben Stand noch einmal.
- Der Knopf bleibt beim Umschalten dasselbe Element, nur Lage und Beschriftung ändern sich. So bleibt der Fokus, auch nach Rückgängig.
- Gesperrt heißt `aria-disabled="true"`, nicht `disabled`. Marken gibt es nur mit Beispielstimme und nur für Ebenen mit Balken, nie für die Sprechanzeige.
- Die Marke liegt über Balken und Linie, der Abspielkopf darüber.
- Liegt der Abspielkopf im Stillstand hinter dem neuen Ende, setzt die Zeitleiste ihn ans Ende. Das ist kein Schritt im Verlauf. Während der Wiedergabe gilt der vorhandene Neustart bei 0.

- [ ] Test `toggles start and end by click, Enter and Space`: Dokument trägt danach genau `start: "after_voice"` bzw. `end: "with_voice"`, erneutes Umschalten entfernt den Schlüssel, und der Alert gilt nicht als geändert. Enter und Leertaste mit echten Tasten im E2E, weil happy-dom daraus keinen Klick macht.
- [ ] Test `undoes and redoes one toggle as one step`: auch direkt nach einer Texteingabe, deren Verlauf noch aussteht; die Eingabe bleibt dann ein eigener Schritt. Der Fokus bleibt auf der Marke.
- [ ] Test `ignores anchors while a drag is open`: fokussierte Marke, laufender Zug am Animationsbalken bzw. an der Leinwand, Klick auf die Marke ändert nichts. Nach dem Loslassen schaltet sie um; das erste Rückgängig nimmt nur den Anker zurück, das zweite nur den Zug.
- [ ] E2E `dragging an anchor never toggles it`: Zug nach außen, Zug zurück auf dieselbe Marke und Loslassen auf einer anderen ändern weder Dokument noch Verlauf. Danach schalten ein einfacher Klick, Enter und Leertaste je genau einmal um, auch bei gehaltener Taste.
- [ ] Test `locks the contradictory anchor in both directions`: `aria-disabled`, Text der Spec, Klick ändert weder Dokument noch Verlauf.
- [ ] Test `shares the value with the panel`: Umschalten an der Marke ändert das Auswahlfeld und umgekehrt, samt Sperre.
- [ ] Test `names every anchor state`: alle sechs Texte der Spec.
- [ ] Test `keeps tab and selection when toggling`: Reiter „Alert“ und eine andere gewählte Ebene bleiben. Ein Klick auf die Spur daneben wählt weiter an.
- [ ] Test `has no anchors without a voice and keeps the stored fields`: Stimme aus, neutral, ohne sprechbaren Text; danach mit Stimme wieder der alte Stand. Dazu keine Marken an Sprechanzeige und Ebenen ohne Balken.
- [ ] Test `keeps anchors of hidden and locked layers usable`.
- [ ] Test `moves the resting playhead to the new end` und `keeps playing with the new times`: Der Sound läuft ohne Sprung weiter, das versetzte Video steht auf seiner neuen lokalen Zeit, passend zum Abspielkopf. Endet die Szene davor, beginnen Kopf, Videos und Sound gemeinsam bei 0.
- [ ] E2E `anchors do not disturb dragging`: Verzögerung und Dauer von Eingang und Ausgang ziehen, wenn die Balken an Start- und Endmarke grenzen; Ziehen an einer Marke ändert nichts; die Zeilenhöhe ist vor und nach dem Umschalten gleich. Bei 360 px Breite grenzen beide Marken jeder Zeile auf höchstens 0,5 px an ihren Balken, sind ganz zu sehen und klickbar.
- [ ] Umsetzen, danach im Browser mit Maus und Tastatur umschalten, auch während der Wiedergabe.
- [ ] Commit: `✨ feat(editor): Start und Ende auf der Zeitleiste umschalten`

### Task 10: E2E, Dokumentation und Gesamtprüfung

**Files:**
- Create: `tests/e2e/alert-ablauf.spec.ts`
- Modify: `docs/designs/alertwerk-spec.md` (7.1, 7.4, 7.5, 7.6 und Editor), `docs/designs/medienliste-und-geschenke.md` (Hinweis zur Stimme über dem Videoton), `DESIGN.md` (Reiter im Panel; Zeitleiste im Abschnitt „Szenen-Editor“ und bei den Farben: Sichtbarkeitsbalken, Linie, Symbol, Marken), `AGENTS.md` (`voice-order.ts` und `speech.ts` in der Landkarte), `docs/designs/alert-ablauf.md` (nur erledigte Testpunkte abhaken)

- [ ] E2E im Editor: Alert mit Sound, Text und Video anlegen, beide Felder setzen, eines im Panel und eines an der Marke, speichern, neu laden; Werte, Zeitleiste und Vorschau stimmen. Danach Rückgängig nach einem weiteren Umschalten.
- [ ] Browserabnahme als E2E: Text endet mit der Stimme, Video startet nach ihr, beides an den Marken zweier getrennter Ebenen gesetzt, gespeichert und neu geladen. Dann mit eingeschaltetem Ton und einem Sound, der beim Umschalten noch läuft, abspielen und einen Anker umschalten: Die Position des Sounds läuft ohne Sprung weiter, Video und Abspielkopf passen zusammen, nach dem Ende der Runde beginnt alles bei 0. Einmal zusätzlich von Hand anhören.
- [ ] E2E im Overlay mit echtem kurzem Video und kurzer Audiodatei: Das Video bleibt bis zum Ende der Stimme unsichtbar und beginnt dann von vorn, `done` mit `ok`. `GET /status` meldet mit dieser Seite `order_outdated: false`; das prüft `hello` aus Task 5 und Status aus Task 6 zusammen. Ein zweiter Fall mit Zuschnitt und 404 der Sprachdatei.
- [ ] Prüfung bei 1519 × 739 px und 360 px Breite, als E2E-Messung und mit Bildschirmfotos: genau ein Scrollbereich im Panel, kein waagerechtes Scrollen, beide Reiter und die Marken der Zeitleiste bedienbar. Bei 1519 × 739 px sind Reiter und „Ablauf“ ohne Scrollen zu sehen, auch mit dem 300 px breiten Panel. Passt „Ablauf“ nicht, Abstände oder Reihenfolge der Gruppen darüber vorschlagen und melden, nichts festkleben.
- [ ] Doku nachziehen, zeitlos formuliert: Zeitleiste mit Ankern (in der alertwerk-spec der Punkt „Timeline (kompakt)“ samt Marker `t_tts`), Felder, Block, `audio_end_ms`, Frist, Fähigkeit, `order_outdated`, `render.trim`.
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
| Wiederholter Ausschnitt und unbekannte Länge je 11 s, gemischte Gruppe 7 s | 3 |
| `A` in allen drei Dauer-Einstellungen | 3 |
| Kein `end_uncertain` und `early_end` mit Block, Bestand behält sie | 3 |
| `render.trim`: Bestand bytegleich, neu für den bisherigen Parser gültig | 3 |
| Alle enden mit der Stimme, längeres sofortiges Video | 3 |
| Zeitbudget, Frist 25,5 s und 9 s | 3 |
| Server und Editor gleich | 3 |
| Zustand des Videos vor und nach dem Übergang | 5 |
| Sollzeiten S1 bis S23 | 5 |
| Verzögerung, Effekte, verdrängter Eingang | 5 |
| Stopp, Replay mit und ohne Sprachdatei, mit Zuschnitt | 5 |
| Topfi-Ersatz-Alert | 5 |
| Hinweis bei Seite ohne `after_voice` | 6 |
| Reiter | 7 |
| Einstellungen nur unter „Alert“, Standard nicht gespeichert | 8 |
| Zeitleiste, Abspielen, Vorspulen, Schleife, 3-s-Video | 9 |
| 1-s-Video mit 4 s Ausblendung im Editor | 9 |
| Sichtbarkeitsbalken, Linie, Symbol, Beispielstimme, ohne Stimme | 9, Marken 9b |
| Marken: Umschalten, Rückgängig, Texte | 9b |
| Widersprüchliche Kombination gesperrt | Panel 8, Zeitleiste 9b |
| Ziehen neben Marken, Zeilenhöhe, Reiter und Auswahl bleiben | 9b |
| Gemeinsame Achse bei 360 px, deckungsgleiche Balken | 9, Marken 9b |
| Sound und Videos bei Änderung während der Wiedergabe | 9, 9b, 10 |
| Keine Beispielstimme ohne Sprechtext | 9 |
| 1519 × 739 px und 360 px | 10 |
