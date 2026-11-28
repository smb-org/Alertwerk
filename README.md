# Alertwerk

Alertwerk ist ein Cloudflare Worker mit einer SQLite Durable Object Instanz pro Kanal und einem R2-Bucket für Medien.

## Einrichtung

Voraussetzungen: Node.js 24 oder neuer, pnpm 12 oder neuer und ein Cloudflare-Konto. Installiere Abhängigkeiten mit `pnpm install` und kopiere `.dev.vars.example` nach `.dev.vars`. Ersetze die Platzhalter lokal durch Entwicklungswerte. `SUPER_ADMIN_IDS` enthält die Twitch-User-IDs der Super-Admins; `TOPFI_ALLOWED_ORIGINS` ist die kommaseparierte Allowlist der HTTPS-Origins, die Super-Admins Kanälen zuweisen dürfen.

## Ersten Kanal einrichten

1. Setze `SUPER_ADMIN_IDS` auf deine Twitch-User-ID und `ADMIN_TOKEN` als Secret. Für Produktion ist `PUBLIC_BASE_URL` `https://alertwerk.esembe.app`; trage `PUBLIC_BASE_URL/auth/callback` als Twitch-Redirect-URI ein.
2. Als Super-Admin lege den Kanal an: `POST /admin/channels` mit `Authorization: Bearer <ADMIN_TOKEN>`, `Origin: <PUBLIC_BASE_URL>`, `Content-Type: application/json` und JSON `{ "login": "kanalname" }`. Die Antwort enthält die Einstellungs-URL `/settings/<channel_id>`.
3. Der Broadcaster meldet sich mit Twitch an. Als eingeladener Kanalbesitzer autorisiert er danach den Kanal über `/auth/authorize?c=<channel_id>`.

Für lokale Entwicklung setze `PUBLIC_BASE_URL` auf `http://localhost:22173` und verwende die lokale Redirect-URI in der Twitch-App. Twitch-Login und Broadcaster-Autorisierung werden in der späteren Auth-Scheibe ergänzt.

## Lokal starten

`pnpm dev` startet Wrangler auf Port 22173.

## Prüfen

- `pnpm test`
- `pnpm typecheck`
- `pnpm lint`
- `! grep -rnE '[0-9]{6,}' src tests wrangler.jsonc .dev.vars.example`

## Deploy

Lege die benötigten Cloudflare-Secrets mit `pnpm exec wrangler secret put <NAME>` an und deploye anschließend mit `pnpm exec wrangler deploy`. Für R2 muss der Bucket `alertwerk-media` im Konto angelegt sein. Die Custom Domain `alertwerk.esembe.app` steht in `wrangler.jsonc`; Cloudflare muss sie dem Konto zuordnen. Kontoabhängige Secrets und Bindings werden mit Wrangler eingerichtet.

## Secrets und Variablen

Die vollständige Variablenliste und lokale Platzhalter stehen in `.dev.vars.example`: Twitch-App, EventSub-Signatur, Super-Admin-IDs, Admin-/Link-/Session-Schlüssel, Token-Verschlüsselung, Topfi-Origin-Allowlist, öffentliche Basis-URL, AI Gateway und Google TTS. Die Topfi-Schlüssel sind kanalbezogen und werden verschlüsselt gespeichert.
