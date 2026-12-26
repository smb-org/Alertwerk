# Änderungsverlauf und Zurückholen, Lieferschritte 0 bis 2: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Jede Konfigurationsänderung ist mit Person nachlesbar, und gelöschte oder überschriebene Alerts, Regeln, Listen, Zähler, Einstellungen und Medien lassen sich zurückholen.

**Architecture:** Das `ChannelObject` schreibt jede Änderung samt vorherigem Stand in derselben Transaktion in zwei Verlaufstabellen. Medien wandern für 30 Tage in einen Papierkorb statt aus R2 zu verschwinden. Zurückholen läuft zweistufig (Prüfen, Anwenden mit `plan_id`) über freie Funktionen unter `src/channel/changes/`.

**Tech Stack:** Cloudflare Workers, Durable Objects mit SQLite, R2, TypeScript, React 19 mit TanStack Query, Vitest (Worker und happy-dom), Playwright. Keine neue Abhängigkeit.

**Spec:** [docs/designs/aenderungsverlauf.md](../../designs/aenderungsverlauf.md), freigegeben. „Spec 6.3“ meint ihre Abschnitte, „K8“ ihr Abnahmekriterium 8.

Der Plan enthält bewusst keinen Code: Er legt Namen, Verträge, Grenzfälle und Reihenfolge fest. Zeilenangaben gelten für Commit `e23a6a2`; maßgeblich ist der Name.

## Global Constraints

- Drei PRs, je Lieferschritt einer, alle zu Issue #180 (vorher zugewiesen). Die PRs schreiben „Teil von #180“; `Closes #180` steht erst im letzten PR nach Schritt 4. **Agenten mergen nie.**
- **Schritt 0 muss in Produktion laufen, bevor Schritt 1 als Release veröffentlicht wird.** Maßgeblich ist der laufende Stand, nicht der Merge: Ein Merge auf `main` deployt nicht, erst ein veröffentlichtes Release oder ein Handstart mit vorhandenem Tag. Jeder Schritt bekommt ein eigenes Release mit eigenem Tag. Schritt 1 wird erst gemergt, wenn Schritt 0 läuft, sonst nähme ihn jedes Release vom Stand von `main` mit.
- Die Schemaversionen 17 (`ChannelObject`) und 8 (`DirectoryObject`) sind für dieses Vorhaben reserviert. Braucht eine andere Arbeit vorher ein Schema, etwa #183, muss der Vertrag unten zuerst angepasst werden.
- Gates vor jedem PR: `pnpm typecheck`, `pnpm lint`, `pnpm test`, `pnpm e2e` grün; `grep -rnE '[0-9]{6,}' src tests wrangler.jsonc .dev.vars.example` ohne neue Treffer außer Farbwerten. Große Zahlen als Produkt oder mit `_` schreiben.
- Öffentliches Repo: keine echten Namen, IDs oder Secrets. Doku, Commits, PRs deutsch, Bezeichner englisch. Commits: Gitmoji plus Conventional Commits mit Scope `changes`.
- Neue Logik als freie Funktionen mit schmalem Kontext, keine neuen Methoden der Vererbungskette außer dünnen Einstiegen. Keine Datei unter `src/channel*` über 2.000 Zeilen; `src/channel/admin.ts` hat 2.268 und kommt mit Task 0.0 wieder darunter. `…ForTest` nur in `src/channel/test-hooks.ts`.
- Webhook-Pfad synchron und ohne Netzwerk. Ein Scheduler: `nextWake()`.
- Stand lesen, ändern und Eintrag schreiben in **einer** `transactionSync`, kein `await` dazwischen.
- Fristen und Grenzen wörtlich: Einträge 90 Tage, Medien 30 Tage, Stände 100 MB je Kanal, höchstens 500 Einträge und 5 Dateien je Tick, höchstens 200 Einträge je Zurückholen, Seite 50 (höchstens 100).
- Nie in Verlauf, Antwort oder Log: Webhook-URL, Topfi-URLs und -Schlüssel, Link- und Twitch-Token, R2-Schlüssel.
- Oberfläche nach DESIGN.md, bei 1519 × 739 px genau eine Bildlaufleiste, nichts klebt zusätzlich.

## Review Focus

Fälle, die die Spec nur andeutet. Jeder hat einen Test in der genannten Task.

1. Eine gespeicherte Regel oder ein Alert enthält defektes JSON: Ändern und Löschen gehen weiter, der Rohstand wird aufbewahrt, Zurückholen meldet `nicht möglich` statt abzustürzen. (1.2, 2.2)
2. Zwei Personen holen gleichzeitig dasselbe zurück: Genau ein Vorgang gewinnt, der andere bekommt `409 plan_changed`, nichts entsteht doppelt. (2.4)
3. Eine Liste mit 5.000 Mitgliedern wird gelöscht und zurückgeholt: Keine Abfrage hat mehr als 100 Parameter, alle Mitglieder sind da. (1.5, 2.4)
4. Ein 80 Zeichen langer Alertname mit Emoji ist belegt: Der Zusatz „ wiederhergestellt“ passt in die Länge und zerschneidet kein Zeichen. (2.2)
5. Ein eingeladener, noch nicht autorisierter Kanal: Verlauf, Papierkorb und Medienvorschau im Dashboard funktionieren, obwohl `checkLink` dort immer `false` liefert. (0.2, 1.9)

## Schema 17 (Vertrag für alle Schritte)

Schritt 0 startet auf diesem Schema, Schritt 1 legt es an. **Deshalb steht es hier fest und darf sich nach dem Ausrollen von Schritt 0 nicht mehr ändern.** Codes stehen als Text ohne `CHECK`, neue Werte brauchen also kein neues Schema. Eine Abweichung in Schritt 1 heißt: neuer Rückfallstand zuerst.

Spalten ohne „NULL“ sind `NOT NULL` (die Primärschlüssel `seq` und `id` ohne eigene Angabe). Die Migration in 1.1 muss genau das Schema erzeugen, das `prepareSchema17ForTest()` in `src/channel/test-hooks.ts` anlegt, einschließlich der Indexnamen.

**`change_entry`:** `seq` INTEGER PRIMARY KEY AUTOINCREMENT · `at` INTEGER · `expires_at` INTEGER · `actor_kind` TEXT (`user`, `admin_token`, `system`, `unknown`) · `actor_id`, `actor_login`, `actor_role` TEXT NULL · `action` TEXT (auch `import`) · `origin` TEXT NULL (`rollback`, `restore`) · `reason` TEXT NULL (Code bei `system` und `unknown`) · `operation_id` TEXT NULL UNIQUE (für einmaliges Eintragen, auch für die Outbox in Schritt 4). Indizes `change_entry_expires` auf `expires_at` und `change_entry_at` auf (`at`, `seq`), weil nacherfasste und nachgereichte Einträge eine ältere Zeit tragen als ihre `seq`.

**`change_element`:** `id` INTEGER PRIMARY KEY · `seq` INTEGER · `element_kind`, `element_key`, `element_name` TEXT · `summary` TEXT (JSON) · `refs`, `removed` TEXT NULL (JSON) · `state_version` INTEGER NULL · `state_bytes` INTEGER DEFAULT 0 · `before` TEXT NULL · `after_print` TEXT NULL · `guarded` INTEGER DEFAULT 0 · `source_seq` INTEGER NULL (Quelleintrag beim Zurückholen). Indizes `change_element_seq` auf `seq`, `change_element_key` auf (`element_kind`, `element_key`, `seq`) und der Teilindex `change_element_evictable` auf `seq` für verdrängbare Stände (`guarded = 0` und `before` nicht null).

**Neue Spalten:** `media.trashed_at` INTEGER NULL, dazu an `rule` drei Spalten für den Vermerk zum Chat-Platz: `activation_state` TEXT NULL (`pending`, `failed`), `activation_revision` INTEGER NULL, `activation_operation` TEXT NULL (Kennung des Vorgangs). Der Vermerk gilt nur, solange `activation_revision` gleich `rule.revision` ist.

- `state_version` gesetzt und `before` null heißt „Stand nicht mehr vorhanden“; beim Anlegen sind beide null.
- Keine Fremdschlüssel mit Kaskade: Aufräumen löscht Elemente und Eintrag selbst in einer Transaktion.

**`kv`:** `revision_high_water` (ab Schritt 0, auch auf Schema 16), `change_state_bytes`, `change_guarded_bytes`, `change_purge_retry_at`, `suspension_actor`, `chat_activation_retry` (Liste aus `{ operation_id, attempt, next_at }`, je Vorgang eine Zeile). `kv` gehört nicht zum festen Vertrag, ältere Stände überlesen unbekannte Schlüssel.

**`DirectoryObject`:** steht heute auf Schema 7 (`profile_image_url`) und toleriert 7. Schema 8 ergänzt später (Schritt 4) nur die Tabelle `change_outbox`. Schritt 0 toleriert 8 und verweigert 9.

**Durchsicht, ob Schema 17 für alle Schritte reicht**

| Schritt | Braucht | Findet |
|---|---|---|
| 1 | Einträge mit mehreren Elementen, Schutz, Verdrängen, verlängerte Fristen, Papierkorb, einmaliges Nacherfassen mit alter Zeit und unbekannter Person | `change_element`, `guarded` mit Teilindex, `expires_at`, `trashed_at`, `operation_id`, Index (`at`, `seq`), `unknown` |
| 1, Import | ein Eintrag mit tausenden Elementen, darunter importierte ohne Stand; Ablehnen, wenn es nicht passt | je Element eine Zeile unter 8 MB, `before` null mit `after_print`, `state_bytes`, Index auf `seq`; `import` ist nur ein Text |
| 2, Import | Importiertes erkennen und entfernen, wenn unverändert; Zählerstand nach dem Import | Elemente desselben Eintrags mit `before` und `state_version` null, `after_print`; neuer Zählerstand in `summary` |
| 2 | Quelle des Zurückholens, konkrete Varianten, „seitdem geändert“, alte Stände, Vermerk je Vorgang und sichtbarer Fehlschlag | `source_seq`, `removed`, `after_print`, `state_version`, drei `activation_`-Spalten |
| 3 | ein Eintrag für viele Alerts und Regeln; „Spielt nichts“; Topfi ohne Ersatz | `change_element`; aus der Regel ableitbar; steht im JSON der Regel, keine Spalte |
| 4 | Outbox genau einmal mit alter Zeit, Filter nach Person und Zeit, beide Stände | `operation_id`, `at`, Spalten `actor_…`; der Filter nach Person liest den Zeitindex, ein eigener Index lohnt nicht |

