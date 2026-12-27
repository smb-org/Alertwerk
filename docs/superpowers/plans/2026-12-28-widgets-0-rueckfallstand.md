# Widgets, Teil 0: Rückfallstand: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ein Stand, auf den sich nach Migration 18 zurückfallen lässt: Er startet auf Schema 18, ohne zu migrieren, und löscht dabei liegengebliebene Rundendaten. Für Nutzer ändert sich nichts.

**Spec:** [docs/designs/widgets-und-hot-words.md](../../designs/widgets-und-hot-words.md), freigegeben. „Spec 7“ meint ihre Abschnitte, „T6“ ihren Testfall 6 aus Abschnitt 9. Folgepläne: [Teil 1](2026-12-28-widgets-1-fundament.md), [Teil 2](2026-12-28-widgets-2-hot-words.md), [Teil 3](2026-12-28-widgets-3-dashboard.md).

Der Plan enthält bewusst keinen Code. Maßgeblich ist der Name, nicht die Zeile. Ausgangsstand ist `main` nach `v0.9.0`.

## Global Constraints (gelten für alle vier Teile)

- **Agenten mergen nie, veröffentlichen kein Release, starten keinen Deploy und öffnen keine Verbindung zu anderen Rechnern.** Arbeit auf dem Branch des Teils, am Ende ein PR.
- Vor der Arbeit das Issue dem Menschen zuweisen (`gh issue edit <n> --add-assignee @me`); ist es jemand anderem zugewiesen, anhalten.
- Issues, PRs, Commits und Doku auf Deutsch, Bezeichner auf Englisch. Commits: Gitmoji plus Conventional Commit mit Scope `widgets`.
- Öffentliches Repo: keine echten Twitch-IDs, Namen oder Secrets; keine Ziffernfolgen ab sechs Stellen in `src`, `tests`, `wrangler.jsonc`, `.dev.vars.example`. Test-IDs kommen aus `tests/worker/test-ids.ts`.
- Architekturregeln der Hauptspec 2.3: im Webhook-Pfad kein Netzwerk, ein Scheduler (`nextWake()`), neue Logik als freie Funktionen mit schmalem Kontext, keine Datei unter `src/channel*` über 2 000 Zeilen, `channel.ts` nur Einstiegspunkte.
- Je Task: Test rot sehen, umsetzen, grün, ein Commit. Keine neue Abhängigkeit.
- **Prüfbefehle:** `pnpm typecheck`, `pnpm lint`, `pnpm test`, `pnpm e2e`, dazu `grep -rnE '[0-9]{6,}' src tests wrangler.jsonc .dev.vars.example` ohne neue Treffer. `typecheck` und `lint` lesen nur und dürfen gleichzeitig laufen, auch neben einem der beiden anderen. **`pnpm test` und `pnpm e2e` laufen nie gleichzeitig:** Beide bauen zuerst nach `dist`, und `pnpm e2e` belegt Port 22175. Zwei Nachtläufe laufen nie gleichzeitig. Ist der Port belegt, anhalten und melden, keinen fremden Prozess beenden.
- Vor dem PR die Zweitmeinung nach den Projektregeln.

## Halteregeln (gelten für alle vier Teile)

Anhalten und melden, statt zu raten, wenn:

1. der Basis-Branch einen Namen aus „Consumes“ nicht enthält oder anders schreibt;
2. ein Schritt eine Datei ändern müsste, die „Nicht ändern“ nennt, oder eine Datei unter `src/channel*` über 2 000 Zeilen brächte;
3. ein vorhandener Test geändert werden müsste, dessen Aussage dieser Plan nicht ausdrücklich ändert, vor allem `scene-baseline`, `voice-scene-baseline` und die `changes-*`-Tests;
4. derselbe Fehler nach drei Versuchen bleibt oder ein Prüfbefehl schon auf dem Ausgangsstand rot ist;
5. Spec und Plan sich widersprechen. Dann gilt nichts von beiden stillschweigend.

## Ausgangslage

| Bereich | Stand | Zu tun |
|---|---|---|
| `SCHEMA_VERSION`, `SCHEMA_TOLERATED_VERSION` (`src/channel/schema.ts`) | beide 17 | Duldung auf 18 |
| `runMigrations` (`src/channel.ts`) | wirft `invalid_schema_version` über der Duldung | bleibt, greift erst ab 19 |
| `runsOnNewerSchema` (`changes/context.ts`) | sperrt im Rückfall das Löschen von Konfiguration | unverändert nutzen, nicht nachbauen |
| `kindOf` (`src/dashboard/changes/texts.ts`) | zeigt unbekannte Arten als „Element“ | nichts |
| `DIRECTORY_SCHEMA_TOLERATED_VERSION` | 8 | nichts, das Verzeichnis bekommt kein neues Schema |

