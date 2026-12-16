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

Die CI führt `typecheck`, `lint`, `test` und `e2e` aus. Schlägt `e2e` fehl, hängen die Playwright-Traces als Artefakt am Lauf.

## Commit-Stil

Gitmoji plus Conventional Commits mit Scope, Betreff auf Deutsch:

```
✨ feat(topfi): Topfi im Alert-Overlay statt Stage
🐛 fix(subs): Rennen bei der Upgrade-Erkennung schließen
🧪 test(scene): Szene-Tests warten auf echte Bereitschaft
```

Weitere Beispiele über `git log`.

## Merge und Deploy

Gemergt wird von smb oder sensitron, nie von einem KI-Agenten.

Ein Merge auf `main` deployt automatisch auf die Produktion (`alertwerk.esembe.app`): Läuft die CI auf `main` grün durch, startet der Deploy-Job und prüft danach `/health` und `/channels`.

Ein Deploy trennt offene Overlay-Verbindungen ([Spec](docs/designs/alertwerk-spec.md), Abschnitt 2.3, Regel 7). Deshalb nicht mergen, während ein Stream das Overlay nutzt.

Lokal von Hand deployen (`pnpm run deploy`) ist im README beschrieben und nicht der Normalweg.

## Öffentliches Repo

Keine Secrets, keine echten Twitch-IDs und keine Personendaten in Code, Fixtures, Issues, PRs oder Commit-Texten. Testdaten sind erfunden. `.dev.vars` ist ignoriert und bleibt es.
