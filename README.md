# Alertwerk

Alertwerk ist ein Cloudflare Worker mit einer SQLite Durable Object Instanz pro Kanal und einem R2-Bucket für Medien.

## Dashboard

Das Dashboard unter `/settings/<channel_id>` hat acht Orte: **Live** (Pult, Ereignisse), **Regeln**, **Szenen** (was wo im Stream liegt), **Alerts** (Galerie, Editor), **Widgets** (Hot Words, Text und Bild, Fremde Seite), **Material** (Medien, Zähler, Listen, Stimme), **Kanal** (Verbindung, Topfi, Team) und **Änderungen** (wer was geändert hat, Papierkorb, Zurückholen). Strg+K oder Cmd+K öffnet die Schnellsuche. Wirkt eine Aktion sofort in einen laufenden Stream, fragt Alertwerk vorher nach. Die Bilder zeigen erfundene Beispieldaten.

![Live-Pult mit Bühne, Testpult, Zählern, Ereignisstrom und Widgets](docs/screenshots/01-live.jpg)
![Linienplan: je Ereignis eine Linie mit ihren Regeln](docs/screenshots/02-linienplan.jpg)
![Regel als Satz mit Bedingungen und Anteilen](docs/screenshots/03-regel.jpg)
![Alert-Editor mit Ebenen, Bühne und Zeitleiste](docs/screenshots/04-alert-editor.jpg)
![Szene mit Alerts und Widgets, rechts Platz und Inhalt des gewählten Sponsor-Banners](docs/screenshots/05-szene.jpg)
![Fenster „Hinzufügen“: Vorhandenes holen, ein Widget als Kopie anlegen oder einen Alert starten](docs/screenshots/06-szene-hinzufuegen.jpg)
![Formular für einen neuen Alert mit Vorlage und Auslöser](docs/screenshots/07-neuer-alert.jpg)
![Widgets: links die Liste, rechts ein Sponsor-Banner mit Vorschau und Einträgen](docs/screenshots/08-widgets.jpg)

## Architektur im Überblick

Der Weg eines Twitch-Events bis ins Overlay:

1. **Eingang** (`src/index.ts`, `src/twitch.ts`): Twitch ruft `POST /eventsub` auf. Der Worker prüft Signatur, Alter und Abo-Bedingung. Aus der Abo-Bedingung bestimmt er den Kanal, vergleicht ihn mit der Kanal-ID im Event und ruft `ingest()` im `ChannelObject` dieses Kanals auf.
2. **Entscheidung** (`src/channel/ingest.ts`, `src/channel/evaluation.ts`, `src/events.ts`, `src/rules.ts`): `ingest()` verwirft Events unbekannter Abos und Wiederholungen, wertet die Regeln aus und speichert Event und Ergebnis in einer Transaktion. Fehlen dafür Twitch-Daten, wartet das Event als `pending_eval` auf Schritt 3. Chat-Nachrichten ohne passende Regel werden nicht gespeichert. Netzwerkaufrufe gibt es in diesem Schritt nicht.
3. **Verarbeitung** (`src/channel.ts`, `src/channel/`): `alarm()` holt fehlende Twitch-Daten nach, schließt offene Auswertungen ab und führt Aktionen aus (`src/actions/`). Ein lokaler Alert startet, wenn die Bühne frei und ein Overlay verbunden ist. Ein Auftrag an Topfi (`src/topfi.ts`) braucht nur die freie Bühne; lehnt Topfi ihn ab, kann ein lokaler Alert einspringen.
4. **Szene** (`src/shared/compose.ts`, `src/greet.ts`, `src/voice.ts`): Für einen lokalen Alert entsteht aus Vorlage, Avatar, optionalem Claude-Text und TTS eine fertige Szene. Das Objekt schickt sie per WebSocket an das Overlay.
5. **Wiedergabe** (`src/stage.ts`): Das Overlay unter `/o/<token>` (weitere Szenen unter `/s/<token>`) spielt die Szene ab und meldet `started` und `done`. Danach ist die Bühne frei für das nächste Event.

