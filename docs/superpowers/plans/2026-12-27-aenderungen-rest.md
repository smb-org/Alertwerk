# Änderungsverlauf, letzter Schritt: Rollen: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Der Verlauf nennt auch, wer wann einen Manager hinzugefügt oder entfernt hat. Texte und Konzept stimmen mit dem überein, was gebaut ist. Danach ist #180 abgeschlossen.

**Architecture:** Das `DirectoryObject` schreibt Mitgliedschaft und Vormerkung in einer Transaktion. Der Worker übergibt die Vormerkung an das `ChannelObject`, das daraus genau einen Eintrag macht. Was dabei liegen bleibt, holt das nächste Öffnen von „Änderungen“ nach.

**Spec:** [docs/designs/aenderungsverlauf.md](../../designs/aenderungsverlauf.md). „Spec 7“ meint ihre Abschnitte, „K24“ ihr Abnahmekriterium 24. Vorgänger: [Plan für die Schritte 0 bis 2](2026-12-25-aenderungsverlauf.md).

Der Plan enthält bewusst keinen Code. Maßgeblich ist der Name, nicht die Zeile.

## Ausgangslage

| Bereich | Stand | Zu tun |
|---|---|---|
| Rückfallstand, Aufzeichnen, Papierkorb, Seite „Änderungen“, Zurückholen | gebaut | nichts |
| Alert löschen und Regeln umstellen | gebaut: `AlertDeleteDialog`, `planAlertReplacement`, ein Eintrag für Alert und Regeln, je Regel „Nichts abspielen“ oder ein anderer Alert, „Rückgängig“ im Toast | ein falscher Satz im Dialog (Task 4) |
| Filter nach Art, Person, Zeitraum und Name | gebaut, am Server (`list-filter.ts`), über alle Seiten | nichts |
| Vergleich der Stände | gebaut: Felder vorher und nachher, Regel als Satz, Alert mit Vorschau beider Stände | nichts |
| Manager hinzufügen und entfernen | kein Eintrag | Tasks 1 bis 4 |

## Global Constraints

- Ein PR mit `Closes #180`, Branch `feat/aenderungen-rest`. **Agenten mergen nie und veröffentlichen kein Release.**
- **Erst beginnen, wenn #213 gemergt ist**, dann auf `main` aufsetzen. Gemeinsam geändert werden `src/channel/changes/list.ts`, `src/index.ts`, `AGENTS.md`, `aenderungsverlauf.md` und `alertwerk-spec.md`, dort je wenige Zeilen.
- Kein Schemawechsel in beiden Durable Objects, keine neue Abhängigkeit.
- Neue Logik als freie Funktionen mit schmalem Kontext, in den Klassen nur dünne Einstiege.
- Rollenänderungen hängen nie am Verlauf: Scheitert die Übergabe, gilt die Rolle trotzdem.
- Gates vor dem PR: `pnpm typecheck`, `pnpm lint`, `pnpm test`, `pnpm e2e`; `grep -rnE '[0-9]{6,}' src tests wrangler.jsonc .dev.vars.example` ohne neue Treffer.
- Keine Twitch-IDs und Logins in Worker-Logs, in Tests nur erfundene.

## Entscheidungen

| Nr. | Frage | Entscheidung und Grund |
|---|---|---|
| E1 | Wo liegt die Vormerkung? | In `directory_meta`, eine Zeile je Änderung unter `member_change:<kanal>:<kennung>`. Die Tabelle gibt es seit Schema 1, der Live-Stand nutzt sie ebenso. Die in der Spec vorgesehene Tabelle `change_outbox` (Schema 8) entfällt und mit ihr Migration und Rückfallstand |
| E2 | Was steht darin? | Kennung (UUID), Zeit, handelnde Person mit damaliger Rolle, `added` oder `removed`, ID und Login der betroffenen Person |
| E3 | Wer prüft die Person? | Der Worker übergibt den schon gebildeten `actor`, im Typ `DirectoryRpc` als Pflicht. An der Methode selbst ist er optional, und ohne ihn entsteht keine Vormerkung: Testaufbauten legen Mitglieder direkt an und bekämen sonst fremde Einträge in ihre Listen. Ein übergebener, aber ungültiger `actor` ändert nichts |
| E4 | Form des Eintrags | Neue Elementart `member`, Schlüssel ist die Twitch-ID, Name der Login; Aktion `create` oder `delete`, `summary` nennt die Rolle. Kein Stand, kein `after_print`. Arten stehen als Text ohne `CHECK`, das Schema bleibt also gleich |
| E5 | Wer sieht es? | Alle, die den Verlauf sehen: Besitzer, Manager, Super-Admins (Spec 4). `GET /members` bleibt Managern verschlossen |
| E6 | Zurückholen? | Nie. Ohne Stand ist `restorable` false, und `member` steht nicht in `RESTORABLE`: Auch eine direkte Anfrage an `restore/plan` bekommt `not_restorable`. Rollen vergibt allein `POST /members` |
| E7 | Hinweis „Rollen-Änderungen fehlen gerade“ | entfällt. Vor jedem Öffnen antwortet das `DirectoryObject` schon auf `authorize()`; übrig bleibt ein Schreibfehler im `ChannelObject`. Er wird geloggt, und das nächste Öffnen holt nach |
| E8 | Kanal anlegen | bekommt keinen Eintrag. Es wäre immer der erste, ginge nach 90 Tagen und hilft niemandem beim Zurückholen. Wer wann angelegt hat, steht dauerhaft in `channel.created_by` und `created_at` |