Der Import verlangt also keine weitere Spalte. Nicht enthalten ist der R2-Schlüssel in `media_upload_reservation` für verwaiste Uploads (#183). Es braucht später ein eigenes Schema.

## Dateien

| Datei | Aufgabe |
|---|---|
| `src/shared/changes.ts` | Codes, Fristen, Grenzen, Antworttypen für Server und Dashboard |
| `src/channel/changes/context.ts` | `ChangeContext`: `sql`, `transaction(run)`, `readKv`, `writeKv` |
| `src/channel/changes/revision.ts` | Höchststand der Revision |
| `src/channel/changes/trash.ts` | Papierkorb und Medienstatus |
| `src/channel/changes/references.ts` | Verweise von Regeln und Alerts zählen und vergleichen |
| `src/channel/changes/authorize.ts` | zweite Berechtigungsprüfung |
| `src/channel/changes/actor.ts` | Person lesen und prüfen |
| `src/channel/changes/print.ts` | kanonisches JSON und Fingerabdruck |
| `src/channel/changes/state.ts` | Stand eines Elements lesen, `refs` und `removed` bilden |
| `src/channel/changes/record.ts` | Eintrag schreiben, Obergrenze, Fristen verlängern |
| `src/channel/changes/cleanup.ts` | Ablauf, endgültiges Löschen, nächste Fälligkeit |
| `src/channel/changes/list.ts` | Liste und Detail |
| `src/channel/changes/upgrade.ts` | alte Stände auf die aktuelle Version bringen |
| `src/channel/changes/merge.ts` | Varianten und Gewichte |
| `src/channel/changes/target.ts` | rein lesender Zielzustand |
| `src/channel/changes/plan.ts`, `apply.ts` | Prüfen, Anwenden |
| `src/channel/changes/chat-activation.ts` | Chat-Regeln einschalten oder aufgeben |
| `src/channel/config-import.ts` | Export und Import, aus `admin.ts` ausgelagert |
| `src/channel/changes/import.ts` | Stände vor dem Import sichern, Importiertes beim Zurückholen entfernen |
| `src/channel/lists.ts` | Listenfunktionen, aus `admin.ts` ausgelagert |
| `src/channel-request.ts` | einziger Weg, der Requests an das `ChannelObject` baut |
| `src/changes-api.ts` | Worker-Routen für Verlauf, Zurückholen, Leeren |
| `src/dashboard/changes/` | Bereich „Änderungen“: `ChangesSection.tsx`, `ChangeList.tsx`, `ChangeDetail.tsx`, `RestoreReview.tsx`, `change-text.ts` |
| `src/dashboard/sections/MediaTrash.tsx` | Karte „Papierkorb“ in der Mediathek |

## Reihenfolge und Parallelität

| Schritt | Reihenfolge | Parallel möglich |
|---|---|---|
| 0 | 0.0 → 0.1 → 0.2 → 0.3 → 0.4 → 0.5 | nichts, die Tasks teilen sich `src/index.ts` und `admin.ts` |
| 1 | 1.1 → 1.2 und 1.3 → 1.5a (Auslagern) → 1.4 → 1.5 → 1.6 → 1.7 → 1.8 → 1.9 → 1.10 | 1.2 mit 1.3 |
| 2 | Server: 2.1 und 2.2 → 2.3 → 2.4 → 2.5 → 2.6. Oberfläche: 2.7 → 2.8 → 2.9. Zuletzt 2.10 | 2.1 mit 2.2; 2.7 neben 2.3; 2.8 neben 2.4 bis 2.6 |

Parallele Tasks laufen in eigenen Worktrees. `src/channel/admin.ts` und `src/index.ts` sind Engpässe: Zwei Tasks, die dieselbe der beiden ändern, laufen nacheinander.

Jede Task folgt demselben Ablauf; die Schritte unten nennen nur den Inhalt. Einzeltest im Worker: `pnpm build && pnpm exec vitest run --config vitest.worker.config.ts <datei>`, im Dashboard `pnpm exec vitest run --config vitest.dashboard.config.ts <datei>`. Der neue Test muss **vor** der Umsetzung aus dem erwarteten Grund rot sein, danach grün; vor dem Commit zusätzlich `pnpm typecheck` und `pnpm lint`.

---

# Lieferschritt 0: Rückfallstand

Branch `feat/verlauf-rueckfallstand`. Auf Schema 16 ändert sich für Nutzer nichts, außer dass ein Medium in Löschung sofort `404` liefert.

### Task 0.0: Export und Import auslagern

**Modell:** sonnet

**Files:**
- Create: `src/channel/config-import.ts`
- Modify: `src/channel/admin.ts` (`buildExport`, `applyImport`, `ImportAbort`, `RULE_EXPORT_KEYS`), AGENTS.md (Landkarte: `config-transfer.ts`, `config-import.ts`)
- Test: keine neuen; `tests/worker/config-transfer.test.ts` bleibt unverändert grün

**Interfaces:**
- Produces: `buildExport(ctx: ConfigTransferContext): TransferResult`, `applyImport(ctx, body, allowMissing): TransferResult`. `ConfigTransferContext` nennt nur, was beide brauchen: `sql`, Transaktion, `readKv`/`writeKv`, Regeln und Webhook-Ziele lesen, die Prüfungen für Alert-Dokument und Verweise, Einstellungen speichern, Sub-Abdeckung anwenden sowie die Nacharbeiten (Cache, EventSub, Chat-Revision, Zähler senden, Wecker).

- [ ] Verschieben, ohne Verhalten, Reihenfolge oder Fehlertexte zu ändern. `exportConfig` und `importConfig` bleiben als dünne RPC-Einstiege in `admin.ts`. Die reinen Helfer in `config-transfer.ts` bleiben dort.
- [ ] Prüfen: `src/channel/admin.ts` hat höchstens 1.950 Zeilen, damit die folgenden Tasks Platz haben. Gewählt ist der Import, weil er als einziger Block allein genügt (rund 345 Zeilen, Listen nur 170), gut getestet ist und in 0.1, 0.3 und 1.6 ohnehin geändert wird.
- [ ] Eigener Commit, damit der Diff allein prüfbar ist: `♻️ refactor(admin): Export und Import auslagern`

### Task 0.1: Schema 17 tolerieren, Löschsperre, Papierkorb

**Modell:** opus · **Abhängig von:** 0.0

**Files:**
- Create: `src/channel/changes/context.ts`, `src/channel/changes/trash.ts`
- Modify: `src/channel/schema.ts` (Toleranz 17, Kommentar), `src/directory.ts` (`DIRECTORY_SCHEMA_TOLERATED_VERSION` von 7 auf 8, Kommentar: toleriert wird die ungelesene Tabelle `change_outbox`; die Prüfung in `runMigrations` gibt es schon), `src/channel/config-import.ts` (`applyImport`), `src/channel/admin.ts` (`deleteRule`, `deleteAlert`, `deleteMedia`, `deleteList`, `deleteCounter`), `src/channel/test-hooks.ts`, `src/dashboard/data/api.ts` (`displayError`)
- Test: `tests/worker/changes-fallback.test.ts` (neu), `tests/worker/channel.test.ts` („still rejects versions above the tolerated one“ prüft jetzt 18), `tests/worker/directory.test.ts` („still rejects a stored schema above 7“ prüft jetzt 9), `tests/worker/config-transfer.test.ts`

**Interfaces:**
- Produces: `ChangeContext`; `runsOnNewerSchema(ctx: ChangeContext): boolean` (gespeicherte Version größer als `SCHEMA_VERSION`, erlischt also in Schritt 1 von selbst); `hasMediaTrash(ctx): boolean` (gespeicherte Version ≥ 17); `trashMedia(ctx, id: number, now: number): void`; Testhilfe `prepareSchema17ForTest()`, die genau das Schema 17 von oben herstellt.
- Fehlercode `delete_locked`, HTTP 503.

- [ ] Tests schreiben:
  - „startet auf Schema 17, ohne zu migrieren“: Version bleibt 17, Alert speichern, Regel speichern und ein Test-Ereignis funktionieren.
  - „verweigert Schema 18“ und „Directory startet auf 8 mit vorhandener `change_outbox`, ohne die Version zu ändern, und verweigert 9“.
  - „legt Medien auf Schema 17 in den Papierkorb“: 204, R2-Objekt noch da, `pending_deletion` 1, `trashed_at` gesetzt, zählt in `usage`, zweites Löschen `409 media_delete_pending`.
  - „löscht auf Schema 17 nichts endgültig“: Nach einem Alarm-Tick 31 Tage später sind Zeile und R2-Objekt noch da.
  - „sperrt Löschen von Alert, Regel, Liste, Zähler auf Schema 17“: `503 delete_locked`, Datensätze unverändert. Auf Schema 16 löschen alle vier wie bisher.
  - „sperrt den Import auf Schema 17“: `POST /admin/c/<id>/import` antwortet `503 delete_locked`, auch mit `allow_missing=1` und auch bei ungültigem Inhalt; Alerts, Regeln, Listen, Zähler, Einstellungen und Stimme unverändert. Der Export geht weiter. Auf Schema 16 importiert er wie bisher.
- [ ] Umsetzen. Die Sperre steht vor jeder anderen Prüfung der vier Löschwege und des Imports. Der Zählerweg läuft über RPC; `src/index.ts` bildet `delete_locked` auf 503 ab. Text im Dashboard siehe 0.4.
- [ ] Commit: `✨ feat(changes): Start auf Schema 17 mit Papierkorb und Löschsperre`

### Task 0.2: Medienabruf prüft den Status

**Modell:** sonnet · **Abhängig von:** 0.1

**Files:**
- Modify: `src/channel/base.ts` (`checkLink`, Zeile 145), `src/channel/changes/trash.ts`, `src/index.ts` (`handleMediaGate`, `ChannelRpc`)
- Test: `tests/worker/media.test.ts`, `tests/worker/index.test.ts`

**Interfaces:**
- Produces: `checkLink(channelId, role, generation, mediaKey?: string): boolean` (vierter Parameter optional, übrige Aufrufer unverändert); RPC `mediaIsServable(key: string): boolean`; `isServableMedia(ctx, key): boolean` in `trash.ts`.

- [ ] Tests schreiben:
  - „Overlay-Link liefert ein Medium in Löschung nicht mehr“: vorher 200, danach 404, auch für einen Range-Abruf.
  - „Session-Abruf ebenso“, einschließlich eines eingeladenen Kanals, in dem vorhandene Medien weiter 200 liefern (Review Focus 5).
  - „`default/` und `tts/` brauchen keine Medienzeile“: beide Wege weiter 200.
  - „ein Schlüssel `c/…` ohne Zeile liefert 404“.
  - „Overlay-Abruf braucht genau einen Aufruf des `ChannelObject`“.
- [ ] Umsetzen. Nur Schlüssel unter `c/` prüfen, über den eindeutigen `r2_key`. `Cache-Control` in `src/media.ts` bleibt. Bestehende Tests, die `c/…`-Objekte ohne Medienzeile abrufen, bekommen eine Zeile.
- [ ] Commit: `🔒 fix(media): Abruf prüft den Löschstatus`

### Task 0.3: Höchststand der Revision, Rücknahme einer Chat-Regel

**Modell:** sonnet · **Abhängig von:** 0.1

**Files:**
- Create: `src/channel/changes/revision.ts`, `src/channel-request.ts`
- Modify: `src/channel/admin.ts` (`deleteRule`, `deleteAlert`, `deleteList`), `src/channel/config-import.ts`, `src/index.ts` (Upload-Weiterleitung, Regel-Schreibweg, `readChatRule`, `rollbackChatRuleWrite`, allgemeiner Weg)
- Test: `tests/worker/changes-fallback.test.ts`, `tests/worker/index.test.ts`

**Interfaces:**
- Produces: `raiseRevisionHighWater(ctx, revision: number): void`, `nextRestoredRevision(ctx): number` (Höchststand + 1, hebt ihn; erst in Schritt 2 benutzt); `channelRequest(path: string, source: Request | null, options): Request`, das zuerst **alle** eingehenden `x-alertwerk-*`-Header entfernt und dann `x-alertwerk-actor-id` (Wiederholung) oder `x-alertwerk-origin: rollback` setzt. Schritt 1 ergänzt dort die Person.

- [ ] Tests schreiben:
  - „Löschen hebt den Höchststand auf die Revision des Datensatzes, nie darunter“, für Alert, Regel, Liste, auch auf Schema 16; in derselben Transaktion (Fehler beim Löschen lässt ihn unverändert).
  - „ein Import hebt ihn auf die höchste Revision aller ersetzten Alerts, Regeln und Listen“; ein abgelehnter oder abgebrochener Import lässt ihn unverändert. Sonst ändert sich am Import nichts.
  - „ein vom Client gesetzter `x-alertwerk-origin` wirkt nicht“: Auf Schema 17 bleibt die Regel trotz Header gesperrt, auf allen vier Wegen.
  - „eine neu angelegte Chat-Regel ohne Chat-Platz wird auch auf Schema 17 zurückgenommen“: Antwort `409` mit `chat_capacity`, Regel weg.
- [ ] Umsetzen. Die Löschsperre lässt allein die interne Rücknahme durch. Sonst bliebe eine Regel stehen, die der Worker als abgelehnt meldet.
- [ ] Commit: `✨ feat(changes): Revisions-Höchststand und bereinigte interne Header`

### Task 0.4: Verweise im Rückfall schützen

**Modell:** opus · **Abhängig von:** 0.3

**Files:**
- Create: `src/channel/changes/references.ts`
- Modify: `src/channel/admin.ts` (`updateRule`, `updateAlert`)
- Test: `tests/worker/changes-fallback.test.ts`

**Interfaces:**
- Produces: `ruleReferences(rule)` und `alertReferences(doc)`: Anzahl je Art und ID (`alert`, `fallback_alert`, `list`, `counter` bzw. `media` aus Ebenen, Ton und Medienliste); `losesReferences(before, after): boolean`, wahr, sobald eine Anzahl sinkt. Schritt 1 nutzt beides für `refs`.

- [ ] Tests schreiben, alle auf Schema 17:
  - „Alert-Variante entfernen, Alert in einer Variante austauschen, eine von zwei Varianten desselben Alerts entfernen, Topfi-Ersatz ändern“: je `503 delete_locked`, Regel unverändert.
  - „Liste aus einer Bedingung oder Zähler aus einer Aktion entfernen“ und „Medium aus Medienliste, Ebene oder Ton eines Alerts entfernen“: ebenso.
  - „erlaubt bleiben“: Variante hinzufügen, Gewichte, Name, Text, Schalter, übrige Bedingungen, Webhook- und Chat-Aktionen, Reihenfolge; beim Alert Name, Texte, Dauer, Animation, zusätzliches Medium.
  - „die interne Rücknahme einer geänderten Chat-Regel geht durch“, auch wenn sie dabei einen Verweis entfernt.
  - „auf Schema 16 ist nichts davon gesperrt“.
- [ ] Umsetzen. Verglichen wird erst nach der normalen Prüfung, damit bekannte Fehler ihre Meldung behalten. Geprüfte übrige Wege: Szenenhintergrund und Topfi-Vorschaubild sind einzelne, leicht neu gesetzte Verweise und bleiben erlaubt; Webhook-Ziele sind nie zurückholbar; Listenmitglieder und Zählerstände sind keine Verweise; der Import ist schon ganz gesperrt (0.1). Der Dashboard-Text aus 0.1 lautet: „Löschen und Entfernen ist vorübergehend gesperrt. Bitte später erneut versuchen.“
- [ ] Commit: `✨ feat(changes): Verweise im Rückfall schützen`

### Task 0.5: Abschluss Schritt 0

**Modell:** sonnet · **Abhängig von:** 0.0 bis 0.4

- [ ] Test „Rückfall-Zustand“: Kanal auf Schema 17 mit einem gelöschten Alert im Verlauf, dessen aktivem Video und einem zweiten Video ohne jeden Verweis. Beide Videos löschen, Alert und Regel zu löschen, eine Variante zu entfernen und zu importieren versuchen. Danach: beide Videos im Papierkorb und in R2, Alert, Regel und Variante da, Verlaufszeilen unberührt (Hälfte von K8).
- [ ] `docs/designs/alertwerk-spec.md` 3.4 (Medien löschen), 9 (Import) und AGENTS.md (Landkarte: `src/channel/changes/`, `src/channel-request.ts`) nachziehen.
- [ ] Alle Gates laufen lassen, keine Datei unter `src/channel*` über 2.000 Zeilen, PR mit „Teil von #180“ öffnen; Konzept und Plan sind darin enthalten. Danach unabhängige Durchsicht des Branches.

### Freigabe Schritt 0 (Menschen)

**Vor dem Release:** CI auf `main` grün; kein Stream nutzt gerade das Overlay. Eine Testinstanz ist für diesen Schritt nicht nötig: Das Schema bleibt unverändert, der Rückweg ist ein erneuter Deploy des Ausgangs-Tags.
**Ausgangs-Tag:** Vor dem Release von Schritt 0 setzt ein Mensch einen reinen Git-Tag `vX.Y.Z` ohne Release auf den Commit, der gerade in Produktion läuft. Welcher das ist, stellt der Mensch fest. Der Commit muss auf `main` liegen und dort eine grüne CI haben, sonst lehnt der Release-Workflow den Rückweg ab.
**Release:** eigenes Release mit eigenem Tag für Schritt 0.
**Nach dem Deploy:** `/health` grün. In der Produktion: Overlay verbindet sich neu, ein Test-Alert spielt Video und Ton, die Mediathek zeigt Vorschauen, eine Sprachausgabe ist zu hören. Ein kleines Testmedium hochladen, im Overlay sehen und löschen. Hakt etwas, sofort den Rückweg gehen. Erst wenn alles davon klappt, wird Schritt 1 gemergt und veröffentlicht.
**Rückweg:** `gh workflow run release.yml -f tag=<Ausgangs-Tag>`, nur durch Menschen und nur, wenn kein Stream läuft. Beide Schemas sind unverändert (16 und 7).

---

# Lieferschritt 1: Schutz

Branch `feat/verlauf-aufzeichnen`, abgezweigt von `main` mit Schritt 0. PR mit „Teil von #180“.

### Task 1.1: Migration auf Schema 17

**Modell:** opus

**Files:**
- Create: `src/shared/changes.ts`
- Modify: `src/channel/schema.ts` (`SCHEMA_VERSION = 17`, Migration 17), `src/channel/test-hooks.ts`
- Test: `tests/worker/changes-schema.test.ts` (neu), `tests/worker/changes-fallback.test.ts`, `tests/worker/config-transfer.test.ts`

**Interfaces:**
- Produces in `src/shared/changes.ts`: `CHANGE_RETENTION_MS`, `MEDIA_TRASH_RETENTION_MS`, `CHANGE_STATE_LIMIT_BYTES` (100 × 1024 × 1024), `RESTORE_ENTRY_LIMIT` (200); Typen `ChangeActorKind`, `ChangeActorRole` (`owner`, `manager`, `admin`), `ChangeAction` (`create`, `update`, `delete`, `restore`, `reorder`, `reset`, `rotate`, `purge`, `suspend`, `resume`, `authorize`, `migrate`, `import`), `ChangeElementKind` (`alert`, `rule`, `rule_order`, `list`, `list_members`, `counter`, `settings`, `topfi_secret`, `media`, `webhook_target`, `link`, `channel`, `oauth`, `migration`).

- [ ] Tests schreiben:
  - „Migration 16 → 17 erzeugt genau das Schema aus `prepareSchema17ForTest`“: Spalten, Indizes und Vorgaben gleich.
  - „behält alle Alerts, Regeln, Listen, Medien und Einstellungen“.
  - „bricht die Migration ab, bleibt Version 16 vollständig“.
  - „ein von Schritt 0 hinterlassener Stand startet“: Schema 17 mit Papierkorb-Medium und Höchststand; beides bleibt, die Löschsperre ist aus.
- [ ] Umsetzen. Das Schema der Testhilfe aus 0.1 bleibt unverändert, es ist die Referenz. Die Testhilfe selbst wird wiederholbar: Auf einem Kanal, der schon auf 17 steht, tut sie nichts. Der Schemavergleich braucht deshalb einen Kanal, der vor der Migration auf Stand 16 zurückgesetzt ist. Migration 17 schreibt keinen Verlaufseintrag; künftige Migrationen, die Regeln oder Einstellungen ändern, schreiben einen Sammeleintrag (`migrate`), das steht als Kommentar an `MIGRATIONS`.
- [ ] Rückfall-Tests anpassen: Mit `SCHEMA_VERSION = 17` erlischt die Sperre auf 17. Die Sperrtests in `changes-fallback.test.ts` und der Importtest in `config-transfer.test.ts` simulieren dann ein Schema oberhalb der eigenen Version (gespeicherte Version auf `SCHEMA_VERSION + 1`, ohne das Objekt neu zu starten, denn beim Start lehnt es sie ab). Sie entfallen nicht ersatzlos.
- [ ] Commit: `✨ feat(changes): Schema 17 mit Verlaufstabellen`

### Task 1.2: Aufzeichnen

**Modell:** opus · **Abhängig von:** 1.1

**Files:**
- Create: `src/channel/changes/print.ts`, `state.ts`, `record.ts`
- Test: `tests/worker/changes-record.test.ts` (neu)

**Interfaces:**
- Produces:
  - `contentPrint(value: unknown): string`: kanonisches JSON (Schlüssel sortiert) und eine synchrone Prüfsumme mit mindestens 100 Bit. Web Crypto ist nur asynchron und in der Transaktion nicht nutzbar; `nodejs_compat` ist nicht gesetzt. Die Prüfsumme erkennt Änderungen, sie ist kein Schutz.
  - `readElementState(ctx, kind, key): ElementState | null` mit `{ key, name, row, print }`. `row` enthält alle Spalten laut Spec 3.1, ohne `media_last_id`/`media_next_id`; `print` ohne `id`, `position`, `revision`, Zeitstempel, bei Zählern auch ohne `value`.
  - `ruleRemoved(before, after | null): RemovedVariant[]` mit `{ index, weight_pct, actions, alert_record_ids }` und Ersatz-Alerts als `{ fallback_alert_record_id, path }`.
  - `refs` entsteht aus `ruleReferences`/`alertReferences` (0.4), ergänzt um `record_id`. Beide liefern eine verschachtelte `Map` (Art → Ziel → Anzahl) oder `null`. `refs` braucht deshalb eine eigene Umwandlung mit `record_id` laut Konzept; eine `Map` wird durch `JSON.stringify` zu `{}`. `null` (Stand unlesbar) wird ausdrücklich behandelt und nicht als „keine Verweise“ gelesen.
  - `recordChange(ctx, input: ChangeInput): number` (`seq`), nur innerhalb einer Transaktion. `ChangeInput`: `actor`, `action`, `now`, `origin?`, `reason?`, `operationId?`, `elements: Iterable<ElementChange>` (Stände werden einzeln gelesen und geschrieben, nie alle zugleich im Speicher gehalten); je Element `kind`, `key`, `name`, `before | null`, `after | null`, `summary`, `guarded`, `sourceSeq?`.
  - `class ChangeLogError` mit `code: "change_log_failed" | "change_history_full"`; `changeErrorResponse(error): Response | null` (500 bzw. 409).

- [ ] Tests schreiben:
  - „speichert nur den Stand davor“ und „beim Anlegen keinen“.
  - „der Fingerabdruck ändert sich nicht durch Umsortieren, Revision oder Schlüsselreihenfolge, aber durch jedes inhaltliche Feld“.
  - „`removed` nennt jede weggefallene Variante einzeln“: derselbe Alert in zwei Varianten mit 20 % und 30 % und verschiedenen Zusatzaktionen; geänderte Zusatzaktionen zählen, reine Gewichtsänderungen nicht; beim Löschen der Regel alle Varianten mit Alert.
  - „Verweise stehen mit `record_id` in `refs`“, auch wenn die ID später neu vergeben wird.
  - „über der Obergrenze verlieren die ältesten ungeschützten Stände ihren Inhalt“, geschützte nie (K26); beide Summen in `kv` stimmen danach mit den Tabellen überein.
  - „reicht der Platz für Geschütztes nicht, wird abgelehnt“: `change_history_full`, nichts geändert; ein Vorgang ohne geschützten Stand geht weiter, notfalls ohne Stand.
  - „mit `origin = rollback` wird kein Stand gespeichert und keine Obergrenze geprüft“: gelingt auch, wenn der geschützte Platz voll ist.
  - „defektes JSON wird roh aufbewahrt“ (Review Focus 1).
  - „Verlängern“: Wird ein Alert gelöscht, laufen alle Einträge, deren `removed` ihn nennt, samt Einträgen gelöschter Listen und Zähler aus deren Regelstand, nicht vor dem Alert-Eintrag ab.
- [ ] Umsetzen. `guarded` ist gesetzt bei jeder Löschung mit Stand und bei jedem Regelstand mit `removed`. Die Obergrenze ist im Kontext überschreibbar, damit Tests keine 100 MB schreiben. Verdrängen geht vom ältesten Eintrag aus und stoppt, sobald der Platz reicht.
- [ ] Commit: `✨ feat(changes): Änderungen mit vorherigem Stand aufzeichnen`

### Task 1.3: Person durchreichen

**Modell:** opus · **Abhängig von:** 1.1 · **Parallel zu:** 1.2

**Files:**
- Create: `src/channel/changes/actor.ts`, `tests/worker/actor.ts` (Testhilfe `actorHeaders(role?)`, `testActor`)
- Modify: `src/channel-request.ts`, `src/index.ts`, `src/channel/admin.ts` (Eingang `handleRulesCrud`), die RPC-Methoden unten, betroffene Worker-Tests
- Test: `tests/worker/changes-actor.test.ts` (neu)

**Interfaces:**
- Produces: `ChangeActor = { kind, id, login, role }`; `actorFromHeaders(headers): ChangeActor | null`; `isChangeActor(value): value is ChangeActor`; `systemActor: ChangeActor`. Header `x-alertwerk-actor-kind`, `-id`, `-login`, `-role`.
- Letzter Pflichtparameter `actor: ChangeActor` bei: `addWebhookTarget`, `deleteWebhookTarget`, `createCounter`, `updateCounter`, `patchCounter`, `resetCounter`, `deleteCounter`, `rotateLink`, `setTopfiSecret`, `removeTopfiSecret`, `storeUserToken`, `setSuspended`, `importConfig`.
- Fehlercode `actor_missing`, HTTP 500.

- [ ] Tests schreiben:
  - „ohne gültige Person wird auf keinem schreibenden Weg geschrieben“: jede Route und RPC-Methode, `500 actor_missing`, Datensatz unverändert. Lesen, Regelprüfung, Vorhören und Wiederholen bleiben ohne Person möglich.
  - „gefälschte Header ändern die Person nicht“, auf Regel-Schreibweg, Upload, allgemeinem Weg und Wiederholung (K15).
  - „Besitzer, Manager, Super-Admin und Admin-Token kommen mit richtiger Art und Rolle an“.
- [ ] Umsetzen. Die Person entsteht nur aus `currentSession` und `authorize`; beim Admin-Token `admin_token` ohne ID. Autorisieren mit Twitch trägt den Besitzer. `handleRulesCrud` prüft an **einer** Stelle vor der Verteilung.
- [ ] Die direkten `fetch`-Aufrufe am `ChannelObject` in `tests/worker` (rund 370 Zeilen, vor allem `channel.test.ts`), soweit sie schreiben, bekommen die Header über die Testhilfe. Ebenso der letzte Parameter der RPC-Aufrufe. Kein Ersatzwert unter `TEST_MODE`, er würde genau den Fehler verdecken, den die Prüfung finden soll.
- [ ] Commit: `✨ feat(changes): handelnde Person bis ins ChannelObject`

### Task 1.4: Alerts, Regeln und Reihenfolge

**Modell:** opus · **Abhängig von:** 1.2, 1.3, 1.5a

**Files:**
- Modify: `src/channel/admin.ts` (`createRule`, `updateRule`, `deleteRule`, `reorderRules`, `createAlert`, `updateAlert`, `deleteAlert`), `src/channel/changes/state.ts`
- Test: `tests/worker/changes-rules-alerts.test.ts` (neu)

**Interfaces:**
- Consumes: `readElementState`, `recordChange`, `raiseRevisionHighWater`.
- `rule_order`: Schlüssel ist der Ereignistyp, Stand die Liste der `record_id` in Reihenfolge.

- [ ] Tests schreiben:
  - „jede der sieben Aktionen erzeugt genau einen Eintrag mit Person und Rolle“, auch Speichern ohne Unterschied.
  - „scheitert der Eintrag, ist nichts geändert, und die Meldung lautet nicht `alert_name_exists`“ (K16); ein wirklich belegter Name meldet das weiterhin.
  - „Entfernen einer Variante ist geschützt und nennt sie in `removed`“.
  - „Varianten an Tag 0 entfernt, Alert an Tag 80 gelöscht: Der Regelstand läuft mit dem Alert-Stand ab“ (Teil von K7).
  - „Rücknahme einer Chat-Regel“: beide Einträge dieselbe Person, der zweite mit `origin = rollback`. Bei vollem geschütztem Platz und nach dem Schreiben gescheitertem `commitChatSlotReservation`: Anlegen und Ändern werden vollständig zurückgenommen, Antwort `409` mit `chat_capacity`.
- [ ] Umsetzen. Der Eintrag entsteht in der Transaktion von `applySubscriptionCoverageChange`. Verschobene Nachbarregeln sind keine eigenen Elemente. `rowsWritten`-Budget: höchstens 10 zusätzliche Zeilen je Einzeländerung (gemessen: Eintrag 5, Element 3 bis 4, je Summe in `kv` 1), im Test festhalten.
- [ ] Commit: `✨ feat(changes): Alerts und Regeln protokollieren`

### Task 1.5: Listen, Zähler, Einstellungen, Geheimnisse, Links

**Modell:** sonnet · **Abhängig von:** 1.2, 1.3; ohne 1.5a auch 1.4

**Files:**
- Create: `src/channel/lists.ts`
- Modify: `src/channel/admin.ts`, `src/channel/stage.ts` (Zähler durch Ereignis, Zeile 457), `src/channel/topfi.ts` (91–126), `src/channel.ts` (`rotateLink`), `src/channel/base.ts` (`storeUserToken`, `invalidateStoredUserToken`), `src/channel/eventsub.ts` (`onRevocation`, `resume`, `completeSuspensionCleanup`)
- Test: `tests/worker/changes-config.test.ts` (neu)

**1.5a, zuerst und als eigener Commit:** `createList` bis `deleteListMember` (Zeilen 1297–1466, vor Task 0.0) unverändert als freie Funktionen nach `src/channel/lists.ts`. Kein Verhalten ändert sich, vorhandene Tests bleiben unberührt grün. Grund ist die Grenze von 2.000 Zeilen.

- [ ] Tests schreiben:
  - „Listenmitglieder: ein Eintrag je Aufruf, nur Betroffene, bei vorhandenen der alte Wert“; Löschen einer Liste mit 5.000 Mitgliedern speichert alle in einem Stand unter 8 MB (Review Focus 3).
  - „`PUT /config` nennt nur geänderte Gruppen“: Szene, Hintergrund, Zeitzone, Follow-Welle, Geschenk-Filter, Sperrbegriffe, Grenzen für Warteschlange und Chat (`queue_max`, `chat_global_cap_per_min`), je ein Element. Neue Schlüssel in `config` ohne Gruppe lassen einen Test scheitern.
  - „Zähler: anlegen, ändern, auf 0 setzen, löschen; Hochzählen durch Ereignisse nicht; automatisches Anlegen als System“.
  - „Stimme und Topfi-Einstellungen“ über `PUT /voices` und `PUT /topfi`: genau ein Eintrag mit vollständigem Stand davor (Stimme; Platzierung, Untertitel, Vorschaubild, Schalter); abgelehnte Eingaben erzeugen keinen.
  - „Topfi-Zugangsdaten, Webhook-Ziele, Links: Eintrag ohne Geheimnis“ (K18, Tabellen): Suche nach den Testgeheimnissen in allen Spalten beider Tabellen ist leer.
  - „Sperren und Freigeben: genau ein Eintrag mit der auslösenden Person, auch wenn der Alarm die Sperre fertigstellt“.
  - „Verlust der Autorisierung: ein System-Eintrag mit Grund“, auf beiden Wegen (Token-Prüfung und Widerruf).
- [ ] Umsetzen. `suspension_actor` hält die Person, bis der Zustand umgelegt ist; `operation_id` verhindert den zweiten Eintrag. Verschlüsselte Aktionen schreiben in der Transaktion nach dem letzten `await`. Der breite `catch` in `addWebhookTarget` darf `ChangeLogError` nicht verschlucken.
- [ ] Commits: `♻️ refactor(lists): Listenfunktionen auslagern`, danach `✨ feat(changes): übrige Konfiguration protokollieren`

### Task 1.6: Import sichern

**Modell:** opus · **Abhängig von:** 1.4, 1.5

**Files:**
- Create: `src/channel/changes/import.ts`
- Modify: `src/channel/config-import.ts`, `src/channel/admin.ts` (`updateSettingsConfig`: Prüfen und Schreiben vom Aufzeichnen trennen), `src/index.ts` (Person an `importConfig`)
- Test: `tests/worker/changes-import.test.ts` (neu)

**Interfaces:**
- Produces: `importElements(ctx, before, after): Iterable<ElementChange>`: ersetzte Datensätze mit Stand, geänderte Zähler, Einstellungsgruppen, Stimme und Mitglieder der Blockliste mit altem Stand, importierte Datensätze mit `before` null und `after_print`. Bei Zählern steht der importierte Stand in `summary`.

- [ ] Tests schreiben, über die Admin-Route:
  - „genau ein Eintrag `import` mit allen vorherigen Ständen“, auch „Sonst“-Regeln und Blockliste; kein zusätzlicher Eintrag aus dem Speichern der Einstellungen.
  - „Person“: mit Bearer-Token `admin_token`, mit Session eines Super-Admins `user` mit Rolle `admin`.
  - „passt die Sicherung nicht, wird abgelehnt“: `409 change_history_full`, Kanal byte-gleich, keine Rundsendung an Overlays. Ungeschützte Stände werden vorher verdrängt.
  - „jede Ablehnung“ (`validation_failed`, `missing_references`, `channel_busy`) und jeder Abbruch in der Transaktion hinterlassen keinen Eintrag.
  - „importierte Datensätze bekommen Höchststand + 1“: Ein Editor mit alter ID und jeder alten Revision bekommt einen Konflikt statt einen fremden Alert zu überschreiben.
  - „vorher entfernte Varianten laufen mit den ersetzten Alerts ab“ (wie beim Löschen).
  - „100 Alerts, 100 Listen und eine Liste mit 5.000 Mitgliedern“: keine Zeile über 8 MB, keine Abfrage über 100 Parameter.
- [ ] Umsetzen. Die Größe wird vor dem ersten Löschen per SQL geschätzt und beim Schreiben genau geprüft. Alles ist `guarded`. Webhook-Ziele, Medien und Topfi ändert der Import nicht, sie fehlen im Eintrag.
- [ ] Commit: `✨ feat(changes): Import mit vorherigem Stand sichern`

### Task 1.7: Medien

**Modell:** sonnet · **Abhängig von:** 1.6 (gleiche Dateien)

**Files:**
- Modify: `src/channel/admin.ts` (`createMedia`, `updateMedia`, `deleteMedia`), `src/channel.ts` (Konstruktor), `src/channel/changes/trash.ts`, `src/channel/media-usage.ts`, `src/shared/media-limits.ts` (`MediaUsage.trashed: { count, bytes }`), `src/dashboard/sections/MediaUsage.tsx`
- Test: `tests/worker/upload.test.ts`, `tests/worker/changes-media.test.ts` (neu), `tests/dashboard/media-section.test.tsx`

**Interfaces:**
- Produces: `recordFallbackTrash(ctx, now): number` (Zahl nacherfasster Medien). Kennung je Löschung: `operation_id` = `media-trash:<id>:<trashed_at>`, auch beim normalen Löschen.

- [ ] Tests schreiben:
  - „im Rückfall gelöschte Medien werden nacherfasst“: Start auf vorhandenem Schema 17, je Medium ein Eintrag `delete` mit `at` = `trashed_at`, `actor_kind = unknown`, `reason = fallback`; ein zweiter und dritter Start ändern nichts; normal gelöschte bekommen keinen zweiten. Gelingt auch bei vollem geschütztem Platz, das Objekt startet immer.
  - „Löschen legt in den Papierkorb“: 204, R2 bleibt, zählt weiter, fehlt in Mediathek, Validierung und Medienwahl (K25, erster Teil); auch wenn R2 nicht erreichbar ist.
  - „Upload prüft die Person vor dem R2-Put“: Ohne Person liegt kein Objekt in R2.
  - „Upload scheitert nie an der Obergrenze des Verlaufs“.
  - „Abbruch nach dem Put, vor und nach dem Commit“: nie eine Medienzeile ohne Eintrag oder umgekehrt; Zahl verwaister Dateien wie ohne Verlauf (K9, Teil R2).
  - „die Belegung rät bei vollem Papierkorb nicht zum Löschen“: `usage.deleting` zählt nur Medien ohne `trashed_at`; Text „12 davon im Papierkorb (140 MB)“ und bei „voll“ der Hinweis auf „Endgültig löschen“ im Papierkorb, für Manager der Hinweis, dass der Besitzer es kann.
- [ ] Umsetzen. Das Nacherfassen läuft bei jedem Start synchron nach `runMigrations`, unabhängig davon, ob migriert wurde, und vor `nextWake`. `503 media_delete_failed` entfällt. Der zweistufige Weg in `deleteMediaObject` wandert in das Aufräumen (1.8).
- [ ] Commit: `✨ feat(media): Papierkorb statt sofortigem Löschen`

### Task 1.8: Fristen und Aufräumen

**Modell:** opus · **Abhängig von:** 1.7

**Files:**
- Create: `src/channel/changes/cleanup.ts`
- Modify: `src/channel.ts` (`alarmTick`, `nextWake`, `trimRows`), `src/channel/eventsub.ts` (`completeSuspensionCleanup`: heute `deleteAlarm`)
- Test: `tests/worker/changes-cleanup.test.ts` (neu)

**Interfaces:**
- Produces: `trimChanges(ctx, now, limit = 500): number`; `purgeDueMedia(ctx, bucket, now, limit = 5): Promise<void>`; `nextChangeDueAt(ctx, now): number | null`.

- [ ] Tests schreiben:
  - „nach 30 Tagen: erst `trashed_at` leeren, dann R2, dann Zeile, mit System-Eintrag `purge`“; Abbruch nach jedem Teilschritt wird beim nächsten Lauf beendet.
  - „R2-Fehler wird später erfolgreich wiederholt, frühestens zur nächsten stündlichen Aufräumzeit“ (K25, zweiter Teil), ohne Alarm-Dauerschleife; vorzeitig Geleertes ist sofort fällig.
  - „nach 90 Tagen sind Eintrag und Elemente weg, die Summen in `kv` stimmen“ (Serverteil von K13); verlängerte Einträge bleiben.
  - „höchstens 500 Einträge und 5 Dateien je Tick, der Rest folgt“.
  - „gesperrter Kanal: Fristen laufen, sonst passiert nichts“: kein Twitch-Aufruf, kein Alert, danach neuer Alarm für die nächste Frist.
  - „ein vor Schritt 0 abgebrochenes Löschen (`pending_deletion` 1 ohne `trashed_at`) wird abgeschlossen“.
- [ ] Umsetzen. `nextChangeDueAt` ist ein weiterer Kandidat in `nextWake()`. **Alle drei** Stellen, die bei Sperre den Alarm löschen, planen stattdessen die nächste Frist. R2-Netzwerk läuft im Wartungsteil des Ticks und achtet auf dessen Frist.
- [ ] Commit: `✨ feat(changes): Fristen, Papierkorb leeren, Alarm`

### Task 1.9: Papierkorb in der Mediathek

**Modell:** sonnet · **Abhängig von:** 1.8

**Files:**
- Create: `src/changes-api.ts`, `src/channel/changes/authorize.ts`, `src/dashboard/sections/MediaTrash.tsx`
- Modify: `src/index.ts`, `src/channel/changes/trash.ts`, `src/channel/admin.ts` (dünner Einstieg), `src/dashboard/sections/MediaSection.tsx`, `src/dashboard/data/keys.ts`, `src/dashboard/styles/app.css`
- Test: `tests/worker/changes-media.test.ts`, `tests/dashboard/media-section.test.tsx`, `tests/e2e/settings.spec.ts`

**Interfaces:**
- `GET /media/trash` → `{ media: { id, name, kind, bytes, duration_ms, trashed_at, expires_at, actor }[] }`; `GET /changes/media/<id>`: Datei aus dem Papierkorb, `Cache-Control: no-store`, Range wie `serveMedia`.
- `POST /media/<id>/restore` → 200 mit dem Medium; Besitzer, Manager, Super-Admin. `POST /media/<id>/purge` mit `{ trashed_at }` aus der Liste → 204; nur Besitzer und Super-Admin. Fehler: `forbidden` 403, `media_not_in_trash` 409, `authorization_unavailable` 503.
- `authorizeSession(env, channelId, session: { uid, epoch }, roles): Promise<ChangeActorRole>`: fragt `authorize` beim `DirectoryObject`, immer das letzte `await` vor der Transaktion. Beim Admin-Token entfällt der Aufruf.
- `restoreMedia(ctx, id, now)`: hebt den Papierkorb auf; Schritt 2 nutzt dieselbe Funktion.

- [ ] Tests schreiben:
  - „volles Kontingent: löschen, endgültig löschen, Tick, Upload gelingt“ (K28), einmal über 100 Dateien, einmal über 500 MB.
  - „Zurückholen: Name und Zuschnitt gleich, `/media/…` wieder 200, ein Eintrag `restore`“, auch für ein nacherfasstes Medium.
  - „Manager darf zurückholen, nicht leeren“; „Rolle entzogen, während der Body gelesen wird: 403, nichts geändert“ (K12); Directory nicht erreichbar: 503.
  - „nach dem Leeren sofort nicht mehr zurückholbar, Datei nach dem nächsten Tick weg, Eintrag `purge`“; Zurückholen und Leeren gleichzeitig: genau eines gewinnt.
  - „Vorschau verlangt Session und Rolle, ein Overlay-Token genügt nicht“ (K11); alles auch im eingeladenen Kanal (Review Focus 5).
  - Dashboard: „Karte nur, wenn etwas im Papierkorb liegt; Restzeit, Person oder ‚Unbekannt (während eines Rückfalls)‘; ‚Endgültig löschen‘ mit Bestätigung nur für Berechtigte“; Löschhinweis „In den Papierkorb legen? 30 Tage zurückholbar“.
  - Browser, 1519 × 739 px: Karte im Seitenfluss, eine Bildlaufleiste.
- [ ] Umsetzen. Nach dem Leeren steht „Der Platz wird gleich frei“, die Belegung lädt nach.
- [ ] Commit: `✨ feat(media): Papierkorb in der Mediathek`

### Task 1.10: Lückentest und Abschluss Schritt 1

**Modell:** opus · **Abhängig von:** 1.1 bis 1.9

**Files:**
- Create: `tests/worker/changes-coverage.test.ts`, `tests/worker/changes-rollback.test.ts`
- Modify: `docs/designs/alertwerk-spec.md` (3.1, 3.2, 3.4), AGENTS.md (Landkarte)

- [ ] **Inventur (K14):** eine Liste aller schreibenden Routen in `src/index.ts`, `src/changes-api.ts` und `handleRulesCrud` sowie aller öffentlichen RPC-Methoden des `ChannelObject`, je „protokolliert“ oder „bewusst nicht“ mit Grund. Der Test liest Routen und Methoden aus Quelltext bzw. Prototyp und scheitert bei jedem Namen ohne Zuordnung. Mitgliederrouten und Kanalanlage stehen als „folgt in Schritt 4“ darin, der Import als „protokolliert“. „Bewusst nicht“ sind Export (liest nur), `getUsersByIds` und das Nachladen der Profilbilder in `GET /me` (Zwischenspeicher von Twitch im `DirectoryObject`, keine eigene Route).
- [ ] **Wirkung (K14):** Zu jeder Zeile „protokolliert“ gehört ein gültiger Aufruf über den echten Einstieg: `handleRequest` mit Session, Admin-Route, OAuth-Rückkehr bzw. Alarm oder Widerruf bei System-Einträgen. Je Aufruf genau ein neuer Eintrag mit erwarteter Person, Rolle, Aktion und Elementart. Eine Zeile ohne Aufruf lässt den Test scheitern. Wo die Route es erlaubt, einmal als Besitzer und einmal als Manager.
- [ ] **Rückfall (K8):** Stand aus 0.5 erneut mit Schritt 1 starten. Beide Videos stehen mit ursprünglicher Löschzeit im Papierkorb, das ohne Verweis wird über `POST /media/<id>/restore` zurückgeholt und über `/media/…` abgerufen. Der Test ändert keine Spalten von Hand.
- [ ] Alle Gates, PR, unabhängige Durchsicht.

### Freigabe Schritt 1 (Menschen)

**Vor dem Merge und dem Release**
- Schritt 0 **läuft in Produktion** (nicht nur gemergt), `SCHEMA_TOLERATED_VERSION` ist dort 17. Ohne das weder mergen noch veröffentlichen. Erfüllt: Er läuft dort seit dem 25.12.2026 als v0.2.0.
- Schritt 1 bekommt ein eigenes Release mit eigenem Tag.
- Das Schema im PR ist gleich dem Vertrag oben.
- Keine Probe auf einer Testinstanz (Entscheidung vom 25.12.2026): Noch nutzt niemand das Overlay. An ihre Stelle tritt der Kurztest nach dem Deploy. **Damit bleibt offen:** Der Wechsel zurück auf v0.2.0 und wieder vor ist nur durch automatische Tests geprüft (`changes-fallback.test.ts`, `changes-rollback.test.ts`), nicht auf echtem Cloudflare; dasselbe gilt für das volle Kontingent.
- Beim Deploy läuft kein Stream. Schritt 1 ist für sich nutzbar und muss nicht auf Schritt 2 warten.

**Nach dem Deploy, Kurztest in der Produktion:** `/health` grün; Overlay verbindet sich neu; einen Alert mit Bild und Ton spielen; einen Alert und eine Regel speichern; ein Video löschen, im Papierkorb ansehen, zurückholen und abspielen; ein anderes endgültig löschen.
**Rückweg:** nur auf Schritt 0 mit `gh workflow run release.yml -f tag=v0.2.0`, nie mit dem Ausgangs-Tag oder weiter zurück, sonst starten die Kanäle nicht. Nur durch Menschen und nur, wenn kein Stream läuft. Dort sind Löschen, Import und das Entfernen von Verweisen gesperrt, Medien wandern weiter in den Papierkorb, andere Änderungen bleiben ohne Verlauf. Ein gesperrter Kanal wird nach Rückfall und erneutem Upgrade erst beim nächsten Aufruf geweckt; sein Papierkorb wird dann zu spät geleert, nie zu früh.

---

# Lieferschritt 2: Zurückholen

Branch `feat/verlauf-zurueckholen`. Kein neues Schema, ein Rückweg auf Schritt 1 ist ohne Vorbereitung möglich.

**Aufteilung:** Die Serverseite (Tasks 2.1 bis 2.6 und der Worker-Teil von 2.10) kommt in einem eigenen PR. Die Oberfläche (2.7 bis 2.9, der Browser-Teil von 2.10, K27 und K18 im DOM) liegt bei #204.

### Task 2.1: Liste und Detail

**Modell:** sonnet

**Files:**
- Create: `src/channel/changes/list.ts`
- Modify: `src/shared/changes.ts`, `src/changes-api.ts`, `src/channel/admin.ts` (nur Verteilung)
- Test: `tests/worker/changes-list.test.ts` (neu)

**Interfaces:**
- `GET /changes?kind=&deleted=1&cursor=&limit=` → `ChangeListResponse { entries: ChangeListEntry[], next_cursor: string | null, deleted_count: number }`. `ChangeListEntry`: `seq`, `at`, `expires_at`, `actor { kind, id, login, role }`, `action`, `origin`, `reason`, `elements: { kind, key, name, summary }[]` (höchstens 5), `element_count`, `restorable`, `state_lost`. Bei Medien ist `expires_at` die Frist des Papierkorbs.
- `GET /changes/<seq>` → `ChangeDetailResponse`: dazu je Element `before`, `after`, `available`. Defekte Stände kommen als Text.
- Sortiert nach `at`, dann `seq`; der Cursor trägt beides.
- Fehler: `change_not_found` 404, `invalid_changes_query` 400.

- [ ] Tests schreiben:
  - „neueste zuerst, Blättern ohne Lücke oder Doppel, auch wenn dazwischen Einträge entstehen“; ein nacherfasster Eintrag steht an seiner Löschzeit.
  - „`deleted=1` zeigt einen Löscheintrag, solange mindestens ein Element fehlt, je Element nur den jüngsten“; nach dem Wiederanlegen ist er weg; Einträge mit `origin = rollback` fehlen.
  - „der Stand danach stammt aus dem nächsten Eintrag, sonst aus dem Datensatz“.
  - „Abgelaufenes ist sofort unsichtbar, auch ohne Aufräumen“ (K13).
  - „Login und damalige Rolle bleiben nach Rollenentzug lesbar“ (K17).
  - „keine Geheimnisse und kein R2-Schlüssel in irgendeiner Antwort“ (K18, API).
- [ ] Umsetzen. Die Liste liest `before` nicht. Filter nach Person und Zeitraum kommen in Schritt 4; die Antwort enthält dafür schon alles.
- [ ] Commit: `✨ feat(changes): Verlauf abrufen`

### Task 2.2: Alte Stände, Varianten und Gewichte

**Modell:** opus · **Parallel zu:** 2.1

**Files:**
- Create: `src/channel/changes/upgrade.ts`, `src/channel/changes/merge.ts`, `tests/fixtures/changes/schema-17.json`
- Test: `tests/worker/changes-merge.test.ts`, `tests/worker/changes-upgrade.test.ts` (neu)

**Interfaces:**
- `upgradeState(kind, state, fromVersion): { ok: true, state } | { ok: false, reason: "old_format" | "corrupt" }`.
- `insertVariants(rule, variants): { ok: true, rule } | { ok: false, reason: "too_many" | "no_weight_left" }`.
- `scaleWeights(weights: number[], total: number): number[]`: größte Reste, bei Gleichstand der frühere Index; Summe immer genau `total`.
- `variantVersions(entries, alertRecordId): VariantVersion[]`: konkrete Fassungen mit `seq`, Gewicht, Aktionen, Person, Zeit.
- `restoredName(name, taken, limit): string`.

- [ ] Tests schreiben:
  - „50/50 wird nach Entfernen und Einfügen wieder 50/50“, „drei Varianten 33/33/34 mit eingefügten 20 ergeben genau 100“, „Gewicht 0 bleibt 0“.
  - „elfte Variante“ und „alte Gewichte ergeben schon 100“ liefern den jeweiligen Grund.
  - „zwei Varianten desselben Alerts zählen einzeln“; „eine schon gleich vorhandene Variante kommt nicht doppelt“ (K4).
  - „Zusatzaktionen vorher geändert: zwei Fassungen“; „nur Gewicht geändert: eine Fassung mit dem letzten Gewicht“.
  - „belegter Name“: „Tanz wiederhergestellt“, dann „Tanz wiederhergestellt 2“; 80 Zeichen mit Emoji am Ende bleiben gültig (Review Focus 4).
  - „jeder festgehaltene Beispielstand ist noch zurückholbar“ (K23); ein Test verlangt je Schemaversion ab 17 eine Datei.
- [ ] Umsetzen, ohne Zugriff auf SQL.
- [ ] Commit: `✨ feat(changes): Varianten zusammenführen, alte Stände umwandeln`

### Task 2.3: Prüfen

**Modell:** opus · **Abhängig von:** 2.1, 2.2

**Files:**
- Create: `src/channel/changes/target.ts`, `src/channel/changes/plan.ts`
- Modify: `src/shared/changes.ts`, `src/directory.ts` (`chatSlotState`), `src/changes-api.ts`, `src/channel/admin.ts` und `src/channel/config-import.ts` (dünner RPC-Einstieg; `validateRuleReferences` und `validateAlertDocument` nehmen eine Nachschlagequelle entgegen)
- Test: `tests/worker/changes-plan.test.ts` (neu)

**Interfaces:**
- `POST /changes/restore/plan`, Eingabe `RestoreRequest { seqs: number[], exclude?: { seq, kind, key }[], rules?: { record_id, mode: "insert" | "replace" | "skip", versions?: { seq, index }[] }[] }`.
- Antwort `RestorePlan { plan_id, elements: RestoreElement[], related: RelatedRule[], counts: { full, limited, impossible }, needs_choice, applicable, needs_chat_slot }`. `RestoreElement`: `kind`, `key`, `name`, `new_name?`, `status` (`full`, `limited`, `impossible`), `issues: { code, name? }[]`, `overwrites?: { actor, at }`, `source_seqs`. `RelatedRule`: `record_id`, `name`, `state` (`unchanged`, `changed`, `deleted`), `selected`, `modes`, `variants`.
- Codes in `issues`: `name_taken`, `alert_missing`, `list_missing`, `webhook_missing`, `media_missing`, `counter_missing`, `limit_reached` (mit freier Zahl), `fallback_exists`, `state_lost`, `old_format`, `corrupt`, `chat_slot_full`, `topfi_not_configured`. Fehlt der Ersatz-Alert einer Topfi-Aktion endgültig, entfällt in Schritt 2 die ganze Aktion (`alert_missing`), weil `validateAction` ihn verlangt.
- `ReferenceLookup`: `alertExists(id)`, `listExists(id)`, `mediaKind(id)`, `counterReserved(name)`, `webhookExists(id)`. Speichern schlägt in den Tabellen nach, das Prüfen in `TargetState`.
- `buildTargetState(ctx, entries): TargetState & ReferenceLookup`: rein lesend; Medien der Auswahl gelten als verfügbar, zurückkommende Alerts, Regeln, Listen und Zähler als vorhanden; je Datensatz die künftige ID (alte, wenn frei, sonst die nächste freie) und die aufgelösten Verweise. Die IDs gehen in die `plan_id` ein, das Anwenden fügt mit genau ihnen ein.
- `planRestore(ctx, request, chat: ChatSlotState, now): PlannedRestore` (Antwort und interne Schritte), ohne Schreibzugriff und ohne `await`.
- `DirectoryObject.chatSlotState(channelId): "committed" | "available" | "full" | "inactive"`, nur lesend.
- Fehler: `invalid_restore_request` 400, `change_not_found` 404.

- [ ] Tests schreiben, je Zeile der Tabellen in Spec 6.3 und 6.4 mindestens einer (K21), darunter:
  - „ein gemeinsam gelöschter Verbund aus Regel, Alert und Video ist `full`“, ebenso Regel mit Liste und Zähler; die Tabellen sind vor und nach dem Prüfen gleich, geschriebene Zeilen 0.
  - „vergebene Alert-ID: Die Regel zeigt auf den richtigen Alert“ (K2); zwei zurückkommende Alerts mit derselben alten ID bekommen verschiedene.
  - „zehn einzeln entfernte Varianten ergeben zusammen den Stand vor der ersten“; „nur einer der Alerts gewählt: nur seine Varianten“.
  - „seitdem geänderte Regel: Vorauswahl Einfügen, übrige Arbeit bleibt“ (K5, für einzeln entfernte Varianten).
  - „mehrere Fassungen: `needs_choice`, nicht anwendbar, bis gewählt ist“ (K4).
  - „Höchstzahl über die ganze Auswahl gezählt: `applicable` ist falsch“.
  - „31 Tage später ist jedes fehlende Video genannt“ (K13).
  - „der geänderte Stand nennt Person und Zeit der letzten Änderung“ (K19).
  - „die `plan_id` ist bei gleicher Lage gleich und ändert sich mit Auswahl, betroffenem Stand und Lage des Chat-Platzes“.
- [ ] Umsetzen. Reihenfolge und Auflösung über `record_id` nach Spec 6.2. „Unverändert“ nur über `after_print`. Danach laufen `validateRule`, `validateComposition` und die Verweisprüfung; nichts gilt als `full`, was sie nicht bestehen.
- [ ] Commit: `✨ feat(changes): Zurückholen prüfen`

### Task 2.4: Anwenden

**Modell:** opus · **Abhängig von:** 2.3, `authorizeSession` und `restoreMedia` aus 1.9

**Files:**
- Create: `src/channel/changes/apply.ts`
- Modify: `src/changes-api.ts`, `src/channel/admin.ts` (dünner Einstieg), `src/channel/test-hooks.ts` (Abbruchpunkte)
- Test: `tests/worker/changes-apply.test.ts` (neu)

**Interfaces:**
- `POST /changes/restore`, Eingabe `RestoreRequest & { plan_id }` → `RestoreResponse { seq, restored, chat_rules: { record_id, name, state: "active" | "pending" | "off", reason? }[] }`.
- RPC `applyRestore(input: { request, planId, chat, operationId, session: { uid, epoch }, actor })`; `operationId` steht als `operation_id` am Eintrag; intern `applyPlan(ctx, planned, actor, now): number`.
- Fehler: `plan_changed` 409 (mit neuem `plan`), `restore_not_applicable` 409, `forbidden` 403, `authorization_unavailable` 503.

- [ ] Tests schreiben:
  - „alles in einer Transaktion, ein Eintrag mit allen Elementen und Quelle“; Fehler an jeder Stelle lässt den Kanal byte-gleich.
  - „Änderung zwischen Prüfen und Anwenden: `plan_changed`, nichts verändert“ (K20); „zwei gleichzeitige Aufrufe: genau einer gewinnt“ (Review Focus 2).
  - „ein Editor mit jeder früheren Revision bekommt einen Konflikt“, nach Löschen, Bereinigen und Zurückholen aus einem älteren Eintrag (K6).
  - „ebenso nach dem Überschreiben eines vorhandenen Alerts, einer Regel, eines Listennamens, von Listenmitgliedern, Einstellungen und einer Reihenfolge“: Jede geänderte Zeile hat ihre letzte Revision + 1, ein Sortierauftrag mit alten Revisionen bekommt `409`.
  - „Stimme und Topfi-Einstellungen kommen über Prüfen und Anwenden zurück“; Topfi ohne Zugangsdaten bleibt ausgeschaltet.
  - „überschriebener Stand ist selbst zurückholbar“ (K19).
  - „Rolle entzogen, während der Body gelesen oder ein Platz reserviert wird: `403`, nichts geändert, Reservierung frei“ (K12); Directory nicht erreichbar: `503`.
  - „ein laufender Alert spielt weiter, das Overlay bleibt verbunden“ (K22).
  - „Liste mit 5.000 Mitgliedern“ (Review Focus 3); „Zähler addiert seit dem Zurücksetzen Gezähltes“; „Position und ‚Sonst‘ am Ende stimmen“.
  - „Tag 160: Alert und an Tag 0 entfernte Varianten kommen zurück“ (K7).
- [ ] Umsetzen. `authorize` beim `DirectoryObject` ist das letzte `await` vor der Transaktion; darin wird der Plan neu berechnet. Neu eingefügte Datensätze bekommen `nextRestoredRevision`, vorhandene Zeilen mit Revision ihre aktuelle + 1, nie die aus dem Stand; bei Reihenfolgen jede verschobene Regel, bei Einstellungen `settings_revision`. Die Nacharbeiten aus Spec 6.2 („Danach“) laufen je Vorgang einmal.
- [ ] Commit: `✨ feat(changes): Zurückholen anwenden`

### Task 2.5: Import zurückholen

**Modell:** opus · **Abhängig von:** 2.4

**Files:**
- Modify: `src/shared/changes.ts`, `src/channel/changes/import.ts`, `target.ts`, `plan.ts`, `apply.ts`
- Test: `tests/worker/changes-import.test.ts`

**Interfaces:**
- `RestoreRequest` bekommt `remove_imported?: { seq }[]`. `RestorePlan` bekommt `imported: { seq, removable: number, kept: { kind, name, reason: "changed" | "in_use" }[] }[]`. Beides geht in die `plan_id` ein.

- [ ] Tests schreiben:
  - „ganzer Import zurück“ (K29): mit `remove_imported` ist alles inhaltsgleich mit vorher, auch „Sonst“, Reihenfolgen, Listenmitglieder, Blockliste, Einstellungen, Stimme; ein Eintrag.
  - „neue `record_id` und wiederverwendete IDs“: Alt und Neu haben dieselbe Alert-ID; jede zurückgeholte Regel zeigt auf den alten Alert.
  - „nach dem Import geänderter Alert und neu angelegte Regel bleiben“, stehen in `kept`, und ihre Verweise bleiben gültig.
  - „ein einzelner Alert aus dem Import-Eintrag“ kommt ohne Entfernen zurück, bei belegtem Namen mit Zusatz.
  - „ohne `remove_imported`“: „Sonst“ meldet `fallback_exists`, zu viele Alerts `limit_reached`.
  - „spielender oder wartender importierter Alert: `409 in_use`, nichts geändert“.
  - „das Zurückholen lässt sich seinerseits zurückholen“; „Zähler: alter Stand plus seit dem Import Gezähltes“.
  - „ein Import-Eintrag mit über 1.000 Elementen“ zählt als einer der 200 Einträge.
- [ ] Umsetzen. Entfernt wird im Zielzustand vor dem Einfügen, damit Namen, IDs, Höchstzahlen und der Platz für „Sonst“ frei sind. Unverändert heißt auch hier: `after_print` passt.
- [ ] Commit: `✨ feat(changes): Import zurückholen`

### Task 2.6: Chat-Platz

**Modell:** opus · **Abhängig von:** 2.4

**Files:**
- Create: `src/channel/changes/chat-activation.ts`
- Modify: `src/changes-api.ts`, `src/channel/eventsub.ts` (`chatRuleState`), `src/channel.ts` (`alarmTick`, `nextWake`), `src/channel/admin.ts` (`activation` in der Regelantwort, Vermerk fällt beim Speichern)
- Test: `tests/worker/changes-chat.test.ts` (neu)

**Interfaces:**
- `pendingChatRules(ctx, operationId?)`, `activateChatRules(ctx, operationId, now): number`, `giveUpChatRules(ctx, operationId, now, reason): void`. Alle drei wirken nur auf Regeln mit dieser `activation_operation`, `activation_state = pending` und `activation_revision` gleich der aktuellen Revision.
- RPC `confirmRestoredChatRules(operationId: string)`, ohne Wahrheitswert: Das `ChannelObject` fragt `chatSlotCommitted` selbst, als letztes `await` vor dem Einschalten. `operationId` ist zugleich die Reservierungs-ID.
- Regelantwort: `activation: "pending" | "failed" | null`.

- [ ] Tests schreiben:
  - „bestätigter Platz: sofort aktiv“; „freier Platz: in derselben Antwort aktiv“; „kein Platz: ausgeschaltet mit `failed`, ‚Sonst‘ für Chat `nicht möglich`“.
  - „verspätete Bestätigung“: Vorgang A bestätigt, Platz freigegeben, Vorgang B merkt Regeln vor, dann kommt die Bestätigung für A. Keine Regel aus B wird eingeschaltet und keine aus A ohne Platz.
  - „zwei offene Vorgänge haben getrennte Wiederholungen“.
  - „Abbruch vor und nach dem Festschreiben im Directory“: Die Regel ist nie aktiv ohne Platz, der Tick bringt sie zu Ende (K9).
  - „solange der Vermerk steht, gibt der EventSub-Abgleich den Platz nicht frei“.
  - „nach 5 s, 30 s, 2 min, 10 min, 1 h ohne Erfolg: aus, sichtbar begründet, ein System-Eintrag“ (K10).
  - „von Hand gespeichert: Der alte Vermerk schaltet nichts mehr ein“.
- [ ] Umsetzen. Der Worker reserviert vor `applyRestore` nur, wenn der Plan `needs_chat_slot` nennt, und schreibt danach fest. Der Tick wiederholt mit `syncChatSlot` und prüft das Ergebnis mit `chatSlotCommitted`, weil `syncChatSlot` bei älterer Revision `true` liefert, ohne einen Platz zu geben. `chatRuleState` zählt vorgemerkte Regeln als Bedarf, `eventSubTypes` nicht. Einschalten erhöht die Revision und schreibt einen System-Eintrag.
- [ ] Commit: `✨ feat(changes): Chat-Platz beim Zurückholen bestätigen`

### Task 2.7: Bereich „Änderungen“ mit Liste

**Modell:** sonnet · **Abhängig von:** 2.1

**Files:**
- Create: `src/dashboard/changes/ChangesSection.tsx`, `ChangeList.tsx`, `change-text.ts`
- Modify: `src/dashboard/shell/SettingsPage.tsx`, `src/dashboard/shell/SaveBar.tsx` (`readonlySections`), `src/dashboard/data/keys.ts`, `src/dashboard/data/writes.tsx`, `src/dashboard/data/api.ts`, `src/dashboard/styles/app.css`
- Test: `tests/dashboard/changes.test.tsx` (neu)

**Interfaces:**
- `ChangesSection({ channelId, active, role, foreignChannelName, request? })`; `request` öffnet den Bereich gefiltert (aus der Mediathek, später aus dem Toast).
- `changeText(entry): string` liefert z. B. „Alert ‚Tanz‘ gelöscht“ und „3 Alerts gelöscht, 2 Regeln angepasst“.
- Query-Schlüssel `keys.changes(channelId, filters)`, `keys.change(channelId, seq)`.

- [ ] Tests schreiben:
  - „jeder Zustand aus Spec 10 hat seinen Text“: leer, ohne Treffer, nichts gelöscht, Fehler bei stehender Liste.
  - „jede Kombination aus Aktion und Elementart hat einen deutschen Text“, über die Typlisten aus `src/shared/changes.ts`.
  - „Alle auswählen nimmt bis zu 200, auch nicht geladene, und nennt die Zahl“.
  - „Zurückholen an einem Löscheintrag: ein Klick, wenn alles `full` und nichts zu wählen ist; sonst Prüfansicht“; „Zurücksetzen und ein Import gehen immer in die Prüfansicht“.
  - „jedes Speichern im Dashboard macht die Liste veraltet“.
- [ ] Umsetzen nach Spec 10 und DESIGN.md. In Schritt 2 gibt es nur die Filter Alle/Gelöschtes und Art; Platz für Person und Zeitraum bleibt nicht leer stehen.
- [ ] Commit: `✨ feat(changes): Bereich „Änderungen“`

### Task 2.8: Prüfansicht

**Modell:** opus · **Abhängig von:** 2.3 (Vertrag), 2.7

**Files:**
- Create: `src/dashboard/changes/RestoreReview.tsx`
- Modify: `src/dashboard/rules/RulesSection.tsx` (Hinweis zum Chat-Platz), `src/dashboard/data/writes.tsx`
- Test: `tests/dashboard/changes-review.test.tsx` (neu)

- [ ] Tests schreiben:
  - „Zusammenfassung, Einschränkungen und Unmögliches stehen vor dem Bestätigen da“.
  - „Fassung oder Modus fehlt: Knopf gesperrt, der Grund steht daneben“; Wahl rechnet den Plan neu.
  - „bei einem Import ist ‚Importiertes dabei entfernen‘ vorausgewählt, solange der ganze Eintrag gewählt ist; was bleibt, steht mit Grund da“.
  - „`plan_changed` zeigt das neue Ergebnis und verlangt ein neues Bestätigen“.
  - „nach Erfolg: Toast mit Zahl, bei offener Chat-Regel ‚1 Regel noch nicht aktiv‘; Alerts, Regeln, Listen, Zähler, Medien, Einstellungen, Topfi werden neu geladen“.
  - „ein offener Entwurf im Editor bleibt unangetastet“.
  - „Regelliste zeigt ‚Noch nicht aktiv: Chat-Platz wird bestätigt‘ und ‚Ausgeschaltet: kein Chat-Platz‘“.
  - „im fremden Kanal nennen Knopf und Toast den Kanal“; Zurückgehen erhält Filter, Auswahl und Scrollposition.
- [ ] Umsetzen. Eigene Ansicht statt Dialog, Fehlerzeile mit fest reserviertem Platz.
- [ ] Commit: `✨ feat(changes): Prüfansicht`

### Task 2.9: Ansehen

**Modell:** sonnet · **Abhängig von:** 2.7

**Files:**
- Create: `src/dashboard/changes/ChangeDetail.tsx`
- Modify: `src/dashboard/changes/ChangesSection.tsx`, `src/dashboard/sections/MediaTrash.tsx`
- Test: `tests/dashboard/changes-detail.test.tsx` (neu), `tests/dashboard/media-section.test.tsx`

- [ ] Tests schreiben:
  - „vorher → nachher in Worten je Feld“, bei Regeln der Regelsatz, unbekannte Felder mit Namen statt gar nicht, „Älteres Format“ und „Stand nicht mehr vorhanden“ lesbar.
  - „gelöschtes Video ist ansehbar“, über `/changes/media/<id>`.
  - „die Papierkorb-Karte verweist auf ‚Änderungen‘, gefiltert auf gelöschte Medien“, für mehrere zugleich; Zurückholen an einer Stelle macht die andere veraltet.
- [ ] Umsetzen. Die Vorschau beider Alert-Stände folgt in Schritt 4.
- [ ] Commit: `✨ feat(changes): Änderung ansehen`

### Task 2.10: Anlassfall und Abschluss Schritt 2

**Modell:** opus · **Abhängig von:** 2.1 bis 2.9

**Files:**
- Create: `tests/worker/changes-anlassfall.test.ts`, `tests/e2e/aenderungen.spec.ts`
- Modify: DESIGN.md, `docs/designs/alertwerk-spec.md` (8.2, 8.3, 9), AGENTS.md (Landkarte)

- [ ] **Anlassfall im Worker (K1):** 30 Alerts mit eigenem Video, Ton, Animation und Dauer; 20 an eigenen Regeln, 10 verschiedene als die zehn erlaubten Varianten einer weiteren. Über die HTTP-Routen, mit echter Manager-Session: 20 Regeln löschen; neun Varianten einzeln herausnehmen, jeweils mit Gewichten, die 100 ergeben; die zehnte durch „Ignorieren“ (100 %) ersetzen, weil `validateRule` eine Regel ohne Aktion ablehnt; 30 Alerts löschen, 30 Videos löschen. Danach mit gesenkter Obergrenze gewöhnliche Änderungen, bis die Bereinigung greift. Der Besitzer holt alles aus „Gelöschtes“ zurück. Erwartet: Alerts, Regeln und Medien inhaltsgleich außer `id`, `revision`, `updated_at`; je Einzelregel und je Variante (über `force_choice`) spielt ein Test-Ereignis den richtigen Alert, alle 30 Videos liefern 200.
- [ ] **Doppelte Variante (K4), eigener Fall:** eine Regel mit demselben Alert zu 30 % und 20 % und verschiedenen Zusatzaktionen, dazu ein zweiter Alert. Beide Varianten nacheinander entfernen, Alert löschen, zurückholen: beide sind mit Gewicht und Aktionen wieder da.
- [ ] Varianten desselben Tests: fünf neue Alerts belegen alte IDs (K2); 31 und 91 Tage später (K13); offener Editor mit alter Revision (K6); Rückfall über Schritt 0, danach das nacherfasste Video ohne Alert-Verweis über „Gelöschtes“, Prüfen und Anwenden zurückholen und abrufen (K8); Alert nach dem Rückfall aus der Regel entfernen, löschen und samt Verknüpfung zurückholen.
- [ ] **Anlassfall im Browser:** derselbe Weg über die Oberfläche, Anlegen über die API. Alles auswählen, prüfen, zurückholen; Regeln, Alerts und Mediathek zeigen die alten Namen; ein Test-Alert spielt im Overlay sein Video.
- [ ] **Darstellung (K27):** bei 1519 × 739 px mit 100 Einträgen: eine Bildlaufleiste, kein klebendes Element außer den vorhandenen, kein Springen bei Laden und Fehler; mindestens acht Zeilen ohne Scrollen. Bei 360 px keine waagrechte Bildlaufleiste. Geheimnisse kommen auch im DOM nicht vor (K18).
- [ ] Alle Gates, PR, unabhängige Durchsicht.

### Freigabe Schritt 2 (Menschen)

**Vor dem Release** (eigenes Release mit eigenem Tag)**:** CI grün; kein Stream läuft. Es gibt keine Testinstanz: Das Zurückholen ist vor dem Deploy nur durch automatische Tests geprüft.
**Nach dem Deploy:** `/health` grün; Overlay verbindet sich neu; ein Test-Alert spielt. Solange die Oberfläche fehlt, ist der Verlauf nur über die API erreichbar; mit ihr: „Änderungen“ zeigt die Einträge seit Schritt 1, einen Testalert samt Video löschen und zurückholen, einen Import zurückholen, Ansicht auf dem eigenen Bildschirm ansehen.
**Rückweg:** auf Schritt 1 mit `gh workflow run release.yml -f tag=v0.3.0`, nur durch Menschen und nur, wenn kein Stream läuft. Zurückgeholtes bleibt; eine noch nicht aktive Chat-Regel bleibt ausgeschaltet.

---

## Zuordnung der Abnahmekriterien

| K | Task | K | Task | K | Task |
|---|---|---|---|---|---|
| 1 | 2.10 | 10 | 2.6 | 19 | 2.3, 2.4 |
| 2 | 2.3, 2.10 | 11 | 0.2, 1.9 | 20 | 2.4 |
| 3 | Schritt 3 | 12 | 1.9, 2.4 | 21 | 2.3 |
| 4 | 2.2, 2.3, 2.10 | 13 | 1.8, 2.1, 2.3, 2.10 | 22 | 2.4 |
| 5 | 2.3, Rest Schritt 3 | 14 | 1.10, Rollen Schritt 4 | 23 | 2.2 |
| 6 | 0.3, 2.4, 2.10 | 15 | 0.3, 1.3 | 24 | Schritt 4 |
| 7 | 1.4, 2.4 | 16 | 1.4 | 25 | 1.7, 1.8 |
| 8 | 0.5, 1.7, 1.10, 2.10 | 17 | 2.1 | 26 | 1.2, 1.4 |
| 9 | 1.7, 2.4, 2.6 | 18 | 1.5, 2.1, 2.10 | 27 | 2.10 |
| 28 | 1.9 | 29 | 1.6, 2.5 | | |

K3 und die Teile von K5 und K12 zum gemeinsamen Löschen gehören zu Schritt 3.

## Was Schritt 3 und 4 voraussetzen

- **Schritt 3 (gemeinsames Löschen):** `recordChange` mit mehreren Elementen, `ruleRemoved`, `scaleWeights`, das Muster `plan_id`, `authorizeSession` aus 1.9, `ChangesSection.request` für „Rückgängig“ im Toast. Für leere Regeln braucht `validateRule` keine Änderung: Varianten, die nur „Ignorieren“ enthalten, sind schon heute gültig, das Dashboard legt sie selbst so an. **Eine Änderung braucht der Topfi-Ersatz:** `fallback_alert_id` wird optional, in `validateAction`, `validateRuleReferences`, `src/shared/types.ts`, beim lokalen Ersatz in `src/channel/topfi.ts` und im Regeleditor. Der Rückweg auf Schritt 2 mit so einer Regel ist dort vor dem Merge zu testen.
- **Schritt 4 (Rest):** `operation_id` für die Outbox, die Directory-Toleranz 8 aus Schritt 0 (die Outbox ist Schema 8), `actor` in der Listenantwort für die Filter, `ChangeDetail` für die Vorschau beider Stände. Dieser PR schließt #180.

## Ergänzungen seit der Freigabe der Spec

Alle stehen auch in der Spec. 1 bis 6 waren bei der Freigabe des Plans bekannt, 7 bis 9 kamen mit der Anpassung an `main` hinzu:

1. Der Rückfallstand sperrt neben dem Löschen auch das Entfernen von Verweisen; ausgenommen ist die interne Rücknahme einer Chat-Regel.
2. Im Rückfall gelöschte Medien werden mit unbekannter Person nacherfasst.
3. Papierkorbliste, Zurückholen einzelner Medien und vorzeitiges Leeren kommen schon mit Schritt 1, in der Mediathek statt unter „Änderungen“.
4. Die Rücknahme einer Chat-Regel hebt keinen Stand auf.
5. 10 statt rund 4 Schreibzeilen je Änderung, 11 beim Löschen, 14 bei der allerersten Löschung im Kanal (gemessen).
6. „Nur der Verweis entfällt“ beim Topfi-Ersatz verlangt in Schritt 3, dass Topfi-Aktionen ohne Ersatz-Alert zulässig werden. Bis dahin entfällt beim Zurückholen die ganze Aktion.
7. Der Import ist im Rückfall gesperrt, wird ab Schritt 1 gesichert und bei zu wenig Verlaufsplatz abgelehnt.
8. Beim Zurückholen eines Imports lässt sich unverändert Importiertes mit entfernen.
9. Task 0.0 lagert Export und Import aus, weil `admin.ts` über der Grenze liegt.
