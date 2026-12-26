# Mitarbeit an Alertwerk

Dieses Repo ist öffentlich. Maintainer sind smb und sensitron. Regeln für KI-Agenten stehen in [AGENTS.md](AGENTS.md); sie gelten für Menschen genauso.

## Einrichtung

Voraussetzungen und Schritte stehen im [README](README.md#einrichtung): Node.js 24 oder neuer, pnpm 12 oder neuer, `pnpm install`, `.dev.vars.example` nach `.dev.vars` kopieren.

`pnpm` muss im `PATH` liegen, weil `scripts/*.mjs` es selbst aufrufen. Entweder `corepack enable` oder eine eigene pnpm-Installation. Beim ersten E2E-Lauf einmalig `pnpm exec playwright install chromium`.

## Ablauf

1. Ein Issue anlegen oder ein bestehendes wählen, das niemandem zugewiesen ist.
2. Das Issue sich selbst zuweisen, bevor die Arbeit beginnt. So sehen alle, was schon in Arbeit ist. Wer keine Schreibrechte hat, schreibt stattdessen einen Kommentar. Wer aufhört, hebt die Zuweisung wieder auf.
3. Einen Branch vom aktuellen `main` abzweigen, Präfix nach Art der Änderung: `feat/`, `fix/`, `docs/` …
4. Committen, pushen, einen PR öffnen. Die Beschreibung enthält `Closes #<n>`.
5. Nie direkt auf `main` pushen.

Issues, PRs, Commits und Doku sind auf Deutsch, Bezeichner im Code auf Englisch.

## Prüfungen vor dem PR

```sh
pnpm typecheck
pnpm lint
pnpm test
pnpm e2e
grep -rnE '[0-9]{6,}' src tests wrangler.jsonc .dev.vars.example
```

Die ersten vier müssen grün sein. Der `grep` findet lange Ziffernfolgen, etwa echte Twitch-IDs. Farbwerte wie `#000000` sind in Ordnung, jeder andere Treffer muss weg.

Die CI führt `typecheck`, `lint`, `test` und `e2e` aus, verteilt auf parallele Jobs; die Pflichtprüfungen `test` und `e2e` fassen sie zusammen. Schlägt eine E2E-Gruppe (`scripts/e2e-groups.json`) fehl, hängen ihre Playwright-Traces als Artefakt am Lauf.

## Commit-Stil

Gitmoji plus Conventional Commits mit Scope, Betreff auf Deutsch:

```
✨ feat(topfi): Topfi im Alert-Overlay statt Stage
🐛 fix(subs): Rennen bei der Upgrade-Erkennung schließen
🧪 test(scene): Szene-Tests warten auf echte Bereitschaft
```

Weitere Beispiele über `git log`.

## Merge und Deploy

Gemergt wird von smb oder sensitron, nie von einem KI-Agenten. KI-Agenten veröffentlichen auch keine Releases und starten keinen Deploy.

Ein Merge auf `main` lässt nur die CI laufen. Auf die Produktion (`alertwerk.esembe.app`) deployt erst ein veröffentlichtes GitHub-Release: Der Workflow [Release](.github/workflows/release.yml) prüft zuerst, dass der Commit des Tags auf `main` liegt und seine CI auf `main` grün war. Erst dann reiht er sich für den Deploy ein, deployt genau diesen Commit und prüft danach `/health` und `/channels`. Die Tests laufen dabei nicht erneut. Entwürfe und Pre-Releases deployen nicht.

Ein Deploy trennt offene Overlay-Verbindungen ([Spec](docs/designs/alertwerk-spec.md), Abschnitt 2.3, Regel 7). Deshalb kein Release veröffentlichen und keinen Deploy starten, während ein Stream das Overlay nutzt.

### Release anlegen

Versionen haben die Form `v0.x.y`: Die mittlere Zahl steigt bei neuen Funktionen, die letzte bei Fixes. Andere Tag-Formen lehnt der Workflow ab.

1. Warten, bis die CI für den gewünschten Stand von `main` grün ist.
2. Auf GitHub unter „Releases“ ein neues Release entwerfen, den neuen Tag mit Ziel `main` anlegen und veröffentlichen. Auf der Kommandozeile: `gh release create v0.x.y --target main --generate-notes`. `main` meint dabei den neuesten Commit beim Anlegen; für einen bestimmten Stand bei `--target` den vollen Commit-SHA angeben.

War die CI noch nicht grün, bricht der Lauf ab. Dann den CI-Lauf abwarten und den Release-Lauf neu starten. Ein neu gestarteter Release-Lauf bleibt beim Commit der Veröffentlichung, auch wenn der Tag inzwischen woanders steht. Wer einen Tag bewusst verschoben hat, startet den Workflow [von Hand](#ältere-version-erneut-deployen). Wird aus einem Pre-Release nachträglich ein Release, startet nichts von selbst; dann den Workflow von Hand starten.

Es gilt, was zuletzt deployt wurde, nicht die höchste Version. Deshalb Releases nicht direkt nacheinander veröffentlichen, sondern den ersten Lauf abwarten. Ist schon ein neueres Release live, einen älteren Release-Lauf nicht mehr neu starten.

### Ältere Version erneut deployen

Unter „Actions“ den Workflow „Release“ auf `main` von Hand starten und den vorhandenen Tag angeben, oder `gh workflow run release.yml -f tag=v0.x.y`.

Das setzt nur den Code zurück, nicht die gespeicherten Daten. Hat sich seit diesem Tag das Schema geändert, vorher prüfen, ob der ältere Code mit den Daten zurechtkommt.

Lokal von Hand deployen (`pnpm run deploy`) ist im README beschrieben und nicht der Normalweg.

## Öffentliches Repo

Keine Secrets, keine echten Twitch-IDs und keine Personendaten in Code, Fixtures, Issues, PRs oder Commit-Texten. Testdaten sind erfunden. `.dev.vars` ist ignoriert und bleibt es.