## Ablauf und Teilfehler

1. `addMember` bzw. `removeMember` ändert die Mitgliedschaft und schreibt die Vormerkung in einer `transactionSync`. Ändert sich nichts (schon Mitglied, nicht gefunden, Besitzer), entsteht keine.
2. Der Worker holt alle offenen Vormerkungen des Kanals und übergibt sie an das `ChannelObject`, noch im selben Request. So steht der Eintrag sofort da.
3. Das `ChannelObject` schreibt je Vormerkung einen Eintrag mit der ursprünglichen Zeit und der Kennung als `operation_id`. Es antwortet mit den Kennungen, die erledigt sind.
4. Der Worker lässt genau diese im `DirectoryObject` löschen.
5. Vor `GET /changes` ohne `cursor` laufen die Schritte 2 bis 4 ebenfalls.

| Abbruch | Folge |
|---|---|
| vor 1 oder darin | keine Rolle geändert, keine Vormerkung |
| nach 1 oder in 2 | Rolle gilt, die Vormerkung wartet auf das nächste Öffnen |
| nach 3, vor 4 | der nächste Lauf findet die `operation_id`, meldet „erledigt“, schreibt nichts |
| zwei Läufe gleichzeitig | derselbe Fall: geprüft und geschrieben wird in einer Transaktion |
| Vormerkung älter als 90 Tage | gilt als erledigt, ohne Eintrag; so kann ein schon aufgeräumter nicht wiederkommen |
| eine Vormerkung ist unlesbar | sie bleibt liegen und wird geloggt (ohne Inhalt), die übrigen gehen durch |

**Rückweg auf die vorige Version:** jederzeit, ohne Zwischenstand. Schema und Schemaversion sind gleich. Die alte Version liest offene Vormerkungen nicht, zeigt vorhandene Einträge als „Element … angelegt“ bzw. „gelöscht“ ohne „Zurückholen“ und räumt sie nach 90 Tagen ab. Rollenänderungen aus dieser Zeit fehlen im Verlauf; offene Vormerkungen von vorher trägt die neue Version nach.

`DIRECTORY_SCHEMA_TOLERATED_VERSION` bleibt 8. Der Kommentar dort hält fest, dass `change_outbox` nicht kommt und dass eine spätere Migration auf 8 für diesen Stand ungelesen bleiben muss.

## Review Focus

1. Ein Manager wird entfernt und sofort wieder hinzugefügt: zwei Einträge, in der richtigen Reihenfolge, auch bei gleicher Millisekunde. (1, 2)
2. Das `ChannelObject` ist beim Hinzufügen nicht erreichbar: Die Antwort ist trotzdem 201, und nach dem nächsten Öffnen steht genau ein Eintrag da. (3)
3. Vormerkungen eines Kanals gelangen nie in einen anderen, auch wenn eine Kanal-ID der Anfang einer anderen ist. (1)
4. Ein Super-Admin entfernt in einem gesperrten Kanal einen Manager: Der Eintrag entsteht, und sein Ablauf ist im Alarm geplant. (2)

## Reihenfolge

1 → 2 → 3 → 4 → 5, nacheinander. Je Task: Test rot sehen, umsetzen, grün, `pnpm typecheck`, `pnpm lint`, Commit.

### Task 1: Vormerkung im `DirectoryObject`

- Create: `src/directory-changes.ts` (Vormerkung schreiben, offene eines Kanals lesen, erledigte löschen). Modify: `src/directory.ts` (`addMember`, `removeMember`, zwei dünne RPC-Methoden, Kommentar zur Toleranz). Test: `tests/worker/directory.test.ts`.
- [ ] Mitgliedschaft und Vormerkung stehen in einer Transaktion. Den Login der entfernten Person liefert die gelöschte Zeile, nicht eine Abfrage davor.
- [ ] Gelesen wird in der Reihenfolge des Entstehens, höchstens 50 je Lauf. Die Reihenfolge darf nicht allein an der Zeit hängen.
- [ ] Tests: je eine Vormerkung beim Hinzufügen und Entfernen; keine bei „schon Mitglied“, „nicht gefunden“, beim Besitzer, bei ungültigem `actor` und ohne ihn; scheitert die Vormerkung, bleibt die Mitgliedschaft unverändert; Review Focus 3; die Schemaversion bleibt 7.

### Task 2: Eintrag im `ChannelObject`

