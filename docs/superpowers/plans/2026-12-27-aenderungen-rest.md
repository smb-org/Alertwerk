# Änderungsverlauf, letzter Schritt: Rollen: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Der Verlauf nennt auch, wer wann einen Manager hinzugefügt oder entfernt hat. Texte und Konzept stimmen mit dem überein, was gebaut ist. Danach ist #180 abgeschlossen.

**Architecture:** Das `DirectoryObject` ändert die Rolle wie bisher. Danach ruft der Worker im selben Request eine dünne Methode am `ChannelObject`, die einen Eintrag schreibt. Kein Zwischenspeicher, kein Nachholen, kein neues Schema.

**Spec:** [docs/designs/aenderungsverlauf.md](../../designs/aenderungsverlauf.md). „Spec 7“ meint ihre Abschnitte, „K24“ ihr Abnahmekriterium 24. Der Plan enthält bewusst keinen Code; maßgeblich ist der Name, nicht die Zeile.

## Ausgangslage

| Bereich | Stand | Zu tun |
|---|---|---|
| Aufzeichnen, Papierkorb, Seite „Änderungen“, Zurückholen | gebaut | nichts |
| Filter nach Art, Person, Zeitraum, Name; Vergleich vorher und nachher | gebaut | Hinweis an der Alert-Vorschau (Task 3) |
| Einen Alert löschen und seine Regeln umstellen | gebaut, ein gemeinsamer Eintrag | falscher Satz im Dialog (Task 3) |
| Manager hinzufügen und entfernen | kein Eintrag | Tasks 1 bis 3 |

## Global Constraints

- Ein PR mit `Closes #180`, Branch `feat/aenderungen-rest`. Erst beginnen, wenn #213 gemergt ist, dann auf `main` aufsetzen. **Agenten mergen nie und veröffentlichen kein Release.**
- Kein Schemawechsel, keine neue Abhängigkeit. `DIRECTORY_SCHEMA_TOLERATED_VERSION` bleibt 8, nur der Kommentar zu `change_outbox` wird berichtigt.
- Keine Twitch-IDs und Logins in Worker-Logs, in Tests nur erfundene.
- Gates vor dem PR: `pnpm typecheck`, `pnpm lint`, `pnpm test`, `pnpm e2e`; `grep -rnE '[0-9]{6,}' src tests wrangler.jsonc .dev.vars.example` ohne neue Treffer.

## Verhalten

- **Die Rolle geht vor:** Scheitert die Aufzeichnung, gilt die Rollenänderung trotzdem; der Eintrag fehlt dann. Status und Antwort bleiben gleich, geloggt wird nur ein Code.
- **Eintrag:** Art `member`, Schlüssel Twitch-ID, Name Login, Aktion `create` oder `delete`, `summary` mit der Rolle. Kein Stand, kein `after_print`. Ändert sich keine Mitgliedschaft, entsteht keiner.
- **Sichtbar** für alle, die den Verlauf sehen: Besitzer, Manager, Super-Admins (Spec 4). `GET /members` bleibt Managern verschlossen.
- **Nie zurückholbar:** `member` steht nicht in `RESTORABLE`, `restore/plan` meldet `not_restorable`. Rollen vergibt allein `POST /members`.
- **Rückweg auf die vorige Version:** jederzeit. Sie zeigt vorhandene Einträge allgemein als „Element“ ohne „Zurückholen“; Rollenänderungen aus dieser Zeit fehlen im Verlauf.

## Reihenfolge

1 → 2 → 3 → 4. Je Task: Test rot sehen, umsetzen, grün, `pnpm typecheck`, `pnpm lint`, Commit.

### Task 1: Eintrag im `ChannelObject`

- Create: `src/channel/changes/members.ts` (freie Funktion über `recordNamed`). Modify: `src/shared/changes.ts` und `KINDS` in `src/channel/changes/list.ts` (Art `member`), `src/channel/admin.ts` (dünne Methode, `isChangeActor`, `tryRecordedChange`). Test: `tests/worker/changes-members.test.ts`.
- [x] Person, Rolle, Zeit und Name stimmen; ohne gültigen `actor` wird nichts geschrieben (`actor_missing`).
- [x] Filter `kind=member` und Suche nach dem Login finden den Eintrag; `restorable` ist false, unter `deleted=1` fehlt er.
- [x] `restore/plan` mit `member` allein: `not_restorable`, `applicable: false`. Gemischt mit einem zurückholbaren Eintrag: `member` bleibt `not_restorable`, der andere kommt zurück, die Mitgliedschaft ändert sich nicht.

