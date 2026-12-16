# Hinweise für KI-Agenten

Alertwerk ist ein Cloudflare Worker (TypeScript) mit einem SQLite-Durable-Object je Kanal, einem Verzeichnis-Durable-Object und einem R2-Bucket für Medien. Das Dashboard ist React mit Vite. Ablauf, Commit-Stil und Merge-Regeln: [CONTRIBUTING.md](CONTRIBUTING.md). Einrichtung und Betrieb: [README.md](README.md).

## Landkarte

- `src/index.ts`: Worker, Routing, OAuth, EventSub-Eingang.
- `src/channel.ts`: `ChannelObject`, Eventverarbeitung, Alarm-Tick, Overlay-Sockets (sehr groß).
- `src/directory.ts`: `DirectoryObject`, Kanalverzeichnis, Rollen, Freigabe.
- `src/rules.ts`, `src/events.ts`: Regelauswertung und Event-Parsing.
- `src/shared/`: Code für Server und Dashboard gemeinsam, vor allem `catalog.ts` (Ereignistypen, Felder, Operatoren, Platzhalter) und `compose.ts` (Kompositions-Schema).
- `src/twitch.ts`: EventSub und Helix. `src/topfi.ts`: Delegation an Topfi. `src/voice.ts`, `src/greet.ts`: TTS und Begrüßung. `src/media.ts`: Medien und Kontingente.
- `src/stage.ts`: Overlay-Szene im Browser. `src/actions/`: Aktionen (Chat, Webhook, OBS, Zähler).
- `src/dashboard/`: React-Oberfläche unter `/settings/<channel_id>`.
- `tests/worker`, `tests/settings`, `tests/dashboard`: Vitest. `tests/e2e`: Playwright.
- `docs/designs/alertwerk-spec.md`: Spec, teils veraltet ([#62](https://github.com/smb-org/Alertwerk/issues/62)); im Zweifel gilt der Code.

## Harte Regeln

- Nie auf `main` pushen und nie mergen. Merge auf `main` löst den Deploy auf die Produktion aus; mergen dürfen nur smb und sensitron.
- Arbeit auf einem Branch (`feat/`, `fix/`, `docs/` …), PR mit `Closes #<n>`.
- Das Repo ist öffentlich: keine Secrets, echten Twitch-IDs oder Personendaten in Code, Fixtures, Issues, PRs oder Commit-Texten. `.dev.vars` nicht committen. Lange Ziffernfolgen in `src`, `tests`, `wrangler.jsonc` und `.dev.vars.example` sind verboten, außer Farbwerten wie `#000000` (der `grep` unten findet sie).
- Issues, PRs, Commits und Doku auf Deutsch, Bezeichner auf Englisch.
- Commits: Gitmoji plus Conventional Commits mit Scope, etwa `🐛 fix(subs): …`.
- Architekturregeln der Spec (Abschnitt 2.3) einhalten, insbesondere: Auswertung im Webhook-Pfad synchron und ohne Netzwerk (Netzwerk nur im Alarm-Tick), ein Scheduler (`nextWake()`), Regelreihenfolge über `rule.position`, `src/shared/catalog.ts` als einziges Vokabular.

## Prüfbefehle

Vor jedem PR; abgesehen von den bekannten Fehlern unten muss alles grün sein:

```sh
pnpm typecheck
pnpm lint
pnpm test
pnpm e2e
grep -rnE '[0-9]{6,}' src tests wrangler.jsonc .dev.vars.example
```

- `pnpm` muss im `PATH` liegen (`corepack enable`), weil `scripts/*.mjs` es selbst aufrufen.
- `pnpm e2e` belegt Port 22175 und bricht ab, wenn er belegt ist; Chromium einmalig mit `pnpm exec playwright install chromium`.
- Bekannt rot auf frischem Linux: 7 Worker-Tests und 1 E2E-Test ([#56](https://github.com/smb-org/Alertwerk/issues/56)).
- Test-Login unter `pnpm dev` scheitert ([#60](https://github.com/smb-org/Alertwerk/issues/60)).