- Create: `src/channel/changes/members.ts`. Modify: `src/shared/changes.ts` (Art `member`), `src/channel/changes/list.ts` (Filter `kind`), `src/channel/admin.ts` (dünne Methode über `tryRecordedChange`). Test: `tests/worker/changes-members.test.ts`.
- [ ] Eingaben prüfen wie bei jeder RPC-Methode, vor allem den `actor` mit `isChangeActor`. Jede Vormerkung hat ihre eigene Transaktion.
- [ ] Tests: Person, damalige Rolle, Zeit und Name stimmen; zweimal übergeben ergibt einen Eintrag; älter als 90 Tage ergibt keinen und gilt als erledigt; scheitert der Eintrag, gilt die Vormerkung nicht als erledigt.
- [ ] Tests zum Lesen: Filter `kind=member` und Suche nach dem Login finden den Eintrag; er fehlt unter `deleted=1`; `restorable` ist false; `restore/plan` meldet `not_restorable` und `applicable: false`, und die Mitgliedschaft bleibt unverändert, auch zusammen mit einem zurückholbaren Eintrag.

### Task 3: Übergabe im Worker

- Modify: `src/index.ts` (`POST /members`, `DELETE /members/<id>`, `DirectoryRpc`, `ChannelRpc`), `src/changes-api.ts` (Übergabe als freie Funktion, Aufruf vor der ersten Seite der Liste). Test: `tests/worker/changes-members.test.ts`, `tests/worker/changes-coverage.test.ts`.
- [ ] Ein Fehler der Übergabe ändert weder Status noch Antwort der drei Routen; geloggt wird nur ein Code.
- [ ] Inventur: `POST /members` und `DELETE /members/*` werden zu „protokolliert“ mit je einem Aufruf (Manager bekommt 403 und keinen Eintrag), die neue Methode kommt dazu. `POST /admin/channels` und `ensureSeeded` werden zu „bewusst nicht“ mit dem Grund aus E8. Die Zuordnung `later` entfällt.
- [ ] Tests: K24 und Review Focus 1, 2 und 4; Seiten mit `cursor` lösen keine Übergabe aus.

### Task 4: Oberfläche

- Modify: `src/dashboard/changes/texts.ts`, `Detail.tsx`, `src/dashboard/editor/AlertDeleteDialog.tsx`. Test: `tests/dashboard/changes.test.tsx`, `tests/e2e/changes.spec.ts` und die Tests, die den Satz im Löschdialog prüfen.
- [ ] Titel: „Manager „beispiel_mod“ hinzugefügt“ bzw. „entfernt“, im Filter „Art“ heißt die Gruppe „Team“. Ein vorhandenes Symbol genügt.
- [ ] Die Zeile gehört zu `isLogOnly`: Hinweis „Protokoll“, kein Haken, kein „Zurückholen“.
- [ ] Die Einzelheiten sagen statt „Keine Einzelheiten gespeichert.“: „Rollen lassen sich hier nicht zurückholen. Manager lädt der Besitzer unter „Team“ ein.“
- [ ] Löschdialog: „Der Alert wird endgültig gelöscht“ stimmt nicht. Neu: 90 Tage lang unter „Änderungen“ zurückholbar, Medien bleiben erhalten.
- [ ] E2E in der vorhandenen Spec: Manager entfernen, der Eintrag steht mit Person unter „Änderungen“. Dort geprüft bei 1519 × 739 px und 390 px Breite. Löst die Testumgebung keine Logins auf, entsteht das Mitglied über eine Testhilfe.

### Task 5: Doku und Abschluss

- Modify: `docs/designs/aenderungsverlauf.md`, `docs/designs/alertwerk-spec.md` (3.1, 3.6, 9), `AGENTS.md` (beide neuen Module).
- [ ] Spec 4, 7, 10 und 12: Vormerkung in `directory_meta` statt `change_outbox`, kein Schema 8, kein Eintrag für die Kanalanlage, kein Hinweis „Rollen unvollständig“.
- [ ] Spec 6.1, 9, 10, 12 und K3: das gemeinsame Löschen so beschreiben, wie es ist, also ein Alert je Vorgang über `DELETE /alerts/<id>` mit Ersatz je Regel. Die Routen `alerts/delete` und `alerts/delete/plan`, die Mehrfachauswahl und Topfi ohne Ersatz-Alert entfallen.
- [ ] Alle Gates grün, unabhängige Prüfung des Branches, PR mit `Closes #180`. Der PR nennt, was bewusst weggelassen ist.

**Nach dem Release prüfen:** einen Manager hinzufügen und entfernen; beide Einträge stehen mit Person unter „Änderungen“, auch in der Ansicht des Managers. OBS muss nicht neu geladen werden.

## Nicht in diesem PR

| Weggelassen | Warum das reicht |
|---|---|
| Mehrere Alerts in einem Vorgang löschen | Einzeln geht es in einem Schritt je Alert. Zurückholen kann schon viele auf einmal, und darum ging es im Anlassfall |
| Topfi ohne Ersatz-Alert | Der Löschdialog verlangt einen Ersatz und sagt das |
| Gewichte beim Löschen neu verteilen | Der Dialog bietet je Regel einen anderen Alert an; „Nichts abspielen“ ist eine bewusste Wahl |
| Rollen zurückholen, Rollenänderungen aus der Zeit davor, Verlauf je Alert, Vergleich zweier beliebiger Stände | kein Bedarf im Alltag, zum Teil ausdrücklich Nicht-Ziel der Spec |