### Task 2: Aufruf im Worker

- Modify: `src/directory.ts` (`removeMember` liefert den Login der gelöschten Zeile oder `null`), `src/index.ts` (`POST /members`, `DELETE /members/<id>`, beide RPC-Typen). Test: `tests/worker/changes-members.test.ts`, `directory.test.ts`, `changes-coverage.test.ts`.
- [x] Der Aufruf steht nach der erfolgreichen Änderung in `try/catch`; auch eine abgelehnte Aufzeichnung (`ok: false`) wird geloggt.
- [x] `POST /members` ruft `authorize()` nach der Helix-Antwort noch einmal auf. Hat sich die Rolle geändert: `401`, `404` oder `403` wie am Anfang der Route, keine Mitgliedschaft, kein Eintrag. Test über den injizierten `resolveHelixLogin`, der dabei die Rolle entzieht.
- [x] Der Aufruf am `ChannelObject` wirft: `201` bzw. `204`, die Rolle gilt, kein Eintrag.
- [x] Entfernen und wieder hinzufügen ergibt zwei Einträge in dieser Reihenfolge.
- [x] Gesperrter Kanal: Ein Super-Admin entfernt einen Manager; der Eintrag steht da, und sein Ablauf ist im Alarm geplant.
- [x] Inventur: beide Routen und die neue Methode sind „protokolliert“; Manager bekommen `403` ohne Eintrag. `POST /admin/channels` und `ensureSeeded` werden „bewusst nicht“ (wer wann angelegt hat, steht in `channel`). Die Zuordnung `later` entfällt.

### Task 3: Oberfläche

- Modify: `src/dashboard/changes/texts.ts`, `src/dashboard/changes/Detail.tsx`, `src/dashboard/editor/AlertDeleteDialog.tsx`. Test: `tests/dashboard/changes.test.tsx`, der Test zum Löschdialog, `tests/e2e/changes.spec.ts`.
- [x] Titel „Manager „beispiel_mod“ hinzugefügt“ bzw. „entfernt“, Filtergruppe „Team“, Teil von `isLogOnly`: „Protokoll“, kein Haken, kein „Zurückholen“.
- [x] Einzelheiten: „Rollen lassen sich hier nicht zurückholen. Manager lädt der Besitzer unter „Team“ ein.“
- [x] An der Alert-Vorschau ein kurzer Hinweis, einmal je Vergleich: Sie zeigt die heutigen Medien.
- [x] Löschdialog: statt „endgültig gelöscht“ steht dort, dass der Alert 90 Tage unter „Änderungen“ zurückholbar ist und seine Medien bleiben.
- [x] E2E: Manager entfernen, der Eintrag steht mit Person unter „Änderungen“, bei 1519 × 739 px und 390 px Breite. Das Mitglied entsteht ohne Netz über eine Testhilfe.

### Task 4: Spec und Abschluss

- Modify: `docs/designs/aenderungsverlauf.md`, `docs/designs/alertwerk-spec.md`, `AGENTS.md`.
- [x] Spec 4, 7, 10, 12 und K24: direkter Eintrag, keine Outbox, kein Schema 8, kein Eintrag für die Kanalanlage, kein Hinweis „Rollen unvollständig“. Wörtlich: „Scheitert die Aufzeichnung einer Rollenänderung, gilt sie trotzdem; der Eintrag fehlt dann.“
- [x] Einschränkungen nennen: Lücke bei einem Störfall und während eines Rückfalls; die Vorschau alter Stände zeigt die heutigen Medien.
- [x] Spec 1, 6.1, 9, 10, 12 und K3: ein Alert je Löschvorgang über `DELETE /alerts/<id>` mit Ersatz je Regel. Es entfallen die Routen `alerts/delete` und `alerts/delete/plan`, die Mehrfachauswahl, Topfi ohne Ersatz-Alert, das Neuverteilen der Gewichte und in K3 das gemeinsame Löschen von 30 Alerts. Das gemeinsame Zurückholen bleibt.
- [ ] Gates grün, unabhängige Prüfung des Branches, PR mit `Closes #180`; er nennt, was weggelassen ist.

**Nach dem Release:** einen Manager hinzufügen und entfernen; beide Einträge stehen mit Person unter „Änderungen“. OBS muss nicht neu geladen werden.
