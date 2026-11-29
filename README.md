# Alertwerk

Alertwerk ist ein Cloudflare Worker mit einer SQLite Durable Object Instanz pro Kanal und einem R2-Bucket für Medien.

## Einrichtung

Voraussetzungen: Node.js 24 oder neuer, pnpm 12 oder neuer und ein Cloudflare-Konto. Installiere Abhängigkeiten mit `pnpm install` und kopiere `.dev.vars.example` nach `.dev.vars`. Ersetze die Platzhalter lokal durch Entwicklungswerte. `SUPER_ADMIN_IDS` enthält die Twitch-User-IDs der Super-Admins; `TOPFI_ALLOWED_ORIGINS` ist die kommaseparierte Allowlist der HTTPS-Origins, die Super-Admins Kanälen zuweisen dürfen.

## Ersten Kanal einrichten

1. Setze `SUPER_ADMIN_IDS` auf deine Twitch-User-ID und `ADMIN_TOKEN` als Secret. Für Produktion ist `PUBLIC_BASE_URL` `https://alertwerk.esembe.app`; trage `PUBLIC_BASE_URL/auth/callback` als Twitch-Redirect-URI ein.
2. Als Super-Admin lege den Kanal an: `POST /admin/channels` mit `Authorization: Bearer <ADMIN_TOKEN>`, `Origin: <PUBLIC_BASE_URL>`, `Content-Type: application/json` und JSON `{ "login": "kanalname" }`. Die Antwort enthält die Einstellungs-URL `/settings/<channel_id>`.
3. Der eingeladene Broadcaster öffnet `PUBLIC_BASE_URL/auth/login` im Browser und meldet sich mit Twitch an. Nach dem Rücksprung öffnet er `PUBLIC_BASE_URL/auth/authorize?c=<channel_id>` und bestätigt die angeforderten EventSub-Scopes. Der Callback speichert das verschlüsselte Token, aktiviert den Kanal und gleicht die EventSub-Abos ab.

Für lokale Entwicklung setze `PUBLIC_BASE_URL` auf `http://localhost:22173` und verwende die lokale Redirect-URI in der Twitch-App. Der Identitätslogin fordert keine Scopes an; die Broadcaster-Autorisierung fordert die Scopes für die EventSub- und Helix-Funktionen an. Bei einer lokalen HTTP-Adresse schließt OAuth die Autorisierung ab, überspringt aber die Live-Webhook-Registrierung; der Status steht unter `/api/c/<channel_id>/subscriptions`. Für echte Webhooks ist eine öffentliche HTTPS-Adresse auf Port 443 erforderlich.

Öffne den Overlay-Link nicht zusätzlich in einem Browser-Tab, wenn er bereits als OBS-Browserquelle läuft. Der jeweils neueste Overlay-Socket übernimmt die Wiedergabe; ein zusätzlicher Tab verschiebt sie vorübergehend von OBS in den Tab.

## Test-Alert senden

Nach der Autorisierung kann der Besitzer oder ein Manager einen synthetischen Event über dieselbe Ingest- und Overlay-Pipeline senden. Der Test ändert keine Statistiken, Cooldowns oder Follow-Wellen. Im Beispiel `SESSION_COOKIE` auf den Inhalt des `__Host-aw_session`-Cookies setzen:

```sh
curl -i -X POST "$PUBLIC_BASE_URL/api/c/$CHANNEL_ID/test" \
  -H "Cookie: __Host-aw_session=$SESSION_COOKIE" \
  -H "Origin: $PUBLIC_BASE_URL" \
  -H "Content-Type: application/json" \
  --data '{"type":"channel.raid","fixture":{"viewers":5}}'
```

`type` kann zum Beispiel `channel.raid`, `channel.follow` oder `channel.channel_points_custom_reward_redemption.add` sein. Optionale Werte in `fixture` überschreiben die generischen Testdaten; `user_id` wird immer zufällig erzeugt.

Der Test-Endpunkt akzeptiert jeden Typ aus `GET /api/c/<channel_id>/catalog`. Die Fixtures liegen in `src/fixtures.ts`; Stream-Status, Hype Train, Chat, Geschenk-Subs und Alertwerk-eigene Ereignisse lassen sich damit ebenfalls über denselben Button auslösen. Testereignisse verändern keine Historie oder Cooldowns.

## Regeln und Alert-Vorlagen

`GET /settings/<channel_id>` öffnet das kataloggetriebene Regelformular. `GET /api/c/<channel_id>/catalog` liefert die Ereignistypen, Felder, Gruppen und erlaubten Operatoren. Regeln lassen sich mit `GET/POST /api/c/<channel_id>/rules`, `PUT/DELETE /api/c/<channel_id>/rules/<id>` und `POST /api/c/<channel_id>/rules/reorder` lesen und bearbeiten; `?event_type=channel.follow` filtert nach Ereignistyp.

Alert-Vorlagen und Nutzerlisten verwenden `/api/c/<channel_id>/alerts` beziehungsweise `/api/c/<channel_id>/lists`. Neue Dokumente senden `expected_revision: 0`; Änderungen und Löschungen senden die zuletzt gelesene `revision` als `expected_revision` und `record_id` als `expected_record_id`. Reorders senden die erwarteten Revisionen und Record-IDs aller Regeln als `expected_revisions` und `expected_record_ids`. Eine veraltete Revision wird mit `409 revision_conflict`, eine ersetzte Regel, Vorlage oder Liste mit `409 record_identity_conflict` abgelehnt. Bedingungen akzeptieren nur Katalogfelder und typisierte Operatoren; Fehler enthalten Feldpfade. Listen oder Alerts, die noch referenziert werden, können nicht gelöscht werden.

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

Die vollständige Variablenliste und lokale Platzhalter stehen in `.dev.vars.example`: Twitch-App, EventSub-Signatur mit 10-100 druckbaren ASCII-Zeichen, Super-Admin-IDs, Admin-/Link-/Session-Schlüssel, Token-Verschlüsselung, Topfi-Origin-Allowlist, öffentliche Basis-URL, AI Gateway und Google TTS. Die Topfi-Schlüssel sind kanalbezogen und werden verschlüsselt gespeichert.