## Verträge

**Produces (für Teil 1 verbindlich, weil dieser Stand genau darauf laufen muss):**

Migration 18 legt exakt diese Tabellen an, ohne Index und ohne weitere Spalten:

```
widget       (id INTEGER PRIMARY KEY, record_id TEXT NOT NULL UNIQUE, kind TEXT NOT NULL, name TEXT NOT NULL UNIQUE,
              settings TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 1, updated_at INTEGER NOT NULL)
widget_place (widget_id INTEGER NOT NULL, overlay TEXT NOT NULL DEFAULT 'main', x REAL NOT NULL, y REAL NOT NULL,
              sw REAL NOT NULL, PRIMARY KEY (widget_id, overlay))
widget_live  (widget_id INTEGER PRIMARY KEY, shown_at INTEGER NOT NULL, hide_at INTEGER NOT NULL,
              saved_at INTEGER NOT NULL, data TEXT)
```

- `clearWidgetLiveOnFallback(sql: SqlStorage): void` in `src/channel/widgets/fallback.ts`: löscht alle Zeilen aus `widget_live`, wenn die Tabelle existiert, sonst nichts. Der Konstruktor des `ChannelObject` ruft sie nach `runMigrations()`.
- `prepareSchema18ForTest()` in `src/channel/test-hooks.ts`: legt die drei Tabellen wie oben an und setzt `schema_version` auf 18.

**Nicht ändern:** `src/directory.ts`, `src/stage.ts`, `src/dashboard/`, `MIGRATIONS`.

## Tasks

### Task 1: Schema 18 dulden und Rundendaten leeren

**Dateien:** `src/channel/schema.ts`, `src/channel/widgets/fallback.ts` (neu), `src/channel.ts` (ein Aufruf), `src/channel/test-hooks.ts`; Tests `tests/worker/widgets-fallback.test.ts` (neu).

- [ ] Rote Tests (T6, zweiter Satz): Objekt auf Schema 18 mit einer Zeile in `widget_live` starten: kein Fehler, `schema_version` bleibt 18, `widget_live` ist leer, `widget` und `widget_place` sind unverändert. Objekt auf Schema 17 ohne die Tabellen: startet wie bisher. `schema_version` 19: `invalid_schema_version`.
- [ ] Rote Tests: Auf Schema 18 listet `GET /changes` einen von Hand eingefügten Eintrag der Art `widget` ohne Fehler; er ist nicht zurückholbar. Das Löschen eines Alerts ist dort gesperrt wie heute im Rückfall.
- [ ] Umsetzen. Die vorhandenen Tests zu Schema und Rückfall (`changes-schema`, `changes-fallback`) bleiben ohne Anpassung grün.
- [ ] Commit: `✨ feat(widgets): Rückfallstand für Schema 18`

### Task 2: Doku und Abschluss

**Dateien:** `README.md`, `docs/designs/alertwerk-spec.md`.

- [ ] `README.md`, Abschnitt zum Rückfall: Nach einem Rückfall von einem Stand mit Widgets löst der Betreiber je Kanal mit Widget unter „Verbindung“ den Abgleich aus, sonst bleiben ein nur vom Widget gebrauchtes Chat-Abo und sein Chat-Platz stehen (Spec 7). Hauptspec 3.1: ein Satz zur Duldung. Commit: `📝 docs(widgets): Rückfall mit Widgets beschreiben`
- [ ] Prüfbefehle, Zweitmeinung, PR.

## Review Focus

1. Die Tabelle fehlt: Der Start darf nicht scheitern (Task 1, zweiter Fall).
2. Das Leeren läuft bei jedem Start, nicht nur beim ersten: zweimal starten, beide Male leer (Task 1, erster Fall wiederholt).
3. `SCHEMA_VERSION` bleibt 17: `runsOnNewerSchema` muss auf Schema 18 wahr sein (Task 1, Löschsperre).

## PR und Abnahme

- Branch `feat/widgets-0-rueckfallstand`, Basis `main`. Titel: `✨ feat(widgets): Rückfallstand für Schema 18`. Im Text: `Teil von #265`, kein `Closes`.
- **Mensch, in dieser Reihenfolge:** PR mergen, Release veröffentlichen. Erst danach darf Teil 1 gemergt werden.
- Abgenommen, wenn alle Prüfbefehle grün sind und im Dashboard nichts anders aussieht.

## Abdeckung

Spec 10 Zeile PR 0 und Spec 7 „Rückfall“ (Leeren, Anzeige als „Element“): Task 1. Hinweis zum Abgleich: Task 2. T6 (Satz zum Rückfallstand): Task 1.