Das Dashboard (`src/dashboard/`) spricht mit `/api/c/<channel_id>/…`. Der Worker prüft Sitzung und Rolle über das `DirectoryObject` und reicht den Aufruf an das `ChannelObject` weiter.

`GET /api/channels` liefert je Kanal `liveSince` (Beginn des laufenden Streams in Millisekunden, sonst `null`). Das `ChannelObject` meldet Wechsel und Bestätigungen aus dem Alarm-Tick ans Verzeichnis; eine Meldung, die länger als 25 Minuten nicht bestätigt wurde, zählt nicht mehr.

| Ort | Zustand |
|---|---|
| `ChannelObject`, SQLite, eines je Kanal | Regeln, Alerts, Listen, Zähler, Medien-Metadaten, Einstellungen, verschlüsselte Zugangsdaten, Warteschlange und Event-Log |
| `DirectoryObject`, SQLite, eines für alle | Kanäle, Mitglieder, Rollen, Gültigkeit von Sitzungen |
| R2-Bucket `MEDIA` | hochgeladene Medien, Standard-Medien, TTS-Cache |
| Arbeitsspeicher des `ChannelObject` | Drosselung und Caches; gehen beim Neustart verloren |

Welches Modul wofür zuständig ist, steht in der [Landkarte in AGENTS.md](AGENTS.md#landkarte). Begründungen, Datenmodell und Protokolle stehen in der [Spec](docs/designs/alertwerk-spec.md), die verbindlichen Architekturregeln dort in Abschnitt 2.3.

## Einrichtung

Wie man mitarbeitet (Ablauf, Prüfungen, Merge und Deploy), steht in [CONTRIBUTING.md](CONTRIBUTING.md).

Voraussetzungen: Node.js 24 oder neuer, pnpm 12 oder neuer und ein Cloudflare-Konto. Installiere Abhängigkeiten mit `pnpm install` und kopiere `.dev.vars.example` nach `.dev.vars`. Ersetze die Platzhalter lokal durch Entwicklungswerte. `SUPER_ADMIN_IDS` enthält die Twitch-User-IDs der Super-Admins; `TOPFI_ALLOWED_ORIGINS` ist die kommaseparierte Allowlist der HTTPS-Origins, die Super-Admins Kanälen zuweisen dürfen.

## Ersten Kanal einrichten

1. Setze `SUPER_ADMIN_IDS` auf deine Twitch-User-ID und `ADMIN_TOKEN` als Secret. Für Produktion ist `PUBLIC_BASE_URL` `https://alertwerk.esembe.app`; trage `PUBLIC_BASE_URL/auth/callback` als Twitch-Redirect-URI ein.
2. Als Super-Admin lege den Kanal an: `POST /admin/channels` mit `Authorization: Bearer <ADMIN_TOKEN>`, `Origin: <PUBLIC_BASE_URL>`, `Content-Type: application/json` und JSON `{ "login": "kanalname" }`. Die Antwort enthält die Einstellungs-URL `/settings/<channel_id>`.
3. Der eingeladene Broadcaster öffnet `PUBLIC_BASE_URL/auth/login` im Browser und meldet sich mit Twitch an. Nach dem Rücksprung öffnet er `PUBLIC_BASE_URL/auth/authorize?c=<channel_id>` und bestätigt die angeforderten EventSub-Scopes. Der Callback speichert das verschlüsselte Token, aktiviert den Kanal und gleicht die EventSub-Abos ab.

Sicherung und Umzug: `GET /admin/c/<channel_id>/export` (Bearer `ADMIN_TOKEN`) liefert die Konfiguration eines Kanals ohne Secrets und Dateien als JSON; `POST /admin/c/<channel_id>/import` mit `Origin` und `Content-Type: application/json` ersetzt die Konfiguration eines anderen oder desselben Kanals vollständig. Fehlen Medien oder Webhook-Ziele im Zielkanal, lehnt der Import ab und listet sie; mit `?allow_missing=1` werden die Verweise geleert. Das Format steht in `docs/designs/alertwerk-spec.md`, Abschnitt 9.

Für lokale Entwicklung setze `PUBLIC_BASE_URL` auf `http://localhost:22173` und verwende die lokale Redirect-URI in der Twitch-App. Der Identitätslogin fordert keine Scopes an; die Broadcaster-Autorisierung fordert die Scopes für die EventSub- und Helix-Funktionen an. Bei einer lokalen HTTP-Adresse schließt OAuth die Autorisierung ab, überspringt aber die Live-Webhook-Registrierung; der Status steht unter `/api/c/<channel_id>/subscriptions`. Für echte Webhooks ist eine öffentliche HTTPS-Adresse auf Port 443 erforderlich.

| Port | Zweck |
|---|---|
| 22173 | Lokaler Wrangler-Worker |
| 22174 | Für den Twitch-Mock reserviert |
| 22175 | Playwright-E2E-Worker |

Öffne die Adresse einer Szene nicht zusätzlich in einem Browser-Tab, wenn sie bereits als OBS-Browserquelle läuft. Je Szene übernimmt der neueste Overlay-Socket die Wiedergabe; ein zusätzlicher Tab verschiebt sie ab dem nächsten Alert vorübergehend von OBS in den Tab. Ein laufender Alert bleibt, wo er begonnen hat.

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

Regeln bearbeitest du im Dashboard unter **Regeln**: Der Linienplan zeigt alle Ereignisse, eine Linie öffnet ihre Regeln mit dem kataloggetriebenen Editor. `GET /api/c/<channel_id>/catalog` liefert die Ereignistypen, Felder, Gruppen und erlaubten Operatoren. Regeln lassen sich mit `GET/POST /api/c/<channel_id>/rules`, `PUT/DELETE /api/c/<channel_id>/rules/<id>` und `POST /api/c/<channel_id>/rules/reorder` lesen und bearbeiten; `?event_type=channel.follow` filtert nach Ereignistyp. Eine neue Regel steht über „Sonst“; mit `after_record_id` im Rumpf steht sie direkt unter der Regel mit dieser `record_id`.

Alert-Vorlagen und Nutzerlisten verwenden `/api/c/<channel_id>/alerts` beziehungsweise `/api/c/<channel_id>/lists`. Neue Dokumente senden `expected_revision: 0`; Änderungen und Löschungen senden die zuletzt gelesene `revision` als `expected_revision` und `record_id` als `expected_record_id`. Reorders senden die erwarteten Revisionen und Record-IDs aller Regeln als `expected_revisions` und `expected_record_ids`. Eine veraltete Revision wird mit `409 revision_conflict`, eine ersetzte Regel, Vorlage oder Liste mit `409 record_identity_conflict` abgelehnt. Bedingungen akzeptieren nur Katalogfelder und typisierte Operatoren; Fehler enthalten Feldpfade. Listen oder Alerts, die noch referenziert werden, können nicht gelöscht werden.

`GET /api/c/<channel_id>/alerts/<id>/usage` liefert zu einem Alert `alert` (`id`, `revision`, `record_id`), alle Regeln, die ihn verwenden (`rules`: `id`, `record_id`, `revision`, `event_type`, `name`, `enabled`, `is_fallback` für „Sonst“, `is_legacy_fallback`, `topfi_fallback` für den Ersatz-Alert bei „Topfi spricht“), und in `events`, womit er in der Warteschlange steht oder gerade läuft. `DELETE /api/c/<channel_id>/alerts/<id>` nimmt zusätzlich `rules` an: je verwendende Regel `id`, `expected_revision`, `expected_record_id` und `replacement_alert_id` (anderer Alert oder `null` für „nichts abspielen“; beim Topfi-Ersatz ist ein Alert Pflicht). Regeln werden in einem Schritt umgestellt und der Alert gelöscht, oder es ändert sich nichts: `409 usage_changed` (mit den aktuellen `rules`), wenn die Liste nicht mehr zum Stand passt, `409 replacement_not_found`, wenn es den Ersatz nicht mehr gibt, `409 in_use`, solange der Alert noch in der Warteschlange steht oder läuft.

Entfernte Bedingungen wie Kontoalter, Rollen, aktuelle Kategorie und Spielvergleich werden im nächsten begrenzten Tick mit Twitch-Daten ausgewertet. Bei einem fehlgeschlagenen Abruf fällt die Regel weiter; das Event-Protokoll markiert das betroffene Feld mit `enrich_failed`.

## Einstellungen, Medien und Kompositions-Editor

Listen, Zähler, Medien und Stimme liegen unter **Material**, Verbindung, Topfi und Team unter **Kanal**. Der Editor legt Alerts aus Bild-, Video-, Text-, Avatar-, Form- und Sprechanzeige-Ebenen an. Ebenen lassen sich auf der Vorschau ziehen, skalieren, einrasten, sortieren, ausblenden und sperren; mehrere lassen sich zusammen verschieben, duplizieren, löschen und als Gruppe zusammenfassen; Eigenschaften und Ein-/Ausgangszeiten können in den Seitenleisten bearbeitet werden. Der Editor hat Rückgängig und Wiederholen; gespeichert wird im Kopf. Bei einem Revisionskonflikt zeigt der Editor einen Hinweis mit „Neu laden“.

Medien werden unter **Material › Medien** hochgeladen, umbenannt und gelöscht. Unterstützt werden PNG, JPEG, WebP, GIF, WebM, MP4, MP3, Ogg und WAV bis 50 MB je Datei. Pro Kanal sind bis zu 100 eigene Medien mit zusammen 500 MB erlaubt; gemeinsame Standardmedien zählen nicht zum Kontingent. Der Bereich zeigt, wie viel davon belegt und frei ist. Gelöschte Medien liegen 30 Tage im Papierkorb und zählen so lange weiter mit; bis dahin lassen sie sich zurückholen. Besitzer, Manager und Super-Admins können sie vorher endgültig löschen. Verwendete Medien zeigen ihre Referenzen und lassen sich erst nach dem Entfernen dieser Referenzen löschen, auch wenn sie nur in der Medienliste eines Alerts stehen.

Ein Alert spielt je Ereignis zufällig ein Video, Bild oder GIF aus seiner Medienliste, nie zweimal direkt hintereinander dasselbe. Die Liste entsteht im Alert-Editor durch Anhaken in den Eigenschaften einer Video- oder Bild-Ebene; hochgeladen wird weiter unter **Material › Medien**. Mit einer Liste läuft ein Video in genau seiner Länge (höchstens 30 s, auch unter 4 s), Bilder und GIFs so lange, wie das Feld „Bilder und GIFs zeigen“ sagt (oder so lange wie ein längerer fester Sound). Videos starten erst, wenn sie abspielbar sind, höchstens 2 s nach Eingang. „In OBS abspielen“ im Alert-Editor spielt den geöffneten Alert in seiner gespeicherten Fassung, auch ohne passende Regel; ein in der Liste zur Vorschau gewählter Eintrag wird genau so gespielt. Nutzerlisten verwalten Mitglieder anhand der von Helix aufgelösten Twitch-User-ID.

**Live › Ereignisse** zeigt bis zu 500 abgeschlossene Originalereignisse und separat bis zu 50 abgeschlossene Replay-Einträge; aktive Zeilen bleiben zusätzlich erhalten. Er bietet Filter, eine Zeitleiste mit der Anzahl je Zeitabschnitt (`GET /api/c/<channel_id>/events/timeline`, beginnt frühestens beim ältesten gespeicherten Ereignis), Entscheidungsspur, Statusverlauf und Aktionsstatus. Details sind über `GET /api/c/<channel_id>/events/<seq>` abrufbar; `GET /api/c/<channel_id>/events` unterstützt Typ, Status, Test/echt, Zeit, Nutzer und Cursorfilter. `POST /api/c/<channel_id>/events/<seq>/replay` stellt nur die gespeicherte Szene erneut in die Overlay-Warteschlange. Chat, Webhook, OBS-Aktionen, Zähler, Cooldowns und Statistik werden dabei nicht erneut ausgelöst. Das Replay prüft Sperrliste und Sperrbegriffe erneut, erhält frische Medien-Zugangsdaten und wird mit Priorität 0 eingereiht; eine volle Queue bleibt unverändert. Höchstens fünf Replays je Kanal sind pro gleitender Minute erlaubt.

## Browser-E2E

`pnpm e2e` startet Wrangler lokal auf `127.0.0.1:22175` im `TEST_MODE` und führt die Playwright-Flows für Einstellungen und Kompositions-Editor aus. Der Start bricht ab, wenn der Port bereits belegt ist. Chromium einmalig installieren mit `pnpm exec playwright install chromium`.

## Szenen und OBS

Eine Szene ist eine Overlay-Seite mit eigener Adresse und Größe. Die erste gibt es immer; weitere legst du unter **Szenen** an, leer oder als Kopie, etwa für Hochkant oder eine Ecke nur für Widgets. Je Szene ist eingestellt, welche Alerts und Widgets dort liegen, was davon an ist und wo alles steht; Topfi liegt in genau einer. Unter **Szenen › Hinzufügen** kannst du vorhandene Alerts und Widgets holen oder ein Widget neu anlegen. Ein Widget, das auch in einer anderen Szene liegt, kannst du als Kopie holen. Ein neuer Alert entsteht dort mit der Vorlage „Banner“ oder „Karte“ und optional einem Auslöser; beide Vorlagen haben einen eigenen Rahmen. Die Regel entsteht erst mit „Speichern“. Bis dahin spielt bei diesem Ereignis weiter der bisherige Alert. Ohne Auslöser spielt der neue Alert nie. Nach „Verwerfen“ bleibt ein neuer Alert unter **Alerts**, und eine Widget-Kopie bleibt unter **Widgets**. Den Inhalt eines Widgets stellst du in der Szene ein; er gilt in allen Szenen, in denen das Widget liegt. Die Adresse steht in der Liste und in den Einstellungen der Szene unter „URL kopieren“.

Änderungen an einer Szene (ein- und ausschalten, verschieben, hinzufügen, entfernen, Größe, Inhalt eines Widgets) wirken erst mit „Speichern“, alle zusammen: Du kannst bei laufendem Stream in Ruhe umbauen. „Verwerfen“ stellt den Szenenentwurf zurück. Ein neu angelegter Alert oder eine Widget-Kopie bleibt dann in der jeweiligen Bibliothek; das Original eines kopierten Widgets bleibt in der Szene. Im Pult schaltet ein Widget weiter sofort.

**Fremde Seite:** Unter **Widgets** wird die `https`-Adresse eines Dienstes zum Widget, das du je Szene platzierst, ein- und ausblendest. Die Adresse zeigt Alertwerk nach dem Speichern nicht mehr, und sie steht weder im Export noch im Verlauf. In OBS darf die Browserquelle dafür keine höheren Seitenberechtigungen haben als „Lesezugriff auf OBS-Statusinformation“ (die Voreinstellung).

In OBS bekommt jede Szene eine eigene Browserquelle in ihrer Größe, mit „Audio über OBS steuern“. Ohne den Haken ist der Ton je offener Szene einmal zu hören; mit ihm hörst du Alerts selbst nur über „Erweiterte Audioeigenschaften“ › „Monitor und Ausgabe“. Liegen zwei Szenen mit demselben Alert übereinander, siehst und hörst du ihn doppelt. „Neue Adresse“ (Besitzer und Super-Admins) macht die alte sofort ungültig.

Ob für eine Szene gerade eine Seite offen ist, zeigen die Liste und **Kanal › Verbindung**; dort liegt auch der Goal-Link. Die Kopfzeile warnt erst, wenn keine Szene verbunden ist. Ist eine neue Regel aus der Szene ausstehend und die Szene nicht in OBS geöffnet, sagen die rechte Spalte und die Live-Rückfrage, dass der Alert nicht zu sehen ist. Die Regel bleibt aktiv und verdrängt „Sonst“; das Ereignis verfällt solange mit `scene_closed`. Ein Alert, der in keiner Szene an ist, ist in der Galerie, im Alert-Editor, im Regel-Editor und, wenn eine Regel ihn nutzt, im Pult so markiert.

## Aktionen, Zielleiste und OBS

`GET /api/c/<channel_id>/status` zeigt, welche Aktionsdienste eingerichtet sind und was noch fehlt. Für Claude setzt du `CF_ACCOUNT_ID`, `AI_GATEWAY_ID`, `AI_GATEWAY_TOKEN` und `ANTHROPIC_API_KEY`; fehlt ein Wert oder schlägt die Anfrage fehl, verwendet Alertwerk den lokalen Fallback-Text. Für Stimme setzt du entweder `GOOGLE_TTS_API_KEY` oder `GOOGLE_SA_KEY_B64` (base64-kodiertes Google-Service-Konto-JSON). Ohne TTS-Konfiguration läuft der Alert ohne Stimme. Die Variablen sind in `.dev.vars.example` aufgeführt.

Chat-Antworten senden mit dem gespeicherten Broadcaster-Benutzer-Token als Broadcaster (`sender_id`). Die Autorisierung muss `user:write:chat` und `user:bot` enthalten; bei fehlender Konfiguration oder fehlenden Scopes bleibt die Aktion ohne Chat-Ausgabe und der Status meldet sie.

Discord-Ziele legst du mit `POST /api/c/<channel_id>/webhook-targets` an, zum Beispiel mit `{ "name": "Discord", "url": "https://discord.com/api/webhooks/<webhook_id>/<webhook_token>" }`. Die Antwort liefert eine Ziel-ID. Vollständige URLs werden verschlüsselt gespeichert; `GET /api/c/<channel_id>/webhook-targets` gibt nur Name und Host zurück. Regeln verwenden diese Ziel-ID in einer `webhook`-Aktion mit `template` und Platzhaltern.

Für eine Zielleiste konfigurierst du den Zähler und sein Ziel mit `PUT /api/c/<channel_id>/counters/subs` und JSON `{ "label": "Subs", "goal": 50 }`. `GET /api/c/<channel_id>/links` liefert den Goal-Link; hänge `?counter=subs` an und füge ihn als OBS-Browserquelle hinzu. Eine `counter`-Aktion mit `{ "counter": "subs", "delta": 1 }` erhöht den Stand live. `POST /api/c/<channel_id>/counters/subs/reset` setzt ihn zurück.

Den Stand änderst du mit `POST /api/c/<channel_id>/counters/<name>/value` und entweder `{ "value": 12 }` (setzen) oder `{ "delta": -1 }` (relativ, höchstens ±1.000.000). Die Antwort ist der Zähler mit `name`, `label`, `value` und `goal`.

Für den TTS-Cache richte in R2 eine einzelne Lifecycle-Regel für das Präfix `tts/` ein, die Objekte nach sieben Tagen löscht. Die Cache-Schlüssel liegen unter `tts/<channel>/…`, daher deckt diese Regel alle Kanäle ab.

Eine `obs_scene`-Aktion verwendet zum Beispiel `{ "scene": "Starting", "return_scene": "Main", "return_after_ms": 8000 }`. Füge die Adresse einer Szene (**Szenen**, „URL kopieren“) als direkte OBS-Browserquelle hinzu und ergänze lokal ihr Fragment um `#obs=127.0.0.1:4455&pw=<obs_websocket_password>`. Den Wechsel führt eine Seite aus, eine Quelle mit diesem Fragment genügt. Aktiviere den OBS-WebSocket-Server in OBS. Host, Port und Passwort bleiben im URL-Fragment des lokalen Browsers und werden nicht an Alertwerk gesendet; OBS-Szenenwechsel funktionieren nur, wenn das Overlay direkt in OBS läuft.

## Lokal starten

`pnpm dev` startet Wrangler auf Port 22173.

### Lokal ohne Twitch ausprobieren

Der Test-Login legt den Kanal `4567` an und meldet dich als dessen Besitzer an. Er antwortet nur bei `TEST_MODE=1` und einer `PUBLIC_BASE_URL` auf localhost, sonst mit 404. Setze `TEST_MODE` nie für ein Deployment.

1. Kopiere `.dev.vars.example` nach `.dev.vars` und ergänze die Zeile `TEST_MODE=1`. Ersetze `LINK_KEY` und `SESSION_KEY` durch je eine Ausgabe von `openssl rand -base64 32` und `TOKEN_ENC_KEYS` durch `v1:` plus eine weitere. Leere alle übrigen Werte, die noch `replace-me` enthalten (nichts hinter dem `=`), sonst ruft der Worker trotz Testmodus Twitch, das AI Gateway und Google TTS mit den Platzhaltern auf.
2. Starte `pnpm dev` und öffne `http://localhost:22173/channels` in Chrome oder einem anderen Chromium-Browser.
3. Führe in der Browser-Konsole (F12) diese Zeile aus. Der Browser übernimmt das Session-Cookie aus der Antwort und öffnet das Dashboard:

   ```js
   fetch("/__test/session", { method: "POST" }).then(async (r) => { const s = await r.json(); if (r.ok) location.assign(s.settings); else console.error(r.status, s); })
   ```

4. Löse unter **Live › Pult** mit „Test senden“ einen Test-Alert aus, oder in derselben Konsole:

   ```js
   fetch("/api/c/4567/test", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ type: "channel.raid", fixture: { viewers: 5 } }) }).then((r) => r.json()).then(console.log)
   ```

Um den Alert zu sehen, öffne vorher die Adresse der ersten Szene (**Szenen**, „URL kopieren“). Die Anmeldung hält eine Stunde; antwortet die API danach mit `401`, Schritt 3 wiederholen. Schlägt der Login mit `channel_activation_failed` fehl, steht die Ursache im Terminal von `pnpm dev`.

## Prüfen

- `pnpm test`
- `pnpm typecheck`
- `pnpm lint`
- `pnpm e2e`
- `! grep -rnE '[0-9]{6,}' src tests wrangler.jsonc .dev.vars.example`

## Deploy

Die Produktion wird über ein veröffentlichtes GitHub-Release deployt, nicht durch den Merge auf `main` (siehe [CONTRIBUTING.md](CONTRIBUTING.md#merge-und-deploy)). Die folgenden Schritte sind für die Einrichtung und das Deployen von Hand.

Lege die benötigten Cloudflare-Secrets mit `pnpm exec wrangler secret put <NAME>` an und deploye anschließend mit `pnpm run deploy`. Der Befehl nutzt `wrangler.jsonc`, baut damit Worker und Dashboard mit Vite und deployt danach beide zusammen. Für R2 muss der Bucket `alertwerk-media` im Konto angelegt sein. Die Custom Domain `alertwerk.esembe.app` steht in `wrangler.jsonc`; Cloudflare muss sie dem Konto zuordnen. Kontoabhängige Secrets und Bindings werden mit Wrangler eingerichtet.

### Eigene Testinstanz

`pnpm run deploy:test` deployt in dein eigenes Cloudflare-Konto: Worker `alertwerk-test` auf `workers.dev`, eigener Bucket, eigene Durable Objects. Die Werte stehen unter `env.test` in `wrangler.jsonc`; du änderst keine versionierte Datei. Der Befehl baut immer neu und bricht vor dem Deploy ab, wenn die gebaute Konfiguration auf Name, Route oder Bucket der Produktion zeigt. Nimm dafür nie `pnpm run deploy` oder `wrangler deploy` direkt, und gib bei allen `wrangler secret`-Befehlen `--env test` an.

Das Konto braucht ein [R2-Abo](https://developers.cloudflare.com/r2/get-started/) (im Dashboard abschließen, Freikontingent enthalten). Für die SQLite-Durable-Objects [genügt der Free-Plan](https://developers.cloudflare.com/workers/platform/pricing/).

1. Anmelden und Bucket anlegen. Bei Zugriff auf mehrere Konten vorher `CLOUDFLARE_ACCOUNT_ID` auf das eigene setzen. Ohne `--no-update-config` bietet Wrangler an, den Bucket in den Produktionsteil von `wrangler.jsonc` einzutragen.

   ```sh
   pnpm exec wrangler login
   pnpm exec wrangler r2 bucket create alertwerk-test-media --no-update-config
   ```

2. `pnpm run deploy:test`. Beim ersten Mal fragt Wrangler eventuell nach einer `workers.dev`-Subdomain. Die ausgegebene Adresse `https://alertwerk-test.<subdomain>.workers.dev` ist deine `PUBLIC_BASE_URL` (ohne Pfad). Bis zu den Secrets antworten Login und Admin-API mit `503`.
3. Eine eigene Twitch-App auf [dev.twitch.tv](https://dev.twitch.tv/console/apps) anlegen, nicht die der Produktion mitbenutzen. Redirect-URI: `<PUBLIC_BASE_URL>/auth/callback`.
4. Pflicht-Secrets setzen; sie gelten sofort, ohne neuen Deploy. `ADMIN_TOKEN` (mindestens 32 Zeichen) brauchst du in Schritt 5 wieder.

   ```sh
   for name in PUBLIC_BASE_URL TWITCH_CLIENT_ID TWITCH_CLIENT_SECRET ADMIN_TOKEN; do
     pnpm exec wrangler secret put "$name" --env test
   done
   for name in EVENTSUB_SECRET LINK_KEY SESSION_KEY; do
     openssl rand -hex 32 | pnpm exec wrangler secret put "$name" --env test
   done
   echo "v1:$(openssl rand -base64 32)" | pnpm exec wrangler secret put TOKEN_ENC_KEYS --env test
   ```

   Optional: `SUPER_ADMIN_IDS` (Super-Admin im Dashboard, nötig für Topfi-Zugangsdaten), `TOPFI_ALLOWED_ORIGINS` (Topfi), `CF_ACCOUNT_ID`, `AI_GATEWAY_ID`, `AI_GATEWAY_TOKEN` und `ANTHROPIC_API_KEY` (Claude-Texte, nur zusammen), `GOOGLE_TTS_API_KEY` oder `GOOGLE_SA_KEY_B64` (Stimme). `DEV_MODE` und `TEST_MODE` nie setzen.
5. Ersten Kanal anlegen und autorisieren: Schritte 2 und 3 unter [Ersten Kanal einrichten](#ersten-kanal-einrichten), mit deiner `PUBLIC_BASE_URL`.

## Secrets und Variablen

Die vollständige Variablenliste und lokale Platzhalter stehen in `.dev.vars.example`: Twitch-App, EventSub-Signatur mit 10-100 druckbaren ASCII-Zeichen, Super-Admin-IDs, Admin-/Link-/Session-Schlüssel, Token-Verschlüsselung, Topfi-Origin-Allowlist, öffentliche Basis-URL, AI Gateway und Google TTS. Die Topfi-Schlüssel sind kanalbezogen und werden verschlüsselt gespeichert.
