# Alertwerk

Alertwerk ist ein Cloudflare Worker mit einer SQLite Durable Object Instanz pro Kanal und einem R2-Bucket für Medien.

## Einrichtung

Voraussetzungen: Node.js 24 oder neuer, pnpm 12 oder neuer und ein Cloudflare-Konto. Installiere Abhängigkeiten mit `pnpm install` und kopiere `.dev.vars.example` nach `.dev.vars`. Ersetze die Platzhalter lokal durch Entwicklungswerte.

## Lokal starten

`pnpm dev` startet Wrangler auf Port 22173. Für die lokale Topfi-Probe müssen `TOPFI_BASE_URL`, `TOPFI_API_KEY` und `TOPFI_WIDGET_KEY` gesetzt sein.

## Prüfen

- `pnpm test`
- `pnpm typecheck`
- `pnpm lint`
- `! git grep -nE '[0-9]{6,}' -- src/ tests/ wrangler.jsonc .dev.vars.example ':(exclude)**/*.snap'`

## Deploy

Lege die benötigten Cloudflare-Secrets mit `pnpm exec wrangler secret put <NAME>` an und deploye anschließend mit `pnpm exec wrangler deploy`. Für R2 muss der Bucket `alertwerk-media` im Konto angelegt sein. Die Worker-URL und Ressourcen-IDs werden außerhalb dieses Repositories konfiguriert.

## Secrets und Variablen

Die vollständige Variablenliste und lokale Platzhalter stehen in `.dev.vars.example`: Twitch-App und Broadcaster, getrennte Overlay-/Goal-/Stage-Tokens, Admin- und Session-Schlüssel, Token-Verschlüsselung, öffentliche Basis-URL, AI Gateway, Google TTS sowie Topfi-Ursprung und Schlüssel.
