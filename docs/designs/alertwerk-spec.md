# Alertwerk: Implementierungsspezifikation

Stand: 2026-12-01, Rev. 4. Status: freigegeben zur Umsetzung.
Diese Datei ist die einzige Implementierungsvorlage für Alertwerk und ersetzt den Abschnitt "Wedge spec" in `docs/memos/twitch-alerts-wedge.md`. Das Memo bleibt als Entscheidungshistorie bestehen (D1–D9, Eng Review, Outside Voice). Wo dieses Dokument dem Memo widerspricht, gilt dieses Dokument.

### Stand gegenüber dem Code

Die Spec ist der Entwurf, nach dem Alertwerk gebaut wurde. Weicht sie vom Code ab, gilt der Code. Den heutigen Aufbau beschreibt das [README](../../README.md#architektur-im-überblick), die Module die [Landkarte in AGENTS.md](../../AGENTS.md#landkarte). Die Architekturregeln in Abschnitt 2.3 bleiben verbindlich.

Diese Teile sind überholt oder nicht gebaut:

| Abschnitt | Abweichung |
|---|---|
| 3.1 | Der SQL-Block zeigt den Entwurf. Maßgeblich sind das Schema und die Migrationen in `src/channel/schema.ts`. Im Block fehlen die Tabellen `sub_transition`, `media_upload_reservation`, `change_entry` und `change_element` (die beiden letzten beschreibt der Text unter dem Block), `widget`, `widget_place` und `widget_live` (ab Migration 18, sie stehen in einem eigenen Block darunter) sowie spätere Spalten, etwa `revision`, `record_id`, `arrival_seq`, `alert.media_last_id`/`alert.media_next_id`, `rule.include_gifts` und `media.trim_start_ms`/`media.trim_end_ms` (beide INTEGER, nullable, ab Migration 16) und `media.trashed_at` (ab Migration 17); `sub_end_reconcile` hat dort einen anderen Primärschlüssel. |
| 3.2 | `channel` und `webhooks_per_day` gibt es nicht. `tokens` heißt im Code `user_token`. Der Code verwendet weitere Schlüssel, die hier fehlen. |
| 3.6 | Das Verzeichnis speichert zusätzlich verbrauchte OAuth-States, verschlüsselte Identitäts-Tokens und die Belegung der Chat-Plätze (`src/directory.ts`). |
| 7.6 | Die Nachricht `mirror` gibt es nicht; weitere Seiten derselben Szene zeigen nichts an. |
| 7.5, 7.6 | Vorgeladen werden nur die Medien des nächsten wartenden Alerts (höchstens 10), gesendet als `{t:"prefetch", media:[{url, kind, full?}]}` (7.4, 7.5). Animationen nutzen nicht die Web Animations API, sondern Timer, `requestAnimationFrame()` und CSS-Transitions. |
| 9 | Unter `/admin/c/<id>` wurden die Pfade `status`, `subscribe`, `test` und `export-fixture/<message_id>` nicht gebaut. Status, Abo-Abgleich und Test gibt es für angemeldete Nutzer unter `/api/c/<id>`. |
| 12 | Die Karten beschreiben die gewünschten Fälle, nicht den Testbestand. |
| 13 | Historischer Plan bis zum Demo. Datei- und Testnamen dort entsprechen teils nicht dem heutigen Stand. |

### Änderungsprotokoll (Rev. 3)

- **D11 — Mehrkanalige Laufzeit**: je Twitch-Kanal eine `ChannelObject`-Instanz unter der numerischen Broadcaster-ID; `DirectoryObject` verwaltet Kanäle, Mitglieder und Benutzer-Sitzungen. Kanal-IDs in Routen und R2-Schlüsseln isolieren Zustand und Medien.
- **D12 — Kanalfreigabe**: Super-Admin legt über `/admin/channels` einen eingeladenen Kanalbesitzer an. Der Settings-Link ist die Einladung; der Broadcaster meldet sich an und autorisiert anschließend den eigenen Kanal. Bis dahin (Status `invited`) können Super-Admins und Manager des Kanals ihn vorbereiten (Regeln, Alerts, Medien, Listen, Zähler, Szene, Stimme, Topfi); Twitch-Funktionen bleiben bis zur Autorisierung aus. Die Autorisierung behält alle vorbereiteten Daten.
- **D13 — Manager**: Besitzer und Super-Admin dürfen Manager verwalten, Manager sehen das Team, ohne es zu ändern; die Teamverwaltung kann später ergänzt werden. Berechtigungen werden serverseitig geprüft.
- **D14 — Rollenmatrix**: Manager, Besitzer und Super-Admin haben getrennte Rechte; insbesondere dürfen nur Besitzer und Super-Admins Links rotieren und das Team ändern, Super-Admins verwalten Kanalzugang; Manager dürfen das Team ansehen, Szenen löschen, Medien im Papierkorb endgültig löschen und die Twitch-Ereignisse sehen und abgleichen; die Topfi-Zugangsdaten setzen Besitzer, Manager und Super-Admins (Issue #83).
- **D15 — Kapazität**: höchstens drei aktive Kanäle; Chat-Regeln dürfen höchstens auf zwei Kanälen aktiviert sein. Die Kapazitätsprüfungen erfolgen im Directory.
- Unverändert aus Rev. 2: Kompositions-Alerts, Bühnenhalter, Topfi-Antwortmatrix und Relais, Dedupe, Regel-Auswertung, Aktionszustände, Sprechtext-Richtlinie, Test-Pfad, Twitch-Fakten, Upload-Limits, Chat-Schreibbudget, Shoutout-Entfall, Follow-Welle und anonyme Cheers.

### Änderungsprotokoll (Rev. 4)

- **Issue #27 — Abo-Upgrades**: eventgespeister Abo-Zustand plus Helix-Snapshot, Chat-Hinweise für Prime-/Geschenk-Umstiege, optionale Bedingungen und Platzhalter auf `channel.subscribe`. Nur Regeln, die eines der vier neuen Felder verwenden, warten höchstens `SUB_NOTICE_HOLD_MS`; andere Subscribe-Alerts bleiben sofort.
- **Issue #54 — Topfi im Alert-Overlay** (2026-12-06): Topfi-iframe und validiertes `postMessage`-Relais laufen in der Overlay-Seite über deren Besitzer-Socket; Stage-Seite, Stage-Socket und Stage-Link entfallen. Die verschlüsselten Zugangsdaten speichern `overlay_url`, `api_url` und `api_key`, mit Lesekompatibilität für bestehende Blöcke. Der Besitzer erhält bei gültigem `hello`, Besitzerwechsel und Topfi- oder Szenengeometrie-Änderungen die versionierte Nachricht `{t:"topfi_config", version, src, scene}`; die Seite aktualisiert Widget und Geometrie ohne vollständigen Reload. Ein Reload wegen einer nicht von der aktuellen CSP erlaubten Origin wartet, bis Alerts, Topfi-Aufträge und OBS-`return_scene`-Aktionen abgeschlossen sind, und wird verworfen, sobald eine neuere Konfiguration wieder zur CSP passt. Bereits geöffnete OBS-Browserquellen müssen nach diesem Deploy einmal manuell aktualisiert werden, damit sie das neue Protokoll laden.
- **Issue #83 — Topfi-Zugangsdaten für Besitzer und Manager** (2026-12-16): `PUT /api/c/<id>/topfi/secrets` und das Zugangsdaten-Formular der Topfi-Einstellungen stehen Besitzer, Manager und Super-Admin offen (bisher nur Super-Admin); Origin-Allowlist, Validierung und Maskierung bleiben unverändert. D14 und Rollenmatrix angepasst.
- **Issue #75 — Kanal im Dashboard anlegen** (2026-12-16): Super-Admins legen auf `/channels` per Twitch-Login einen Kanal an und kopieren den Einladungslink; `GET /api/channels` liefert dafür `super_admin`.
- **Issue #84 — Eingeladene Kanäle vorbereiten** (2026-12-16): Super-Admins und Manager öffnen eingeladene Kanäle im Dashboard (Banner „Noch nicht autorisiert“), bearbeiten Konfiguration, Medien und Topfi-Einstellungen, Mitglieder lassen sich schon vor der Autorisierung hinzufügen (der Login wird mit dem App-Token aufgelöst); EventSub-Abgleich und Chat-Ausgaben antworten `409 channel_not_active` (Link-Rotation und `GET /links` bis #241 ebenfalls); `prepare` im Channel-DO, `activate` behält die vorbereiteten Daten.
- **Issue #241 — Overlay-Adresse vor der Autorisierung** (2026-12-27): Eingeladene Kanäle haben Overlay- und Goal-Adresse schon vor der Twitch-Autorisierung, für dieselben Rollen wie aktive (`GET /links`, `POST /links/:role/rotate`). Overlay und Goal verbinden sich und spielen Test-Alerts samt Medien und Ton. Echte Ereignisse, EventSub, Twitch-Token, Chat-Ausgaben und Live-Abfragen (auch Avatar und Raid-Kategorie, soweit nicht zwischengespeichert) bleiben bis zur Autorisierung geschlossen. `prepare` setzt dafür den Merker `awaiting_authorization`, `activate` entfernt ihn; die Adresse bleibt dieselbe, auch nach einer Rotation und nach fehlgeschlagener Aktivierung. Gesperrte Kanäle und Kanäle mit verlorener Autorisierung (Verzeichnis weiter `active`) bekommen keine Adresse und keine Verbindung.
- **Issue #92 — Topfis Lage und Sichtbarkeit** (2026-12-16): Lage im 1920×1080-Raster der Widget-Seite; das Overlay meldet eine in OBS ausgeblendete Quelle sofort über `sichtbar` im iframe-Fragment (7.7).
- **Issue #105 — Ersatz-Alert nach Verwerfen** (2026-12-16): Verwirft Topfi ein angenommenes Ereignis, bevor etwas zu hören war (`discarded` mit `sent_to_widget=false`), läuft einmalig der lokale Alert aus `fallback_alert_id`, statt nur die Bühne freizugeben (6.2 „Ersatz nach Verwerfen“, 5.2, 7.7).

Verwandte Dateien:
- sensitron/Topfi `docs/api/openapi.yaml`, 1.0.0-entwurf.3 (OpenAPI 3.1) samt Design-Notiz: der verbindliche Vertrag der Topfi-Delegation (Topfi hostet die API und das Widget, Alertwerk ist die "Regie" und ruft). Hostnamen stehen hier nur als Platzhalter `<topfi-host>`. Bei Widerspruch gilt Topfis Vertrag; ein eigener Alertwerk-Entwurf besteht nicht mehr. Das Bedingungsvokabular (Abschnitt 4) stammt aus der Twitch-EventSub-Referenz.
- Design-Tokens: `twitchChatOverlay/DESIGN.md` (Chatwerk Studio), siehe Abschnitt 8.

Konventionen: Prosa deutsch, Bezeichner, SQL, JSON, Pseudo-Code englisch. Alle IDs in Beispielen sind Platzhalter. Zeiten in der Datenbank sind Unix-Millisekunden (`INTEGER`), außer wo `*_at` ausdrücklich ISO-8601 aus Twitch ist.

---

## 1 Zweck & Umfang

### 1.1 Zweck

Alertwerk empfängt Twitch-Ereignisse per EventSub-Webhook, wertet frei konfigurierbare Regeln aus und führt dafür Aktionen aus: Alert im Overlay (Komposition aus Video-, Bild-, Text- und Avatar-Ebenen mit Sound, optional KI-Text und TTS), Delegation an Topfi, Chat-Antwort, Webhook (z. B. Discord), OBS-Szenenwechsel, Zähler/Zielleiste. Es läuft auf Cloudflare Workers mit einer SQLite-Durable-Object-Instanz je Kanal, einem Directory-Durable-Object und R2. Mehrere Kanäle sind durch IDs und Rollen isoliert.

Begriffe (verbindlich, in Code und UI einheitlich):
- **Event**: ein eingegangenes Twitch-Ereignis (Tabelle `event`, Queue und Log in einem).
- **Alert**: eine Vorlage, die den gesamten Inhalt der Alert-Box als **Komposition** von Ebenen beschreibt (Video, Bild, Text, Avatar, Sprechanzeige; dazu Sound, KI, TTS). Kein Ereignis.
- **Regel**: Event-Typ + Bedingungen + Aktionen. Pro Event-Typ eine geordnete Liste.
- **Aktion**: Baustein, den eine Regel auslöst (`alert`, `topfi`, `chat_reply`, `webhook`, `obs_scene`, `counter`, `ignore`).
- **Liste**: benannte Nutzerliste (nach Twitch-User-ID), darunter die System-Liste `blocklist`.

### 1.2 Umfang bis zum Demo am 2026-12-07

Alle Event-Typen laufen bis zum Demo (Entscheidung von sb, 2026-11-28, gegen die Empfehlung "Kern zuerst", Risiko akzeptiert). Der Umfang bleibt vollständig; das Risiko wird über die Reihenfolge begrenzt (Abschnitt 13: vertikale Scheiben, Kürzungsreihenfolge), nicht durch Streichen:

| Event-Typ (EventSub) | Version | Anzeigename |
|---|---|---|
| `channel.raid` | 1 | Raid |
| `channel.follow` | 2 | Follow |
| `channel.subscribe` | 1 | Neuer Sub |
| `channel.subscription.gift` | 1 | Verschenkte Subs |
| `channel.subscription.message` | 1 | Resub mit Nachricht |
| `channel.cheer` | 1 | Cheer |
| `channel.bits.use` | 1 | Bits-Nutzung (Power-ups) |
| `channel.channel_points_custom_reward_redemption.add` | 1 | Kanalpunkte-Einlösung |
| `channel.shoutout.create` | 1 | Shoutout gesendet |
| `channel.shoutout.receive` | 1 | Shoutout erhalten |
| `channel.hype_train.begin` / `.progress` / `.end` | 2 | Hype Train Start / Fortschritt / Ende |
| `channel.chat.message` | 1 | Chat-Befehl oder Chat-Text (neu; Abo erst mit der ersten Chat-Regel oder einem Widget, das den Chat liest) |
| `alertwerk.test` | 1 | Test (synthetisch, nie von Twitch) |
| `alertwerk.follow_wave` | 1 | Follow-Welle: Zusammenfassung (synthetisch, von Alertwerk selbst erzeugt, 5.7 Nr. 5) |

Zusätzlich abonniert, aber keine Alert-Typen: `stream.online` v1 und `stream.offline` v1 (Session- und Live-Status, Abschnitt 4.3) sowie, solange ein Widget den Chat liest, `channel.chat.message_delete` v1 und `channel.chat.clear_user_messages` v1 (Moderation, 9.1).

Diese Tabelle beschreibt die eingehenden Twitch-EventSub-Typen. Regeltypen sind ein separates Vokabular: `channel.subscribe` und `channel.subscription.message` werden für die Regelauswertung auf den virtuellen Typ `alertwerk.sub` abgebildet. Der virtuelle Typ wird nur in Regeln, im Regel-Katalog und in der Regeln-API gespeichert; Event-Zeilen, Roh-Payloads, EventSub-Abos und der Event-Log behalten den tatsächlichen Twitch-Typ. Bedingungen auf `ctx.sub_kind` unterscheiden `new` (UI: „neu“) und `renewal` (UI: „verlängert“).

Ebenfalls im Umfang bis zum Demo: Regel-Engine mit allen Event-Feldern, Nutzerlisten, Alerts als Komposition (mit Video, Bild, Text, Avatar und Kompositions-Editor), Topfi-Delegation, Aktionen (Abschnitt 6), Zielleisten-Overlay, Queue-Priorität, Einstellungsseite komplett (Abschnitt 8).

Nicht im Umfang: SE-Tips, Einbettung in SE/SA-Widgets, Shoutouts senden (übernimmt der bestehende Chat-Bot BroBot; die Event-Typen `channel.shoutout.create`/`.receive` bleiben), Shoutout-Clip-Wiedergabe, Self-Service-Billing und automatische Quotensteuerung, weitere TTS-Anbieter (Azure, ElevenLabs, Workers AI; kommen nach dem Demo hinter derselben `speak()`-Schnittstelle, `TODOS.md` P2), Twitch-Mock-Server (Port 22174 bleibt reserviert).

### 1.3 Der ehrliche Risikohinweis

Subs, Gifts, Resubs, Bits, Power-ups und Hype Train können vor dem Live-Stream nur über den Test-Knopf (synthetische Events durch die echte Pipeline) und über Fixtures geprüft werden. Dass Twitch genau diese Payloads mit genau diesen Feldern liefert, ist bis zum ersten echten Ereignis unbelegt. Ob die Twitch CLI `bits.use` und Hype Train v2 auslösen kann, ist ungeprüft; Alertwerk verlässt sich auf Fixtures und Test-Knopf. Konsequenzen für die Umsetzung:
1. Der Event-Parser (`src/events.ts`) ist tolerant: unbekannte Zusatzfelder werden ignoriert, fehlende optionale Felder ergeben `null`, kein Parser-Fehler verwirft ein Event: ein bekanntes Event mit fehlerhaften Pflichtfeldern wird als `failed` mit Roh-Payload festgehalten.
2. Das rohe Payload jedes Events, das in die Pipeline gelangt, wird gespeichert (`event.payload`), damit nach dem ersten echten Event Fixtures aus dem Log erzeugt werden können (Payload über `GET /api/c/<id>/events/:seq`). Bei gesperrten Nutzern ist der Nachrichtentext in dieser Antwort maskiert, IDs und Namen sind es nicht. Echte IDs, Namen und andere Personendaten gehören nicht in Fixtures im Repo und werden vorher durch Platzhalter ersetzt. Ausnahme: Chat-Nachrichten ohne passende Regel (Silent-Pfad, 5.3) werden nicht gespeichert, sonst wäre der Free-Plan-Schreibbudget (11.1) verbraucht.
3. Die Generalprobe (T8 in Abschnitt 13) deckt mindestens Raid, Follow und eine echte Kanalpunkte-Einlösung mit echten Anbietern ab; alles andere ist durch Fixtures und Test-Knopf abgesichert, nicht durch Twitch.

Weitere Prämissen (unverändert aus dem Memo): Twitch EventSub per Webhook ist die einzige Ereignisquelle; Claude `claude-haiku-5-5` über Cloudflare AI Gateway; TTS im Wedge nur Google Cloud TTS (API-Schlüssel oder Service-Konto, 10.2); Secrets-Disziplin ab Commit 1 (Abschnitt 10); Deploy auf der konfigurierten Custom Domain.

---

## 2 Architektur

### 2.1 Komponenten

- **Worker** (`src/index.ts`): Routing, Signatur-/Token-/Session-Prüfung, statische Seiten (Assets-Binding, geschützte Pfade laufen zwingend über den Worker), `/media`, leitet an das DO weiter. Zustandslos.
- **Durable Object `ChannelObject`** (`src/channel.ts` und `src/channel/`, eine Instanz je Broadcaster-ID): SQLite, Dedupe-Ledger, Regel-Auswertung, Queue, Bühnenzustand, ein Alarm-Scheduler, WebSockets mit Hibernation.
- **Durable Object `DirectoryObject`** (`src/directory.ts`, Name = `directory`): SQLite-Verzeichnis für Kanäle, Mitglieder und Benutzer-Epochen. Nicht auf Webhook- oder Overlay-Hot-Path.
- **R2** (Binding `MEDIA`): Medien (`c/<id>/media/<uuid>`), TTS-Clips (`tts/<id>/<sha256>.mp3`), Standard-Medien (`default/*`).
- **Statische Dateien** (Binding `ASSETS`): Dashboard für `/channels` und `/settings/<id>`, Standard-Medien (`/default/*`).
- **Vom Worker gerenderte Seiten** (`src/stage.ts`): `/o/<token>` und `/s/<token>` (Alert-Box einer Szene, in der Topfi-Szene mit eingebettetem Topfi-Widget, dazu die Rahmen eingeblendeter fremder Seiten), `/goal/<token>` (Zielleiste).
- **Kanalauflösung**: tokenbasierte Pfade enthalten eine signierte Kanal-ID; der Worker prüft den HMAC vor `CHANNEL.getByName(id)`. API- und Admin-Routen nutzen `DIRECTORY`, danach erst das Kanal-DO.
- Externe Dienste: Twitch (EventSub, Helix, OAuth), Cloudflare AI Gateway (Claude), Google Cloud TTS, pro Kanal konfiguriertes Topfi (Origins nur aus `TOPFI_ALLOWED_ORIGINS`), Discord-Webhook-Ziele, 7TV (Emote-Listen für Hot Words aus dem Alarm-Tick, Bilder im Overlay), OBS (nur vom Overlay aus, lokal).

### 2.2 Datenfluss

```
Twitch EventSub --POST /eventsub--> Worker (src/index.ts)
  |  twitch.ts: 64-KB-Cap, HMAC über rohe Bytes, +-10 min, erwartete Subscription
  |     (Typ, Version, Callback, Bedingung je Typ); Kanal aus Broadcaster-Bedingung
  |     (bei Raid: to_broadcaster_user_id); Challenge ohne DO, Revocation je Kanal
  |  await env.CHANNEL.getByName(channelId).ingest(...)
  v
DO Channel  --- ingest(), synchron, vor jedem await ------------------------
  |  1 Chat: Widgets hören mit (5.3), dann Vorfilter (einziger stiller Pfad, kein SQL)
  |  2 Parse; fehlerhaft -> Zeile 'failed' mit Roh-Payload
  |  3 COMMIT (eine Transaktion): seen_id (Dedupe) + Systemfilter (Gift, Sub-Merge)
  |     + Actor/Blocklist + evaluate() (lokale Bedingungen zuerst, ctx-Snapshot,
  |     Cooldown, Gewichtswahl) + event-Zeile (seq) + Statistik (nicht bei Test)
  |  4 scheduleAlarm() (Wecker steht fest, bevor 204 geht) -> 204
  |  Fehlen entfernte Daten (Kontoalter, Rolle, Kategorie), obwohl alle lokalen
  |  Bedingungen passen: status=pending_eval, Auswertung im Tick
  v
alarm() ("Tick", ein Scheduler, eine Alarmzeit = min(persistierte Fälligkeiten))
  1 pending_eval auflösen (höchstens ca. 10 Events, Get Users gebündelt,
    Auswertung in seq-Reihenfolge je Cooldown-Bereich)
  2 drei Spuren nebeneinander (Promise.allSettled, begrenzt, gemeinsame 8-s-Deadline):
      Anreicherung | fx-Spur (Aktionen eines Events nacheinander, Zustand je Aktion)
      | Alert-Kette (nur wenn die Bühne frei ist und eine Zielseite offen ist)
  3 Bühne: nächstes 'queued' nach (priority DESC, seq ASC) nimmt die Bühne
      (setzt deadline_at, eine Transaktion, vor dem ersten await)
        topfi-Aktion -> GET /api/v1/status -> POST /api/v1/events -> Antwortmatrix 6.2
        alert-Aktion -> Get Users (Avatar) || Get Channel -> greet() (Claude)
                        -> speak() (TTS -> R2) -> scene JSON -> WS {alert}
  4 Deadline- und Aufräumarbeit (Trimmen, TTL 120 s, stündliche Token-Prüfung)
        |                                   ^ {started|done, id, delivery_id}
        v                                   |
 WS (hibernierend), Ziel-Sockets     <------+-----> Alert-Box /o/<token>
        |  {alert} {obs} {counter} {prefetch}          |-- fetch /media/<key>
        |                                              '-- obs-websocket (lokal)
        '--> Goal-Socket /goal/<token>  {counter}
  Alert-Box /o/<token> oder /s/<token>, je Szene eine Seite
        |-- {alert}, {obs}, {counter}, {prefetch}
        |-- transparente Alert-Leinwand
        '-- Topfi-iframe darunter (nur Topfi-Szene) -- validierte postMessage --> {topfi_msg} über denselben Socket
             https://<topfi-host>/widget#key=...
Admin/Settings: /auth/*  /api/*  /admin/*  -> derselbe DO
```

### 2.3 Architekturregeln (verbindlich)

1. **Auswertung synchron**: `ingest()` führt Dedupe, Systemfilter, Auswertung, Cooldown und Statistik ohne `await` auf Netzwerk aus. Das DO-SQLite ist synchron (`ctx.storage.sql.exec`); die Transaktion über `ctx.storage.transactionSync`. Dedupe-Eintrag, Sub-Merge-Eintrag und Entscheidung stehen in **einer** Transaktion.
2. **Nie Netzwerk im Webhook-Pfad.** Topfi-Aufrufe, Helix, Claude, TTS, Chat, Webhooks laufen nur im Alarm-Tick. Der Worker antwortet nach dem Commit mit 204. Schlägt der DO-Aufruf fehl, antwortet der Worker 5xx, damit Twitch erneut zustellt.
3. **Ein Scheduler.** Es gibt eine Funktion `nextWake()` über **persistierte, zustellbare** Arbeit (5.2). Sie wird nach jedem Übergang aufgerufen und setzt `setAlarm`; der Wert wird committet, bevor ein Handler 204 zurückgibt. Kein Handler setzt `setAlarm(now)` blind. Die Deadline eines Halters wird nie von einem späteren Alarm überschrieben.
4. **Ziele einer Zustellung**: Ein Kanal hat die erste Szene (`main`) und beliebig viele weitere. Ein Alert geht an je eine Seite jeder Szene, in der er eingeschaltet ist: das sagt in jeder Szene, auch in `main`, seine Zeile in `overlay_alert`; ohne Zeile liegt er dort nicht. Jedes Ziel bekommt den Platz und das Medien-Token seiner Szene, nie das einer anderen; eine weitere Szene ohne Token ist kein Ziel. Die Seite einer Szene ist ihr offener Overlay-Socket mit frischem Lebenszeichen und dem größten `helloAt` (Hibernation-Attachment, 7.6), weitere Seiten derselben Szene bekommen nichts. „Besitzer“ ohne Zusatz ist die Seite der Topfi-Szene (6.2). `started`/`done` zählen über die `delivery_id` der Zustellung, je Szene und nur vorwärts (5.2). **Nach dem Senden wird nie neu eingereiht**: Ein Alert spielt je Szene höchstens einmal, auch wenn eine Quittung verloren geht oder die Seite wechselt.
5. **Reihenfolge der Auswertung ist Datenmodell**: Regeln liegen in expliziter Drag-Reihenfolge (`rule.position`), erster Treffer gewinnt, kein `continue`. Events sind durch `seq` (stabile Ingest-Reihenfolge) geordnet, nie durch Zeitstempel allein.
6. **Ein Quellvokabular**: `src/shared/catalog.ts` (Event-Typen, Felder, Operatoren, Platzhalter, deutsche Labels) wird von Auswertung, API-Validierung und Einstellungsseite gemeinsam genutzt. Ebenso `src/shared/compose.ts` (Kompositions-Schema, Validierung, Auflösung) von Server, Alert-Box und Editor.
7. **Nie deployen, während gestreamt wird**: ein Deploy trennt die hibernierenden Sockets.
8. **Eine Bühne, ein Halter.** Lokale Alerts und das Topfi-Widget eines Kanals spielen nie gleichzeitig, in welchen Szenen sie auch liegen. Halter ist die **eine** Event-Zeile mit `deadline_at IS NOT NULL` (ein partieller Unique-Index erzwingt "höchstens eine"). Es gibt keinen zweiten Seiten- oder Socket-Halter, auch wenn eine Zustellung an mehrere Seiten geht; die Bühne wird frei, wenn jedes Ziel `done` gemeldet hat, sonst an der gemeinsamen Frist. Die Bühne wird in derselben `transactionSync` genommen, die den Status setzt, vor dem ersten `await` (Abschnitt 5.2, 6.2).
   - Bei einem POST ohne gesicherte Antwort markiert allein `plan.topfi.may_play_until` den ungewissen Zustellversuch. Solange das Feld besteht, bleibt `deadline_at` auf der ursprünglichen Frist `occurred_at + 183 s`; sein Zahlenwert darf diese Frist nicht verkürzen. Credential-Wechsel, Abschalten der Delegation und Kanalsperre ändern diese Reservierung nicht. Erst eine gültige Job-Antwort, eine eindeutige Ablehnung, die belegte Bühne eines anderen Jobs oder ein Abschluss-Relay löscht den Marker und kann eine frühere Freigabe begründen.
   - Der gemeinsame synchrone Versand-Guard prüft am tatsächlichen Netzwerkversand auch `isSuspended()`. Eine während Credential-Prüfung oder Verbindungswartezeit ausgesetzte Anfrage darf danach nicht mehr gesendet werden.
   - Die Einstellungsseite verlangt einen bestätigten Topfi-Status nur beim Einschalten der Delegation. Ausschalten bleibt auch bei fehlendem oder fehlgeschlagenem Statusabruf möglich.
   - Ein angenommener Verbindungscheck bleibt in persistiertem Zustand als laufend sichtbar. Sein Marker wird erst nach dem Speichern des Ergebnisses entfernt, damit ein Neustart den Check wieder aufnehmen kann.
9. **DO-Nebenläufigkeit**: nur `alarm()` wartet auf Netzwerk. Alle anderen Handler (Webhook-Einreihung, `hello`, `done`, `topfi_msg`) ändern Zustand synchron und rufen am Ende `nextWake()`. Nach **jedem** `await` im Tick wird die Zeile neu gelesen; ändern sich `status`, `phase`, `delivery_id` oder `attempts`, bricht der Schritt ab (kein Überschreiben fremder Übergänge).
10. **Begrenzte Arbeit je Aufruf**: höchstens ca. 10 `pending_eval`-Events, höchstens 5 Aktionen und eine Alert-Kette je Tick, höchstens 6 gleichzeitige ausgehende Verbindungen, höchstens 40 Subrequests (Free: 50). Überschuss geht per `nextWake()` in den nächsten Tick. Gemessen werden HMAC-, Upload- und Admin-Pfad im deployten Worker (Abschnitt 11).
11. **Schreibdisziplin (Free-Plan)**: Chat ohne passende Regel schreibt nichts, mit einer Ausnahme: Während einer Runde von Hot Words schreibt er höchstens eine Zeile je 5 s, dazu je angenommenem `!hotwords` die Umschaltung und einen Schlüssel in `seen_id`; `!hotwords weg` schreibt Stand und Schlüssel sofort. Diesen Schlüssel schreibt auch ein angenommenes `!hotwords stop`, das außerhalb einer Runde nichts auszublenden hat. Jedes andere Event schreibt eine begrenzte, bekannte Zeilenzahl (11.1). Zähler (Statistik, Statuszähler) im Speicher, nur bei Bedarf persistiert.
12. **Mehrkanalige Isolation (D11–D14)**: Namen von Channel-DOs sind numerische Twitch-IDs. Link-MAC wird vor jedem DO-Zugriff geprüft; jeder API-Aufruf autorisiert Session-Epoche, Kanalstatus und Rolle über `DIRECTORY`. Keine konfigurierte Broadcaster-ID und keine globalen Rollen-Tokens.

### 2.4 Quelldateien

```
src/index.ts            Routing, Auth-Gates, API-Routen unter /api/c/<id>, Assets (run_worker_first für geschützte Pfade), /media
src/twitch.ts           EventSub-Verify, App-/User-Token (serialisierter Refresh), Helix-Wrapper, Subscribe, OAuth
src/directory.ts        DirectoryObject: Kanäle, Mitglieder, Benutzer-Epochen und Kapazitätsprüfungen
src/channel.ts          ChannelObject: Konstruktor, fetch, alarm, Scheduler/Tick, WS-Handler, Migration, Seeds
src/channel/            Teilklassen von ChannelObject, eine Datei je Bereich: Basis, Topfi, Bühne/Queue/WS, EventSub, Auswertung, Sub-Upgrades, ingest, Verwaltung (CRUD mit Referenzintegrität), Test-Methoden; als freie Funktionen media-choice.ts (Wahl aus der Medienliste), prefetch.ts (Vorladen) und alert-test.ts (Alert-Test); schema.ts mit Schema und Migrationen
src/rules.ts            evaluate() rein (ohne I/O), Platzhalter-Render, Gewichtswahl
src/events.ts           Parser je Event-Typ, Actor-Ermittlung, {event}-Phrasen
src/media.ts            Upload-Stream (bekannte Länge), /media mit Range
src/greet.ts            Claude-Aufruf (Alert-Text und Chat-Antwort), Ausgabeprüfung
src/voice.ts            speak(): Sprechtext-Richtlinie, Google TTS, R2-Cache
src/voice-parts.ts      speakParts(): alle Audios eines Alerts unter einer gemeinsamen Frist
src/topfi.ts            Status, POST /api/v1/events, Antwortmatrix, Versuchszustand, Wiederholung bei unklarem Ausgang
src/text-policy.ts      Prüfung von Texten: Sperrbegriffe, URLs, Längen
src/actions/{chat_reply,webhook,obs_scene,counter,template}.ts   (alert, topfi und ignore haben kein eigenes Aktionsmodul)
src/crypto.ts           AES-GCM (Schlüsselbund), HMAC, timingSafeEqual
src/shared/types.ts     Typen, WS-Protokoll, API-DTOs
src/shared/catalog.ts   Vokabular (Abschnitt 4)
src/shared/compose.ts   Kompositions-Schema (alert.doc v2), Validierung, Auflösung in eine Szene
src/shared/media-list.ts   Medienliste: Wahl auf das Dokument anwenden, genaue Länge und Frist
src/shared/voice-order.ts   Ablauf nach der Stimme: Längen, Übergang, Fenster je Ebene; für Szene, Overlay und Zeitleiste
src/shared/voice-parts.ts   Zeitpunkte von Ansage und Nachricht (tts.order): lesen, prüfen, Anker am Video ableiten; voice-parts-run.ts Schrittregeln für Server und Overlay, voice-parts-plan.ts Zeitplan der Szene
src/shared/speech-parts.ts  Sprechtext in Ansage und Nachricht trennen, kürzen, prüfen
src/shared/speech.ts    Wahl und Prüfung des Sprechtexts, für Server und Beispielstimme des Editors
src/shared/{auth,effects,subscription,voice}.ts   weitere gemeinsame Typen und Hilfen
src/stage.ts            gemeinsame Szenendarstellung, Overlay-/Goal-HTML, Topfi-Einbettung im Overlay
src/fixtures.ts         Beispielwerte und synthetische Payloads je Typ (Test, Regel-Vorschau, Dashboard, Tests)
src/dashboard/          Dashboard (React + Vite): Kanalauswahl, Einstellungsseite, Kompositions-Editor; nutzt src/stage.ts für die Vorschau
src/editor.ts, src/composition-editor-utils.ts, src/composition-presets.ts   Editor-Logik und Vorlagen ohne React
tests/worker/  tests/settings/  tests/dashboard/  tests/e2e/*.spec.ts  tests/fixtures/eventsub/*.json
```

Lokaler Port: 22173 (`pnpm dev`, `strictPort` in `vite.config.ts`), 22174 reserviert, Playwright 22175. Muss in die globale Port-Tabelle (T9).

---

## 3 Datenmodell

Ein DO (SQLite), Schema in `src/channel/schema.ts` als nummerierte Migrationen (`kv.schema_version`), ausgeführt im Konstruktor innerhalb `blockConcurrencyWhile`. Alle Statements verwenden gebundene Parameter.

### 3.1 SQL (final)

```sql
-- Medien (Metadaten; Bytes liegen in R2)
CREATE TABLE media (
  id          INTEGER PRIMARY KEY,
  r2_key      TEXT    NOT NULL UNIQUE,            -- 'c/<id>/media/<uuid>' oder 'default/<name>'
  kind        TEXT    NOT NULL CHECK (kind IN ('image','video','audio')),
  mime        TEXT    NOT NULL,
  bytes       INTEGER NOT NULL,
  duration_ms INTEGER,                            -- Client misst, Server klemmt (0..60000)
  width       INTEGER,
  height      INTEGER,
  name        TEXT    NOT NULL,
  created_at  INTEGER NOT NULL
);
-- Alert-Vorlagen
CREATE TABLE alert (
  id         INTEGER PRIMARY KEY,
  name       TEXT    NOT NULL UNIQUE,
  doc        TEXT    NOT NULL,                    -- JSON v2: Komposition, Abschnitt 7.1
  updated_at INTEGER NOT NULL,
  media_last_id INTEGER,                          -- Medienliste (7.1): zuletzt gespielter Eintrag; Schreiben ändert weder revision noch updated_at
  media_next_id INTEGER                           -- Medienliste (7.1): vorgeladener nächster Eintrag
);

-- Nutzerlisten
CREATE TABLE user_list (
  id     INTEGER PRIMARY KEY,
  name   TEXT    NOT NULL UNIQUE,
  system INTEGER NOT NULL DEFAULT 0               -- 1 nur für 'blocklist'
);
CREATE TABLE list_member (
  user_id      TEXT    NOT NULL,                  -- Twitch-ID, Match nur darüber
  list_id      INTEGER NOT NULL REFERENCES user_list(id) ON DELETE CASCADE,
  login        TEXT    NOT NULL,                  -- Cache, wird bei Events aufgefrischt
  display_name TEXT    NOT NULL,
  added_at     INTEGER NOT NULL,
  PRIMARY KEY (user_id, list_id)
);
CREATE INDEX list_member_list ON list_member(list_id);

-- Regeln
CREATE TABLE rule (
  id              INTEGER PRIMARY KEY,
  event_type      TEXT    NOT NULL,
  position        INTEGER NOT NULL,               -- Drag-Reihenfolge je event_type, dicht 0..n-1
  enabled         INTEGER NOT NULL DEFAULT 1 CHECK (is_fallback = 0 OR enabled = 1),  -- Sonst nie abschaltbar
  name            TEXT    NOT NULL,
  conditions      TEXT    NOT NULL,               -- {"v":1,"all":[{field,op,value}]} AND-only
  text_override   TEXT,                           -- ersetzt den Text der main-Ebene, Platzhalter erlaubt
  cooldown_s      INTEGER NOT NULL DEFAULT 0,
  cooldown_scope  TEXT    NOT NULL DEFAULT 'rule' CHECK (cooldown_scope IN ('rule','user')),
  priority        INTEGER NOT NULL DEFAULT 0 CHECK (priority IN (0,1)),
  is_fallback     INTEGER NOT NULL DEFAULT 0,     -- die "Sonst"-Regel; genau eine je Typ
  is_legacy_fallback INTEGER NOT NULL DEFAULT 0,  -- migrierter Erneuerungs-Restfall, direkt vor "Sonst"
  always_actions  TEXT    NOT NULL DEFAULT '[]',  -- Aktionen, laufen immer
  choices         TEXT    NOT NULL DEFAULT '[]',  -- [{weight_pct,actions[]}], Summe 100 oder leer
  needs_remote    INTEGER NOT NULL DEFAULT 0,     -- beim Speichern berechnet (Abschnitt 4.3)
  tts_user_text   INTEGER,                        -- NULL: Alert-Einstellung; 0/1 überschreibt tts.read_user_text (7.3)
  updated_at      INTEGER NOT NULL
);
CREATE INDEX rule_type_pos ON rule(event_type, position);
CREATE UNIQUE INDEX rule_one_fallback ON rule(event_type) WHERE is_fallback = 1;

CREATE TABLE cooldown (
  rule_id   INTEGER NOT NULL REFERENCES rule(id) ON DELETE CASCADE,
  scope_key TEXT    NOT NULL,                     -- 'rule' oder Twitch-User-ID oder 'anon'
  until_ms  INTEGER NOT NULL,
  PRIMARY KEY (rule_id, scope_key)
);

-- Dedupe-Ledger: unabhängig vom Log, hält jede entschiedene Message-Id für das volle Wiederzustellungsfenster
CREATE TABLE seen_id (
  message_id TEXT PRIMARY KEY,                    -- Twitch-Eventsub-Message-Id; Tests: 'test-<uuid>'; Command eines Widgets: 'w:<id>' (5.3)
  seen_at    INTEGER NOT NULL                     -- erster dauerhafter Empfang (ms)
) WITHOUT ROWID;

-- Event = Queue + Log (500 Originale + 50 Replays, ohne aktive Zeilen, s. Trimmen)
CREATE TABLE event (
  seq           INTEGER PRIMARY KEY,              -- stabile Ingest-Reihenfolge (kein AUTOINCREMENT: Trimmen löscht nur die ältesten)
  message_id    TEXT    NOT NULL UNIQUE,
  event_type    TEXT    NOT NULL,
  event_version TEXT    NOT NULL,                 -- Twitch-Version des Typs (Ausgaben wie Topfi brauchen sie)
  topfi_id      TEXT,                             -- legale Topfi-Ereignis-ID (6.2), stabil aus message_id
  user_id       TEXT,                             -- Actor, NULL bei anonym/ohne Actor
  user_login    TEXT,
  user_name     TEXT,                             -- Anzeigename für das Log
  received_at   INTEGER NOT NULL,                 -- erster dauerhafter Empfang (ms); Grundlage für Merge-Fenster und TTL
  occurred_at   INTEGER NOT NULL,                 -- Twitch-Eventsub-Message-Timestamp der ERSTEN Zustellung (ms); nur für Topfi-POSTs und stage_deadline (= +183 s)
  status        TEXT    NOT NULL CHECK (status IN
                ('pending_eval','queued','playing','done','failed','expired',
                 'ignored','cooldown','delegating','delegated')),
  phase         TEXT,                             -- Unterzustand von playing/delegating (5.2)
  rule_id       INTEGER,                          -- Treffer-Regel (kein FK: Regeln dürfen gelöscht werden)
  choice_index  INTEGER,                          -- gewählte Variante, NULL ohne choices
  blocked       INTEGER NOT NULL DEFAULT 0,
  is_test       INTEGER NOT NULL DEFAULT 0,
  opts          TEXT,                             -- JSON: Test-Optionen {run_fx, force_choice, force_rule_id, force_rule_record_id, force_rule_revision, force_alert_id, force_alert_record_id, force_media_id}
  priority      INTEGER NOT NULL DEFAULT 0,
  delivery_id   TEXT,                             -- UUID je Zustellung ans Overlay (vor dem Senden persistiert)
  owner_gen     INTEGER,                          -- Besitzer-Generation der Seite des ersten Ziels
  started_seen  INTEGER NOT NULL DEFAULT 0,       -- Overlay hat 'started' gemeldet
  deadline_at   INTEGER,                          -- NOT NULL = dieses Event hält die Bühne (einzige Quelle der Wahrheit)
  attempts      INTEGER NOT NULL DEFAULT 0,       -- Topfi-POST-Versuche
  delivery_attempts INTEGER NOT NULL DEFAULT 0,   -- nicht mehr geschrieben; wartende Zeilen mit > 0 verfallen (5.2)
  next_try_at   INTEGER,                          -- nächster Topfi-Versuch / nächste Statusabfrage
  fx_pending    INTEGER NOT NULL DEFAULT 0,       -- 1: mindestens eine Aktion pending/running
  fx_due_at     INTEGER,                          -- frühester Zeitpunkt (z. B. OBS-Rückmeldefrist); getrennt von next_try_at
  payload       TEXT    NOT NULL,                 -- JSON, rohes Twitch-"event"-Objekt (bei Chat nur, wenn eine Regel passt)
  plan          TEXT,                             -- JSON, Abschnitt 3.3: ctx-Snapshot und Aktionsliste mit Zustand
  render        TEXT                              -- JSON: aufgelöste Szene, tts_ms, Fehler je Aktion, `overlays` (Stand je Szene, 5.2)
);
CREATE INDEX event_queue  ON event(status, priority DESC, seq);
CREATE INDEX event_fx     ON event(fx_due_at) WHERE fx_pending = 1;
CREATE INDEX event_recent ON event(received_at);
-- höchstens ein Halter der Bühne (NULL-Werte zählen im Unique-Index nicht doppelt)
CREATE UNIQUE INDEX event_one_holder ON event((CASE WHEN deadline_at IS NOT NULL THEN 1 END));

-- Schlüssel-Werte (Abschnitt 3.2)
CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);

-- Zähler (Zielleiste, Aktion counter)
CREATE TABLE counter (
  name       TEXT PRIMARY KEY,                    -- [a-z0-9_-]{1,32}
  label      TEXT NOT NULL,
  value      INTEGER NOT NULL DEFAULT 0,
  goal       INTEGER,                             -- NULL: keine Zielleiste
  updated_at INTEGER NOT NULL
);

-- Stream-Session (stream.online .. stream.offline, abgeglichen über Get Streams)
CREATE TABLE session (
  id         INTEGER PRIMARY KEY,
  started_at INTEGER NOT NULL,
  ended_at   INTEGER
);
CREATE TABLE stat (                                -- Session-Zähler
  session_id INTEGER NOT NULL,                     -- 0 = außerhalb einer Session
  event_type TEXT    NOT NULL,
  n          INTEGER NOT NULL DEFAULT 0,
  amount     INTEGER NOT NULL DEFAULT 0,           -- Summe: bits | total | viewers
  PRIMARY KEY (session_id, event_type)
);

-- Eigene Historie "ab Installationsdatum"
CREATE TABLE raider (
  user_id TEXT PRIMARY KEY, raids INTEGER NOT NULL, first_at INTEGER NOT NULL,
  last_at INTEGER NOT NULL, last_viewers INTEGER NOT NULL
);
CREATE TABLE sub_seen (user_id TEXT PRIMARY KEY, first_at INTEGER NOT NULL);
-- 60-s-Zusammenführung je Person (Topfi-Pflicht g); Fenster zählt ab erstem dauerhaften Empfang
CREATE TABLE sub_merge (user_id TEXT PRIMARY KEY, first_received_at INTEGER NOT NULL, message_id TEXT NOT NULL);

-- Abo-Zustand und kurzlebige Chat-Hinweise (Migration 10; nicht SCHEMA_STATEMENTS)
CREATE TABLE sub_state (
  user_id TEXT PRIMARY KEY,
  login TEXT,
  tier TEXT NOT NULL CHECK (tier IN ('1000','2000','3000')),
  source TEXT NOT NULL CHECK (source IN ('paid','gift','prime')),
  ended_at INTEGER,
  ended_event_at INTEGER,
  updated_at INTEGER NOT NULL,
  source_event_at INTEGER NOT NULL,
  baseline_generation INTEGER NOT NULL DEFAULT 0
) WITHOUT ROWID;
CREATE TABLE sub_notice (
  user_id TEXT NOT NULL,
  tier_key TEXT NOT NULL CHECK (tier_key IN ('1000','2000','3000','gift','unknown')),
  kind TEXT NOT NULL CHECK (kind IN ('sub','prime','gift')),
  is_prime INTEGER NOT NULL DEFAULT 0,
  duration_months INTEGER,
  received_at INTEGER NOT NULL,
  tier TEXT CHECK (tier IS NULL OR tier IN ('1000','2000','3000')),
  PRIMARY KEY (user_id, tier_key)
) WITHOUT ROWID;
CREATE TABLE sub_end_reconcile (
  user_id TEXT PRIMARY KEY,
  tier TEXT NOT NULL CHECK (tier IN ('1000','2000','3000')),
  is_gift INTEGER NOT NULL CHECK (is_gift IN (0,1)),
  received_at INTEGER NOT NULL,
  next_at INTEGER NOT NULL,
  source_event_at INTEGER NOT NULL,
  baseline_generation INTEGER NOT NULL DEFAULT 0
) WITHOUT ROWID;
CREATE INDEX sub_end_reconcile_due ON sub_end_reconcile(next_at, received_at);
CREATE TABLE sub_message_reconcile (
  user_id TEXT PRIMARY KEY,
  login TEXT,
  tier TEXT NOT NULL CHECK (tier IN ('1000','2000','3000')),
  is_gift INTEGER CHECK (is_gift IS NULL OR is_gift IN (0,1)),
  is_prime INTEGER NOT NULL DEFAULT 0 CHECK (is_prime IN (0,1)),
  received_at INTEGER NOT NULL,
  next_at INTEGER NOT NULL,
  source_event_at INTEGER NOT NULL,
  baseline_generation INTEGER NOT NULL DEFAULT 0
) WITHOUT ROWID;
CREATE INDEX sub_message_reconcile_due ON sub_message_reconcile(next_at, received_at);

-- Kurzzeitfenster für Combo und Follow-Welle (24 h, höchstens 5000 Zeilen)
CREATE TABLE recent (
  event_type TEXT NOT NULL, user_id TEXT, at_ms INTEGER NOT NULL
);
CREATE INDEX recent_type_at ON recent(event_type, at_ms);

-- Nutzer-Cache für entfernte Bedingungsdaten
CREATE TABLE user_cache (
  user_id TEXT PRIMARY KEY, login TEXT, display_name TEXT, profile_image_url TEXT,
  created_at_twitch TEXT,                          -- Kontoerstellung (Get Users)
  roles TEXT,                                      -- JSON {"sub":bool,"follower":bool,"mod":bool,"vip":bool,"at":ms}
  fetched_at INTEGER NOT NULL
);
```

Trimmen (im Tick): Abgeschlossene Originale werden getrennt auf die letzten 500 Zeilen begrenzt; abgeschlossene Replays werden separat auf die letzten 50 begrenzt. Die Quoten zählen nur abgeschlossene Zeilen ohne Halter (`deadline_at IS NULL`), offenen Topfi-Versuch (`next_try_at IS NULL`) oder offene Aktion (`fx_pending = 0`). **Aktive Zeilen bleiben zusätzlich erhalten**: `queued`/`playing`/`pending_eval`/`delegating` sowie Zeilen mit einem dieser offenen Marker werden weder in die Quoten eingerechnet noch gelöscht. Das Log ist damit **nicht** das Dedupe-Ledger: `seen_id` wird unabhängig davon nur nach 1 h gelöscht (Twitch verwirft Zustellungen älter als 10 min; 1 h deckt Wiederholungen und Uhrabweichung). `sub_merge` älter als 5 min, `sub_state`-Zeilen mit `ended_at` älter als 1 h, `sub_notice` älter als 60 s, `recent` älter als 24 h (höchstens 5000 Zeilen), `user_cache` älter als 7 Tage und abgelaufene `cooldown`-Zeilen werden im Tick gelöscht.

Migration 10 erstellt `sub_state`, `sub_notice`, `sub_end_reconcile` und `sub_message_reconcile` vollständig. `channel.subscription.message` enthält keine Geschenk-Information. Nach einer kurzen Übergangsfrist fragt der Tick deshalb den aktuellen Helix-Zustand ab, bevor er den gespeicherten Zustand ersetzt. Fehlende Token-Scopes und Helix-Fehler verschieben die Abstimmung um `SUB_SNAPSHOT_RETRY_MS`. Helix-Snapshots aktualisieren die Beobachtungszeit `updated_at`, aber nicht den Zeitstempel des letzten autoritativen Webhooks `source_event_at`. Die Tabellen stehen ausschließlich in Migration 10; `SCHEMA_STATEMENTS` und Migrationen 1–9 bleiben unverändert. Neue Kanallöschroutinen müssen alle vier Tabellen ebenfalls entfernen.

Migration 20 ist append-only und ergänzt `media.volume REAL` (Lautstärke eines Videos, `null` heißt unverändert). Sie schreibt keinen Eintrag. Ein gespeicherter Stand eines Mediums aus früheren Versionen bekommt beim Lesen `volume: null`; `null` zählt nicht zum Inhalt, frühere Fingerabdrücke bleiben gültig.

Migration 21 ist append-only und ergänzt `media.loudness TEXT` (gemessene Lautheit eines Videos als JSON: `state`, bei `ok` `lufs`, dazu `r2_key` und Zuschnitt der Messung). Der Eintrag zählt nur, solange Datei und Zuschnitt noch passen; kein Schreibweg löscht ihn. Er ist abgeleitet: kein Eintrag im Verlauf, nicht im Stand und nicht im Fingerabdruck, nicht in Export und Import, und das Overlay liest ihn nie. Schema 20 und 21 erscheinen nur gemeinsam in einem Release; einen Rückfallstand auf Schema 19 gibt es nicht ([videolautheit.md](videolautheit.md)).

Migration 22 trägt jeden Alert, der in `overlay_alert` keine Zeile für `main` hat, dort eingeschaltet ein: Vorher lief er ohne Zeile von selbst in der ersten Szene, seither heißt eine Zeile in jeder Szene „liegt hier“. Sonst ändert sie nichts und schreibt keinen Eintrag; was spielt, bleibt gleich. Stände im Verlauf aus früheren Versionen werden beim Lesen um diese Zeile ergänzt, ihre Fingerabdrücke bleiben gültig.

Migration 12 ist append-only; Migrationen 1–11 und die Schema-Statements bleiben unverändert. Sie verschiebt `alert`/`topfi` aus `always_actions` in Varianten: ohne Varianten entsteht eine 100-%-Variante, mit Varianten erhält jede Variante ohne eigene Wiedergabe-Aktion die bisherige Aktion; Gewichte bleiben erhalten. Sie vereinigt die gespeicherten Regeltypen `channel.subscribe` und `channel.subscription.message` unter `alertwerk.sub`, ergänzt bei normalen Regeln `ctx.sub_kind eq new|renewal`, erhält die Reihenfolge jeder Herkunft und sortiert beide Herkunftslisten nach ihrer gespeicherten Position. Gleiche „Sonst“-Wirkungen werden dedupliziert; eine abweichende Resub-„Sonst“-Regel wird als `Art = verlängert` direkt vor der neuen gemeinsamen „Sonst“-Regel einsortiert. Für jede referenzierte, fehlende Zählerzeile wird ein Zähler mit `label = name` angelegt.

Migration 13 ist append-only und ergänzt `sub_message_reconcile.confirm_transition_at`. Die Spalte enthält nur dann `transition_at`, wenn das Resub-Signal beim Anlegen des Kandidaten bereits eine gültige Übergangsbasis bestätigt; `NULL` bedeutet, dass für diesen Kandidaten keine vorhandene Übergangsbasis sicher festgehalten wurde. Eine erfolgreiche Helix-Abstimmung verbraucht nur die exakt beobachtete, weiterhin vorhandene Übergangsbasis, wenn Helix Tier und bekannte Geschenk-Art des Kandidaten bestätigt und der Zustands-Update geschrieben wurde.

Migration 15 ist append-only und ergänzt `rule.include_gifts INTEGER NOT NULL DEFAULT 0`: der Haken „Gilt auch für verschenkte Subs“ einer Sub-Regel. Erlaubt ist `1` nur bei `alertwerk.sub`, nicht bei der migrierten Verlängerungsregel (`is_legacy_fallback`); die API meldet sonst `400 validation_failed` mit `field:"include_gifts"` (`code:"include_gifts"`, bei einem Nicht-Boolean `code:"boolean"`). Migration 12 ruft die Abo-Abfrage auf, bevor die Spalte existiert; sie liest die Regeln deshalb mit `SELECT *`, und ein fehlender Wert gilt als aus. Ein älterer Stand startet nach Migration 15 nicht mehr, ein Rollback braucht eine neue Version.

Migration 17 ist append-only und legt den Änderungsverlauf an; sie schreibt selbst keinen Eintrag:
- `change_entry` ist ein Vorgang: Zeit (`at`), Ablauf (`expires_at`, 90 Tage), Person (`actor_kind` `user`, `admin_token`, `system` oder `unknown`, dazu ID, Login und damalige Rolle), `action`, `origin` (`rollback`, `restore`), `reason` (Kürzel bei `system` und `unknown`) und `operation_id` (eindeutig, verhindert doppelte Einträge).
- `change_element` ist ein betroffenes Element des Vorgangs: Art, Schlüssel und Name, `summary` (Kürzel der geänderten Felder, nie der Wert eines Geheimnisses), `refs` und `removed` (Verweise einer Regel mit den damaligen Namen und dabei entfernte Varianten), der Stand davor (`before`, mit `state_version` und `state_bytes`), der Fingerabdruck des Stands danach (`after_print`), `guarded` (Stand aus einer Löschung, wird nie verdrängt) und `source_seq` (beim Zurückholen der Eintrag, dessen Stand zurückkam; alle zurückgenommenen Einträge nennt `summary.source_seqs`, wenn es mehrere sind, bei Zählern immer).
- `media.trashed_at` ist die Zeit, zu der ein Medium in den Papierkorb kam. `rule.activation_state` (`pending`, `failed`), `rule.activation_revision` und `rule.activation_operation` sind der Vermerk einer zurückgeholten Chat-Regel, die noch auf den Chat-Platz wartet oder keinen bekommen hat. Er gilt nur, solange `activation_revision` die Revision der Regel ist; Speichern beendet ihn, Umsortieren nicht.

Migration 18 ist append-only und legt die Tabellen der Widgets an, ohne Index; sie ändert weder Regeln noch Einstellungen und schreibt deshalb keinen Eintrag. Einen Rückfallstand gibt es nicht: Ein älterer Stand startet nach Migration 18 nicht mehr, ein Rollback braucht eine neue Version.

```sql
CREATE TABLE widget (
  id         INTEGER PRIMARY KEY,                 -- darf nach dem Löschen wiederkommen
  record_id  TEXT    NOT NULL UNIQUE,             -- Identität
  kind       TEXT    NOT NULL,                    -- Art, src/shared/widgets.ts
  name       TEXT    NOT NULL UNIQUE,
  settings   TEXT    NOT NULL,                    -- JSON samt Version `v` der Art
  revision   INTEGER NOT NULL DEFAULT 1,
  updated_at INTEGER NOT NULL
);
CREATE TABLE widget_place (                       -- Platz in Prozent der Szene, wie `frame` eines Alerts
  widget_id INTEGER NOT NULL,
  overlay   TEXT    NOT NULL DEFAULT 'main',      -- bisher das einzige Overlay
  x REAL NOT NULL, y REAL NOT NULL, sw REAL NOT NULL,
  PRIMARY KEY (widget_id, overlay)
);
CREATE TABLE widget_live (                        -- eingeblendet: Betrieb, keine Konfiguration
  widget_id INTEGER PRIMARY KEY,
  shown_at  INTEGER NOT NULL,
  hide_at   INTEGER NOT NULL,
  saved_at  INTEGER NOT NULL,
  data      TEXT                                  -- Stand der Art, nur für den Server
);
```

Migration 19 ist append-only und legt die Tabellen für Szenen an. Sie trägt je laufendem Widget eine Zeile für `main` ein, mit `shown_at` und `run_at` gleich `widget_live.shown_at`; sonst schreibt sie keine Daten und keinen Eintrag.

```sql
CREATE TABLE overlay (                            -- weitere Szenen; die erste (`main`) hat keine Zeile
  id         INTEGER PRIMARY KEY,
  record_id  TEXT    NOT NULL UNIQUE,
  name       TEXT    NOT NULL UNIQUE,
  w          INTEGER NOT NULL,
  h          INTEGER NOT NULL,
  link_id    TEXT    NOT NULL UNIQUE,
  revision   INTEGER NOT NULL DEFAULT 1,
  updated_at INTEGER NOT NULL
);
CREATE TABLE overlay_alert (                      -- Alert liegt in dieser Szene: Platz und ein oder aus
  overlay         TEXT NOT NULL,
  alert_record_id TEXT NOT NULL,
  x REAL, y REAL, sw REAL,
  "on" INTEGER NOT NULL,
  PRIMARY KEY (overlay, alert_record_id)
);
CREATE INDEX overlay_alert_alert ON overlay_alert (alert_record_id);
CREATE TABLE widget_live_overlay (                -- in welchen Szenen ein Lauf eingeblendet ist
  widget_id INTEGER NOT NULL,
  overlay   TEXT    NOT NULL,
  shown_at  INTEGER NOT NULL,                     -- seit wann in dieser Szene
  run_at    INTEGER NOT NULL,                     -- `widget_live.shown_at` des Laufs
  PRIMARY KEY (widget_id, overlay)
);
```

`overlay` und `overlay_alert` schreiben die Routen für Szenen und Alert-Plätze (Abschnitt 9), der Import und das Zurückholen; die Wiedergabe liest sie. Zeilen unbekannter Szenen zählen nicht, bleiben aber stehen: Kommt die Szene zurück, gelten sie wieder. Eine solche Zeile verschwindet erst, wenn der Verlauf weder die Szene noch den Alert oder das Widget mehr nennt. `widget_live_overlay` wird mit `widget_live` geschrieben und geleert; eine Zeile zählt nur, wenn ihr `run_at` das `shown_at` des Laufs ist. Ein Lauf ohne zählende Zeile ist in `main` zu sehen.

**Szenen.** Ein Kanal hat höchstens 20, die erste (`main`) mitgezählt. Ein Name hat 1 bis 40 Zeichen und kommt nur einmal vor, auch gegen den der ersten; Breite und Höhe sind ganze Zahlen von 200 bis 4096. Die erste Szene lässt sich umbenennen, aber nicht löschen; ihre Größe ist die Einstellung `alert_box`. **Liegen und an sind zweierlei:** Eine Zeile in `overlay_alert` heißt, der Alert liegt in dieser Szene, auch in `main`; ihr `on` sagt, ob er dort spielt. Ausgeschaltet behält er seinen Platz. In `main` steht er am Platz aus `frame`, die Koordinaten der Zeile bleiben dort leer. In einer weiteren bekommt er seinen Platz beim Hinzufügen fest, er wandert danach nicht mehr mit `frame`. Ein neuer Alert und ein neues Widget liegen in keiner Szene; nur die mitgelieferten Alerts eines neuen Kanals liegen in der ersten. Löschen entfernt nur die Zeile in `overlay` und blendet die Widgets dort aus; die Plätze bleiben ruhend stehen. Die Szene, in der Topfi liegt, lässt sich nicht löschen.

**Widgets.** Ein Kanal hat höchstens 20, von manchen Arten höchstens eines. Jedes hat je Szene höchstens einen Platz, insgesamt höchstens 20; mehr weisen die API (`widget_place_limit`), der Import (`place_limit`) und das Zurückholen (`old_format`) ab. Widgets stehen im Verlauf als Art `widget` mit `record_id` als Schlüssel, samt ihren Plätzen und ohne `widget_live`; Ein- und Ausblenden schreibt keinen Eintrag. Weil `id` wiederkommen darf, verlangt jedes Ändern und Löschen `revision` und `record_id`, und kein neuer Datensatz bekommt eine Revision, die ein gelöschter oder ersetzter Datensatz hatte. Ein Widget hat je Kanal höchstens einen Lauf (`widget_live`: Stand, `shown_at`, `hide_at`), den alle Szenen teilen, in denen es eingeblendet ist. Einblenden in einer weiteren Szene setzt nichts zurück, Ausblenden nimmt nur diese Szene heraus, mit der letzten endet der Lauf; Frist, Sperre und Löschen beenden ihn in allen. `!hotwords` blendet in allen Szenen ein und aus, in denen das Widget liegt; feste Antworten beginnen einen neuen Lauf. Verliert ein Widget seinen Platz in einer Szene, ist es dort ausgeblendet. Ein eingeblendetes Widget verschwindet zu `hide_at` über `nextWake()`; was beim Start oder Alarm fällig ist, wird zuerst entfernt, und die Sperre eines Kanals leert `widget_live`. Ob eine Art angelegt werden darf (`available`), gilt gleich für API, Import und Zurückholen; nur `TEST_MODE` hebt das auf. Es gibt drei Arten. `hot_words` (höchstens einmal je Kanal) ist eine Rangliste der Wörter, die der Chat gerade schreibt. Ihr Stand in `widget_live.data` ist die Runde (`v: 2`) mit Twitch-IDs, Wörtern, Zählern, Kennungen der gezählten Nachrichten, gesperrten Wörtern und festen Antworten, ohne Namen und Nachrichtentext; er verschwindet mit dem Ausblenden und verlässt den Server nie. Einzelheiten: [widgets-und-hot-words.md](widgets-und-hot-words.md). Bedient wird sie im Dashboard, über die API und im Chat.

**Text und Bild** (`text_image`, höchstens 10 je Kanal, braucht keinen Chat) hat 0 bis 10 Einträge, die wechseln (`src/shared/text-image.ts`). Ein Eintrag ist `{media_id, text, font, size, color, background}`: ein Bild des Kanals oder ein mitgeliefertes (nur Art `image`), ein Text bis 120 Zeichen oder beides, eine der Schriften des Alert-Editors, `size` `s`, `m` oder `l`, `background` auch `null` (durchsichtig). Dazu je Widget `rotate_s` (3 bis 600, Vorgabe 10), `schedule` (`null`: dauernd, sonst `{every_min, for_s}` mit 1 bis 240 Minuten und 5 bis 3600 Sekunden, `for_s` kürzer als der Abstand) und `format` (`strip` 8:1, `banner` 4:1, `wide` 16:9, `square` 1:1, je 800 px breit). Die Verweise auf Bilder zählen wie die eines Alerts: für den Löschschutz (`used_by` mit `kind: "widget"`), den Verlauf, das Zurückholen (ein Bild im Papierkorb kommt mit, ein endgültig gelöschtes fällt aus dem Eintrag) und den Import. Ein Eintrag ohne Bild und Text entfällt dabei; das Widget bleibt, auch ohne Einträge.

Wechsel und Zeitplan rechnet das Overlay aus `shown_at` und der Serverzeit; der Server sendet, speichert und weckt je Wechsel nichts. Mit Zeitplan erscheint das Widget sofort für `for_s` und dann `every_min` nach Beginn des vorigen Auftritts wieder. Die Einträge laufen über die sichtbare Zeit weiter. `hide_at` liegt zehn Jahre nach dem Einblenden. Ohne Einträge lehnt `show` ab; wird der letzte Eintrag eines eingeblendeten Widgets entfernt, bleibt es eingeblendet und zeigt nichts.

Darstellung: Die Fläche hängt nur am Format. Nur Bild füllt sie ganz (`contain`), nur Text steht mittig, bei beidem steht das Bild links und der Text daneben; das Bild ist dann quadratisch und nimmt höchstens 40 % der Breite ein. Die Schrift wächst mit der Wurzel der Höhe. Zu langer Text endet mit „…“. Die Farbfläche mit 12 px Radius füllt die ganze Fläche; ohne sie bekommt der Text einen Schatten in der Gegenhelligkeit. Ein Eintrag, dessen Bild fehlt oder nicht lädt, zeigt nur den Text, ohne Text nichts, auch keine Farbfläche. Einträge wechseln in 400 ms Überblendung, bei `prefers-reduced-motion` hart; alle Bilder laden vorab.

**Fremde Seite** (`web_page`, höchstens 10 je Kanal, braucht keinen Chat) zeigt die Seite hinter einer Adresse in einem Rahmen ([html-widgets.md](html-widgets.md), `src/shared/web-page.ts`). Einstellungen sind nur `w` und `h`, je 100 bis 1920, Vorgabe 800 × 600. `hide_at` liegt zehn Jahre nach dem Einblenden. Die Adresse liegt getrennt von den Einstellungen in `kv` (`widget_addresses`). Geprüft wird in dieser Reihenfolge, der erste Fehler zählt: `url` (kein Text, leer, nicht lesbar, nicht `https:`), `length` (Eingabe oder `URL.href` über 2048 Zeichen), `credentials`, `own_host` (Host aus `PUBLIC_BASE_URL`, ohne Port, Groß/Klein und Punkt am Ende), `topfi_origin` (Herkunft aus `TOPFI_ALLOWED_ORIGINS`, nur auf dem Server geprüft). Der Server ruft eine Adresse nie ab. Ohne Adresse lehnen `show` und das Speichern einer Szene, das sie einblenden soll, mit `409 widget_empty` ab. Im Verlauf steht eine neue Adresse als `address` in `summary.fields` mit `summary.address_host` und `summary.address_host_before`, nie mit der Adresse selbst. Zurückholen bringt nie eine Adresse zurück: Hat sich nur sie geändert, ist es nicht möglich (`address_kept`), mit anderen Änderungen eingeschränkt (`address_kept`); ein gelöschtes Widget kommt ohne Adresse (`address_missing`). Löschen, Import und das Zurücknehmen eines Imports entfernen Adressen; Adressen ohne Widget entfernt jedes Schreiben und jeder Start des Objekts.

**Änderungsverlauf.** Jede Änderung an der Konfiguration eines Kanals im `ChannelObject` schreibt genau einen Eintrag, in derselben Transaktion wie die Änderung. Lässt er sich nicht schreiben, bleibt auch die Änderung aus (`500 change_log_failed`). Stände belegen je Kanal höchstens 100 MB: Gewöhnliche verdrängen die ältesten gewöhnlichen, reicht der Platz für geschützte nicht, antwortet das Löschen mit `409 change_history_full`. Was der Kanal selbst tut (Token verloren, Zähler einer Aktion angelegt, Papierkorb abgelaufen), steht mit `actor_kind = 'system'` und `reason` darin. Nicht im Verlauf stehen Ereignisse und Zählerstände daraus, der Abgleich mit Twitch und Topfi, Mitglieder und das Anlegen eines Kanals. Der Stand eines Alerts nennt in `places` alle seine Zeilen aus `overlay_alert`, der von Topfi in `overlay` seine Szene, immer, auch die erste und ohne gespeicherte Einstellungen. Fehlt die Angabe in einem älteren Stand, bleibt beim Zurückholen, was heute gilt; in den Fingerabdruck geht sie nur ein, wenn sie von der Vorgabe abweicht (ein Alert liegt nur in der ersten Szene und ist dort an, Topfi liegt in der ersten). Szenen sind die Art `overlay` („Szene“), mit Name und Größe, für `main` nur dem Namen, nie mit Kennung oder Adresse. Zurückholen bringt eine gelöschte Szene mit derselben `record_id` und einer neuen Adresse zurück, samt ihren ruhenden Plätzen, und einer geänderten Name und Größe, ohne die Adresse zu ändern. Ein vergebener Name bekommt den Zusatz wie bei anderen Arten, über 20 Szenen ist kein Platz (`limit_reached`). Das Anlegen einer Szene ist nicht zurücknehmbar, auch nicht als Kopie samt ihren Alerts und Widgets: Zurückholen löscht nie eine Szene und darf deshalb auch von Managern kommen. Die Kopie erhöht die Revision von Alerts und Widgets nicht. Topfi kommt mit dem Stand seiner Einstellungen in dessen Szene zurück; gibt es sie nicht mehr, bleibt er, wo er ist (Hinweis `overlay_missing`), und solange er beschäftigt ist, wird er nicht verlegt (`in_use`). Welche Route und welche Methode einen Eintrag schreibt, hält `tests/worker/changes-coverage.test.ts` fest; eine neue ohne Zuordnung lässt ihn scheitern. Rollenänderungen sind die Ausnahme: Das `DirectoryObject` ändert die Mitgliedschaft, danach schreibt das `ChannelObject` den Eintrag (Art `member`, ohne Stand und ohne Rückweg). Scheitert die Aufzeichnung einer Rollenänderung, gilt sie trotzdem; der Eintrag fehlt dann.

Ergänzungen gegenüber dem Architekturkonzept (begründet): Statuswert `pending_eval`; Spalten `seq`, `phase`, `is_test`, `opts`, `priority`, `fx_pending`, `fx_due_at`, `plan`, `user_name`, `attempts`, `next_try_at`; Tabellen `seen_id`, `counter`, `session`, `stat`, `raider`, `sub_seen`, `recent`, `user_cache` (Anforderungen aus Dedupe, Zählern, Chat, abgeleiteten Bedingungen). `counter` ist eine Tabelle statt `kv`-Eintrag, weil Zielleiste und Reset einzelne Zeilen brauchen.

### 3.2 `kv`-Schlüssel

| Schlüssel | Wert (JSON) | Anmerkung |
|---|---|---|
| `schema_version` | `19` | Migrationsstand |
| `gift_recipient_hints` | `{"hints":[...],"communities":[...]}` | Beschenkte aus Chat-Hinweisen, deren Geschenk noch fehlt, und angekündigte Community-Geschenke mit einem Sub (5.5); je Eintrag 60 s, je Liste höchstens 100, Aufräumen beim Schreiben und stündlich |
| `channel_id` | Twitch-User-ID | beim Aktivieren im Channel-DO gespeichert; Name des DO muss derselben ID entsprechen |
| `link_gen` | `{"overlay":0,"goal":0}` | Generation je signiertem Link-Token; Rotation erhöht nur die betroffene Generation; ein gespeicherter Wert einer früheren Rolle wird ignoriert |
| `cleanup_next_at` | Unix-Millisekunden (`INTEGER`) | Nächster Lauf der stündlichen Aufräumarbeiten (`nextWake()`) |
| `seeded` | `true` | Starter-Defaults sind angelegt (Abschnitt 3.5) |
| `config` | `{"install_at":ms,"timezone":"Europe/Berlin","queue_max":20,"chat_global_cap_per_min":10,"alert_box":{"preset":"16:9","w":1920,"h":1080},"platform_gift_user_id":null,"suppress_anonymous_gifts":false,"follow_wave":{"threshold":10,"window_s":60}}` | `install_at` setzt Seed; `alert_box` = Szenengröße (7.5); optionales `scene_bg` ist der Editor-Hintergrund (checker, black, white oder image mit `media_id`; fehlt = checker; kein Overlay-Hintergrund); `queue_max` = Warteschlangengröße (1 bis 100), `chat_global_cap_per_min` = globale Chat-Obergrenze je Minute (1 bis 1000); `follow_wave` = Schwelle und Fenster der Follow-Welle (5.7 Nr. 5); `platform_gift_user_id` = stabile Twitch-ID des Plattform-Absenders, am Tag 1 zu belegen (5.7) |
| `voice_default` | `{"provider":"google","voice":"de-DE-Neural2-B"}` | Voice-Liste fest in `src/voice.ts` |
| `block_terms` | `["term1","term2"]` | case-insensitive, normalisiert |
| `topfi` | `{"enabled":false,"embed":{"x":1245,"foot":818,"size":510,"subtitles":true}}` | Widget-Fragmentwerte; keine Schlüssel oder Origins. Optional `overlay`: die Szene, in der Topfi liegt (verlegt mit `PUT /topfi/overlay`); ohne Angabe oder bei unbekannter Szene `main` |
| `overlay_main_name` | `"Hauptszene"` | Name der ersten Szene, geschrieben von `PUT /overlays/main`, Import und Zurückholen; fehlt er, heißt sie „Hauptszene“ |
| `topfi_secret` | `{"kid":"v1","iv":"...","ct":"..."}` | AES-GCM-Block `{overlay_url,api_url,api_key}`; beide URL-Origins müssen in `TOPFI_ALLOWED_ORIGINS` stehen, Besitzer, Manager und Super-Admin dürfen ihn ändern und entfernen (dann `null`). Alte `{origin,api_key,widget_key}`-Blöcke bleiben lesbar. |
| `topfi_last` | `{"at":ms,"ready":bool,"reason":"busy\|no_widget\|budget_exhausted\|unavailable\|null","widget":{"connected":bool,"visible":bool},"budget_available":bool,"config_version":n}` | letzte Statusprüfung; `unavailable` unterscheidet Transport-/HTTP-Fehler von gültigem `ready=false`; Ergebnis gilt nur für dieselbe Credential-Version und wird nach deren Änderung und beim Ein- oder Ausschalten der Delegation verworfen |
| `topfi_switch_generation` | `3` | steigt mit jedem Ein- oder Ausschalten; eine Statusantwort aus einer älteren Generation wird nicht gespeichert, eine angeforderte Prüfung fragt dann neu |
| `topfi_secret_removed_version` | `5` | Credential-Version beim letzten Entfernen; es gilt für sie und alle älteren |
| `topfi_posts` | `[ms, ...]` (höchstens 30) | Zeitpunkte der letzten `POST /api/v1/events` über alle Events (30/min-Obergrenze, 6.2) |
| `webhook_targets` | `[{"id":"t1","name":"Discord","host":"discord.com","url_enc":"..."}]` | nur Discord; vollständige URL AES-GCM-verschlüsselt, nie in API-Antworten, Logs oder Exporten (dort `host` + `***`) |
| `tokens` | `{"kid":"v1","gen":n,"iv":"...","ct":"..."}` | AES-GCM-verschlüsselter Block `{access,refresh,expires_at,scopes[],user_id,login}`; `gen` = Generation für den serialisierten Refresh |
| `app_token` | `{"token":"...","exp":ms}` | App-Token-Cache im DO (kurzlebig; nie loggen) |
| `channel` | `{"login":"...","display_name":"..."}` | aus OAuth-Callback |
| `admin` | `{"suspended":false,"webhooks_per_day":n}` | Kanal-Sperre und späteres Schreiblimit |
| `suspension_cleanup_pending` | `true` \| `null` | Sperre oder Freigabe begonnen, aber nicht abgeschlossen; der Kanal blockt, der Alarm schließt die Sperre ab |
| `suspension_actor` | `{"actor":{...},"operation_id":"..."}` \| `null` | wer die noch nicht abgeschlossene Sperre verlangt hat, damit ihr Eintrag im Verlauf auch aus dem Alarm die Person nennt |
| `change_state_bytes`, `change_guarded_bytes` | Bytes (`INTEGER`) | Summe aller gespeicherten Stände des Verlaufs und der geschützten darunter; werden aus der Tabelle neu gezählt, sobald sie nicht stimmen können |
| `change_purge_retry_at` | `{"at":ms,"ids":[...]}` \| `null` | Medien, deren endgültiges Löschen scheiterte oder unterbrochen wurde, und die Zeit des nächsten Versuchs; `ids` in der Reihenfolge des letzten Versuchs, der älteste zuerst |
| `change_trim_retry_at` | Unix-Millisekunden (`INTEGER`) | nächster Versuch, abgelaufene Einträge zu entfernen, nach einem Fehler |
| `upload_cleanup_retry_at` | Unix-Millisekunden (`INTEGER`) | frühester nächster Versuch, Reste abgebrochener Uploads zu löschen, nach einem Fehler oder einer Unterbrechung; `0` nach einem gelungenen Lauf |
| `chat_activation_retry` | `[{"operation_id":"...","attempt":n,"next_at":ms}]` | Zurückholvorgänge, deren Chat-Regeln noch auf den Chat-Platz warten; der Alarm versucht es nach 5 s, 30 s, 2 min, 10 min und 1 h, danach bleiben die Regeln aus und ein System-Eintrag nennt den Grund (`nextWake()`) |
| `revision_high_water` | `7` | höchste Revision eines gelöschten Alerts, einer Regel oder Liste; ein zurückgeholtes Element beginnt darüber |
| `suspension_channel_id` | Twitch-User-ID | Kanal-ID für den Directory-Status, solange `channel_id` fehlt (nie aktivierter Kanal) |
| `channel_state` | `{"live":bool,"session_id":n,"category":{"id":"..","name":".."}\|null,"fetched_at":ms}` | Abschnitt 4.3 |
| `eventsub_state` | `{"ids":[...],"observedIds"?:[...],"secretVersions"?:{...},"enabledTypesById"?:{...}}` | vom EventSub-Abgleich geschrieben; `GET /api/c/<id>/subscriptions` liefert daraus nur `ids` als `subscriptions` und vom letzten Abgleich `status`, `updatedAt` und `failedTypes` als `sync` |
| `eventsub_widget_moderation_planned` | `true` | der einmalige Abgleich für die Abos zur Moderation ist eingeplant (9.1) |
| `seventv_channel`, `seventv_global` | `[[name,id,0\|1], ...]` (je höchstens 3000) | Cache der 7TV-Emotes für Hot Words, die letzte Stelle sagt, ob animiert; nicht im Export und nicht im Verlauf |
| `widget_addresses` | `{"<record_id>":{"address":"https://...","revision":n}}` | Adressen der Widgets „Fremde Seite“, unverschlüsselt; `revision` ist die des Widgets, mit der die Adresse zuletzt geändert wurde; nie in API-Antworten, Verlauf, Export, Fehlern oder Protokollen. Nur `src/channel/widgets/addresses.ts` liest und schreibt den Schlüssel |
| `seventv_tried_at` | Unix-Millisekunden | Beginn des letzten Abrufs; der nächste frühestens 10 Minuten später |
| `follow_wave` | `{"active":bool,"ignored":n,"started_at":ms,"below_since":ms\|null}` | Zustand der Follow-Welle (5.7 Nr. 5); wird bei jedem ignorierten Follow und beim Ende geschrieben |
| `last_greet` | `{"kind":"claude\|template\|neutral","at":ms,"reason":string\|null}` | `GET /api/c/<id>/status` zeigt es (Outside Voice 5) |
| `sub_snapshot` | `{"generation"?:n,"baseline_stale"?:true,"run_at":ms,"cursor":string\|null,"next_at":ms,"done_at":ms,"deferrals"?:number,"held_users"?:string[]}` | Helix-Snapshot für `sub_state`; ein abgeschlossener Snapshot wird nach 7 Tagen erneuert, offene Läufe werden fortgesetzt; nach drei Deadline-Deferrals folgt ein Retry nach `SUB_SNAPSHOT_RETRY_MS`; während des Laufs übersprungene Nutzer bleiben bis zum Abschluss gespeichert; `generation` verwirft Läufe, die vor einer Baseline-Invalidierung gestartet wurden |

Der erste Snapshot läuft nach der Aktivierung über den bestehenden Scheduler an; pro Tick werden höchstens drei Seiten gelesen. Die Helix-Aktualisierung läuft als Hintergrundarbeit und wird vom Alarm-Tick für Queue und Alert nicht abgewartet. Ohne gespeicherten `channel:read:subscriptions`-Scope wird nicht angefragt und der nächste Versuch auf 24 h gesetzt. Token-/Helix-Fehler verwerfen einen Teil-Lauf und versuchen es nach 15 min erneut. Nur ein vollständiger Lauf markiert nicht mehr vorhandene, ältere Zeilen als beendet. Beim Ende einer Kanalsperre wird die bisherige aktive Basis als veraltet behandelt, ein Teil- oder abgeschlossener Snapshot verworfen und ein neuer vollständiger Lauf sofort geplant.

Die Queue-Grenze 20 (statt 5 im Wedge-Memo), der Chat-Cooldown von mindestens 5 s, die globale Chat-Obergrenze von 10 je Minute und die TTS-Grenze von 400 Bytes sind Spezifikationswerte; Queue-Grenze und Chat-Obergrenze lassen sich einstellen, die übrigen nicht. `queue_max` (ganze Zahl 1 bis 100) und `chat_global_cap_per_min` (ganze Zahl 1 bis 1000) liest der Code aus `config`; `PUT /config` nimmt beide an, das Dashboard stellt sie unter „Verbindung und Status“ in der Karte „Grenzen“ ein. Die genannten Werte sind die Standardwerte. Der Chat-Cooldown steht fest in `src/rules.ts`, die TTS-Grenze in `src/voice.ts`.

### 3.3 JSON-Formen

**`rule.conditions`** (`v:1`, nur UND):
```json
{"v":1,"all":[
  {"field":"twitch.tier","op":"in","value":["2000","3000"]},
  {"field":"twitch.user_id","op":"in_list","value":{"list_id":3}},
  {"field":"ctx.local_time","op":"between","value":{"from":"18:00","to":"23:30","days":[1,2,3,4,5]}}
]}
```
Wert je Operator: `eq|neq|gte|lte` Skalar; `in|nin` Array; `between` `[min,max]` (Zahlen) bzw. Objekt bei `ctx.local_time`; `contains` String; `in_list|not_in_list` `{"list_id":n}`. `ctx.combo` hat `{"n":3,"minutes":5,"scope":"any|same_user"}` (Operator fest `gte`).

**`rule.always_actions`** und **`choices[].actions`** (Aktionsliste, Reihenfolge = Ausführungsreihenfolge, Abschnitt 6):
```json
[
  {"type":"chat_reply","mode":"fixed","text":"Danke für den Raid, {name}!","reply_to_trigger":false},
  {"type":"chat_reply","mode":"claude","prompt":"Begrüße den Raider freundlich.","fallback_text":"Willkommen!","max_chars":200},
  {"type":"webhook","target_id":"t1","template":"Neuer Sub: {name} ({tier})"},
  {"type":"obs_scene","scene":"Party","return_scene":"Main","return_after_ms":8000},
  {"type":"counter","counter":"subgoal","delta":1},
  {"type":"ignore","count_as":null}
]
```
`choices`:
```json
[
  {"weight_pct":70,"actions":[{"type":"alert","alert_id":1}]},
  {"weight_pct":20,"actions":[{"type":"alert","alert_id":4}]},
  {"weight_pct":10,"actions":[{"type":"alert","alert_id":5},{"type":"chat_reply","mode":"fixed","text":"Jackpot!"}]}
]
```
Eine Variante, die statt eines Alerts Topfi nutzt: `{"weight_pct":100,"actions":[{"type":"topfi","fallback_alert_id":1}]}`.

Regeln: `choices` leer oder Gewichte ganzzahlig, 0–100, Summe exakt 100 (sonst API 400 `weights_sum`). Die Wahl bildet halboffene Intervalle `[kumuliert_i, kumuliert_i + w_i)` auf dem Zufallswert `r ∈ [0,100)`; Varianten mit Gewicht 0 werden übersprungen und können nie gewinnen. Der Zufallswert wird **einmal** beim Treffer gezogen und im Plan gespeichert (`draw`), nie neu gewürfelt. `force_choice` muss ein gültiger Index sein (`0 <= i < choices.length`, sonst `400 force_choice_range`). `always_actions` darf keine `alert`- oder `topfi`-Aktion enthalten (API 400 `always_playback_not_allowed`). Jede einzelne Variante darf höchstens eine dieser Wiedergabe-Aktionen enthalten (`400 multiple_alert_actions`). `always_actions` und die gewählte Variante bilden zusammen `event.plan`.

Eine Variante darf höchstens acht Nebenwirkungs-Aktionen und zusätzlich höchstens eine einzelne `alert`- oder `topfi`-Aktion enthalten. Die Migration bisheriger Sub-Regeln kann deshalb eine Variante mit neun Aktionen erzeugen, die weiterhin gültig ist.

**`event.plan`** (Snapshot beim Treffer; `pending_eval` und der Tick lesen nur ihn plus entfernte Daten):
```json
{"rule_id":7,"choice_index":2,"draw":84.31,
 "ctx":{"raid_count":0,"first_sub":true,"event_rate":3,"combo":{"any":2,"same_user":1},"session_count":4,"session_amount":120},
 "actions":[
   {"i":0,"type":"alert","alert_id":5,"source":"choice","state":"pending"},
   {"i":1,"type":"counter","counter":"subgoal","delta":1,"source":"always","state":"done"},
   {"i":2,"type":"chat_reply","mode":"fixed","text":"Jackpot!","source":"choice","state":"unknown","attempt_at":"<ms>"}],
 "text_override":null,"force_choice":null,
 "topfi":{"job_id":null,"latest_end_at":null,"last_reason":null,"sent_at":null}}
```
`plan.topfi.test_certain = true` steht nur an einem Regeltest, bei dem Topfi feststeht (5.6); er geht auch ohne `run_fx` an Topfi.
`plan.topfi.sent_at` ist der Zeitpunkt (ms) des letzten `POST /api/v1/events`. Der Wert wird unmittelbar vor dem Netzwerkaufruf gesetzt, nach allen Prüfungen, und bleibt stehen, anders als `may_play_until`. Er belegt für `last_delegation` (8.2), dass ein POST rausgegangen ist.
`ctx` enthält die lokalen Kontextwerte **zum Zeitpunkt des Ingest** (vor dem Hochzählen bzw. mit aktuellem Event, wie in 4.3 festgelegt). Die spätere Auswertung eines `pending_eval`-Events benutzt diesen Snapshot und nur die entfernten Daten frisch, nie die inzwischen weitergezählten Tabellen. `state` je Aktion: `pending`, `running`, `done`, `failed`, `unknown` (Sendung möglicherweise erfolgt, Ausgang unklar, nie wiederholt), `skipped`.

**`event.render`** (wächst im Tick; die aufgelöste Szene, die ans Overlay geht, ist hier abgelegt):
```json
{"scene":{"canvas":{"w":1920,"h":1080},"state":"normal","layers":["...aufgelöste Ebenen, 7.6..."]},
 "text":"Alice raidet mit 42 Zuschauern","neutral":false,"greet_kind":"claude",
 "tts_key":"tts/ab12..","tts_ms":3100,"sound":null,
 "deadline_ms":14500,"topfi":{"state":"delegated","attempts":1},
 "fx":[{"type":"chat_reply","ok":true},{"type":"webhook","ok":false,"error":"timeout"}]}
```

### 3.4 Referenzintegrität

Löschen von Medien, Alerts oder Listen, die noch referenziert werden, liefert `409 {"error":"in_use","used_by":[{"kind":"alert|rule|event","id":n,"name":"..."}]}`:
- Medium referenziert von `alert.doc` (`layers[].media_id` und `sound_media_id`).
- Medium referenziert von einem Eintrag eines Widgets „Text und Bild“; `used_by` nennt das Widget einmal (`kind: "widget"`).
- Medium referenziert von Regel-Bedingungen mit dem Operator `personal_media` (4.1). `used_by` nennt die Regel (`kind: "rule"`) und in `people` die Anzeigenamen der Personen, deren Zeile das Medium nennt.
- Alert referenziert von Regel-Aktionen (`alert_id`, `fallback_alert_id`) in `always_actions` und allen `choices[].actions` **und** von jedem aktiven Event (`queued`, `playing`, `pending_eval`, `delegating` sowie jede Zeile mit `deadline_at`, also auch `done`, `delegated` und `failed`, solange sie die Bühne halten) in dessen `plan.actions`. Medien eines solchen Alerts sind damit mittelbar geschützt. Ein Alert, der zwischen Plan und Wiedergabe trotzdem fehlt (Import), spielt als Standard-Alert (`render.fx` `alert_missing`).
- Liste referenziert von Regel-Bedingungen (`value.list_id`). Die System-Liste `blocklist` ist nicht löschbar (`403`).
Prüfung im Anwendungscode durch Lesen aller Regeln/Alerts (höchstens 500 Regeln, daher keine JSON-SQL-Konstrukte). Die "Sonst"-Regel ist nicht löschbar (`403 fallback_protected`) und nicht abschaltbar (die API lehnt `enabled=0` bei `is_fallback` ab, `400 fallback_always_on`; zusätzlich `CHECK`); sie bleibt immer an letzter Position; ihre Aktionen und Cooldown sind editierbar, ihre Bedingungen nicht (leer).

**Medien löschen.** Ein nicht referenziertes Medium kommt in den Papierkorb (`pending_deletion = 1`, `trashed_at`); Datei und Zeile bleiben 30 Tage und zählen weiter zum Kontingent. So lange holt `POST /media/:id/restore` es zurück, abspielbar unter derselben ID. Danach löscht der Alarm Datei und Zeile endgültig, auch in einem gesperrten Kanal; Besitzer, Manager und Super-Admin können das mit `POST /media/:id/purge` vorziehen. Der Body nennt dafür `trashed_at`, wie `GET /media/trash` es liefert; gehört es zu einer früheren Löschung, bleibt alles, wie es ist (`409 media_not_in_trash`). Vor dem Löschen der Datei wird `trashed_at` geleert, ab dann ist das Medium nicht mehr zurückholbar (`409 media_not_in_trash`); scheitert R2, folgt nach einer Stunde der nächste Versuch, das am längsten nicht versuchte Medium zuerst. Solange es zum Löschen vorgemerkt ist (`pending_deletion = 1`), liefert `/media/` die eigene Datei weder über den Overlay-Link noch über die Session aus (`404`), ein zweites Löschen antwortet mit `409 media_delete_pending`.

**Rückfall von einer späteren Version.** Bis zu welcher Schemaversion das `ChannelObject` ohne Migration startet, sagt `SCHEMA_TOLERATED_VERSION`. Liegt sie über der eigenen, legt ein Revert migrierte Kanäle nicht lahm; ist sie gleich der eigenen, wird nichts Späteres geduldet. Dieser Stand ist auf Schema 22 (Alerts liegen in jeder Szene nur mit Zeile) und duldet 23 (Subathon-Uhr). 23 legt die Tabellen `subathon_run` und `subathon_entry` an und ändert keine Bedeutung bestehender Zeilen. Dieser Stand liest sie nicht, sie bleiben samt Zeilen stehen; ein Widget unbekannter Art geht an kein Overlay und lässt sich ausblenden und löschen, und wie auf allen Kanaldaten einer späteren Version antworten Löschen und Import mit `503 delete_locked` (unten), Papierkorb und Verlauf werden nicht geleert. Für die Schemata 20 bis 22 gab es keinen Rückfallstand: Ein Stand davor startet auf so migrierten Kanälen nicht mehr, ein Rollback braucht eine neue Version. Für Schema 19 gab es einen (Schema 18, duldet 19). Er läuft auf Kanälen mit Schema 19 weiter; die Tabellen `overlay`, `overlay_alert` und `widget_live_overlay` liest er nicht, sie bleiben samt Zeilen stehen. Dort gilt:
- Es gibt nur die erste Szene (`main`). Alle Alerts spielen dort, auch solche, die dort in der späteren Version ausgeschaltet waren.
- Ein Widget ist nur zu sehen, wenn es einen Platz in `main` hat; ein laufendes ohne ihn blendet sich trotzdem zur Frist aus (Abschnitt 9). Bis dahin nennt `GET /widgets` es weiter als laufend (`live`), damit man den Lauf beenden kann; `overlay_outdated` ist `false`.
- Anlegen und Verschieben von Alerts, Regeln und Widgets gehen und bleiben gespeichert, ebenso das Löschen eines Widgets. Die Zeilen der Szenen fasst er nicht an; was er neu anlegt, ist danach nur in der ersten Szene an.
- Die Stände seiner Einträge nennen keine Plätze je Szene. Zurückholen lässt deshalb die heutigen stehen; für einen Alert mit solchen Plätzen meldet die Prüfung aber „seitdem geändert“, auch wenn ihn niemand mehr angefasst hat.
- In welcher Szene Topfi liegt (`kv.topfi.overlay`), behält `PUT /topfi`.
- Der Verlauf zeigt auch Einträge der Art `overlay` und Stände der Version 19; das Prüfen vor dem Zurückholen lehnt diese Stände ab (`old_format`), und das Zurückholen selbst ist gesperrt (`503 delete_locked`).
- Für die Zustellung gilt seine eigene Regel: Er sendet `stop` an eine abgelöste Seite, und einen gesendeten Alert, für den `started` noch fehlt, reiht er bei einem Wechsel oder Abriss höchstens einmal neu ein. Ein Alert, den dieser Stand vor dem Rückfall gesendet hat, kann so ein zweites Mal spielen, nie öfter.

Auf Kanaldaten einer späteren Version löscht es nichts endgültig, weil nur diese weiß, was sie noch braucht (`src/channel/changes/`):
- Ein gelöschtes Medium kommt in den Papierkorb (`pending_deletion = 1`, `trashed_at`); die Datei bleibt in R2.
- Alerts, Regeln, Listen und Zähler zu löschen und eine Konfiguration zu importieren antwortet mit `503 {"error":"delete_locked"}`.
- Dasselbe gilt für Änderungen, bei denen ein Verweis wegfiele: Alert-Aktion oder Topfi-Ersatz einer Variante, Listen-Bedingung, Zähler einer Aktion, Medium eines Alerts aus Ton, Ebene oder Medienliste. Unlesbares gespeichertes JSON zählt als Verlust.
- Ausgenommen ist das Zurücknehmen eines eigenen Schreibzugriffs durch den Worker, wenn für eine Chat-Regel kein Platz frei ist.
- Möglich bleiben das Entfernen einzelner Listenmitglieder und das Zurücksetzen von Zählern.
- Den Papierkorb zu leeren ist gesperrt, und auch der Alarm löscht nichts, weder Medien noch Reste abgebrochener Uploads. Zurückholen bleibt möglich.

Eine Version, die `reservation_id` nicht als Teil des R2-Schlüssels kennt, entfernt beim nächsten Upload alle Reservierungen, die älter als 1 h sind, ohne deren Dateien. Diese Dateien lassen sich danach nicht mehr zuordnen und bleiben in R2 liegen; ausgeliefert werden sie nicht. Medien sind davon nicht betroffen.

Hat eine Version ohne Verlauf ein Medium in den Papierkorb gelegt, bekommt es beim nächsten Start auf der eigenen Schemaversion genau einen Löscheintrag, mit der ursprünglichen Löschzeit und `actor_kind = 'unknown'` (`reason = 'fallback'`). Die Frist läuft ab der Löschzeit. Der Alarm eines gesperrten Kanals wird nach einem Rückfall erst beim nächsten Aufruf des Kanals wieder gestellt; sein Papierkorb wird dann zu spät geleert, nie zu früh.

Migration 12 übernimmt eine abweichende alte Erneuerungs-"Sonst"-Regel als bedingte Regel mit `ctx.sub_kind=renewal` und `is_legacy_fallback=1`. Sie bleibt direkt oberhalb der gemeinsamen "Sonst"-Regel. Neue Regeln werden vor beiden eingefügt; die migrierte Zeile ist fest angeordnet und zeigt im Editor den Hinweis „Aus der Umstellung: alle Verlängerungen“.

### 3.5 Starter-Defaults (Seed beim ersten Start)

Seed läuft einmal, geschützt durch `kv.seeded`, und legt `config.install_at = now` fest. Standardmedien liegen im Repo unter `assets/default/` (kleines PNG, kurzer Sound; selbst erzeugt, lizenzfrei) und werden vom DO über das Assets-Binding gelesen und nach R2 (`default/…`) kopiert (Metadaten und MIME aus der Tabelle bzw. R2-Metadaten).

- Medien: `default/standard.png`, `default/standard.mp3`.
- Alert **"Standard"**: beispielhafte Raid-Komposition aus Panel (14/62/72/26 %), Avatar, Titel, Subline und Sprechanzeige; kein bildfüllender Platzhalter. KI und TTS aus.
- Alert **"Raid"**: dieselbe Raid-Komposition mit KI-Begrüßung und TTS.
- Alert **"Follow-Welle"**: wie "Standard", aber ohne Avatar-/Namens-Ebene; Text-Ebene `{count} neue Follower`.
- Liste `blocklist` (system).
- Je Event-Typ genau eine "Sonst"-Regel (`is_fallback=1`, keine Bedingungen, letzte Position, nicht abschaltbar):

| Typ | Sonst-Aktionen | Cooldown |
|---|---|---|
| `channel.raid` | alert "Raid" | 600 s, Scope `user` |
| `channel.follow` | alert "Standard" | 86400 s, Scope `user` |
| `alertwerk.follow_wave` | alert "Follow-Welle" (Text-Ebene `{count} neue Follower`, KI/TTS aus) | 0 |
| `alertwerk.sub`, `channel.subscription.gift`, `channel.cheer`, `channel.bits.use`, `channel.channel_points_custom_reward_redemption.add`, `channel.shoutout.receive`, `channel.hype_train.begin`, `channel.hype_train.end`, `alertwerk.test` | alert "Standard" | 0 |
| `channel.shoutout.create`, `channel.hype_train.progress` | ignore (schreibt eine `ignored`-Zeile) | 0 |
| `channel.chat.message` | ignore (einziger stiller Pfad: keine Zeile, kein SQL) | 5 s |

- Zusätzlich eine sichtbare, normale (nicht fallback) Ignore-Regel, an Position 0: `channel.bits.use`, Name "Cheer-Duplikat ignorieren", Bedingung `twitch.type eq cheer`, Aktion `ignore` (dasselbe Cheer kommt zusätzlich als `channel.cheer`).
- **Gift-Empfänger** (`channel.subscribe` mit `is_gift=true`) werden **nicht** über eine Regel unterdrückt, sondern ausschließlich vom Systemfilter (5.7): ein einziger, nicht abschaltbarer Mechanismus vor beiden Ausgabewegen. Es gibt keine zweite, editierbare Regel dafür.

### 3.6 Directory-Schema

`DirectoryObject` mit Namen `directory` hält ausschließlich Identität, Mitgliedschaft und Kanalstatus. Sitzungen sind zustandslos signiert; `user.epoch` widerruft alle Cookies dieses Benutzers. Kein Directory-Aufruf erfolgt auf dem Webhook- oder Overlay-Hot-Path.

| Tabelle | Spalten und Schlüssel | Zweck |
|---|---|---|
| `channel` | `broadcaster_id` PK, `login`, `display_name`, `status` (`invited\|active\|suspended`), `created_by`, `created_at`, `profile_image_url` | Einladung, Aktivierung und Sperre je Kanal; Profilbild (Migration 7) |
| `member` | `channel_id`, `user_id`, `login`, `role` (`owner\|manager`), `added_by`, `added_at`; PK (`channel_id`,`user_id`) | Eigentümer und Manager |
| `user` | `user_id` PK, `login`, `epoch`, `last_login_at` | Sitzungsepoch und letzter Login |

`authorize(user_id, epoch, channel_id)` prüft aktuelle Epoche, Kanalstatus und Mitgliedsrolle; Super-Admins erhalten `admin` für alle Kanäle. Eingeladene Kanäle sind für den Besitzer sichtbar und autorisierbar; Super-Admins erhalten `admin` auch dort, Manager ihre Rolle `manager`; Fremde bleiben ausgesperrt, und Manager sehen eingeladene Kanäle in der Kanalliste. Der Worker ruft für `invited`-Kanäle bei jeder Kanal-API-Anfrage `prepare(channel_id)` im Channel-DO auf: idempotent, speichert nur `channel_id`, `channel_active=false` und `awaiting_authorization=true` (für Medien-Schlüssel, Overlay-Medien-Token und die Links, #241), kein EventSub, keine Token-Nutzung. `activate` bei der Autorisierung behält Regeln, Alerts, Medien, Listen und Zähler unverändert; Seeds werden nicht erneut angelegt. Chat-Ausgaben in Regeln und EventSub-Abgleich liefern bis dahin `409 channel_not_active`; Links liefern schon vorher Overlay und Goal mit Test-Alerts. D15: `active`-Übergänge werden transaktional auf höchstens drei Kanäle begrenzt; die Funktion für Chat-Regeln erlaubt höchstens zwei Kanäle und zählt eine bereits aktivierte Kanal-ID idempotent.

Profilbild (Schema 7): `channel.profile_image_url` ist `NULL`, solange nicht nachgeschlagen wurde, `''` nach einem Nachschlag ohne brauchbares Bild, sonst eine `https://static-cdn.jtvnw.net`-Adresse (geprüft mit `safeAvatarUrl`; die Kanalliste liefert `profileImageUrl` oder `null`). Beim Anlegen eines Kanals kommt die Adresse aus der Helix-Antwort, die den Kanal ohnehin auflöst. Bestehende Kanäle füllt `GET /api/channels` mit einem gebündelten Helix-Aufruf (App-Token, höchstens 100 IDs, drei Sekunden Frist) nach; Fehler oder Zeitüberschreitung lassen die Antwort unverändert, der Dashboard-Kopf zeigt dann den Anfangsbuchstaben. Die Sperre `directory_meta.profile_image_retry_at` hält wiederholte Aufrufe fünf Minuten zurück, ein erfolgreicher Nachschlag hebt sie auf. Das Verzeichnis startet zusätzlich auf gespeicherter Version 8 ohne Rückschreiben (`DIRECTORY_SCHEMA_TOLERATED_VERSION`), damit ein Revert migrierte Verzeichnisse nicht lahmlegt. Die Dashboard-CSP erlaubt `img-src` für `https://static-cdn.jtvnw.net`.

### 3.7 Event-Log, Entscheidungsspur und Replay

Die `event`-Tabelle ist zugleich Queue und Log. Migration 9 ergänzt `trace TEXT` und `history TEXT`. `trace` enthält den beim Ingest entstandenen Routing-Snapshot; `history` enthält geordnete Statuswechsel `{status, phase, at, reason?}` in Millisekunden. Neue Events beginnen mit ihrem initialen Status in `history`; Queue-, Stage-, Ablauf-, Verdrängungs- und Fehlerübergänge ergänzen den Eintrag in derselben Transaktion wie den Statuswechsel. `reason` beschreibt nur den aktuellen Übergang und wird nicht von einem früheren Status übernommen. Bestehende Zeilen erhalten beim Upgrade einen `legacy_snapshot` mit unbekanntem Zeitpunkt (`at: null`), keine erfundene Empfangszeit. `delivery_id` bleibt die ID der konkreten Overlay-Zustellung.

Form des Trace (Version 1):

```json
{
  "v": 1,
  "checked_at": 0,
  "blocked": false,
  "rules": [{
    "id": 0, "name": "Regelname", "position": 0,
    "conditions": [{"field": "twitch.viewers", "op": "gte", "result": "true", "actual": 42}],
    "outcome": "miss|matched|cooldown|pending|not_checked",
    "cooldown": {"state": "clear|active|skipped", "until": null},
    "choice": {"index": 0, "weight_pct": 100, "draw": 0}
  }],
  "reason": null
}
```

`rules` folgen der gespeicherten Prüf-Reihenfolge und enthalten nur tatsächlich erreichte Regeln. Bedingungsergebnisse bleiben positionsgetreu, auch bei identischem Feld und Operator mit unterschiedlichem Vergleichswert. `result` ist `true`, `false`, `pending`, `failed` oder `not_checked`; der Ist-Wert kommt aus dem bei dieser Entscheidung verwendeten Snapshot bzw. der Remote-Antwort. Ein fehlender Remote-Wert ist fail-closed und erfüllt auch negative Operatoren wie `neq`/`nin` nicht. Für ein noch nicht aufgelöstes `pending_eval` werden die fehlenden Bedingungen als `pending` gespeichert; der Tick ergänzt sie samt finaler Regel-, Cooldown- und Variantenentscheidung, bevor der Status aus `pending_eval` wechselt. `reason` hält `no_rule`/`no_fallback`, einen Systemfilter-Grund, `blocked` oder einen Cooldown-Grund fest. Test-Pipeline und Replay schreiben keine Cooldowns. Die gewählte Variante speichert Index, Gewicht und Ziehung.

Der serialisierte Trace wird nur für gespeicherte Events begrenzt und ist einschließlich `truncated`/`omitted`-Metadaten auf **8 KiB UTF-8 pro Event** beschränkt. Die Größenrechnung ist inkrementell, nicht durch wiederholte Serialisierung der gesamten Spur. Zeichenketten in Ist-Werten werden auf 160 Zeichen und Collections auf 8 Elemente gekürzt; Werte werden auf eine geringe Verschachtelungstiefe reduziert. Passt die Spur danach nicht, kürzt der Serializer zuerst Ist-Werte und Bedingungen älterer Fehlversuche und dann deren Regelzusammenfassungen. Die ausgewählte Regel samt Ergebnis bleibt erhalten; bei weiterem Platzbedarf werden nur ihre Bedingungsdetails gekürzt. Die Spur markiert `truncated` samt Anzahl ausgelassener Einträge. Die Statushistorie und `render` zählen nicht zum Trace-Budget.

`render.overlays` nennt die Szenen, an die gesendet wurde, je mit ihrem Stand (5.2). Daneben stehen `alert_record_id` und, wenn weitere Szenen Ziele waren, deren Plätze in `overlay_places`. Ein Replay übernimmt diese drei Felder nicht in sein `render`, sondern Alert, Szenen und Plätze als `plan.replay_alert`. `render` hält außerdem die unveränderliche, aufgelöste Szene für Replay sowie `ai_origin` (`claude`, `template` oder `neutral`), fertigen TTS-Text, Stimme und `cache_hit`. Die Aktionsliste in `plan` und `render.fx` hält je Aktion Zustand (`done`, `failed`, `unknown`, `skipped`), Zeit und sicheren Fehlergrund (`drop_reason`, HTTP-Status); sie enthält keine Zugangsdaten oder Webhook-URLs. TTS-Diagnosen ohne Aktionsindex (`policy`, `unavailable`, `announcement_unavailable`, `message_unavailable`, `unconfigured`) erscheinen neben den indizierten Aktionen in den Eventdetails. `unavailable` heißt, dass nichts zu hören ist; die beiden Gründe mit Teilnamen heißen, dass von zwei Audios dieses fehlt (7.3). Speichert eine Zustellung eine neu gebaute Szene, ersetzt sie auch die TTS-Diagnosen früherer Versuche; die Einträge der Aktionen bleiben. Die Oberfläche lokalisiert bekannte Gründe; unbekannte, sichere Codes bleiben als Code erkennbar. Playback-Aktionen zeigen den terminalen Zustand des Events; ihre Abschlusszeit stammt aus dem terminalen Statuseintrag der Historie und bleibt von späteren Side-Effect-Updates getrennt. Ausgehende Action-Ergebnisse behalten ihre HTTP-Antwortcodes. Der Event-Endpunkt maskiert Viewer-Text im Payload und in Trace-Ist-Werten, wenn `blocked = 1`; auch gespeicherter TTS-Text wird dann maskiert. Bei fehlerhaften blockierten Events werden fehlerhafte Nachrichtenfelder als Viewer-Text behandelt und ebenfalls maskiert. Das gilt ebenso für fehlerhafte Events, deren Actor trotzdem als gesperrt erkannt wurde. Tokens, API-Schlüssel und Webhook-URLs gehören weder in Trace, Log-Antworten noch Statusgründe.

Log-API unter dem bestehenden kanal- und rollenautorisierten `/api/c/<id>`-Präfix:

- `GET /events?type=&status=&test=all|test|real&from=&to=&user=&before=&limit=` liefert neueste Events zuerst. `before` ist die exklusive Event-Seq für den Cursor; `limit` ist standardmäßig 50 und höchstens 100. Die Liste umfasst höchstens die letzten 500 nicht aktiven Originalereignisse und separat die letzten 50 abgeschlossenen Replay-Einträge gemäß Trimmregel in 3.1, zusätzlich zu aktiven Zeilen. Ein Eintrag trägt `still_playing: true`, wenn sein Status schon `done` ist, eine weitere Szene die Bühne aber noch hält. `overlays` nennt je Zielszene `key` und `state` wie `playback.overlays` in der Einzelansicht, ohne Name und Platz; es fehlt, solange nichts gesendet wurde, und bei älteren Ereignissen ohne diese Angabe. Pagination und automatische Aktualisierungen (Tab erneut öffnen oder Replay) verwenden denselben angewendeten Filtersatz; ein geänderter Entwurf gilt erst nach „Filtern“ oder „Zurücksetzen“.
- `GET /events/timeline?type=&status=&test=&from=&to=&user=` zählt dieselben Zeilen in 48 gleich langen Abschnitten und liefert nur `{from,to,stored_from,buckets:[{from,to,count}]}`. Sind schon Ereignisse aus dem Log gefallen und reicht der Zeitraum weiter zurück, beginnt die Zählung beim ältesten gespeicherten (`stored_from`, sonst `null`); liegt er ganz davor, ist `buckets` leer.
- `GET /events/:seq` liefert Eingang, Payload, Trace, Regel-/Variantenentscheidung, Szene, Statushistorie und sichere Aktionszustände. `playback.overlays` nennt je Zielszene `key`, `name` (`null`, wenn gelöscht), `state` und `place` (`{ x, y, sw }` aus `overlay_places`, der Platz beim Senden; `null` bei `main`, dessen Platz in `playback.scene.place` steht, und wenn die Angabe fehlt oder unlesbar ist). Die Spur nennt je Regel `record_id` und `revision` und je Bedingung das Soll `value` (nicht bei Twitch-Nutzern); Liste und Einzelansicht liefern `rule_record_id` und `rule_revision` der entscheidenden Regel (`null` bei älteren Ereignissen).
- `POST /events/:seq/replay` stellt eine neue Queue-Zeile mit `replay_of = :seq` ein. Sie nutzt ausschließlich die im Original gespeicherte Szene und läuft über Queue und gemeinsamen Bühnenhalter mit neuer `delivery_id`; fehlende Szene ergibt `409 replay_scene_unavailable`. Wo es spielt, entscheidet sich beim Zustellen: Gibt es den Alert noch, spielt er in seinen heutigen Szenen an den heutigen Plätzen, auch in `main`. Ist er gelöscht, spielt er nur in den Szenen, in denen das Original lief und die es noch gibt, je am gespeicherten Platz; gibt es keine davon mehr, antwortet die Route `409 replay_overlay_gone`, ohne Ereignis und ohne die Grenze je Minute zu belasten, und ein schon wartendes Replay verfällt mit `no_scene`. Ein Replay eines Replays übernimmt diese Angaben; die gespeicherte Szene eines Replays trägt dafür den Platz, an dem es in `main` lief. Eine Zeile ohne Identität des Alerts spielt in `main` mit der gespeicherten Szene. Die aktuelle Sperrliste und aktuelle Sperrbegriffe werden vor dem Einreihen erneut geprüft: Actor, gespeicherter Sprechtext und bei einem Geschenk der gespeicherte Beschenkte (5.5) müssen die aktuelle Richtlinie erfüllen; ein Treffer ergibt `409 replay_blocked`. Die Medienreferenzen bleiben erhalten. Nur URLs in `layers[].media.url`, `sound.url` und `tts.url` bekommen beim Versand das aktuelle Medien-Token der jeweiligen Szene; sichtbare Textfelder bleiben unverändert. Der Einreicher wird als `replayed_by` protokolliert. Der Replay-Eintrag zeigt im Log auf das Original.

Replay ist ein Overlay-Durchlauf: keine erneute EventSub-Auswertung, kein Chat, Webhook, OBS, Zähler, Cooldown oder Statistik. Fehlende oder getrimmte Ursprungsereignisse können nicht wiederhergestellt werden. Replay-Einträge haben Priorität 0, können keine wartenden Originalereignisse verdrängen und erben keine Priorität der Quelle. Ist die Queue voll, wird das Replay mit `409 replay_queue_full` abgelehnt, ohne die Queue zu verändern. Es nutzt dieselbe Queue-TTL wie ein Original. Replay-Zeilen zählen nicht gegen den Aufbewahrungssatz der 500 abgeschlossenen Originalereignisse; bis zu 50 abgeschlossene Replay-Zeilen werden getrennt gehalten, aktive Zeilen bleiben zusätzlich erhalten. Replay-Aufrufe sind kanalweit auf höchstens fünf innerhalb eines gleitenden Minutenfensters begrenzt; bei Überschreitung folgt `429 replay_rate_limited`.

---

## 4 Events & Bedingungen

### 4.1 Typen, Operatoren, Gruppen

Feldtypen und erlaubte Operatoren (Operator-IDs in Klammern; UI-Label deutsch):

| Typ | Operatoren |
|---|---|
| `id` (Twitch-User-ID) | ist (`eq`), ist nicht (`neq`), ist einer von (`in`), ist keiner von (`nin`), ist in Liste (`in_list`), ist nicht in Liste (`not_in_list`) |
| `text` | ist (`eq`), ist nicht (`neq`), enthält (`contains`, case-insensitive Teilstring), ist einer von (`in`), ist keiner von (`nin`) |
| `int` | `eq`, `neq`, `gte` (mindestens), `lte` (höchstens), `between` (von-bis, inklusiv), `in`, `nin` |
| `enum` | `eq`, `neq`, `in`, `nin` |
| `bool` | `eq` |
| `time` (ISO-8601) | `gte`, `lte`, `between` (selten genutzt, nur "Alle Felder") |

Dazu gibt es den Operator `personal_media` („Video je Person“) nur an `twitch.user_id` von `alertwerk.sub` und `channel.subscription.gift`. Speichern lässt er sich nur in Regeln vom Typ `alertwerk.sub`. Sein Wert ist eine Tabelle `{people: [{user_id, login, display_name, media_ids}]}`. Die Bedingung trifft zu, wenn die Person des Ereignisses in der Tabelle steht; anonym trifft sie nie zu. Grenzen, Prüfung und Abspielen stehen in [persoenliche-videos.md](persoenliche-videos.md).

Regeln für die Auswertung:
- Null/fehlendes Feld (z. B. anonymer Gifter): jede Bedingung auf dieses Feld ist `false`, auch `neq`, `nin`, `not_in_list`. Anonym trifft nie eine Liste. Dafür gibt es das Boolean-Feld "Anonym".
- Mehrwertige Felder (Pfad mit `[*]`): die positive Bedingung (`eq`, `in`, `contains`, `in_list`, `gte` ...) ist wahr, wenn mindestens ein Element sie erfüllt ("irgendein"). **Negative Operatoren** (`neq`, `nin`, `not_in_list`) bedeuten "**kein** Element passt": sie sind falsch, sobald auch nur ein Element den positiven Gegenpart erfüllt (ein verbotenes Element unter mehreren genügt).
- `contains` und alle Textvergleiche normalisieren beide Seiten mit `NFKC` + `toLowerCase()`; Zero-Width-Zeichen werden entfernt.
- Stufen sind Enum `1000|2000|3000`, UI-Label "Stufe 1/2/3".
- Bedingungen sind **geschlossen und typisiert**: die API akzeptiert nur Felder und Operatoren aus `catalog.ts` und prüft den Wert gegen den Typ (400 sonst). Es gibt keinen Freitext-Ausdruck und kein JSONPath vom Client.

Gruppen in der UI: **Häufig** (zuerst, je Typ eine kuratierte Auswahl, in den Tabellen mit `H` markiert), danach **Alle Felder** (alles, was das Payload liefert), danach **Kontext** (abgeleitete Bedingungen, Abschnitt 4.3). Konstante Kanalfelder (`broadcaster_user_*`, `to_broadcaster_user_*` beim Raid, `moderator_*` beim Shoutout) stehen vollständig im Katalog, sind aber in "Alle Felder" unter "Kanal (konstant)" eingeklappt.

Pfade beziehen sich auf das rohe Twitch-`event`-Objekt und heißen im Katalog `twitch.<pfad>`. Die Event-API-Kataloge bleiben nach eingehendem EventSub-Typ getrennt. Der Regel-Katalog hat zusätzlich `rule_event_types` und `rule_fields_by_event`; darin ist `alertwerk.sub` der gemeinsame Regeltyp für Subscribe und Resub.

### 4.2 Felder je Event-Typ

Quelle: Twitch-EventSub-Referenz (Payload je Typ). Der Test `catalog.test.ts` (Abschnitt 12) vergleicht den Katalog gegen unabhängig aus der Referenz gewonnene Payload-Fixtures je Version (`tests/fixtures/eventsub/*.json`) und schlägt fehl, wenn ein Blattfeld weder im Katalog steht noch in der begründeten Liste `catalog.uncoveredLeaves` (bewusst nicht abgedeckte Felder mit Grund). Alle `*_user_id` Felder haben Typ `id`, alle `*_login`/`*_name` Typ `text`.

**Actor** (Blocklist, Cooldown `user`, `{name}`, Listen): Raid `from_broadcaster_*`; Follow, Subscribe, Resub, Cheer, Bits.use, Redemption `user_*`; Gift `user_*` (null bei anonym); Shoutout.create `to_broadcaster_*` (der Beschenkte); Shoutout.receive `from_broadcaster_*`; Hype Train: kein Actor; Chat `chatter_user_*`; Test: kein Actor.

**`channel.raid`**
| Pfad | Label | Typ | H |
|---|---|---|---|
| `viewers` | Anzahl Raider | int | H |
| `from_broadcaster_user_id` | Raider (Nutzer) | id | H |
| `from_broadcaster_user_login` | Raider (Login) | text | |
| `from_broadcaster_user_name` | Raider (Anzeigename) | text | |
| `to_broadcaster_user_id/_login/_name` | Ziel-Kanal (konstant) | id/text | |

**`channel.follow`**
| Pfad | Label | Typ | H |
|---|---|---|---|
| `user_id` | Follower (Nutzer) | id | H |
| `user_login`, `user_name` | Follower (Login, Anzeigename) | text | |
| `followed_at` | Follow-Zeitpunkt | time | |
| `broadcaster_user_id/_login/_name` | Kanal (konstant) | id/text | |

**`channel.subscribe`**
| Pfad | Label | Typ | H |
|---|---|---|---|
| `tier` | Sub-Stufe | enum 1000/2000/3000 | H |
| `user_id` | Abonnent (Nutzer) | id | H |
| `is_gift` | Ist ein Geschenk-Sub | bool | H |
| `user_login`, `user_name` | Abonnent (Login, Anzeigename) | text | |
| `broadcaster_user_*` | Kanal (konstant) | | |

Im Regel-Katalog `alertwerk.sub` werden diese Subscribe-Felder mit den Feldern aus `channel.subscription.message` vereinigt. Die Event-Felder bleiben unter ihrem jeweiligen Twitch-Typ auffindbar. Die gemeinsamen Regel-Kontextfelder sind `ctx.sub_kind` („Art“, Enum `new`/`renewal`), `ctx.sub_months` („Monate dabei“) und `ctx.sub_streak_months` („Monate am Stück“). Bei neuen Subs ist `ctx.sub_months` immer `1`; `ctx.sub_streak_months` ist fehlend und Bedingungen darauf treffen nicht zu. Bei Resubs stammen die Werte aus `cumulative_months` und `streak_months`.

**`channel.subscription.gift`**
| Pfad | Label | Typ | H |
|---|---|---|---|
| `total` | Gift-Anzahl | int | H |
| `tier` | Gift-Stufe | enum | H |
| `user_id` | Verschenker (Nutzer) | id | H |
| `is_anonymous` | Anonym | bool | H |
| `cumulative_total` | Insgesamt verschenkt (Kanal) | int (nullable) | |
| `user_login`, `user_name` | Verschenker (Login, Anzeigename) | text (nullable) | |
| `broadcaster_user_*` | Kanal (konstant) | | |

Wen ein Geschenk getroffen hat, steht nicht im Ereignis. Alertwerk legt es als Stempel `alertwerk_gift = {v:1, state:"matched"|"blocked"|"timeout", recipient?}` in den Payload (5.5); `recipient` (`id`, `login`, `name`) steht nur bei `matched`. Ein von außen geliefertes `alertwerk_gift` fällt vor dem Parsen weg, und an Topfi geht der Stempel nicht. Er füllt nur den Platzhalter `{recipient}` (7.2), er ist kein Feld für Bedingungen.

**`channel.subscription.message`** (Resub mit Nachricht)
| Pfad | Label | Typ | H |
|---|---|---|---|
| `tier` | Sub-Stufe | enum | H |
| `cumulative_months` | Monate insgesamt | int | H |
| `streak_months` | Streak (Monate in Folge) | int (nullable) | H |
| `message.text` | Nachricht (kann **leer** sein) | text | H |
| `duration_months` | Gekaufte Monate | int | |
| `message.emotes[*].id` | Emote-ID in der Nachricht | text | |
| `message.emotes[*].begin`, `.end` | Emote-Position (Anfang, Ende) | int | |
| `user_id` | Abonnent (Nutzer) | id | H |
| `user_login`, `user_name` | Abonnent (Login, Anzeigename) | text | |
| `broadcaster_user_*` | Kanal (konstant) | | |

**`channel.cheer`**
| Pfad | Label | Typ | H |
|---|---|---|---|
| `bits` | Anzahl Bits | int | H |
| `message` | Nachricht | text | H |
| `is_anonymous` | Anonym | bool | H |
| `user_id` | Cheerer (Nutzer) | id (nullable) | H |
| `user_login`, `user_name` | Cheerer (Login, Anzeigename) | text (nullable) | |
| `broadcaster_user_*` | Kanal (konstant) | | |

**`channel.bits.use`**
| Pfad | Label | Typ | H |
|---|---|---|---|
| `bits` | Anzahl Bits | int | H |
| `type` | Bits-Art | enum cheer/power_up/custom_power_up | H |
| `message.text` | Nachricht | text | H |
| `user_id` | Nutzer | id | H |
| `power_up.type` | Power-up-Art | enum message_effect/celebration/gigantify_an_emote (nullable) | |
| `power_up.emote.id`, `power_up.emote.name` | Power-up-Emote (ID, Name) | text (nullable) | |
| `power_up.message_effect_id` | Nachrichteneffekt-ID | text (nullable) | |
| `custom_power_up.title` | Eigenes Power-up (Titel) | text (nullable) | H |
| `custom_power_up.reward_id` | Eigenes Power-up (Belohnungs-ID) | text (nullable) | |
| `message.fragments[*].type` | Nachrichtenteil-Art | enum text/cheermote/emote | |
| `message.fragments[*].text` | Nachrichtenteil-Text | text | |
| `message.fragments[*].cheermote.prefix` | Cheermote-Präfix | text | |
| `message.fragments[*].cheermote.bits` | Cheermote-Bits | int | |
| `message.fragments[*].cheermote.tier` | Cheermote-Stufe | int | |
| `message.fragments[*].emote.id`, `.emote_set_id`, `.owner_id` | Emote (ID, Set, Besitzer) | text | |
| `message.fragments[*].emote.format[*]` | Emote-Format | enum static/animated | |
| `user_login`, `user_name` | Nutzer (Login, Anzeigename) | text | |
| `broadcaster_user_*` | Kanal (konstant) | | |

**`channel.channel_points_custom_reward_redemption.add`**
| Pfad | Label | Typ | H |
|---|---|---|---|
| `reward.title` | Belohnung | text | H |
| `reward.cost` | Kanalpunkte-Kosten | int | H |
| `user_input` | Eingabe des Zuschauers | text | H |
| `user_id` | Einlöser (Nutzer) | id | H |
| `reward.id` | Belohnungs-ID | text | |
| `reward.prompt` | Belohnungs-Beschreibung | text | |
| `status` | Status | enum unfulfilled/fulfilled/canceled/unknown | |
| `id` | Einlösungs-ID | text | |
| `redeemed_at` | Einlösezeitpunkt | time | |
| `user_login`, `user_name` | Einlöser (Login, Anzeigename) | text | |
| `broadcaster_user_*` | Kanal (konstant) | | |

**`channel.shoutout.create`** (der Kanal gibt einen Shoutout)
| Pfad | Label | Typ | H |
|---|---|---|---|
| `to_broadcaster_user_id` | Empfänger (Nutzer) | id | H |
| `viewer_count` | Zuschauer des eigenen Kanals (Sender) | int | H |
| `to_broadcaster_user_login`, `_name` | Empfänger (Login, Anzeigename) | text | |
| `moderator_user_id/_login/_name` | Auslösender Moderator | id/text | |
| `started_at`, `cooldown_ends_at`, `target_cooldown_ends_at` | Start, Cooldown-Ende, Ziel-Cooldown-Ende | time | |
| `broadcaster_user_*` | Kanal (konstant) | | |

**`channel.shoutout.receive`**
| Pfad | Label | Typ | H |
|---|---|---|---|
| `from_broadcaster_user_id` | Absender (Nutzer) | id | H |
| `viewer_count` | Zuschauer des Absenders | int | H |
| `from_broadcaster_user_login`, `_name` | Absender (Login, Anzeigename) | text | |
| `started_at` | Start | time | |
| `broadcaster_user_*` | Kanal (konstant) | | |

**`channel.hype_train.begin` / `.progress` / `.end`** (v2; gemeinsame Felder)
| Pfad | Label | Typ | H |
|---|---|---|---|
| `level` | Hype-Train-Level | int | H |
| `total` | Gesamtpunkte | int | H |
| `type` | Hype-Train-Art | enum treasure/golden_kappa/mythic/regular | H |
| `is_shared_train` | Geteilter Train | bool | H |
| `id` | Train-ID | text | |
| `started_at` | Start | time | |
| `top_contributions[*].user_id` | Top-Beitragender (Nutzer) | id | |
| `top_contributions[*].user_login`, `.user_name` | Top-Beitragender (Login, Name) | text | |
| `top_contributions[*].type` | Beitragsart | enum bits/subscription/other | |
| `top_contributions[*].total` | Beitragshöhe | int | |
| `shared_train_participants[*].broadcaster_user_id/_login/_name` | Teilnehmender Kanal | id/text | |
| `broadcaster_user_*` | Kanal (konstant) | | |

Nur `begin` und `progress`: `progress` (Fortschritt im Level, int, H), `goal` (Ziel des Levels, int, H), `expires_at` (Ablauf, time). Version 2 hat **keine** `all_time_high_*`-Felder.
Nur `end`: `ended_at` (Ende, time), `cooldown_ends_at` (Cooldown-Ende, time).

**`channel.chat.message`** (neu; Abo per Webhook mit App-Token, das Konto hat `user:read:chat` und `user:bot` gewährt; Felder nach EventSub-Referenz, beim Bau gegen die Referenz prüfen, Abschnitt 14)
| Pfad | Label | Typ | H |
|---|---|---|---|
| `message.text` | Nachrichtentext | text | H |
| derived `ctx.command` | Befehl (erstes Wort mit Präfix `!`) | text | H |
| derived `ctx.command_args` | Befehlsargumente | text | |
| `chatter_user_id` | Chatter (Nutzer) | id | H |
| `chatter_user_login`, `chatter_user_name` | Chatter (Login, Anzeigename) | text | |
| `message_type` | Nachrichtenart | enum text/channel_points_highlighted/channel_points_sub_only/power_ups_message_effect/power_ups_gigantified_emote | |
| `badges[*].set_id` | Abzeichen (z. B. broadcaster, moderator, vip, subscriber) | text | |
| `cheer.bits` | Cheer-Bits in der Nachricht | int (nullable) | |
| `reply.parent_message_id` | Antwort auf Nachricht | text (nullable) | |
| `channel_points_custom_reward_id` | Belohnungs-ID (hervorgehoben) | text (nullable) | |
| `color` | Namensfarbe | text | |
| `message_id` | Chat-Nachrichten-ID | text | |
| `message.fragments[*].type`, `.text` | Nachrichtenteil | enum/text | |
| `broadcaster_user_*` | Kanal (konstant) | | |

Chat-Auswahl: "Befehl ist `!hallo`" ist `ctx.command eq`; "Text enthält X" ist `ctx.message contains` (Abschnitt 4.3). VIP, Mod und Sub kommen bei Chat aus `badges` ohne Netzwerk; **Follower nie aus Badges** (sie sagen nichts über Follows), sondern über Get Channel Followers (entfernt). Bewusst nicht im Katalog (stehen in `catalog.uncoveredLeaves`): Shared-Chat-Quellfelder (`source_*`), `reply.*` außer `parent_message_id`, `badges[*].id`/`.info`, `message.fragments[*].cheermote/emote/mention`.

**`alertwerk.test`**: `message` (Testtext, text, H), `is_test` konstant true. Wird vom Test-Knopf (Typ "Allgemeiner Test") und vom Topfi-Test erzeugt.

**`alertwerk.follow_wave`** (von Alertwerk erzeugt): `count` (Anzahl ignorierter Follows der Welle, int, H), `started_at`, `ended_at` (time). Kein Actor.

### 4.3 Abgeleitete und Kontext-Bedingungen

Alle Kontextfelder haben das Präfix `ctx.` und gelten, wo nicht anders vermerkt, für alle Event-Typen. "Entfernt" bedeutet: Daten kommen von Twitch und erzwingen ggf. `pending_eval` (Auswertung im Tick). Beim Speichern einer Regel setzt das Kanal-DO (`ruleNeedsRemote()` aus `src/rules.ts`) `needs_remote=1`, wenn sie ein entferntes Feld nutzt, dessen Cache für den Zeitpunkt nicht garantiert frisch ist.

| Feld (Label) | Typ/Operatoren | Datenquelle | Scope/Token | Cache |
|---|---|---|---|---|
| `ctx.blocked` (Auf Sperrliste) | bool `eq` | Vorfilter (Abschnitt 5.1) | lokal | keiner |
| `ctx.local_time` (Uhrzeit/Wochentag) | `between` mit `{from,to,days[1..7]}`; über Mitternacht erlaubt | DO-Uhr in `config.timezone` (`Intl.DateTimeFormat`) | lokal | keiner |
| `ctx.is_live` (Nur wenn live) | bool `eq` | `kv.channel_state.live`, gepflegt durch `stream.online`/`stream.offline`; bei `fetched_at` älter als 10 min Abgleich über Get Streams (damit auch Session öffnen/schließen, 9.1) | App-Token; `stream.*` ohne Scope | `channel_state`, 10 min |
| `ctx.message` (Nachricht enthält) | `contains` (Teilstring, case-insensitive) | Je Typ: Chat `message.text`, Cheer `message`, Resub `message.text`, Bits `message.text`, Redemption `user_input` | lokal | keiner |
| `ctx.first_sub` (Erster Sub des Nutzers) | bool `eq` | Tabelle `sub_seen` (nur Beobachtung ab `install_at`); Eintrag wird beim Ingest von `subscribe` und `subscription.message` geschrieben, nach der Auswertung | lokal | dauerhaft |
| `ctx.sub_kind` (Art) | Enum `eq/neq/in/nin`: `new`, `renewal` | eingehender Twitch-Typ; Subscribe = `new`, Subscription-Message = `renewal` | lokal | keiner |
| `ctx.sub_months` (Monate dabei) | int `eq/neq/gte/lte/between/in/nin` | neue Subs = `1`; Resubs = `cumulative_months` | lokal | keiner |
| `ctx.sub_streak_months` (Monate am Stück) | int `eq/neq/gte/lte/between/in/nin` | Resubs = `streak_months`; bei neuen Subs fehlend | lokal | keiner |
| `ctx.account_age_days` (Kontoalter in Tagen) | int `gte/lte/between/eq` | Get Users `created_at` des Actors | App-Token, kein Scope | `user_cache`, 24 h |
| `ctx.event_rate` (Events pro Minute dieses Typs) | int `gte` | Tabelle `recent` (60 s Fenster, inkl. aktuellem Event). | lokal | 24 h |
| `ctx.combo` (N Events in M Minuten) | `{n,minutes,scope}` | Tabelle `recent`, `scope any` oder `same_user`; zählt das aktuelle Event mit | lokal | 24 h |
| `ctx.raid_count` (Anzahl früherer Raids des Raiders) | int; Presets "Erster Raid" (`eq 0`), "Stammraider" (`gte 3`) | Tabelle `raider`, **vor** dem Hochzählen gelesen; nur Raid | lokal, nur ab `install_at` | dauerhaft |
| `ctx.role` (Rolle: VIP, Mod, Sub, Follower) | enum `in`/`nin` über `vip\|mod\|sub\|follower` | Chat: VIP/Mod/Sub aus `badges` (kein Netzwerk), **Follower nie aus Badges** (Get Channel Followers, entfernt). Sonst: `user_cache.roles` aus Get Moderators, Get VIPs, Get Broadcaster Subscriptions (`user_id`-Filter), Get Channel Followers (`user_id`-Filter), vier Aufrufe parallel | User-Token mit `moderation:read`, `channel:read:vips`, `channel:read:subscriptions`, `moderator:read:followers` | `user_cache.roles`, 1 h |
| `ctx.category_id` / `ctx.category_name` (Aktuelle Kategorie/Spiel) | enum/text `eq/in/contains` | Get Channel Information des eigenen Kanals | App-Token | `channel_state.category`, 60 s |
| `ctx.same_game` (Raider spielt dasselbe Spiel) | bool `eq`; nur Raid, Shoutout.create/receive | Get Channel Information des Actors (frisch, kein Cache) gegen `channel_state.category` | App-Token | 0 (immer frisch, Teil des Tick-Enrichments) |
| `ctx.session_count` (n-tes Event dieses Typs in der Session) | int `eq/gte/lte/between` | Tabelle `stat` (Session = `stream.online` bis `stream.offline`; außerhalb `session_id=0`); das aktuelle Event ist mitgezählt | lokal | dauerhaft |
| `ctx.session_amount` (Session-Summe: Bits, Gift-Subs, Raider) | int | `stat.amount` (`bits`, `total`, `viewers`), aktuelles Event mitgezählt | lokal | dauerhaft |
| `ctx.upgrade` (Ist ein Upgrade) | bool `eq` | `alertwerk_sub`-Stempel aus Subscribe und Abo-Zustand, optional ergänzt durch Chat-Hinweis | lokal gestempelt; Chat-Hinweis über vorhandene Chat-Scopes | nur `Art = neu` |
| `ctx.upgrade_kind` (Upgrade-Art) | enum `eq/in`: `tier`, `prime`, `gift` | Stempel `alertwerk_sub.kind` | wie `ctx.upgrade` | nur `Art = neu` |
| `ctx.previous_tier` (Vorherige Stufe) | enum `eq/in`: `1000`, `2000`, `3000` | Stempel `alertwerk_sub.previous_tier` | wie `ctx.upgrade` | nur `Art = neu` |
| `ctx.duration_months` (Monate im Voraus) | int `gte/lte/eq/between` | `sub.duration_months` aus zugeordneter Chat-Meldung; bei Timeout `1` | wie `ctx.upgrade` | nur `Art = neu` |

Verhalten und Grenzen:
- **Bot-Schutz** ist eine vorbereitete Regel-Vorlage im Editor: "Follow von Konto jünger als N Tage: ignorieren" (`ctx.account_age_days lte N` + `ignore`; `ignore.count_as` zählt mit). **Follow-Wellen** sind dagegen ein eigener, nicht abschaltbarer Systemmechanismus mit rollendem Zähler und Zusammenfassungs-Alert (5.7 Nr. 5, Schwelle und Fenster in `config.follow_wave`), keine Regel.
- Fehlt ein entferntes Datum im Cache, wartet die Auswertung auf den Tick (`pending_eval`), **aber nur, wenn alle lokalen Bedingungen der Regel bereits passen** (5.1). Beim Ingest werden die lokalen Kontextwerte (`raid_count`, `first_sub`, `event_rate`/`combo`, `session_*`) als Snapshot in `event.plan.ctx` abgelegt; die spätere Auswertung benutzt diesen Snapshot plus frische entfernte Daten, nie die inzwischen weitergezählten Tabellen. Der Tick löst höchstens ca. 10 `pending_eval`-Events je Durchlauf auf und bündelt Get Users. Gelingt der Abruf nicht innerhalb von 2 s (Abschnitt 11), gilt die Bedingung als `false` (nicht als echtes `false` verwechselbar: `render.fx` erhält `enrich_failed:<feld>`).
- `ctx.first_sub`, `ctx.raid_count` und `ctx.session_*` zählen nur Ereignisse, die Alertwerk gesehen hat. Vor dem Installationsdatum gibt es keine Historie; die UI zeigt "seit <Datum>".
- Rollen-Abruf geschieht nur, wenn mindestens eine Regel dieses Typs `ctx.role` nutzt (`needs_remote`). Der Follower-Abruf braucht `moderator:read:followers` (bereits Teil der OAuth-Scopes).
- `ctx.same_game` vergleicht Kategorie-IDs. Hat einer der beiden keine Kategorie, ist der Wert `false`.
- Zuordnung "Sub-Rolle" beim Typ `channel.subscribe`/`subscription.message`: immer `true` für den Abonnenten, ohne Abruf.
- Abo-Zustand wird in `sub_state` aus `channel.subscribe`, `channel.subscription.message`, `channel.subscription.end` und vollständigen Helix-Snapshots aufgebaut. Prime ist nur aus Chat-Meldungen sicher erkennbar; Helix selbst unterscheidet Prime nicht. Geschenk-/Prime-Upgrades können zusätzlich durch `prime_paid_upgrade` und `gift_paid_upgrade` erkannt werden.
- Die vier Upgrade-Felder gelten nur für `Art = neu`; Upgrade-Bedingungen aus #27 bleiben dadurch unverändert, können aber bei Resubs nicht matchen. Ein neuer Sub wird nur dann höchstens `SUB_NOTICE_HOLD_MS` (3 s) in `pending_eval` gehalten, wenn eine passende lokale Regel eines dieser Felder benötigt und noch keine frische Chat-Meldung vorliegt. Ohne solche Regel bleibt der bisherige Subscribe-Pfad sofortig. Bei Timeout gelten Tabellenwissen, `notice='timeout'` und `duration_months=1`; ohne Tabellenwissen ist `upgrade=false`, `known=false`.
- Die UI zeigt Enum-Werte als „Höhere Stufe“, „Prime zu bezahlt“, „Geschenk zu bezahlt“ sowie „Stufe 1/2/3“; gespeichert werden die Katalogwerte `tier`/`prime`/`gift` und `1000`/`2000`/`3000`.

---

## 5 Regel-Auswertung

### 5.1 Pseudo-Code

`evaluate()` ist rein (keine I/O, keine Uhr außer `env.now`, Zufall nur über `env.random()` bzw. den übergebenen `draw`), liegt in `src/rules.ts` und wird von Webhook-Pfad, Tick und Test benutzt.

```ts
type Decision =
  | { kind: 'needs'; fields: string[]; snapshot: CtxSnapshot }       // alle LOKALEN Bedingungen wahr, entfernte Daten fehlen -> Tick
  | { kind: 'silent' }                                               // nur channel.chat.message ohne Treffer: nichts schreiben
  | { kind: 'cooldown'; rule: Rule; scopeKey: string }               // unterdrückt, geloggt
  | { kind: 'match'; rule: Rule; plan: Plan; priority: 0 | 1; blocked: boolean; cooldownWrite?: CooldownWrite };

function evaluate(ev: ParsedEvent, env: EvalEnv,
                  opts: { allowRemote: boolean; snapshot?: CtxSnapshot; draw?: number; forceChoice?: number; forceRuleId?: number; isTest: boolean }): Decision {
  // 1) Vorfilter Blocklist: ID in Systemliste ODER Name trifft block_terms (login/display_name, normalisiert)
  const blocked = ev.actor != null && (env.inBlocklist(ev.actor.id) || env.nameHitsTerms(ev.actor));
  if (ev.type === 'channel.chat.message' && blocked) return { kind: 'silent' };   // Befehle blockierter Nutzer ignorieren
  const snap = opts.snapshot ?? env.snapshot(ev);                 // lokale ctx-Werte, einmal, vor dem Hochzählen

  // 2) erster Treffer in Drag-Reihenfolge, kein continue
  for (const rule of env.rulesFor(ev.type) /* enabled, ORDER BY position, im Speicher gecacht */) {
    if (opts.forceRuleId != null && rule.id !== opts.forceRuleId) continue;           // Pipeline-Simulation (5.6)
    if (opts.forceRuleId == null) {
      if (!matchesLocal(rule.conditions.all, ev, snap, env)) continue;                // UND; null-Feld -> false; ZUERST alle lokalen
      if (rule.needs_remote) {
        const r = env.remote(rule, ev);                                               // {state:'ok'|'missing'|'failed', values}
        if (r.state === 'missing' && !opts.allowRemote) return { kind: 'needs', fields: r.fields, snapshot: snap };
        if (r.state === 'failed' || !matchesRemote(rule.conditions.all, r.values)) continue;   // Zeitüberschreitung = false + Log 'enrich_failed:<feld>', nie als echtes false verwechselt
      }
    }

    // 3) Cooldown: Treffer = unterdrückt + geloggt, KEIN Durchfallen zur nächsten Regel
    let cd: CooldownWrite | undefined;
    if (rule.cooldown_s > 0 && !opts.isTest) {
      const key = rule.cooldown_scope === 'user' ? (ev.actor?.id ?? 'anon') : 'rule';
      if (env.cooldownUntil(rule.id, key) > env.now) return { kind: 'cooldown', rule, scopeKey: key };
      cd = { ruleId: rule.id, key, untilMs: env.now + rule.cooldown_s * 1000 };     // wird mit der Entscheidung geschrieben; auch eine spätere Queue-Ablehnung gibt es NICHT zurück
    }

    // 4) Gewichtete Wahl genau einer Variante: halboffene Intervalle, Gewicht 0 übersprungen, Zufallswert einmal gezogen
    let choiceIndex: number | null = null;
    const draw = opts.draw ?? env.random() * 100;
    if (rule.choices.length > 0) {
      if (opts.forceChoice != null && !(opts.forceChoice >= 0 && opts.forceChoice < rule.choices.length)) throw new RangeError('force_choice_range');
      choiceIndex = opts.forceChoice ?? weightedPick(rule.choices.map(c => c.weight_pct), draw);
    }
    const actions = [
      ...rule.always_actions.map(a => ({ ...a, source: 'always', state: 'pending' })),
      ...(choiceIndex == null ? [] : rule.choices[choiceIndex].actions.map(a => ({ ...a, source: 'choice', state: 'pending' }))),
    ].map((a, i) => ({ ...a, i }));
    const onlyIgnore = actions.every(a => a.type === 'ignore');
    if (ev.type === 'channel.chat.message' && rule.is_fallback && onlyIgnore) return { kind: 'silent' };   // einziger stiller Pfad
    return { kind: 'match', rule, plan: { rule_id: rule.id, choice_index: choiceIndex, draw, ctx: snap, actions, text_override: rule.text_override },
             priority: rule.priority, blocked, cooldownWrite: cd };
  }
  return { kind: 'silent' };  // nur bei defektem Zustand (Sonst-Regel fehlt); loggt 'no_fallback'
}
```

`matchesLocal(conds, ev, snap, env)`: alle lokalen Bedingungen müssen wahr sein; Kontextfelder lesen aus dem Snapshot und `env` (Blocklist, Listen, Caches), nie aus dem Netzwerk. Es werden **zuerst alle lokalen** Bedingungen geprüft; nur wenn alle passen, wird `needs` zurückgegeben (kein `pending_eval` für Events, die lokal ohnehin nicht passen). Negative Operatoren über mehrwertige Felder (`nin`, `neq`, `not_in_list` auf `[*]`-Pfaden) bedeuten "**kein** Element passt" (4.1).

**Reihenfolge bei verschenkten Subs:** Für `channel.subscription.gift` prüft `evaluate()` nicht nur die Geschenk-Regeln. Eine freie Funktion (`mergeGiftRules`, `src/shared/gift-rules.ts`, gemeinsam für Server und Dashboard) führt sie mit den Sub-Regeln zusammen, deren Haken `include_gifts` gesetzt ist, und vergibt dabei fortlaufende `position`-Werte an Kopien; in der Datenbank bleibt jede Position, wie sie ist. Die Reihenfolge ist: Geschenk-Regeln ohne „Sonst“, dann die Sub-Regeln mit Haken in ihrer Sub-Reihenfolge (auch ein „Sonst“ der Subs mit Haken, das damit das „Sonst“ der Geschenke verdeckt), zuletzt das „Sonst“ der Geschenke. Auswertung, Nachladen entfernter Felder und der Vergleich des Regelstands beim Abschluss einer wartenden Auswertung nutzen dieselbe Liste; Verwaltung und Umsortieren lesen weiter nur die eigenen Regeln eines Typs. Bei Geschenken treffen Bedingungen auf Felder, die es nur bei Subs gibt (Monate, Streak, Nachricht, Art, `is_gift`), nie zu, auch nicht verneint, und halten das Geschenk nicht als `pending_eval` auf. Der Cooldown einer Regel gilt für Sub und Geschenk gemeinsam; der Cooldown je Person nimmt bei einem Geschenk die schenkende Person. Beim Abschluss einer wartenden Auswertung wird er in derselben Transaktion noch einmal gelesen: hat inzwischen das andere Ereignis die Regel gesperrt, bleibt die Auswertung wartend und endet im nächsten Tick als `cooldown`. Ein persönlicher Alert (Regel mit Bedingung auf ID, Login oder Name) gilt beim Verschenken nur, wenn die persönliche Regel selbst den Haken hat; anonyme Geschenke treffen nie eine persönliche Regel.

Ablauf `ingest(type, version, messageId, raw, opts)` im DO (synchron bis zum Commit):
```ts
function ingest(type, version, messageId, raw,
                opts: { firstDeliveryTs /* ms, Header der ERSTEN Zustellung */, isTest?, forceChoice?, forceRuleId?, runFx? }) {
  if (type === CHAT && !env.hasChatRules()) return;               // Abo existiert dann gar nicht; Vorfilter ohne SQL
  if (type === CHAT && chatSpamGuard(raw)) return;                // 5.3, im Speicher
  const ev = parseEvent(type, version, raw);                      // wirft nie: {ok} | {malformed, field}
  const now = env.now;                                            // = received_at (erster dauerhafter Empfang)
  transactionSync(() => {
    if (seenId(messageId)) return;                                // (e) Wiederzustellung, Ledger unabhängig vom Log
    if (ev.malformed) { markSeen(messageId, now); insertFailed(ev, raw, now, opts); return; }   // status 'failed', Roh-Payload bleibt
    const sys = opts.isTest ? null : systemFilter(ev, now);       // 5.7: Gift, Merge, Follow-Welle; Tests nie; Schreibzugriffe erst nach dem silent-Check
    const d = sys ? ignoredBy(sys.reason) : evaluate(ev, env, { allowRemote: false, isTest: !!opts.isTest, forceChoice: opts.forceChoice, forceRuleId: opts.forceRuleId });
    if (d.kind === 'silent') return;                              // NUR Chat: nichts geschrieben (kein seen_id, keine Zeile)
    markSeen(messageId, now);                                     // erst jetzt Schreibzugriffe
    const row = sql`INSERT INTO event(message_id, ..., received_at, occurred_at /* = opts.firstDeliveryTs */, ...) VALUES (...)`;   // seq vergeben
    applyDecision(d, ev, row);                                    // status, plan, fx, cooldown, sub_merge bei Ausgabe
    if (!opts.isTest) bumpStats(ev);                              // session/raider/sub_seen/recent/stat; NIE bei Test
    updateListMemberCache(ev.actor);                              // login/display_name auffrischen (nur wenn Mitglied)
  });
  nextWake();                                                     // Wecker persistiert, danach 204
}
```
`applyDecision` schreibt je nach Entscheidung:
- `needs` -> `status='pending_eval'` (Snapshot steht in `plan.ctx`); ein Sub-Merge-Eintrag wird provisorisch geschrieben und bei Auflösung ohne Ausgabe gelöscht;
- `cooldown` -> `status='cooldown'`, `rule_id` gesetzt, nichts weiter (zählt nicht als Ausgabe, schreibt keinen Merge-Eintrag);
- `match` mit ausschließlich `ignore`-Aktionen -> `status='ignored'` (auch für "Sonst"-Regeln anderer Typen als Chat; `ignore.count_as` zählt deshalb immer);
- `match` ohne `alert`/`topfi`-Aktion, aber mit anderen Aktionen -> `status='done'`, `fx_pending=1`;
- `match` mit `alert` oder `topfi` -> `status='queued'`, `priority`, Plan; weitere Aktionen über `fx_pending=1`. Bei vollem Queue-Limit gilt 5.2.
Den Sub-Merge-Eintrag (5.7 Nr. 4) schreibt nur ein Event, das **Ausgabe erzeugt** hat (Treffer mit mindestens einer Nicht-`ignore`-Aktion). Statistik (`bumpStats`) läuft in derselben Transaktion nach der Auswertung, damit `ctx.raid_count` (vor Hochzählen) und `ctx.first_sub` stimmen; `ctx.session_count` und `ctx.event_rate` zählen das aktuelle Event ausdrücklich mit (Snapshot: lokale Kopie +1, im Commit festgeschrieben).

**Auflösung von `pending_eval` im Tick**: Events werden in `seq`-Reihenfolge und **je Cooldown-Bereich** (Regel/Nutzer) nacheinander entschieden: ein später eingetroffenes Event kann denselben Cooldown nie vor einem früheren gewinnen. `evaluate(..., { allowRemote: true, snapshot: plan.ctx })` läuft gegen Snapshot plus frisch geholte entfernte Daten (gebündelt, Get Users in Batches). Die endgültige Wahl, der Cooldown-Eintrag und der neue Status werden **in einer Transaktion** geschrieben; nach jedem `await` wird die Zeile neu gelesen (2.3 Regel 9). Fällt die Regel jetzt nicht mehr, rutscht das Event in die nächste Regel (gleiche Behandlung, Cooldown gilt dort).

### 5.2 Warteschlange, Bühne und Scheduler

- **Reihenfolge**: `ORDER BY priority DESC, seq ASC` (stabile Ingest-Reihenfolge, kein Zeitstempel-Gleichstand). Priorität 1 überholt wartende Priorität-0-Events, unterbricht aber nie einen laufenden Halter.
- **Queue-Obergrenze** `config.queue_max` (20; im Wedge-Memo stand 5 nur für den Raid-Wedge). Überlauf: der älteste wartende Priorität-0-Alert wird `expired` (`render.fx` `queue_full`). Sind alle 20 wartenden Events Priorität 1, wird das **eingehende** Event verworfen (Zeile `expired`, `queue_full`, im Log sichtbar); es gibt keine Verdrängung von Priorität 1.
- **TTL**: ein `queued`-Event, älter als 120 s seit `received_at`, wird `expired`, **unabhängig davon, ob ein Overlay verbunden ist** (Prüfung vor jeder Auswahl). `expired`/verdrängte Events behalten ihre Nebenwirkungen: die `fx`-Spur läuft unabhängig weiter; nur die Alert-/Topfi-Aktion entfällt (Zustand `skipped`). Ein Cooldown ist bereits mit der Entscheidung verbraucht und wird bei Verdrängung nicht zurückgegeben.
- **Zustellung**: Ist die Bühne frei, entscheidet sich für das vorderste wartende Ereignis (`decideQueueTurn`, `src/channel/delivery.ts`). Kann Topfi es noch übernehmen, gilt keine der Zeilen:

| Lage | Ergebnis |
|---|---|
| sein Alert ist in keiner Szene eingeschaltet | sofort `expired` (`no_scene`), gleich ob Seiten offen sind |
| eine Zielszene hat eine Seite | es wird zugestellt |
| keine Zielszene hat eine Seite, eine Szene ohne den Alert hat eine | wartet, `expired` (`scene_closed`) 15 s nach Eingang. Verbindet sich eine Zielszene später, aber bevor der fällige Verfall vollzogen ist, wird noch zugestellt. |
| keine Seite ist offen | wartet, `expired` (`queue_ttl`) 120 s nach Eingang |

  Verfällt das vorderste Ereignis, folgt im selben Durchlauf das nächste. Die Fristen zählen ab Eingang, gemeinsam Wartende verfallen also zusammen. Aktionen der Regel laufen in jedem Fall. Nie doppelt senden (`delivery_id`, vor dem Senden persistiert) und nach dem Senden nie neu einreihen.
- **Halter = Zeile mit `deadline_at IS NOT NULL`** (ein Unique-Index erzwingt höchstens eine). Die Zustände (verbindlich):

| Zustand | `deadline_at` | Übergänge |
|---|---|---|
| `queued` | NULL | Bühne frei und mindestens ein Ziel (lokaler Pfad) bzw. Topfi-Vorprüfung scheitert: `playing/prep`. Topfi-Pfad: `delegating/status`. Älter als 120 s, Überlauf, `no_scene` oder `scene_closed`: `expired`. Mit `delivery_attempts` über 0 (schon einmal gesendet): `expired` (`stage_ack_timeout`). |
| `playing/prep` | jetzt + 10 s | Render fertig: Zustellung persistieren (`delivery_id`, `owner_gen`, `render.overlays`), an alle Ziele senden: `playing/sent`. Ist kein reserviertes Ziel mehr da, oder kann ein Ziel die vorbereiteten Sprachteile nicht: zurück nach `queued` (`owner_changed`). |
| `playing/sent` | jetzt + `deadline_ms` + 3 s | `done` mit `ok` aus einer Zielszene: `done`. `done` mit Fehler: `render.reason` `stage_error`; melden alle Ziele ohne ein `ok`: `failed`. Deadline: `failed` mit `stage_error`, wenn ein Fehler gemeldet war, sonst `failed`, wenn `started` gesehen wurde, sonst `expired`. Nie zurück nach `queued`. |
| `done` (hält noch) | unverändert | Weitere Ziele sind offen; `started`/`done` werden weiter angenommen. Alle `done` oder Deadline: `deadline_at` wird NULL, `status` bleibt `done`. |
| `delegating/status` | `occurred_at` + 183 s | Bereit: `posting`. `busy`: `wait_job`. Sonst (`no_widget`, `budget_exhausted`, Zeitüberschreitung, kein 200): `playing/prep` mit Fallback-Alert; der Halter wird dazwischen nie freigegeben. |
| `delegating/posting` oder `retry` | `occurred_at` + 183 s | `202`/`200`: `delegated`. `allowed`: `playing/prep`. `after_job`: `wait_job`. `forbidden`: `ignored`. Unklar: `retry` bei `next_try_at`. `discarded` mit `sent_to_widget=false` (Job-Antwort oder Relais): `queued` mit `plan.topfi.local`. Deadline: `failed`, kein Clip. Ein validiertes `accepted`/`speaking`/`done` für diese `event_id` gilt als Beweis der Annahme. |
| `delegating/wait_job` | `latest_end_at` der Antwort (darf 183 s übersteigen) | `/status` abfragen nach `retry_after_s` (mindestens 2 s). `busy=false` oder Deadline: `playing/prep`. Statusfehler: weiter warten, **nie** lokal. |
| `delegated` | `latest_end_at` | `done` oder Deadline: `deadline_at` wird NULL, `status` bleibt `delegated`. `discarded` mit `sent_to_widget=false`: `queued` mit `plan.topfi.local`, danach der lokale Pfad. `discarded` mit `true`: keine Änderung. |

The stage is free only when Topfi reports no active job (busy:false) or the deadline of the job that occupies it has passed. The occupying job's deadline comes only from Topfi's report about that job (bounded by the max job duration), never from the waiting event's retry deadline. A different active job ID means: keep waiting against that job.

- **Scheduler `nextWake()`** (einzige Quelle der Alarmzeit): `min(frühestes hide_at eines eingeblendeten Widgets, nächster Abruf der 7TV-Listen (solange eine fehlt oder Hot Words eingeblendet ist), deadline_at des Halters, Ende der aktiven Follow-Welle (5.7 Nr. 5), min(next_try_at), min(fx_due_at bei fx_pending), jetzt nur wenn pending_eval existiert oder etwas zustellbar ist, bei freier Bühne die Verfallszeit des vordersten queued, ältestes queued received_at + 120 s, Vorladen (7.5), nächste Aufräumzeit)`. "Zustellbar" heißt: Bühne frei **und** (Topfi-Pfad **oder** mindestens ein Ziel). Die Topfi-Wiederholzeit (`next_try_at`) bleibt getrennt von `fx_due_at`. Es gibt kein `setAlarm(now)` bei nicht-leerer Queue ohne zustellbare Arbeit (keine Alarmschleife). Nach jedem Übergang wird neu berechnet und **vor** der Antwort committet, auch wenn sich nur ändert, wo ein Alert spielen kann.
- Der Tick nimmt die Bühne **vor dem ersten `await`** (Zeile auf `playing/prep` bzw. `delegating/status`, `deadline_at` gesetzt, eine `transactionSync`). Nach jedem `await` Zeile neu lesen und abbrechen, wenn `status`/`phase`/`delivery_id`/`attempts` nicht mehr stimmen.
- **Sockets** (hibernationsfest): `serializeAttachment({role, helloAt, ownerGen, overlay?})`, ohne `overlay` gilt die erste Szene. Die Seite einer Szene ist die mit dem größten `helloAt`; beim Schließen übernimmt die neueste verbleibende derselben Szene, die der Topfi-Szene erhält dabei den aktuellen Topfi-Auftrag erneut. Ein laufender Alert wird dabei weder angehalten noch neu gesendet.
- **Ziele und Quittungen**: `render.overlays` nennt je Zielszene den Stand `sent`, `started` oder `done`; er geht nur vorwärts und übersteht Abriss und Neustart. `started`/`done` zählen mit der `delivery_id` des Halters vor dessen Frist, über jede Verbindung einer Zielszene; je Szene zählt das erste `done`. Ein Ziel, dessen Verbindung abreißt, gilt nicht als fertig, denn seine Seite spielt weiter. Ein `started`, dessen Zustellung die Bühne nicht mehr hält, beantwortet der Server an diesen Socket mit `stop`; ein `done` nie.
- **Wiedergabe-Deadline** serverseitig `deadline_ms + 3 s`; das Overlay zählt `deadline_ms` ab `started`.

### 5.3 Spam-Schutz Chat

1. Keine aktivierte Chat-Regel (nur "Sonst" mit `ignore`) und kein Widget, das den Chat liest: das Abo `channel.chat.message` existiert gar nicht (es wird erst mit dem ersten davon angelegt und entfällt mit dem letzten, 9.1). Kommt ohne aktivierte Chat-Regel eine Nachricht: nach den Widgets (Nr. 8) sofort zurück, ohne SQL (Regel-Cache im Speicher, Invalidierung bei jeder Regel-Änderung).
2. Nachrichten länger als 500 Zeichen, vom Blocklist-Nutzer oder mit `message_type` außerhalb `text|channel_points_highlighted|channel_points_sub_only` werden verworfen (Ausnahme: eine Regel nennt den Typ ausdrücklich).
3. Pro Chatter höchstens eine verarbeitete Nachricht je Sekunde (In-Memory-Map, begrenzt auf 500 Einträge).
4. Der Editor erzwingt für Chat-Regeln `cooldown_s >= 5` (Standard 30, Scope `user`); die API weist weniger ab.
5. Globales Limit `config.chat_global_cap_per_min` (10) für ausgelöste Chat-Regeln; darüber `silent`.
6. Eigene Chat-Antworten des Broadcasters lösen keine Regel aus, die `chat_reply` enthält und denselben Befehl matcht, wenn `chatter_user_id == channel_id` und die Nachricht innerhalb von 3 s nach einer eigenen `chat_reply` eintraf (Schleifenschutz; im Speicher gemerkt).
7. Chat schreibt nichts, solange keine Regel passt (Silent-Pfad); das rohe Payload wird bei Chat nur bei Treffer gespeichert. Die Ausnahme für Widgets nennt 2.3 Nr. 11.
8. **Widgets hören vorher mit.** Gibt es ein Widget, das den Chat liest, bekommt es jede Nachricht nach der Prüfung von `seen_id` und bevor Chat ohne Regel verworfen wird (`tapChat`, `src/channel/widgets/chat-tap.ts`): synchron, ohne Netzwerk, ohne das Ereignis zu ändern; eigene Fehler fängt der Abgriff ab. Die Grenzen aus Nr. 2 bis 6 gelten für ihn nicht, und er verbraucht nichts davon: Regeln laufen daneben, als gäbe es ihn nicht. Außerhalb einer Runde achtet er nur auf `!hotwords`. Gelöschte Nachrichten, Timeouts und Banns nehmen Stimmen aus der Runde (`moderateChat`, `src/channel/widgets/moderation.ts`), ebenfalls synchron und ohne Netzwerk. Ein angenommener Command steht unter `w:<message_id>` in `seen_id`, geschrieben in derselben Transaktion wie das Umschalten. So wirkt er auch bei erneuter Zustellung nur einmal, und die Regeln behalten ihren eigenen Eintrag unter der bloßen `message_id`.

### 5.4 Komplexität

Auswertung O(R×C) im Speicher (R Regeln des Typs, höchstens 100; C Bedingungen je Regel, höchstens 12), daneben höchstens 3 SQL-Punktzugriffe (Blocklist-Mitglied, Cooldown, ggf. `raider`/`sub_seen`) plus Schreibzugriffe im Commit (11.1 zählt sie). Kontext-Zähler (`recent`-Count mit Index, `stat` Punktlesen) addieren je Regel nur dann einen Zugriff, wenn die Regel sie nutzt (Ergebnisse werden je Ingest im Snapshot memoisiert). Kein `await` vor dem Commit. Regeln und Chat-Regel-Flag liegen im DO-Speicher und werden bei Schreibzugriffen verworfen.

### 5.5 Gift-Bombs

Ein Gift-Bomb erzeugt ein `channel.subscription.gift` (`total = N`) und N `channel.subscribe` mit `is_gift=true`. Gewollt: ein Alert für den Verschenker, keiner je Empfänger. Umgesetzt **ausschließlich** über den Systemfilter (5.7 Nr. 2), der vor Regel-Auswertung und vor beiden Ausgabewegen greift; es gibt keine zusätzliche, editierbare Ignore-Regel (sie wäre ein zweiter, abschaltbarer Mechanismus und würde Zähler doppelt belasten). Die Empfänger-Zeile steht als `ignored` (`reason:"gift_recipient"`) im Log, **zählt** aber für `stat`/`ctx.session_count` und `sub_seen` (sie sind Abonnenten), nicht für `ignore.count_as`.

**Der Beschenkte eines einzelnen Subs.** Bei `total = 1` nennt nur die Chat-Meldung (`channel.chat.notification`, `sub_gift`), wer beschenkt wurde. Sie nimmt einen eigenen Weg vor der Sub-Logik und berührt weder `sub_notice` noch Abo-Zustand oder Historie. Ohne Schreibzugriff verworfen wird sie, wenn keine Regel `{recipient}` braucht (9.1), der Schenkende gesperrt ist oder sie zu einem Community-Geschenk gehört, für das keine Ankündigung (`community_sub_gift`) mit derselben ID und `total: 1` vorliegt; so schreibt eine Gift-Bomb nichts. Wiederzustellungen fängt `seen_id` ab.

Geschenk und Hinweis gehören zusammen, wenn Schenkender (ID oder anonym) und Stufe gleich sind und die Twitch-Zeiten höchstens 10 s auseinanderliegen. Kommt ein zweites Geschenk oder ein zweiter Hinweis infrage, entscheidet nur `cumulative_total`: auf beiden Seiten größer 0 und gleich, bei keinem Mitbewerber dieselbe Zahl; sonst gibt es keine Zuordnung. Bereits zugeordnete und abgelaufene Geschenke zählen dabei mit, Test-Ereignisse und Wiedergaben nicht. Ein Hinweis gilt für höchstens ein Ereignis. Kommt er vor dem Geschenk, steht er bis zu 60 s in `kv.gift_recipient_hints`; passt er nur zu einem Geschenk, dessen Frist schon um ist, wird er verworfen. Verworfen wird er auch, solange ein nahes Geschenk ohne Zuordnung da ist, zu dem er nicht passt, selbst wenn die Gesamtzahlen es ausschließen würden: Eine gleiche Zahl kann zuordnen, eine andere allein schließt nie aus. Lieber kein Name als ein falscher: Jede Mehrdeutigkeit endet beim Ausweichtext.

**Warten.** Ein echtes Geschenk mit `total = 1` wartet nur, wenn noch kein Hinweis da ist und die getroffene Regel `{recipient}` braucht, bei einer noch offenen Auswertung, wenn irgendeine Regel der Geschenk-Reihenfolge ihn braucht. Es steht dann höchstens `SUB_NOTICE_HOLD_MS` (3 s) in `pending_eval` und wird danach neu ausgewertet, mit dem Hinweis sofort, sonst zum Fristende mit `state:"timeout"`. Test, gesperrter Schenkender, Cooldown, Systemfilter und „keine Regel“ warten nie. Kann ein späterer Sub über `include_gifts` denselben Cooldown nehmen (dieselbe Regel, derselbe Bereich), wartet er hinter dem Geschenk (`cooldown_blocked_seq`) und wird nach ihm entschieden. Steht die Regel des Geschenks fest (`pending` in der Spur, keine offenen Felder), zählt nur sie; fehlen noch Angaben von außen, zählt auch jede Regel danach. Hat sich seit dem Eingang eine Regel bis zu dieser geändert (`plan.hold_rules`), zählen alle eingeschalteten Regeln der Geschenk-Reihenfolge. Subs ohne Cooldown oder mit dem Cooldown einer anderen Regel warten nicht auf das Geschenk; hinter einem Sub, der selbst wartet, bleiben sie wie bisher je Bereich in der Reihenfolge. Ein Geschenk wartet nie hinter einem Sub.

**Sperren.** Trifft Sperrliste oder Sperrbegriff den Beschenkten (ID, Login, Anzeigename) oder den Schenkenden, wird kein Name gespeichert. Chat-Antwort und Webhook prüfen den Namen beim Senden noch einmal und setzen sonst den Ausweichtext; die Wiedergabe prüft ihn vor dem Einreihen (3.7).

### 5.6 Test-Pfad

Zwei getrennte Werkzeuge:
1. **Regel-Vorschau** (`POST /api/c/<id>/rules/:id/preview`, rein, ohne Nebenwirkung): wertet die **eine** Regel gegen ein synthetisches Payload aus (Bedingungen gegen Fixture, Ergebnis "trifft/trifft nicht" mit Begründung je Bedingung, erzeugter Plan und gerenderter Text). Es entsteht keine Event-Zeile. Dazu zählt `history`, wie viele der letzten 200 echten Ereignisse gepasst hätten; mit `history: false` im Body entfällt das.
2. **Pipeline-Simulation** (`POST /api/c/<id>/test {event_type, fields?, force_choice?, force_rule_id?, force_rule_record_id?, force_rule_revision?, run_fx?}`): erzeugt über `src/fixtures.ts` ein synthetisches Payload (Platzhalterwerte, überschreibbar durch `fields`), `message_id = 'test-<uuid>'`, **zufällige Fixture-`user_id`** je Test (kollidiert nie mit echten Nutzern oder `sub_merge`), `is_test=1`, und ruft dieselbe `ingest()`-Funktion. Die Optionen (`run_fx`, `force_choice`, `force_rule_id`) stehen in `event.opts` und überstehen damit den Tick. `force_rule_id` wertet genau diese Regel aus (Bedingungen übersprungen, Cooldown übersprungen). Bei `channel.subscription.gift` darf es auch eine Sub-Regel mit gesetztem Haken sein; jede andere Sub-Regel antwortet `400` mit `force_rule_id`, `event_type`. Ein Geschenk-Test (und die Regel-Vorschau) bekommt den Stempel `alertwerk_gift` sofort: Beschenkter ist „Tom“ oder der Testwert `alertwerk_gift.recipient.name` (gekürzt auf 25 Zeichen), mit denselben Sperren wie echt. Die Fixture verschenkt einen Sub.

   **Stand der Regel:** `force_rule_record_id` (nicht leer, höchstens 64 Zeichen) und `force_rule_revision` (Ganzzahl) gehen nur gemeinsam und nur mit `force_rule_id`; sie nennen die Regel, die das Dashboard gerade zeigt. Ist sie inzwischen geändert, gelöscht oder ihre ID neu vergeben, antwortet die Route `409 revision_conflict` und legt kein Ereignis an; geprüft wird vorab und noch einmal im selben Schritt, der den Test einreiht. Das Dashboard zeigt dann die Meldung und lädt die Regeln neu. Ohne die beiden Felder gilt die gespeicherte Regel, wie sie ist.

   **Test mit Person:** `force_person_id` geht nur zusammen mit `force_rule_id`. Die ID muss in der Tabelle „Video je Person“ der gespeicherten Regel stehen, sonst `400 validation_failed` (`force_person_id`, `not_in_table`). Dann läuft ein Video dieser Person. Das Ereignis behält seine zufällige Fixture-`user_id`; die echte ID wirkt nur auf die Wahl des Videos und auf „zuletzt gespielt“.

   **Alert-Test:** `force_alert_id` (optional mit `force_media_id`) spielt genau diesen gespeicherten Alert, ohne Regel und ohne weitere Aktionen; die Spur nennt als Grund einen Alert-Test. `force_media_id` muss in der gespeicherten Medienliste (7.1) des Alerts stehen, sonst `400 validation_failed` (`force_media_id`, `not_in_list`); ein unbekannter Alert meldet `force_alert_id`, `not_found`. Alert-IDs werden nach dem Löschen neu vergeben; deshalb schickt der Editor mit `force_alert_record_id` die Datensatz-ID des angezeigten Alerts mit (nur zusammen mit `force_alert_id`, nicht leer, höchstens 64 Zeichen). Passt sie nicht zum gespeicherten Alert, gilt der Alert als unbekannt (`force_alert_id`, `not_found`); geprüft wird im selben Schritt, der den Test einreiht. Beide Felder gehen nicht zusammen mit `force_rule_id` oder `force_choice`. Ist der Alert in keiner Szene eingeschaltet, antwortet die Route `409 alert_not_in_scene`; ein Test über eine Regel verfällt dann wie ein echtes Ereignis mit `no_scene`. Ohne `force_media_id` wird wie bei einem echten Ereignis zufällig gewählt und „zuletzt gespielt“ fortgeschrieben; mit `force_media_id` bleiben `media_last_id` und `media_next_id` unverändert. Der Alert-Editor („In OBS abspielen“) nutzt diesen Weg und spielt die gespeicherte Fassung; das Regel-Testen im Regel-Editor bleibt bei `force_rule_id`. Umsetzung: `src/channel/alert-test.ts`.

Unterschiede zur echten Pipeline: `isTest` überspringt Cooldowns, **Sub-Zusammenführung (g)** und alle Historie (`bumpStats`, `sub_seen`, `raider`, `stat`, `recent`), damit ein Test weder die Produktionshistorie verändert noch den nächsten echten Sub unterdrückt. Nebenwirkungs-Aktionen `chat_reply`, `webhook`, `counter`, `obs_scene` laufen im Test nur bei `run_fx=true` (Checkbox „Zusatzaktionen ausführen“, Standard **aus**, damit ein Test nie ungewollt im Chat landet); sonst steht der Zustand `skipped` und `render.fx` `simulated`. Alerts laufen immer echt. Eine `topfi`-Aktion ist keine Zusatzaktion, sondern spielt wie ein Alert. Steht bei einem Test mit `force_rule_id` und passendem Stand der Regel (`force_rule_record_id`, `force_rule_revision`) fest, dass Topfi spielt (die mit `force_choice` gewählte Variante spielt Topfi, sonst jede Variante mit Anteil über 0 %, also auch die einzige), geht er ohne `run_fx` an Topfi. Entschieden wird das beim Eingang und am Ereignis gespeichert (`plan.topfi.test_certain`). Entscheidet nur der Zufall, nennt der Test keine Regel (Pult) oder fehlt ihr Stand, sendet er **nicht** an Topfi (Topfi spräche unerwartet live im Stream); es läuft stattdessen der lokale Fallback-Alert mit `render.fx` `topfi: simulated`, außer `run_fx=true`. Gesendet wird immer als echter Versand mit synthetischem `channel.subscription.message`-Umschlag **über dieselbe Bühnenreservierung und denselben Wiederholungspfad** wie ein echtes Event (der Vertrag kennt kein `is_test`-Feld). Mit Haken fragt die UI vorher „Die Zusatzaktionen wirken echt, etwa im Chat oder in Discord. Test senden?“, und wenn er nur über Topfi entscheidet, „Fällt die Wahl auf Topfi, spricht Topfi wirklich. Test senden?“.

### 5.7 Systemfilter vor der Auswertung (Topfi-Pflichten d, e, g)

Diese Filter laufen in `ingest()` vor `evaluate()` und gelten für **alle** Ausgabewege (lokal und Topfi), vor jedem Zähler und jeder Aktion. Sie sind Code, keine Regeln, und nicht abschaltbar. Treffer werden als `status='ignored'` mit `render.fx=[{"type":"system","reason":"..."}]` geloggt.

1. **(e) Wiederzustellung**: existiert `message_id` in `seen_id`, endet `ingest()` sofort (Twitch stellt dieselbe `Twitch-Eventsub-Message-Id` erneut zu). Das Ledger ist unabhängig von der Log-Größe und hält jede ID 1 h; die Prüfung steht **in derselben Transaktion** wie Merge-Eintrag und Entscheidung.
2. **(d) Gift-Empfänger**: `channel.subscribe` mit `is_gift=true` löst nie Dank, Clip, Topfi oder Regel-Aktion aus (`reason:"gift_recipient"`). Sie zählen in der Historie (5.5), nicht in `count_as`.
3. **(d) Twitch-Geschenke**: `channel.subscription.gift`, deren Absender das Plattform-Konto ist, ist kein Zuschauer-Ereignis (`reason:"platform_gift"`). Erkennung über die **stabile Nutzer-ID** `config.platform_gift_user_id`, nicht über den Login (die ID wird am Tag 1 anhand eines echten Plattform-Geschenks bzw. der Twitch-Referenz belegt; ohne gesetzten Wert, also `null`, ist der Filter aus). Der Wert lässt sich über `PUT /config` setzen (String aus 1 bis 25 Ziffern oder `null`; sonst `400` mit `code:"twitch_id"`) und im Dashboard unter „Listen“ → „Geschenke“. Anonyme Geschenke sind im Payload von anonymen Plattform-Aufstockungen **nicht unterscheidbar**; Vorgabe: kein Filter (`config.suppress_anonymous_gifts=false`, doppelter Alert möglich). Ist "null Duplikate" verbindlich, wird `suppress_anonymous_gifts=true` gesetzt (boolean, über `PUT /config` und denselben Dashboard-Abschnitt; jedes Geschenk mit `is_anonymous=true` entfällt, `reason:"anonymous_gift"`) oder die Ausnahme mit Topfi vereinbart (Abschnitt 14). Beide Filter wirken wie die übrigen Systemfilter: Das Ereignis wird `ignored` mit `render.fx=[{type:"system",reason}]`, löst keine Regel und keinen Alert aus und zählt nicht in Verlauf und Statistik. Die Einzel-Subs der Beschenkten (`channel.subscribe` mit `is_gift`) bleiben unberührt (`reason:"gift_recipient"`, gezählt). Die Auswertung liest nur die gespeicherte Konfiguration, ohne Netzwerk. Bestehende Kanäle haben `suppress_anonymous_gifts=false` gespeichert; ein fehlender Wert gilt ebenfalls als aus.
4. **(g) Sub-Zusammenführung**: `channel.subscribe` und `channel.subscription.message` mit gleicher `user_id` gelten binnen **60 s ab erstem dauerhaftem Empfang** (`first_received_at`, nicht Header-Zeit, passend zu Topfis Regel "erste Ankunft") als **ein** Ereignis. Tabelle `sub_merge(user_id, first_received_at, message_id)`: gibt es einen Eintrag mit `now - first_received_at < 60000` und anderer `message_id`, ist das Ereignis `ignored` (`reason:"merged_user"`); genau 60 s gelten **nicht** mehr als dasselbe. Sonst wird der Eintrag (neu) geschrieben, **aber nur wenn das Ereignis Ausgabe erzeugt hat** (5.1). Reihenfolge ist Empfangsreihenfolge: kommt `subscribe` vor `subscription.message`, geht der Nachrichtentext verloren (Vertragsverhalten); ein verspätet zugestelltes älteres Event wird gegen den dann bestehenden Eintrag geprüft. Das ursprüngliche Twitch-Zeitstempel-`occurred_at` bleibt getrennt in der Zeile und gilt nur für Topfi-Wiederholungen. Einträge älter als 5 min werden im Tick gelöscht. Tests (12): beide Reihenfolgen, exakt 60 s, späte Wiederzustellung.
5. **Follow-Welle** (nur `channel.follow`, nie bei Tests): rollender Zähler über die Tabelle `recent` (`event_type='channel.follow'`, Fenster `config.follow_wave.window_s`, Standard 60 s, Schwelle `threshold`, Standard 10). **Jedes** Follow (auch ein ignoriertes) schreibt eine `recent`-Zeile, sonst könnte eine Welle nie "gehalten" werden. Zustand `kv.follow_wave = {active, ignored, started_at, below_since}`.
   - *Verarbeiten*: `n` = Follows im Fenster **einschließlich** des aktuellen. Ist keine Welle aktiv und `n <= threshold`, läuft das Follow sofort normal durch die Regeln (die ersten `threshold` Follows eines Fensters werden also alle gespielt).
   - *Beginn*: ist `n > threshold` (das nächste Follow nach Erreichen der Schwelle), wird die Welle aktiv (`ignored = 1`, `started_at = now`) und das Event `ignored` mit `reason:"follow_wave"`. Solange die Welle aktiv ist, wird **jedes** weitere Follow `ignored` (`reason:"follow_wave"`, `ignored += 1`). Die Event-Zeilen stehen im Log; `stat`/`recent` zählen sie weiter.
   - *Ende*: die Rate fällt unter die Schwelle, sobald weniger als `threshold` Follows im Fenster liegen (`t_below` = `at_ms` des `threshold`-ten jüngsten Follows + `window_s`). Bleibt sie **`window_s` lang** darunter, endet die Welle bei `t_end = t_below + window_s`; ein neues Follow, das die Rate wieder auf `>= threshold` bringt, setzt `below_since` zurück (und wird ignoriert). `t_end` wird bei jedem `nextWake()` aus `recent` neu berechnet und ist Teil der Alarmzeit (5.2); der Zustand überlebt Hibernation und Neustart.
   - *Zusammenfassung*: beim Ende wird **ein** synthetisches Event `alertwerk.follow_wave` (`message_id = 'wave-<started_at>'`, Felder `count = ignored`, `started_at`, `ended_at`) durch dieselbe Pipeline gegeben (Regeln des Typs, Standard: "Sonst" mit Alert "Follow-Welle", Text `{count} neue Follower`; der Alert ist frei konfigurierbar). `count` zählt die **ignorierten** Follows (die zuvor gespielten sind schon gewürdigt). Danach `active=false`, `ignored=0`. Ein Zustand ohne ignorierte Follows erzeugt keine Zusammenfassung.
   - Test-Follows (`isTest`) berühren weder `recent` noch den Zustand.
6. **Abo-Wechsel** (nur `channel.subscribe`, nur echte Events mit Actor-ID): `sub_state` hält Stufe und Quelle (`paid`, `gift`, `prime`) einschließlich eines kurzen Endzustands; Chat-Hinweise werden in `sub_notice` kurz zwischengespeichert. Wiederzustellungen aller drei Signalwege sind über `seen_id` in derselben Transaktion idempotent. Der Event-Payload erhält `alertwerk_sub` mit Upgrade-Art, Vorstufe, Vorauszahlungsmonaten, Tabellenwissen und Hinweisstatus. Die optionale Log-Zeile „Abo-Wechsel“ zeigt Ergebnis und ob eine Chat-Meldung zugeordnet wurde. Ein Geschenk-Empfänger bleibt weiterhin `gift_recipient`; sein Abo-Zustand wird unabhängig davon aktualisiert. `sub_message_reconcile` und `sub_end_reconcile` warten bei einer mehrdeutigen Quellen- oder Tier-Änderung, solange eine aktivierte Regel Upgrade-Bedingungen oder Upgrade-Platzhalter nutzt; so kann ein Webhook den vorherigen Zustand noch autoritativ ersetzen.

   Nur wenn eine lokale passende Regel eines der vier neuen Upgrade-Felder als **Bedingung** nutzt und der Chat-Hinweis noch fehlt, wartet das Subscribe selbst in `pending_eval` bis höchstens `SUB_NOTICE_HOLD_MS` (3 s). Platzhalter allein halten nie: Ohne Upgrade-Bedingung bleibt das Subscribe sofort und behält dennoch den beobachteten vorherigen Tier-Zustand. `nextWake()` plant `hold_until` als nächsten Alarmzeitpunkt; vor dem Fälligkeitstermin wird ein Halter nicht erneut ausgewertet.

   **Haltebarriere pro Nutzer:** Solange ein Subscribe eines Nutzers in `pending_eval` wartet, werden spätere `channel.subscribe`- und `channel.subscription.message`-Events desselben Nutzers sowie Events, die durch diese Subscribe-Auswertung blockiert sind, als geordnete `pending_eval`-Zeilen gehalten. Ein späteres `channel.subscription.end` wird als eigene Reconcile-Zeile aufbewahrt und an die letzte vorherige Abo-Barriere gehängt; es schreibt bis zur Freigabe keinen Abo-Zustand. Subscribe- und Resub-Events, die nach einem gehaltenen Endsignal eintreffen, warten, bis dieses aus der Haltebarriere freigegeben und regulär zur Reconcile-Warteschlange übergeben wurde. Gehaltene Events und Endmeldungen schreiben bis zur Freigabe weder `recent`/`stat`/`sub_seen` noch `sub_merge` oder Abo-Zustand und lösen keine Cooldown-Aktion aus. Helix-Snapshots und bereits gestartete Quellen-/Tier-Abstimmungen ändern den Zustand eines Nutzers mit aktiver Barriere nicht; dies gilt unabhängig davon, ob die Abstimmung vor oder nach dem Subscribe begann. Die Abstimmung wird nach der Freigabe erneut geplant. Wird ein Nutzer auf einer Snapshot-Seite wegen einer aktiven Barriere übersprungen, bleibt dieser Nachweis über alle Seiten und Ticks desselben Snapshot-Laufs erhalten; der Nutzer wird beim abschließenden Abwesenheitslauf ausgenommen und der Snapshot nach `SUB_SNAPSHOT_RETRY_MS` erneut geplant. Jeder wartende Event hängt an seinem unmittelbaren Vorgänger mit kleinerer `seq`; der Scheduler folgt dieser azyklischen Kette ohne feste Tiefengrenze bis zur nächsten Fälligkeit. Hinweisfelder werden erst nach dem Auffrischen des Zustands bei Freigabe abgeschlossen; passende Chat-Hinweise aus `sub_notice` werden dabei auch geladen, wenn für den wartenden Event noch kein eigener Hinweis-Termin bestand. Für einen wartenden Subscribe gilt ein künftiger Weckzeitpunkt seines Vorgängers als gültige Hinweisfrist; liegt er bereits vor dem Empfang des wartenden Events, beginnt für diesen Event eine neue 3-s-Frist. Ein bereits zwischengespeicherter Hinweis wird genau einem Event zugeordnet: bei einer alleinigen fremden Cooldown-Barriere dem aktuellen Event, bei einer Nutzersubscribe-Barriere erst dem ersten passenden Event bei Freigabe. Die Zuordnung entfernt den Hinweis atomar aus `sub_notice`, auch wenn ihn eine gewöhnliche Remote-Auswertung verwendet; spätere wartende Subscribes erben ihn nicht. Nach Abschluss des Vorgängers wird der nächste Eintrag in Empfangsreihenfolge durch den normalen Pfad ausgewertet: der aktuelle `sub_merge`-Eintrag wird vor den Zählern geprüft; andernfalls werden Kontext, Zähler und Cooldowns neu gelesen und genau einmal angewendet. Ein erfolgreicher freigegebener Event ersetzt auch einen abgelaufenen `sub_merge`-Eintrag, bevor der nächste wartet. Bei `pending_eval` berücksichtigen gemeinsame Cooldowns alle lokal passenden Kandidaten ab der ersten ausstehenden Regel, auch wenn erst eine niedrigere Regel den Cooldown setzt; eine frühere gewöhnliche Remote-Auswertung verdeckt keine spätere Haltebarriere desselben Bereichs. Bleibt der Eintrag wegen Remote-Daten ausstehend, hält er die folgenden Abo-Events weiter zurück. Ein gemergtes Event zählt entsprechend dem Systemfilter nicht zur Historie. Tests schreiben nie in echtes `sub_state`.

   **Späte Upgrade-Regel während der Anreicherung:** Wird ein wartendes Subscribe durch eine Regeländerung erstmals lokal für eine aktivierte Upgrade-Bedingung relevant, wird ein laufendes Ergebnis mit altem Regelstand verworfen. Falls kein Hinweistermin besteht und passende Evidenz unvollständig ist, beginnt ab der erneuten Relevanz eine neue Frist von `SUB_NOTICE_HOLD_MS`; bis dahin empfangene gespeicherte Hinweise werden vor dem Timeout-Fallback zugeordnet. Ein vorhandener künftiger Hinweistermin bleibt bestehen, ein abgelaufener wird nicht verlängert. Neue Dauerbedingungen werden in `pending_fields` festgehalten, damit eine unbekannte Dauer beim Ablauf der Frist nach dem dokumentierten Fallback abgeschlossen wird. Der neue Hinweis-Halt setzt `sub_family_barrier`, aber kein `deferred_by_subscribe`: Abo-Zustand und Historie wurden beim ursprünglichen Eingang bereits geschrieben und werden beim Ablauf nicht erneut angewendet. So warten spätere Abo-Events, Snapshots und Abstimmungen weiter in FIFO-Reihenfolge. Ohne lokal passende Upgrade-Regel entsteht kein zusätzlicher Hinweis-Halt. Die erneute Auswertung verwendet die aktuellen Regeln und die bereits gespeicherten Remote-Daten.

   **Azyklischer Barrierengraph:** Jedes Event und jedes gespeicherte Signal erhält eine persistente, monoton steigende `arrival_seq` im selben Sequenzraum (`event.seq` ist die Sequenz von Eventzeilen). Die zentrale Barrier-Erstellung akzeptiert ausschließlich Kanten vom späteren Element zum streng früheren Element (`predecessor.arrival_seq < dependent.arrival_seq`); bei gleicher oder höherer Vorgängersequenz wird keine Kante angelegt. Das gilt auch für Reconcile-Zeilen, Cooldowns und Endsignale. So ist der Barrierengraph durch Konstruktion azyklisch; Tests prüfen nach jedem Upgrade-Szenario zusätzlich auf Vorwärtskanten und Zyklen.

   **Übergangsbasis und Ablauf:** Ob ein gehaltenes Subscribe einen Hinweis-Halt benötigt, wird aus dem dauerhaft gespeicherten Event-Payload, dem gespeicherten Plan und den aktivierten lokalen Regeln abgeleitet; ein späterer Scheduler-Batch darf die Entscheidung nicht aus seinen gerade vorhandenen `work.fields` ableiten. Läuft ein gehaltener Event ab, unterdrückt der Ablauf den Alert, wendet aber zuerst seinen gespeicherten Abo-Nachweis an. Das geschieht in `seq`-Reihenfolge und erst, wenn die Vorgängerbarriere freigegeben ist; danach wird der Event als `expired` markiert. `is_test=1` schreibt dabei weiterhin nie in echtes `sub_state`. Ändert ein Snapshot erstmals Tier oder Quelle einer aktiven Zeile, hält `sub_transition` den vorherigen Tier-/Quellenwert bis zum Ablauf derselben `SUB_SWITCH_GRACE_MS`-Frist wie bei End-/Resub-Übergängen als Vergleichsbasis fest. Eine noch gültige Übergangsbasis ist unveränderlich: spätere Snapshots und Reconcile-Signale überschreiben sie nicht; ein erfolgreiches Subscribe- oder Subscription-Message-Update, das den Zustand bestätigt, verbraucht sie unabhängig von der Reihenfolge zwischen `transition_at` und `source_event_at`. Eine abgelaufene Basis bleibt bis zur Auswertung aller wartenden Abo-Events erhalten, deren Twitch-Ereigniszeit innerhalb ihrer Gnadenfrist liegt; Aufbewahrung und Fristprüfung verwenden den Twitch-Ereigniszeitstempel, nie die Verarbeitungszeit. Sämtliche Wechsel-Gnadenfristen werden vom Twitch-Ereigniszeitstempel (`occurred_at`/`source_event_at`) gemessen, nie vom Empfangszeitpunkt `received_at`; das gilt auch, wenn `sub_transition` vorhanden ist. Snapshot-, End- und Resub-Übergänge verwenden diesen gemeinsamen Mechanismus; eine spätere Subscribe-Auswertung sieht damit den vorherigen Wert, auch wenn der Snapshot das erste Übergangssignal war. Migration 10 speichert außerdem die Absicht, die zusätzlichen EventSub-Typen abzugleichen, dauerhaft in `kv`; sie wird erst gelöscht, nachdem das Scheduling samt nächstem Alarm erfolgreich geschrieben wurde, sodass ein Neustart die Arbeit erneut einplant.

   **Stale Baseline:** Jede bekannte Revocation oder jeder Fehlschlag eines erforderlichen EventSub-Typs markiert die Baseline als veraltet. Erforderliche Abdeckung ist die tatsächliche Menge aktivierter EventSub-Abos der benötigten Typen (`channel.subscribe`, `channel.subscription.end`, `channel.subscription.message` und `channel.chat.notification`, soweit erforderlich; die Chat-Meldungen zählen nur, wenn auch `channel.subscribe` oder `channel.subscription.message` gebraucht wird), nicht bloß die Nützlichkeit konfigurierter Regeln. Regeländerungen, Reconcile-Ergebnisse, Revocation und Reaktivierung verwenden dieselbe Abdeckungsprüfung; fehlende Pflichttypen markieren die Baseline als veraltet, und die Wiederherstellung der vollständigen erforderlichen Menge löst den bestehenden Coverage-Resume-Pfad aus. Die Invalidierung behandelt aktive `sub_state`-Zeilen bis zum neuen Snapshot als beendet, verwirft den Snapshot-Cursor und `done_at` und erhöht `generation`. `sub_state` sowie End-/Resub-Abstimmungen tragen diese Generation; nur Zustand aus der aktuellen Generation gilt als Upgrade-Vorstufe. So kann ein echtes Subscribe nach der Invalidierung sofort einen frischen Zustand aufbauen, während alte Zeilen auch nach Ende des Neuaufbaus veraltet bleiben. Zeilen aktiver Haltebarrieren bleiben bis zur Freigabe unverändert und behalten ihre bisherige Generation; gehaltene Abo-Events speichern ihre Generation im Plan und behalten sie auch bei der Freigabe, damit sie ihre Alert-Auswertung abschließen, aber keine neue Baseline begründen. Der nächste Snapshot baut die Baseline neu auf und löscht `baseline_stale` nur nach vollständigem Lauf ohne übersprungene Nutzer. Jeder Snapshotlauf erfasst seine Generation und verwirft nach jedem asynchronen Helix-/Token-Schritt seine Antwort und Metadaten, falls inzwischen invalidiert wurde; ein alter Lauf kann damit weder Zustand schreiben noch den Weckzeitpunkt des Ersatzlaufs überschreiben. Alte End-/Resub-Abstimmungen werden nach einer gegebenenfalls aktiven Nutzerbarriere ebenfalls verworfen und können keine Zeile wiederherstellen. Übersprungene Nutzer bleiben beim Abwesenheitslauf ausgenommen: aktive Haltebarrieren sowie End- und Resub-Meldungen der aktuellen Generation innerhalb der Wechsel-Gnadenfrist bewahren den bisherigen Zustand bis zur Freigabe beziehungsweise zum Ende der Frist; danach wird ein neuer Snapshot geplant. Ein Snapshot-Tier-/Quellenwechsel erhält wie oben beschrieben die alte Vergleichsbasis über dieselbe Gnadenfrist; nach Ablauf gilt nur der neue Snapshotzustand. Dieses Verhalten ändert weder die Haltefrist noch die Sofortauswertung ohne Upgrade-Bedingung, lässt Platzhalter allein keinen Halter erzeugen, erzeugt keine Alarmschleife und verliert keinen Alert.

   **Hinweise sind monotone Evidenz:** Bei widersprüchlicher Konversionsart gilt `expliziter Chat-Hinweis` (`gift_paid_upgrade`/`prime_paid_upgrade`) > `webhook-abgeleiteter Zustand` (`sub_state`) > `Snapshot-Inferenz`. Ein späterer Chat-Hinweis darf fehlende Felder wie Dauer oder Konversionsart ergänzen, aber bekannte Werte nicht durch Standardwerte ersetzen. Eine generische bezahlte Resub-Meldung klärt bei einer vorherigen Stufe 1 nicht, ob die gespeicherte Quelle Prime oder bezahlt war; die Konversionsart bleibt für entsprechende Regeln bis zu spezifischer Evidenz oder zum ursprünglichen 3-s-Termin offen. Ein nach der Resub-Meldung eintreffender Prime-Hinweis bleibt als Quellevidenz am Reconcile-Kandidaten erhalten, bis dieser abgeglichen ist. Ein `gift_paid_upgrade`-/`prime_paid_upgrade`-Hinweis ohne Dauer hält eine dauerabhängige Regel bis zum Eintreffen der Dauer oder bis zum ursprünglichen 3-s-Termin. Wird eine Dauerregel erst bei Freigabe lokal anwendbar, bleibt die Auswertung mit unbekannter Dauer offen; ein vorhandener Hinweistermin bleibt bestehen, andernfalls startet dort ein neuer 3-s-Termin. Beim Timeout wird eine unbekannte Dauer auf einen Monat abgeschlossen; eine zuvor bekannte Vorauszahlung bleibt erhalten. Der abschließende Timeout und die FIFO-Freigabe verwenden die bestehende `nextWake()`-Planung, erzeugen keine Alarmschleife und verlieren keinen Alert.

---

## 6 Aktionen

Gemeinsames Verhalten: Aktionen einer Regel werden aus `plan.actions` ausgeführt. Typen `alert` und `topfi` bestimmen den Alert-Pfad; **genau eine** davon je Plan (3.3, `400 multiple_alert_actions`, geprüft über `always_actions` plus jede Variante). Alle anderen Typen sind Nebenwirkungen und laufen in der **fx-Spur** des Ticks: die Aktionen **eines** Events nacheinander in Plan-Reihenfolge, die fx-Spur selbst parallel zu Anreicherung und Alert-Kette (`Promise.allSettled`, gemeinsame 8-s-Kettendeadline, höchstens 5 Aktionen je Tick, Rest im nächsten Tick). Ergebnis und Zustand stehen in `plan.actions[i].state` und `render.fx`; `fx_pending` bleibt 1, solange eine Aktion `pending` oder `running` ist.

**Zustand je Aktion** (`pending`, `running`, `done`, `failed`, `unknown`, `skipped`) und **höchstens einmal**: vor dem Senden an einen nicht-idempotenten Empfänger (Chat, Webhook, OBS) wird `running` samt `attempt_at` **persistiert**; erst danach geht die Anfrage raus. Findet der Tick nach einem Absturz oder einer Zeitüberschreitung eine Aktion in `running`, wird sie `unknown` und **nie** wiederholt (kein Retry, wo der Empfänger keine Idempotenz bietet). Wiederaufnahme nach Absturz oder Wartezeit betrifft nur `pending`-Aktionen (z. B. Aktionen, die noch auf ihre Fälligkeit warten); bereits `done` oder `unknown` ist abgeschlossen. `counter` ändert Zähler und Aktionszustand in **einer** Transaktion. Eine fehlgeschlagene Nebenwirkung blockiert weder Alert noch die anderen Aktionen. Blockierte Nutzer: Namen werden in allen Texten, Webhook-Payloads und KI-Prompts ausgelassen. Medien und Alerts, die ein aktiver Plan referenziert, sind gegen Löschen geschützt (3.4).

### 6.1 `alert`
- Felder: `alert_id` (Pflicht).
- Verhalten: Event geht in die Playback-Queue; im Tick werden Avatar (Get Users), Kategorie (Get Channel, nur für KI-Kontext), KI-Text und TTS erzeugt, die Komposition (7.1) zu einer Szene aufgelöst (7.6) und als WS-`alert` an die Ziele gesendet (Abschnitt 7).
- Zeitlimits: Get Users/Get Channel je 2 s (parallel), Claude 3 s, TTS 4 s für jedes Audio einschließlich R2 (7.3), Kette gesamt 8 s.
- Fehler: Claude/TTS-Fehler -> Textvorlage bzw. ohne Stimme; Avatar fehlt -> Avatar-Ebenen entfallen; fehlendes Medium (`media_id` gelöscht) -> diese Ebene entfällt; Ketten-Deadline überschritten -> Szene mit den bis dahin fertigen Teilen.
- Scopes: keine (App-Token).

### 6.2 `topfi`

Maßgeblich ist der Topfi-Vertrag 1.0.0-entwurf.3. Topfi spricht über seine Widget-Seite, die Alertwerk als iframe im Alert-Overlay einbettet (Abschnitt 7.7). Alertwerk ist die "Regie" und erfüllt die Pflichten (a) bis (g) (Tabelle unten) und ist Topfis **einziger** Ereignis-Sender für diesen Kanal (andere Sender würden Annahme und Bühnenhaltung unterlaufen).

- **Szene**: Topfi liegt in genau einer Szene (`kv.topfi.overlay`, sonst `main`). Nur ihre Seiten bekommen das iframe samt Topfis Herkunft in `frame-src`, nur an die jüngste gehen `stage_expect` und `topfi_config` mit Adresse, und nur von ihr zählt `topfi_msg`. Eine Seite einer anderen Szene bekommt bei jedem `hello` und nach jeder Änderung an Topfi `stage_clear` und `topfi_config` ohne Adresse, sofern jemals Zugangsdaten gespeichert waren. Der Ersatz-Alert ist ein gewöhnlicher Alert und spielt, wo er eingeschaltet ist.
- **Felder**: `fallback_alert_id` (Pflicht): lokaler Alert für erlaubte Fallbacks, Vorprüfungsfehler, die Freigabe nach einem Auftrag und den Ersatz nach Verwerfen. Nur blockierte Actors und anonyme Cheers rendern diesen Alert neutral (7.3). `after_busy` ist optional (`fallback` oder `retopfi`, Standard `fallback`): nach Freigabe eines zuvor belegten Auftrags startet Alertwerk entweder den lokalen Ersatz-Alert oder sendet denselben Umschlag mit derselben ID nochmals an Topfi. Der erneute Versand bleibt durch TTL und Bühnenfrist begrenzt.
- **Anonyme Cheers** (`channel.cheer` mit `is_anonymous=true`, `user_*` null): werden wie jeder andere Cheer an Topfi gesendet (Topfi bedankt sich ohne Namen und fasst zusammen); Alertwerk ändert den Umschlag nicht. Muss lokal gespielt werden (Topfi nicht bereit, Typ nicht unterstützt, `fallback: allowed` bzw. nach `after_job`/`busy`-Freigabe, Ersatz nach Verwerfen, Topfi deaktiviert), rendert der lokale Fallback-Alert **neutral** (7.3: kein Name, kein Avatar, keine KI, kein TTS). Regeln können weiterhin auf die Bitmenge (`bits`) matchen; Listen und Sperrliste treffen anonyme Absender nie (4.1).
- **Typen**: Der Vertragsentwurf kennt `channel.subscribe`, `channel.subscription.message` und `channel.subscription.gift`; Alertwerk bietet zusätzlich `channel.cheer` (auch anonym) an. Cheer nimmt denselben Weg wie ein Sub: erst die Status-Abfrage, dann das Senden des Event-Umschlags. Ist Topfi nicht erreichbar oder nicht bereit, wurde noch nichts gesendet und der lokale Ersatz-Alert spielt sofort. Bei `422 unsupported_type` wird ohne Wiederholung der lokale Ersatz-Alert gespielt und der Grund im Event-Log angezeigt; bei benannten Cheers rendert er normal, bei anonymen Cheers neutral. Der Editor bietet die Aktion nur für diese vier Typen an; die API weist andere Typen ab (`400 topfi_unsupported_type`).
- **Zugang und Ursprung (D14)**: `overlay_url`, `api_url` und `api_key` sind je Kanal konfiguriert, AES-GCM-verschlüsselt im Channel-DO gespeichert und durch Besitzer, Manager und Super-Admins änderbar. Die HTTPS-Origin beider URLs muss exakt in `TOPFI_ALLOWED_ORIGINS` stehen; URLs mit Zugangsdaten werden abgewiesen. Der Worker baut `/api/v1/<endpoint>` relativ zur API-URL; das Overlay bettet `overlay_url` ein und führt die Embed-Parameter im Fragment zusammen. `overlay_url` kann einen geheimen Widget-Schlüssel im Fragment enthalten und erscheint nur im HTML des signierten Links der Topfi-Szene; die Dashboard-API liest und gibt keine der gespeicherten Werte zurück. Alle Werte werden für URL, HTML und Fragment sicher kodiert. Header `X-API-Key` bleibt im DO; `redirect:"manual"`, jede 3xx-Antwort gilt als "Ausgang unklar". Das gilt für die Aufrufe des Servers. Im Rahmen folgt der Browser Weiterleitungen, die CSP verlangt dort nur `https` (7.7). API-URL und Credential-Version werden je Auftrag in `plan.topfi` festgehalten. Bei Änderung endet die Delegation als `failed` (`origin_changed`) und weitere POSTs an die alte API-URL stoppen; nach einem möglicherweise angenommenen POST bleibt die Bühnenreservierung bis zum Ende seiner möglichen Wiedergabe bestehen. Bestehende verschlüsselte Blöcke `{origin,api_key,widget_key}` werden weiter gelesen.
- **Zugangsdaten entfernen und Delegation ausschalten**: Das Entfernen löscht die Zugangsdaten, erhöht die Credential-Version (sie wird nie zurückgesetzt), schaltet die Delegation aus und leert den letzten Status, alles in einer Transaktion; die übrigen Topfi-Einstellungen bleiben. Für laufende Aufträge wirkt es wie das Ausschalten: Ein Ereignis, das Topfi noch nicht angenommen hat, spielt den Ersatz-Alert mit dem Grund `disabled`. Wartet es auf einen fremden Auftrag, spielt der Ersatz-Alert erst nach dessen Ende; ohne Zugangsdaten gilt dafür das zuletzt gemeldete Ende, auch aus einer Antwort, die beim Entfernen noch unterwegs war, weil Topfi nicht mehr gefragt werden kann. Ein angenommener Auftrag spricht zu Ende. Nach einem POST mit ungewissem Ausgang folgen weder ein weiterer POST noch ein Ersatz-Alert, die Bühne bleibt bis zu ihrer Frist reserviert. Ist die Antwort auf einen POST beim Entfernen noch unterwegs, entscheidet sie wie sonst auch. Das Entfernen gilt für alle bis dahin gespeicherten Credential-Versionen, auch für vorher ersetzte, und bleibt gültig, wenn der Kanal vor dem Ende des Ereignisses neu eingerichtet wird.
- **Opt-in bei Upgrade**: Migration 11 setzt bei bestehenden Channels `topfi.enabled` auf `false`; ein Operator aktiviert die Delegation anschließend ausdrücklich.
- **Versandgrenze**: Right before every outbound Topfi request is dispatched (after connection acquisition, at the actual send boundary) one guard re-checks: delegation enabled, API-URL + credential version unchanged, deadline not passed. If the guard fails before the first send, no request goes out and the event falls back per the matrix; if a previous send may have reached Topfi, the stage reservation for it is kept.
- **Konstanten des Vertrags** (`x-topfi-constants`; Alertwerk rechnet mit denselben Zahlen, Änderung nur mit neuer Vertragsversion):

| Name | Wert | Bedeutung |
|---|---|---|
| `max_age_s` | 120 | Ist `occurred_at` älter, lehnt Topfi mit `422 stale` ab (außer die `id` ist schon angenommen: dann `200`) |
| `start_window_s` | 20 | Startfrist ab Annahme |
| `max_speech_s` | 40 | größte Sprechdauer |
| `end_buffer_s` | 3 | Puffer am Auftragsende, deckt `widget_margin_s` |
| `max_job_s` | 63 | größte Auftragsdauer = `start_window_s + max_speech_s + end_buffer_s`; `latest_end_at = Annahme + max_job_s` |
| `stage_deadline_offset_s` | 183 | `stage_deadline = occurred_at + max_age_s + max_job_s`, für jeden Versuch derselben `id` gleich |
| `widget_margin_s` | 2 | Sicherheitsabschlag des Widgets auf beide Restzeiten; Uhrabweichung bis 2 s gedeckt |
| `duplicate_user_window_s` | 60 | Sperre je `user_id` bei Topfi und Zusammenführung bei der Regie (Pflicht g) |
| Schreibquote | 30 `POST`/min | Obergrenze für `POST /api/v1/events`; Alertwerk zählt über **alle** Events (`kv.topfi_posts`) |
| Umschlaggröße | 16 KiB | größter Anfragekörper (UTF-8-Bytes des serialisierten Umschlags) |

- **Umschlag** `POST /api/v1/events` (`application/json`): `{"id": <Topfi-Ereignis-ID>, "type": <EventSub-Name>, "occurred_at": <RFC 3339 UTC>, "event": <rohes EventSub-event-Objekt unverändert>}`.
  - `id` (`event.topfi_id`): Muster des Vertrags `^[A-Za-z0-9._:-]{1,128}$`. Passt die Twitch-`Twitch-Eventsub-Message-Id` darauf, wird sie unverändert benutzt; sonst eine **stabile legale ID** `aw_` + base64url(SHA-256(message_id)) (46 Zeichen). Derselbe Wert für alle Versuche.
  - `occurred_at`: der Header `Twitch-Eventsub-Message-Timestamp` der **ersten** Zustellung, streng als RFC 3339 geparst (sonst Ereignis `failed` `bad_timestamp`, nie Raten), als UTC mit `Z` ausgegeben und in `event.occurred_at` festgehalten; für **alle** Versuche identisch.
  - Pflicht in `event`: `broadcaster_user_id` (muss zur Kanal-ID bei Topfi passen, sonst `422 wrong_channel`), bei Subs `user_id`. Alertwerk ergänzt nichts: kein KI-Text, kein TTS, keine Anreicherung. Anonyme Geschenke (`user_id`/`user_login` null) und Resubs mit leerem `message.text` werden unverändert durchgereicht (Vertragsfixtures, Abschnitt 12).
  - Größe: ist der serialisierte Umschlag größer als 16 KiB, wird **nicht** gesendet (Vorprüfung, lokaler Fallback-Alert, `render.fx` `topfi:"too_large"`).
- **Antwort-Validierung**: eine `2xx`-Antwort zählt nur, wenn der Körper ein gültiger `Job` ist: `id` passt `^job_[A-Za-z0-9_-]{8,64}$`, `event_id` gleich der gesendeten ID, bekannter `state`, `latest_end_at` als RFC 3339 lesbar, `sent_to_widget` boolesch. Alles andere (nicht JSON, fehlende Felder, HTML-Seite, falscher Statuscode, Weiterleitung) ist **Ausgang unklar**. `GET /api/v1/status`: Pflichtfelder `ready` (bool), `reason`, `busy`, `budget.available` (bool); sonst wie eine Zeitüberschreitung.
- **Ablauf** (nur im Alarm-Tick, nie im Webhook-Pfad; der Worker hat Twitch längst mit 2xx beantwortet):
  1. **Vorprüfung** (kein Aufruf an Topfi, lokaler Alert aus `fallback_alert_id` sofort): `kv.topfi.enabled=false`, Secret oder Ursprung fehlt, Typ nicht unterstützt, Umschlag > 16 KiB oder `blocked=true`. Bei `blocked` wird **nie** an Topfi gesendet und der lokale Alert rendert neutral (7.3).
  2. **Bühne nehmen** (5.2): ist keine Zeile Halter, setzt die Transaktion `status='delegating'`, `phase='status'`, `deadline_at = occurred_at + 183 s`; sonst wartet das Event als `queued`.
  3. **`GET /api/v1/status`** (Alertwerk-Timeout 1500 ms; nur aus einem Alarm-Tick, Ergebnis für die Anzeige gecacht): `ready=true` -> `posting`. `busy=true` -> `wait_job` (**nie** lokaler Clip, denn ein anderer Auftrag hält die Bühne). `no_widget` oder `budget_exhausted` -> lokaler Alert (`playing/prep`, der Halter bleibt erhalten). Bei Timeout, Nicht-200, unlesbarer Antwort oder Netzwerkfehler startet der lokale Fallback mit `status_unclear`: für dieses Event wurde noch kein POST gesendet, also kann kein Topfi-Job daraus parallel spielen. `reason` steht in `render.topfi` und im gecachten Status.
  4. **`POST /api/v1/events`** (Alertwerk-Timeout 3000 ms) mit `X-API-Key`. **Vor dem Senden** wird in einer Transaktion `attempts+1`, `phase='posting'` und `next_try_at` (Backoff) **persistiert** und der Wecker gesetzt; so findet ein Absturz zwischen Senden und Antwort immer einen Wiederholungsweg. Erlaubt nur, wenn die 30/min-Obergrenze nicht erreicht ist (sonst `next_try_at = ältester POST + 60 s`). Antwortmatrix:

| Antwort | Bedeutung | Handlung in Alertwerk |
|---|---|---|
| `202` oder `200` (`200` mit `duplicate:true`: Ereignis war schon angenommen), gültiger `Job` | Topfi übernimmt (bzw. hat übernommen) | Status `delegated`, `plan.topfi.job_id` (= `Job.id`)/`latest_end_at` aus dem Job-Körper. **Kein** lokaler Ersatz-Clip, solange Topfi die Bühne hält. Bühne gehört Topfi bis zum ersten von: `done`, `discarded` mit `sent_to_widget=false`, `latest_end_at`. Zeigt der Job schon `done`, wird sofort freigegeben (`render.topfi.state` ist dann `done`, sonst `delegated`); zeigt er `discarded` mit `sent_to_widget=false`, läuft der Ersatz nach Verwerfen |
| `4xx` `application/problem+json`, `fallback: allowed` | eindeutig abgelehnt, Bühne frei (`no_widget`, `budget_exhausted`, `stale`, `invalid`, `unsupported_type`, `not_eligible`, `400`, `401`, `413`, `415`) | lokaler Alert aus `fallback_alert_id` sofort (`playing/prep`). Bei `401`/`400`/`413`/`415` zusätzlich Status-Warnung in `GET /api/c/<id>/topfi/status` (Konfigurationsfehler) |
| `4xx`, `fallback: after_job` (`busy` oder jede sonst clipfähige Ablehnung bei belegter Bühne; Felder `current_job_id`, `latest_end_at`, `retry_after_s`) | ein anderer Auftrag hält die Bühne | **keinen** lokalen Alert starten; Bühne bis zur Freigabe halten. Nach `retry_after_s` (mindestens 2 s) `GET /api/v1/status` gegen den zurückgegebenen `current_job_id`. Sobald `busy=false` oder spätestens bei `latest_end_at`: bei `after_busy="fallback"` den lokalen Alert starten, bei `after_busy="retopfi"` denselben Umschlag erneut senden |
| `4xx`/`422`, `fallback: forbidden` (`gift_recipient`, `platform_gift`, `duplicate_user`, `wrong_channel`) | dieses Ereignis bekommt gar nichts | **nichts spielen**, Status `ignored` (`render.fx topfi:{reason}`), Bühne frei |
| `fallback: retry` (`429`, Topfis `503`), ferner Zeitüberschreitung, Netzfehler, jede andere `5xx`, HTML-Fehlerseite (Cloudflare 502/503/530), verlorene Antwort, **Weiterleitung, fehlerhafter oder unlesbarer Job, nicht erkannte Antwort** | **Ausgang unklar** | **kein** Ersatz-Alert. Nächster Versuch **direkt als `POST`** (`phase='retry'`, nie über `GET /api/v1/status`) mit **derselben `id`, demselben `occurred_at` und demselben Körper** nach `Retry-After` (sonst 2 s, 4 s, 8 s, dann 15 s), nie später als `stage_deadline`. Bühne halten bis `stage_deadline = occurred_at + 183 s`. Eindeutige Antwort in der Zwischenzeit: gilt die Zeile der Matrix. Ablauf von `stage_deadline` ohne eindeutige Antwort: Status `failed` (`render.fx topfi:"unclear_deadline"`), **kein** Clip, Bühne frei |
| unbekannter `reason` | | nach `fallback` handeln; fehlt auch `fallback`: wie "Ausgang unklar" |

Bei `fallback: after_job` speichert Alertwerk den normalisierten Ablehnungsgrund bis zur Bühnenfreigabe; der lokale Fallback zeigt diesen Grund statt nur `after_busy`.

  5. Jeder Versuch ist ein eigener Alarm-Tick (kein Schleifenwarten über die 8-s-Kettendeadline hinaus); `next_try_at` plant den nächsten Versuch; der Alarm folgt `nextWake()` (5.2). Ein Absturz im Zustand `posting` führt beim nächsten Tick zum direkten Wiederholungs-`POST` mit der gespeicherten ID (Topfi dedupliziert über die `id`).
- **Bühnenfreigabe** nach Übernahme (eine Regel, die Topfi und Alertwerk gleich anwenden): `done` (validierte postMessage), `discarded` mit **ausdrücklich** `sent_to_widget=false` (Bühne sofort frei, danach der Ersatz nach Verwerfen), oder `latest_end_at`. `discarded` mit `sent_to_widget=true`, fehlendem oder nicht-booleschem Wert gibt **nicht** früh frei und startet keinen Ersatz; die Bühne bleibt bis `latest_end_at`. Reißt die Verbindung ab (`offline` oder Overlay-Seite weg), gilt `latest_end_at`. Ablauf von `latest_end_at` ohne Meldung: Status bleibt `delegated`, `deadline_at` wird NULL, Bühne frei, kein Ersatz; ein `discarded` ab diesem Zeitpunkt bleibt ohne Wirkung, auch wenn der Alarm noch nicht lief. Es zählt die Empfangszeit im DO, bei gepufferten Meldungen also der Eingang in den Puffer.
- **Ersatz nach Verwerfen**: `discarded` mit ausdrücklich `sent_to_widget=false` beweist, dass nichts zu hören war. Vor Ablauf der Haltefrist wechselt die Zeile dann in einem Schritt von `delegated`, `delegating` oder einem noch haltenden `failed` (etwa nach `origin_changed`) zurück nach `queued`, mit `plan.topfi.local` = Grund (`latest_end_at` aus einer Job-Antwort bleibt als Diagnosewert in `plan.topfi`, ohne die Bühne zu halten); den Alert spielt der normale Warteschlangenpfad im Alarm-Tick.
  - **Genau einmal**: Nur der Bühnenhalter kann wechseln. Der Weg (Job-Antwort `202`/`200`, Relais, gepufferte Meldung, ungewisser POST) und die Reihenfolge sind gleichgültig; jede weitere Meldung und eine noch laufende POST-Antwort treffen keinen passenden Zustand mehr. `plan.topfi.local` schließt einen weiteren POST aus.
  - **Reihenfolge und Alter**: `seq`, Priorität und `received_at` bleiben, es gelten also die Reihenfolge und die 120-s-TTL der Warteschlange (5.2). Ein zu altes Ereignis endet als `expired` (`queue_ttl`) ohne Ersatz. Das Wiedereinreihen prüft `queue_max` nicht, wie schon beim lokalen Fallback ohne Overlay-Besitzer; die Warteschlange kann also kurz um ein Event darüber liegen, bis das nächste eingehende Event die Überlaufregel auslöst.
  - **Inhalt**: Es gelten dieselben Regeln wie bei jedem lokalen Fallback (7.3); kein Grund, auch nicht `content_check`, schaltet für sich auf neutral. Zuschauertext läuft vor dem Vorlesen durch die Sprechtext-Richtlinie samt Sperrbegriffen.
  - **Nebenwirkungen**: Chat, Webhook, OBS, Zähler, Cooldown, Statistik und Sub-Zusammenführung hängen an der Entscheidung und laufen nicht erneut.
  - **Gründe** (`discard_reason` im Job, `reason` im Relais): `start_timeout`, `content_check`, `generation_failed`, `voice_failed`, `widget_lost`, `budget_exhausted`, `canceled`, `shutdown`; fehlende oder unbekannte Werte erscheinen als `unknown`.
- **Pflichten der Regie (Topfi-Vertrag) und ihre Umsetzung**:

| Pflicht | Anforderung | Umsetzung in Alertwerk |
|---|---|---|
| (a) Echtheit | jede Twitch-Zustellung vor allem anderen per HMAC prüfen (HMAC-SHA256 über Message-Id, Timestamp und **rohen** Körper, zeitkonstanter Vergleich), nur frische Notifications (Zeitstempel nicht älter als 10 min), erwartete Subscription (Typ, Version, Callback) und **die Bedingung je Typ** (`to_broadcaster_user_id` beim Raid, sonst `broadcaster_user_id`, Chat zusätzlich `user_id`), nicht pauschal `broadcaster_user_id` | `src/twitch.ts` im Worker, Abschnitt 9 `POST /eventsub`; erst danach `ingest()` mit dem Header-Zeitstempel der ersten Zustellung |
| (b) Bühnenreservierung | Clip und Topfi nie gleichzeitig; Halter atomar vor `POST /api/v1/events` bzw. vor Clip-Start; bei `after_job`/`busy` keinen Clip, solange der Auftrag die Bühne hält; nach 202/200 gehört die Bühne Topfi nach der Freigaberegel | Halter = Zeile mit `deadline_at IS NOT NULL` (2.3 Regel 8, 5.2) |
| (c) Unklarer Ausgang | erneut senden (gleiche `id`, gleiches `occurred_at`), Bühne bis `stage_deadline` halten, nie Ersatz-Clip; Clip nur nach eindeutigem `allowed` (bzw. `after_job` nach Freigabe oder `discarded` mit `sent_to_widget=false`) | Antwortmatrix oben; `event.occurred_at` aus der ersten Zustellung; Versuch und Wecker vor dem Senden persistiert |
| (d) Gift-Empfänger | `channel.subscribe` mit `is_gift=true` und Geschenke mit Twitch als Absender vor beiden Wegen herausfiltern | 5.7 Nr. 2 und 3 |
| (e) Wiederzustellung | zu einer schon entschiedenen `Twitch-Eventsub-Message-Id` nichts mehr auslösen | 5.7 Nr. 1, Ledger `seen_id` |
| (f) postMessage streng | nur auswerten, wenn `event.origin` genau dem für diesen Kanal konfigurierten Topfi-Origin entspricht und `event.source === iframe.contentWindow`; `source:"topfi"`, `version`, `type` prüfen; `accepted`/`speaking`/`done`/`discarded` nur für die aktive `job_id`/`event_id` | Alert-Overlay (7.7) und zusätzlich im DO |
| (g) Sub-Zusammenführung | `subscribe` und `subscription.message` je `user_id` binnen 60 s als ein Ereignis, vor der Wahl des Ausgabewegs | 5.7 Nr. 4 |

- **Fehler sichtbar**: `render.topfi` enthält `{state, status?, reason?, fallback?, attempts, error?}`; `GET /api/c/<id>/topfi/jobs/:event_id` und das Event-Log zeigen sie.
- **Gemeinsame Ablaufregeln**: `topfiStageHoldDeadline()` leitet den Halt aus `occurred_at`, dem Empfangszeitpunkt der Antwort und gegebenenfalls `latest_end_at` ab. Eine Freigabe mit erneutem Versand setzt den Halt wieder auf die ursprüngliche Bühnenfrist, statt die Frist des beendeten Auftrags zu übernehmen.
- **Reihenfolge und Scheduler**: Bühnenreservierung und `queuedWork()` lesen denselben Queue-Kopf (`priority DESC, seq ASC`). Nach jedem Topfi-Zustandswechsel rufen Relay, POST-Ergebnis und Einstellungs-Handler `nextWake()` auf.
- **Nebenläufigkeit**: Nach einem `await` wird der Event-Datensatz erneut gelesen und Status, Phase sowie Versuchszahl vor jedem Schreiben geprüft. Beim Zusammenführen von Einstellungen wird das Secret vor dem Lesen der Konfiguration entschlüsselt; Lesen, Platzierungsprüfung und Schreiben laufen anschließend ohne `await`.
- **Diagnose**: Die Aktionszeile im Event-Log liest Topfi-Grund und Fallback-Status aus `render.topfi`, damit die lokale Ersatzwiedergabe samt Ablehnungs- oder Verwerfungsgrund sichtbar bleibt.
- **Kein Dauerpolling**: die Diagnosewege dieses Produkts sind `GET /topfi/jobs/:event_id` und der gecachte Alertwerk-Status. Topfi-Aufrufe erfolgen ausschließlich im Alarm-Tick; die Einstellungsseite stößt mit `POST /topfi/check` eine Prüfung an und liest anschließend den gecachten Stand.

### 6.3 `chat_reply`
- Felder: `mode` (`fixed` oder `claude`), `text` (fixed, Platzhalter erlaubt), `prompt` und `fallback_text` (claude), `max_chars` (Standard 200, höchstens 300), `reply_to_trigger` (nur bei Chat-Events; setzt `reply_parent_message_id`).
- Verhalten: sendet über Helix `POST /chat/messages` (`sender_id = channel_id`, mit dem gespeicherten **Benutzer-Token**, bei Bedarf vorher Refresh). Die Antwort wird gelesen: `data[0].is_sent` muss `true` sein, sonst `failed` mit `drop_reason`. Claude-Modus nutzt `greet.ts` (`claude-haiku-5-5` über AI Gateway, gleiche Ausgabeprüfung: nicht leer, höchstens `max_chars`, keine URLs, `stop_reason === "end_turn"`, Daten als abgegrenztes JSON mit Hinweis "Daten, keine Anweisungen"); bei Fehler wird `fallback_text` gesendet, ohne `fallback_text` nichts.
- Zeitlimits: Claude 3 s, Senden 2 s. **Kein Retry**; Zeitüberschreitung nach dem Senden -> `unknown`. Antwort 429 -> Log, nicht erneut senden.
- Scopes: `user:write:chat` (Senden mit Benutzer-Token des Broadcasters) und `user:bot`.
- Limits: Twitch-Nachrichtenlimit 500 Zeichen (Alertwerk kappt bei `max_chars`); Schleifenschutz Abschnitt 5.3 Nr. 6. Bei `blocked` entfällt `{name}`, `{recipient}` zeigt „jemanden“, und im Claude-Modus erhält die KI keinen Namen. Den Beschenkten bekommt die KI nur, wenn er zugeordnet ist, nie den Ausweichtext.

### 6.4 (entfällt: Shoutouts)
Alertwerk sendet **keine** Shoutouts; das übernimmt der bestehende Chat-Bot BroBot. Es gibt weder Aktion noch Scope `moderator:manage:shoutouts` noch Zustand dafür. Die Event-Typen `channel.shoutout.create` und `channel.shoutout.receive` bleiben vollständig (Bedingungen, Alerts, Topfi-Katalog; Scope `moderator:read:shoutouts`). Die Nummer 6.4 bleibt frei, damit die Querverweise stabil sind.

### 6.5 `webhook`
- Nur **Discord** (generische Webhook-Ziele kommen nach dem Demo).
- Felder: `target_id` (Eintrag aus `kv.webhook_targets`), `template` (Text mit Platzhaltern).
- Ziel-Validierung (exakt, bei Anlegen über SES, bei ADM-Import und vor jedem Senden): Schema `https`, Host **genau** `discord.com` oder `discordapp.com` (Vergleich des geparsten `URL.hostname`, kein `endsWith`/`includes`), kein Port außer 443, keine Zugangsdaten in der URL, Pfad **genau** nach `^/api/webhooks/[0-9]+/[A-Za-z0-9_-]+$`, kein Query und kein Fragment. Die vollständige URL (sie enthält das Geheimnis) liegt AES-GCM-verschlüsselt in `kv` (`url_enc`), wird nie zurückgegeben und nie geloggt (nur Host); Exporte enthalten sie nicht.
- Body `{"content": <template gerendert, höchstens 1900 Zeichen>, "allowed_mentions": {"parse": []}}`: `@everyone`/`@here`/Rollen/Nutzer lösen **keine** Erwähnung aus. Bei `blocked` ohne Namen, `{recipient}` zeigt „jemanden“. Antwortkörper wird nicht gelesen, `redirect:"manual"` (3xx = Fehler).
- Zeitlimit 3 s, **kein Retry** (Zeitüberschreitung nach dem Senden -> `unknown`); Discord-429 -> Log. Scopes: keine.

### 6.6 `obs_scene`
- Felder: `scene` (Pflicht), `return_scene` (optional), `return_after_ms` (optional, höchstens 600000).
- Verhalten: Server sendet `{t:"obs", id, scene, return_scene, after_ms}` an genau eine Seite: über alle Szenen die mit dem jüngsten `hello`, die `obs` in `caps` meldet. Meldet keine `obs`, geht die Anfrage an die Seite der ersten Szene, die selbst antwortet; fehlt sie, ist aber eine andere offen, scheitert die Aktion mit `obs_not_configured`, ohne offene Seite mit `overlay_unavailable`. `scene` ist hier die Szene in OBS. Das **Overlay** (OBS-Browserquelle) verbindet sich per obs-websocket v5 mit OBS (`ws://127.0.0.1:4455`, Auth per SHA-256-Challenge) und sendet `SetCurrentProgramScene`; nach `after_ms` ggf. `return_scene`. Host, Port und Passwort gehören nur dem lokalen Browser (URL-Fragment `#obs=host:port&pw=...` der Overlay-URL, wird nie an den Server gesendet; die Einstellungsseite baut die URL clientseitig).
- Fehler: Overlay nicht verbunden, OBS nicht erreichbar oder Auth falsch -> Overlay meldet `{t:"fx_result", id, ok:false, error}`, Log `render.fx`. Die 3-s-Frist auf die Rückmeldung ist ein **persistierter Alarm** (`fx_due_at`), kein `setTimeout`; danach `unknown`. `fx_result` zählt nur von der gefragten Seite. Kein Retry.
- Grenzen: funktioniert nur, wenn das Overlay direkt als OBS-Browserquelle läuft (nicht im SE/SA-iframe, dort greift Mixed-Content/Sandbox).

### 6.7 `counter`
- Felder: `counter` (Name), `delta` (ganze Zahl, auch negativ, Betrag höchstens 1_000_000).
- Verhalten: `UPDATE counter SET value = value + delta` (Zähler wird bei Bedarf mit `label = name` angelegt) und Aktionszustand in einer Transaktion, danach `{t:"counter", name, value, goal, label}` an alle Goal-Sockets des Namens. `delta` darf `{amount}` des Events als Platzhalter-String `"{amount}"` sein (nur für Typen mit Menge: Bits, Gift `total`, Raid `viewers`).
- Zielleiste: Browserquelle `/goal/<token>?counter=<name>` zeigt `label`, `value/goal`, Balken; Reset über `POST /api/c/<id>/counters/<name>/reset` (setzt `value = 0`, pusht ans Goal-Overlay). Zeitlimit: keines (lokale SQL), Fehler nur bei ungültigem Namen.
- Test: nur bei `run_fx` (Abschnitt 5.6).

### 6.8 `ignore`
- Felder: `count_as` (optional, Zählername; erhöht diesen Zähler um 1).
- Verhalten: keine Ausgabe. Event-Zeile `status='ignored'` (sichtbar im Log, `count_as` zählt immer). Einzige Ausnahme ohne Zeile: "Sonst"-Regel mit ausschließlich `ignore` bei `channel.chat.message` (5.1).

---

## 7 Alerts & Overlay

### 7.1 Alert-Dokument (`alert.doc`, Version 2: Komposition)

Ein Alert ist die **Komposition des Inhalts eines Alert-Rahmens**: eine Liste von Ebenen auf einer festen Leinwand. Es gibt keinen Fensterrahmen und kein automatisches Layout; ein dekorativer Rahmen ist eine Bild-Ebene wie jede andere. Video und Bild füllen den Rahmen zu 100 % oder liegen in beliebiger Größe und Position.

```json
{
  "v": 2,
  "volume": 0.8,
  "sound_media_id": 2,
  "ai": { "enabled": false, "prompt": "" },
  "tts": { "enabled": false, "provider": "google", "voice": "de-DE-Neural2-B", "read_user_text": false },
  "duration": { "mode": "media", "min_ms": 4000, "max_ms": 15000 },
  "layers": [
    { "id": "bg", "type": "video", "name": "Hintergrund", "media_id": 1, "audio": true, "loop": false,
      "x": 0, "y": 0, "w": 100, "h": 100, "z": 0, "fit": "cover", "opacity": 1,
      "enter": { "type": "fade", "delay_ms": 0, "duration_ms": 300 }, "exit": { "type": "fade", "delay_ms": 0, "duration_ms": 300 },
      "states": ["normal", "neutral"] },
    { "id": "frame", "type": "image", "name": "Rahmen", "media_id": 4,
      "x": 3, "y": 8, "w": 94, "h": 84, "z": 1, "fit": "contain", "opacity": 1,
      "enter": { "type": "none", "delay_ms": 0, "duration_ms": 0 }, "exit": { "type": "none", "delay_ms": 0, "duration_ms": 0 },
      "states": ["normal", "neutral"] },
    { "id": "surface", "type": "shape", "name": "Fläche", "shape": "rounded", "radius_pct": 8,
      "fill": { "gradient": { "from": "#17181bcc", "to": "#292c31cc", "angle": 150 } },
      "border": { "color": "#e9a23b", "width_pct": 0.4 }, "glow": { "color": "#e9a23b66", "blur_pct": 2, "spread_pct": 0.5 },
      "x": 20, "y": 20, "w": 60, "h": 60, "z": 2, "opacity": 1,
      "enter": { "type": "fade", "delay_ms": 0, "duration_ms": 300 }, "exit": { "type": "fade", "delay_ms": 0, "duration_ms": 250 },
      "states": ["normal", "neutral"] },
    { "id": "ava", "type": "avatar", "name": "Profilbild", "shape": "circle", "ring": { "color": "#e9a23b", "width_pct": 0.4 },
      "x": 6, "y": 30, "w": 14, "h": 25, "z": 2, "fit": "cover", "opacity": 1,
      "enter": { "type": "slide", "from": "left", "delay_ms": 200, "duration_ms": 400 }, "exit": { "type": "fade", "delay_ms": 0, "duration_ms": 250 },
      "states": ["normal"] },
    { "id": "name", "type": "text", "name": "Name", "text": "{name}", "role": null,
      "font": "Schibsted Grotesk", "weight": 700, "size_pct": 9, "color": "#ffffff",
      "stroke": { "color": "#000000", "width_pct": 0.4 }, "shadow": { "color": "#00000099", "blur_pct": 1, "dx_pct": 0.2, "dy_pct": 0.2 },
      "align": "left", "valign": "middle", "max_lines": 1, "bg": null,
      "x": 24, "y": 28, "w": 60, "h": 14, "z": 3, "opacity": 1,
      "enter": { "type": "slide", "from": "right", "delay_ms": 300, "duration_ms": 400 }, "exit": { "type": "fade", "delay_ms": 0, "duration_ms": 250 },
      "states": ["normal"] },
    { "id": "evt", "type": "text", "name": "Ereignis", "text": "{event}", "role": "main",
      "font": "Schibsted Grotesk", "weight": 500, "size_pct": 6, "color": "#ffffff",
      "stroke": null, "shadow": null, "align": "left", "valign": "top", "max_lines": 2,
      "bg": { "color": "#00000066", "radius_pct": 1.5, "pad_pct": 1 },
      "x": 24, "y": 44, "w": 60, "h": 22, "z": 3, "opacity": 1,
      "enter": { "type": "fade", "delay_ms": 500, "duration_ms": 400 }, "exit": { "type": "fade", "delay_ms": 0, "duration_ms": 250 },
      "states": ["normal", "neutral"] },
    { "id": "spk", "type": "speaking", "name": "Sprechanzeige", "style": "bars", "color": "#e9a23b",
      "x": 88, "y": 40, "w": 6, "h": 16, "z": 4, "opacity": 1,
      "enter": { "type": "none", "delay_ms": 0, "duration_ms": 0 }, "exit": { "type": "none", "delay_ms": 0, "duration_ms": 0 },
      "states": ["normal"] }
  ]
}
```

**Optionaler Rahmen** (`frame`):
```json
{"w":800,"h":200,"x":10,"y":70,"sw":50}
```
`w` und `h` sind ganzzahlige Rahmenmaße in Pixeln (50..4096). `x` und `y` sind die linke obere Position in Prozent der Szene (-50..150); `sw` ist die angezeigte Rahmenbreite in Prozent der Szenenbreite (1..150), die Höhe folgt dem Rahmen-Seitenverhältnis. Fehlt `frame`, ist der Rahmen Vollbild und folgt unverändert `config.alert_box`; bestehende Alert-Datensätze werden nicht migriert oder umgeschrieben. `frame` muss genau diese fünf Felder enthalten; `null`, fehlende oder zusätzliche Felder sind ungültig.

**Leinwand**: die Szene hat **ein** festes Seitenverhältnis aus `config.alert_box` (7.5), nicht je Alert. Ohne `frame` entsprechen die Leinwand und alle Geometrien der ganzen Szene. Mit `frame` ist die Leinwand der Rahmen in `w × h` Pixeln; Ebenengeometrie und `*_pct`-Stilwerte beziehen sich weiterhin auf die Leinwand, also auf den Rahmen. Ebenen-Geometrie (`x`, `y`, `w`, `h`) ist in Prozent der Leinwand (erlaubt -50..150, damit Ebenen überstehen und von außen hereingleiten können); der Rahmen schneidet Überstände ab.

**Gemeinsame Felder je Ebene**: `id` (1–12 Zeichen `[a-z0-9_]`, je Alert eindeutig), `type`, `name` (Editor), `x y w h` (%), `z` (Ganzzahl; Zeichenreihenfolge aufsteigend, Gleichstand nach Array-Position), `fit` (`cover|contain`, nur Video/Bild/Avatar), `opacity` (0..1), `enter`/`exit` (Animation), `states` (nichtleere Teilmenge von `["normal","neutral"]`: in welchem Zustand die Ebene erscheint; "hide when neutral" = `["normal"]`), optional `group` (Kennung wie `id`: Ebenen mit demselben Wert bilden im Editor eine Gruppe; sie muss in der Zeichenreihenfolge nicht zusammenhängen, das Feld steht nie in der Szene). `shape` hat kein `fit`-Feld.

**Start und Ende je Ebene** (`start`, `end`, beide optional, nicht an `speaking`): `start: "after_voice"` startet die Ebene erst nach der Sprachausgabe, `end: "with_voice"` lässt sie mit ihr enden. Fehlt ein Feld, startet die Ebene mit dem Alert und bleibt bis zum Schluss; dieser Standard wird nie ausgeschrieben gespeichert. Andere Werte meldet die Validierung als `layer_timing`, beide Felder zusammen als `layer_timing_conflict`, ein Feld an der Sprechanzeige als `unsupported`. Die Felder sind auch bei ausgeschalteter Sprachausgabe erlaubt und wirken nur in Szenen mit Stimme. Zeiten: 7.4, Wiedergabe: 7.5, alle Einzelheiten: [alert-ablauf.md](alert-ablauf.md).

**Ebeneneffekte** (`fx`, optional, nur `text` und `shape`):
- `text.fx = {type:"shiny",color:"#e9a23b",period_ms:1800,direction:"forward"}`. `Shiny` legt einen schmalen, CSS-glyphengeclippten Lichtstreifen über den vorhandenen Text; die native Textebene bleibt maßgeblich für Umbruch, Ausrichtung, Zugänglichkeit und vollständige Anzeige. Mit `value_color` läuft der eine Streifen über beide Farben.
- `text.fx = {type:"split",duration_ms:800,direction:"forward"}`. `Split` blendet Grapheme nacheinander an ihrer endgültigen Position ein. Leerzeichen behalten immer ihren Platz. Bei `split`, `decrypt` und `wave` hat jedes Zeichen die Farbe seiner Stelle, auch ein Ersatzzeichen von `decrypt`.
- `text.fx = {type:"decrypt",duration_ms:1200,direction:"forward"}`. `Decrypt` zeigt deterministische ASCII-Zeichen in den endgültigen Graphemfeldern und löst diese in Reihenfolge zum Originaltext auf.
- `text.fx = {type:"wave",amplitude_em:0.12,period_ms:1600,direction:"forward"}`. `Wave` bewegt Grapheme auf einer Sinuskurve mit einem Achtel Periode Abstand; Grundlinie und Zeilenbox bleiben fest.
- `shape.fx = {type:"aurora",color_a:"#55e5b3aa",color_b:"#7869ff99",period_ms:6000,direction:"forward"}`. `Aurora` verschiebt ein CSS-Blatt mit zwei weichen radialen Verläufen über der Grundfläche. Die Effektfläche ist pointer-transparent, liegt innerhalb des inneren Radius und des Randes; der äußere Schein bleibt sichtbar.
- `shape.fx = {type:"particles",color:"#ffffffaa",count:12,period_ms:4000,direction:"up"}`. `Particles` zeichnet kleine, deterministische Kreise auf eine transparente Canvas2D-Fläche. Jedes Partikel durchquert die Formhöhe pro Periode und erscheint am Rand erneut.
- Ein Objekt ist geschlossen: `type` und alle für den Typ aufgeführten Werte sind Pflicht; zusätzliche, fehlende oder `null`-Werte sind ungültig. `duration_ms` ist eine Ganzzahl von 200..4000, `period_ms` von 1000..10000, `count` von 4..24 und `amplitude_em` eine endliche Zahl von 0,05..0,25. Farben folgen der bestehenden `#rrggbb`/`#rrggbbaa`-Regel. Für die ersten fünf Effekte ist `direction` `forward|reverse`; für Partikel `up|down`. `forward` bedeutet Bewegung links nach rechts oder logische Graphemreihenfolge. Es gibt in dieser Version **keine Effektanzahlgrenze** zusätzlich zur bestehenden Grenze von 24 Ebenen; die Grenze wird nach einer OBS-Messung entschieden.
- Jede animierte CSS-Effektfläche ist auf 2,6 Millionen logische Pixel begrenzt. Die Eignung wird aus der aufgelösten Szenengeometrie berechnet, unabhängig von der Editor-Viewportgröße. Bei Überschreitung, `prefers-reduced-motion: reduce`, unbekanntem Typ oder fehlerhaften Replay-Daten zeigt die Ebene ihre native Textdarstellung oder Grundfläche.
- Bestehende v2-Dokumente ohne `fx` bleiben gültig und werden weder migriert noch umgeschrieben. Nur Typen mit ausgeliefertem Renderer stehen im gemeinsamen Katalog; in dieser Version sind das `shiny`, `split`, `decrypt`, `wave`, `aurora` und `particles`.
- Der native Text bleibt maßgeblich für Umbruch und vollständige Anzeige. `Intl.Segmenter` zerlegt höchstens die ersten **48 Grapheme** zur Animation; der restliche Text bleibt nativ und statisch. Fehlt `Intl.Segmenter`, die nötige Textmessung oder sichere Segmentierung bidirektionaler Texte, erscheint der vollständige native Text. Dasselbe gilt, wenn ein einzeln gesetztes Graphem ohne Kerning eine andere Breite hat als im Textverbund (etwa bei verbundenen Schriften); die Toleranz beträgt 0,5 Pixel der Leinwand, unabhängig von der Anzeigegröße, damit Vorschau und Overlay gleich entscheiden. Spielt der Effekt, setzt die Ebene vor, während und nach ihm `font-variant-ligatures: none`, damit Ligaturen und kontextabhängige Zeichen nicht beim Übergang springen; fällt sie auf statischen Text zurück, bleiben Ligaturen erhalten. Kerning allein verhindert den Effekt nicht: Die Grapheme stehen linksbündig an ihrer gekernten Position.
- Partikel verwenden einen festen 32-Bit-Hash aus Ebenen-ID und Partikelindex. Die Canvas-Speicherfläche ist auf 230.400 Pixel bei DPR ≤ 1 begrenzt und behält ihr Seitenverhältnis. Bei fehlendem Canvas2D-Kontext, Überschreitung, `prefers-reduced-motion: reduce`, unbekanntem Typ oder fehlerhaften Replay-Daten bleibt die Grundfläche sichtbar.

**Zeit und Renderer für Effekte**: `A = 0`, wenn `enter.type="none"`, andernfalls `enter.delay_ms`. `B` beginnt bei `min(visual_ms, visible_ms)` und wird für Ebenen mit Ausgang höchstens `overlayTiming(visible_ms, resolvedLayerExits).exitStartMs + exit.delay_ms`. Wenn `B <= A`, erscheint sofort die Grunddarstellung. Für Split und Decrypt ist der Fortschritt `clamp((t-A) / min(duration_ms, B-A), 0, 1)`; Decrypt aktualisiert seine Zeichen mit 10 Hz. Periodische Effekte sampeln `phase = (clamp(t-A, 0, B-A) / period_ms) mod 1`. Während einer TTS-Verlängerung hält jeder Effekt exakt das Bild bei `visual_ms`; der Ausgang folgt weiter `visible_ms`. `renderScene` mountet Effekte einmal und bietet `seekEffects(elapsedMs)` sowie `disposeEffects()` für Live-Playback, Editor-Scrubbing und feste Renderzeitpunkte. Der Overlay-Renderer bettet dieselbe selbstständige Effektfabrik und den vertrauenswürdigen Katalog in das vorhandene nonce-geschützte Skript ein; es gibt keine externen Skripte und keinen WebGL-Pfad. Canvas2D wird nur für Partikel verwendet; die Grundfläche bleibt ohne Kontext sichtbar.

**Animation** `{"type":"none|fade|slide|scale","from":"left|right|top|bottom" (nur slide),"delay_ms":0,"duration_ms":400}`: `fade` blendet die Deckkraft, `slide` verschiebt von der gewählten Kante der Leinwand an die Zielposition (bzw. beim Ausgang dorthin), `scale` skaliert von 0,8 auf 1 (bzw. zurück) um die Ebenenmitte. `enter.delay_ms` zählt ab `started` (t = 0); der Ausgang beginnt für alle Ebenen im **Ausblendfenster**, das `exit_window = max(delay_ms + duration_ms)` über alle Ebenen vor dem Ende der sichtbaren Dauer beginnt (`t_exit = visible_ms - exit_window`); `exit.delay_ms` verschiebt die einzelne Ebene darin. `delay_ms + duration_ms <= 5000`. Bei einer Ebene mit `start: "after_voice"` zählt `enter.delay_ms` ab dem Übergang, bei `end: "with_voice"` beginnt der Ausgang am Ende der Stimme und zählt nicht im Ausblendfenster; das Fenster beginnt dann frühestens am Übergang (7.5).

**Ebenentypen**:
- `video`: `media_id` (kind `video`), `audio` (Video-Ton an/aus; höchstens eine Video-Ebene mit `audio:true`), `loop` (Wiederholung bis zum Ende der sichtbaren Dauer), optional `media_list`.
- `image`: `media_id` (kind `image`, auch GIF). Beliebig viele Bild-Ebenen. Optional `media_list`.
- `media_list` (nur `video` und `image`): `{ "ids": [<media_id>, …] }`. Bei jedem Ereignis spielt der Alert zufällig einen Eintrag der Liste, nie zweimal direkt hintereinander denselben (Ausnahme: Ein vor dem Senden zurückgelegtes Ereignis und ein Replay spielen den Eintrag ihres Ereignisses). Gleichverteilt, ohne Gewichte. Regeln: 1 bis 100 verschiedene IDs; erlaubt sind Medien der Art `video` und `image`, jede andere meldet `media_kind`; alle müssen beim Speichern vorhanden und nicht zum Löschen vorgemerkt sein; höchstens eine Ebene je Alert hat eine Liste (`multiple_media_lists`). Enthält die Liste ein Video, ist die Ebene vom Typ `video`, sonst `image` (`media_list_type`). `media_id` bleibt Pflicht und ist der erste Eintrag, dessen Art zum Ebenentyp passt (`media_list_primary`); er dient Kachel und Standardvorschau und hält die Ebene gültig, wenn die Liste wegfällt. Ein Bild in einer Video-Ebene verliert `audio` und `loop`. Ohne `media_list` verhält sich das Dokument wie bisher. Die Liste zählt als Verweis der Mediathek (je Alert einmal) und schützt ihre Einträge vor dem Löschen (`409 in_use`). Auswahl und Persistenz: `src/channel/media-choice.ts`; Anwendung auf das Dokument und Länge: `src/shared/media-list.ts`.
- `shape`: CSS-Fläche ohne Medium; `shape` (`rect|rounded|pill|circle`), `radius_pct` (nur bei `rounded`, 0..50 % der kleineren Seitenlänge), `fill` (`null`, `{color}` oder `{gradient:{from,to,angle}}`; Farben `#rrggbb` oder `#rrggbbaa`, `angle` ganzzahlig 0..359), `border` (`null` oder `{color,width_pct}`; Breite 0.1..10 % der Leinwandhöhe), `glow` (`null` oder `{color,blur_pct,spread_pct}`; Unschärfe 0..10 % und Ausbreitung 0..5 % der Leinwandhöhe). `fill`/`border`/`glow` sind immer angegeben, aber dürfen `null` sein. Die Darstellung nutzt CSS-Fläche, Verlauf, Rand und äußeren Schatten; keine Bildressource.
- `text`: `text` (Platzhalter, 7.2; höchstens 200 Zeichen), `role` (`"main"` oder `null`; höchstens eine `main`-Ebene, nur mit `states` ∋ `normal`; sie ist Träger von Text-Override, KI und Sprechvorlage, s. u.), `font` (feste Liste selbst gehosteter Schriften), `weight`, `size_pct` (Schriftgröße in % der **Leinwandhöhe**, 1..50), `color` (`#rrggbb` oder `#rrggbbaa`), `value_color` (optional, gleiches Format; Farbe für eingesetzte Werte, s. u.), `stroke` (`{color,width_pct}` oder `null`), `shadow` (`{color,blur_pct,dx_pct,dy_pct}` oder `null`), `align` (`left|center|right`), `valign` (`top|middle|bottom`), `max_lines` (1..6, Rest mit Auslassungszeichen), `bg` (optionale Hinterlegung `{color,radius_pct,pad_pct}` oder `null`).
- `value_color` färbt in Vorlage und Text-Override alles, was Platzhalter einsetzen, auch den ganzen Satz von `{event}`. `{message}`, `{args}` (ein Teil der Nachricht) und KI-Text behalten `color`. Die Stellen entstehen beim Einsetzen (`src/shared/inserted-text.ts`), nicht durch Suchen im fertigen Text, gelten für den Text nach dem Zusammenfassen von Leerraum und liegen an Grenzen ganzer Zeichen (Grapheme). Umbruch, Kürzung und Kontur hängen nicht von der Farbe ab. Ohne das Feld ist die Ebene einfarbig, und die Szene bleibt ohne Zusatz.
- `avatar`: Profilbild des Actors (`shape`: `square|circle|rounded`); optional `ring` (`null` oder `{color,width_pct}`, Breite 0.1..5 % der Leinwandhöhe; fehlendes Feld entspricht `null` für Kompatibilität). Fehlt das Profilbild oder ist `blocked`/neutral, entfällt die Ebene.
- `speaking`: Sprechanzeige (`style`: `bars|pulse|ring`, `color`); sichtbar und animiert **nur** während der TTS-Wiedergabe (`t_tts .. t_tts + tts_ms`), sonst unsichtbar. Mit `tts.order` ist sie während jedes Teils sichtbar und dazwischen nicht.

**Alert-weite Felder**:
- `volume` 0..1 gilt für Sound, Video-Ton und TTS. Ein Video kann am Medium eine eigene Lautstärke haben (`media.volume`, 0..1, `null` heißt 1); sein Ton spielt mit dem Produkt beider Werte, Sound und Stimme nur mit dem des Alerts. In der Szene steht sie nur dann als `media.volume` an der Video-Ebene; eine ältere Overlay-Seite ohne die Fähigkeit `volume` übergeht das Feld, spielt das Video in der Lautstärke des Alerts und wird als veraltet gemeldet (`volume_outdated`). Ein Replay spielt die mit dem Ereignis gespeicherte Szene. `sound_media_id` (Sound, optional).
- `ai.enabled`: Claude erzeugt den Text der `main`-Ebene (ersetzt ihn; Platzhalter im Prompt erlaubt; Ausgabe ersetzt die Anzeige und ist die Sprechvorlage). Bei Fehler gilt der Ebenentext. Ohne `main`-Ebene entfällt KI; TTS ist mit `tts.text` weiterhin möglich (der Editor warnt, falls beides fehlt).
- `tts.provider`: im Wedge nur `google`. `tts.read_user_text` und die Behandlung von Zuschauertext: 7.3. Die Einstellung kann je Regel überschrieben werden (`rule.tts_user_text`: NULL = Alert-Wert, `0`/`1` überschreibt).
- `tts.order` (optional): `{ "announcement": <Stelle>, "message": <Stelle> }`, beide Pflicht, Stelle `before`, `with` oder `after`: Ansage und Nachricht des Zuschauers vor, zum oder nach dem Video. Fehlt das Feld, spricht ein Audio am Anfang. Fehlercodes am Feld `tts.order`: `voice_order` (andere Form oder anderer Wert), `voice_order_default` (`with`/`with` ist das fehlende Feld, `before`/`before` ist `start: "after_voice"` am Video). Ein ungültiger Wert im gespeicherten Dokument spielt wie ohne das Feld. **Der Anker am Video ist abgeleitet:** `deriveVideoAnchors` (`src/shared/voice-parts.ts`) setzt bei gültigem `tts.order` an allen Video-Ebenen und der Ebene mit `media_list` `start: "after_voice"`, wenn ein Teil davor steht, sonst entfernt es `start`; `end` entfernt es dort immer. Das geschieht beim Speichern, Import und Zurückholen vor der Prüfung, gespeichert wird das abgeleitete Dokument. Beim Abspielen zählt am Video allein `tts.order`. Alle Einzelheiten: [sprachausgabe-ablauf.md](sprachausgabe-ablauf.md).
- `tts.text` (optional, null oder bis zu 200 Zeichen): eigener Sprechtext; leer/Whitespace verhält sich wie nicht gesetzt. Für das Sprechen gilt die Priorität aus 7.3. Der angezeigte Text und `last_greet` bleiben davon unberührt.
- `duration.mode="media"`: sichtbare Dauer = `clamp(längste im gespielten Zustand sichtbare Video-Ebene media.duration_ms ?? min_ms, min_ms, max_ms)`. `mode="fixed"`: exakt `min_ms` (`max_ms = min_ms`).
- `duration.exact: true` (optional, nur mit `mode:"media"` wirksam; dann `1000 ≤ min_ms ≤ 30000` und `max_ms = 30000`, sonst `exact_duration`) schaltet die genaue Länge ein; `min_ms` ist dann die Anzeigezeit für alles ohne eigene Länge („Bilder und GIFs zeigen“, im Editor vorbelegt mit 6 s). Die sichtbare Länge:

  | Gespielt wird | Sichtbare Länge mit `exact` |
  |---|---|
  | Video | genau seine Länge, auch unter 4 s, höchstens 30 s |
  | Bild oder GIF | `min_ms`; mit längerem festen Sound dessen Länge, höchstens 30 s |
  | Medium ohne bekannte Länge, kein vorhandener Eintrag oder Listen-Ebene im Zustand nicht sichtbar | wie Bild |
  | Alert ohne Liste | längstes sichtbares Video mit bekannter Länge, sonst wie Bild |

  Mit Liste entscheidet allein der gewählte Eintrag; andere Video-Ebenen und nicht gewählte Einträge zählen nicht mit, auch nicht in `deadline_ms`. Nur TTS verlängert darüber hinaus (7.4); die sichtbare Länge ist dabei auf 56 s begrenzt, ohne `exact` auf 60 s. Ohne `exact` bleibt die Formel oben unverändert.

  **Wiederholte kurze Videos:** Hat das maßgebliche Video „Video wiederholen“ (`loop`), ist seine Länge sicher bekannt und kürzer als `min_ms`, zählt `min_ms` (höchstens 30 s). Das gilt für jede Overlay-Seite, auch ohne Zuschnitt.

  **Zugeschnittene Videos:** Wo eine Videolänge zählt (`exact`, `mode:"media"`), zählt die Länge des Ausschnitts aus `clipLength` (`src/shared/media-trim.ts`). Ist das Dateiende unbekannt und liegt „Ende bei“ womöglich dahinter, ist die Länge eine Obergrenze (`at_most`); entscheidet sie die genaue Länge, trägt die Szene `end_uncertain` (7.6). Ein wiederholter Ausschnitt läuft in jedem Fall so lange, wie er zählt, und macht das Ende nie ungewiss. `early_end` nennt dazu die maßgeblichen Ebenen, deren Datei vorher enden kann (mit Liste allein der gewählte Eintrag, ohne Liste jedes sichtbare Video mit einer solchen Obergrenze über `min_ms`), und in `min_ms` die Länge, die die übrigen maßgeblichen Videos sicher brauchen (höchstens 30 s). Eine Mindestlänge (das gekappte, ungeschnittene Video) zählt wie bisher mit 60 s. Die Frist ohne `exact` rechnet weiter mit den Dateilängen (7.4).
- Anzeige-Priorität bleibt unverändert: die `main`-Ebene wird wie heute mit Regel-Override und KI gerendert. Die Sprechtext-Priorität ist separat: KI-Ausgabe, `rule.text_override`, `tts.text`, Text der `main`-Ebene, Ereignisphrase.

**Validierung** (`src/shared/compose.ts`, von API und Editor gemeinsam genutzt; `400 validation_failed` mit `fields[].field` und `fields[].code`): `v === 2`; höchstens 24 Ebenen einschließlich `shape`, 4 Video-Ebenen, Dokument höchstens 64 KB; `id` eindeutig; Medien existieren und haben die passende `kind`; `media_list`, `duration.exact`, `start`, `end` und `group` wie oben; Zahlenbereiche und Farben wie oben; `frame` mit genau fünf Feldern und den oben genannten Wertebereichen; `tts.text` fehlt, ist `null` oder ein String mit höchstens 200 Zeichen; `tts.order` wie oben; `shape`-Eigenschaften samt Bedingungen für `radius_pct`, `fill`, `border` und `glow`; `avatar.ring`, wenn angegeben; `fx` nach dem geschlossenen Katalogschema; Schrift aus der Liste; höchstens eine `main`-Ebene; höchstens eine Video-Ebene mit Ton. Eine Komposition, die im Zustand `neutral` keine einzige Ebene zeigt, ist erlaubt, aber der Editor warnt. Fehler zeigen den ersten ungültigen Pfad, zum Beispiel `layers[2].fx.period_ms`.

### 7.2 Platzhalter


Platzhalter werden beim Rendern ersetzt; unbekannte und nicht belegte Platzhalter ergeben leeren Text; der Editor bietet je Event-Typ nur gültige Chips an. Die Liste je Event-Typ (`PLACEHOLDERS_BY_EVENT` in `catalog.ts`) ist die einzige Quelle für Chips und Regel-Vorschau; ein Test hält sie gegen `parseEvent`. Die Vorschau der gewählten Regel füllt nur diese Platzhalter, alle anderen bleiben leer wie live; Editor, Kacheln und Szene füllen zur Anschauung alle. Ergebnisse werden getrimmt, doppelte Leerzeichen zusammengefasst.

| Typ | Platzhalter |
|---|---|
| alle | `{name}` (Anzeigename des Actors; leer bei blocked/anonym/ohne Actor), `{event}` (deutsche Phrase, siehe unten), `{channel}` (Kanal-Anzeigename) |
| `channel.raid` | `{viewers}` und `{amount}` (`viewers`), `{category}` (Kategorie des Raiders, aus Get Channel; leer, wenn unbekannt) |
| `channel.subscribe` | `{tier}` ("Stufe 1/2/3"), `{months}` (`1`; leer bei Upgrade, Geschenk und bekanntem früherem Sub), `{previous_tier}` ("Stufe 1/2/3"), `{upgrade_kind}` ("Höhere Stufe"/"Prime zu bezahlt"/"Geschenk zu bezahlt"), `{duration_months}` (gekaufte Monate) |
| `channel.subscription.gift` | `{recipient}` (Beschenkter, nur bei `total = 1`), `{amount}` und `{total}` (`total`), `{tier}`, `{total_gifted}` (`cumulative_total`) |
| `channel.subscription.message` | `{tier}`, `{months}` (`cumulative_months`), `{streak}`, `{duration_months}` (gekaufte Monate), `{message}` |
| `channel.cheer` | `{amount}` (`bits`), `{message}` |
| `channel.bits.use` | `{amount}`, `{message}`, `{type}` (cheer/power_up/custom_power_up, deutsch) |
| `channel.channel_points_custom_reward_redemption.add` | `{reward}`, `{cost}`, `{message}` (`user_input`) |
| `channel.shoutout.create` / `.receive` | `{viewers}` (`viewer_count`) |
| `channel.hype_train.*` | `{level}`, `{total}` und `{amount}` (`total`), `{type}`, `{goal}`, `{progress}` (`goal`/`progress` leer bei `end`) |
| `channel.chat.message` | `{command}`, `{args}`, `{message}` |
| `alertwerk.follow_wave` | `{count}` (ignorierte Follows der Welle) |

`{recipient}` ist bei genau einem verschenkten Sub der Anzeigename (sonst Login) des zugeordneten Beschenkten (5.5), ohne Zuordnung und bei gesperrtem Beschenkten fest „jemanden“; bei mehreren Subs bleibt er leer. Er gilt auch in Sub-Regeln, die ein Geschenk prüfen; der Chip „Beschenkter“ steht bei den Geschenk-Regeln und nennt die Einschränkung. `{event}` und die Standard-Alerts nennen den Beschenkten nicht.

Bei `channel.subscribe` schickt Twitch keine Monatszahl, meldet damit aber auch Upgrades und Wiedereinsteiger. `{months}` ist deshalb nur dann `1`, wenn nichts dagegen spricht: Der Stempel nennt kein Upgrade, und Alertwerk kennt keinen früheren Sub des Zuschauers (`alertwerk_sub.prior_sub`, aus `sub_seen`, `sub_state` (ein nur aus dem Sub-Abgleich bekannter Stand zählt nicht, wenn dessen Lauf den Kauf selbst schon erfasst haben kann), noch wartenden Sub-Ereignissen, einer noch nicht abgeglichenen Resub-Meldung, einer noch nicht abgeglichenen Endmeldung vor dem Kauf oder einem kurzen Merker: aus einem Resub-Hinweis im Chat, einer Resub-Meldung ab dem 2. Monat oder einer abgeglichenen Endmeldung, nach der der Zuschauer schon wieder Sub ist; wartet das Ereignis auf ein anderes, bleibt der Nachweis als `alertwerk_prior_sub` im Payload; ein Nachweis, der während des Wartens eintrifft, gilt noch, bis die Entscheidung übernommen ist; der Merker steht 6 Minuten in `kv.sub_resub_hints`, höchstens 500 Zuschauer, und wirkt nur auf `{months}`). Einen früheren Sub, den Alertwerk nie gesehen hat, erkennt es nicht. Die Regelbedingung `ctx.sub_months` bleibt bei neuen Subs immer `1`. Ein Test ohne Upgrade-Felder ist ein erster Sub.

`{previous_tier}`, `{upgrade_kind}` und bei neuen Subs `{duration_months}` stammen aus `event.alertwerk_sub`; fehlt der Stempel, sind sie leer. Die Chat-Meldung wird nur dann bis zum Hold-Limit abgewartet, wenn eine der vier neuen Upgrade-Bedingungen genutzt wird. Eine bereits beim Ingest vorhandene frische Meldung kann auch ohne solche Regel zugeordnet werden; ohne Upgrade-Regel wird auf eine später eintreffende Meldung nicht gewartet.

**Zuschauertext** sind `{message}` und `{args}` (und ihre Quellfelder); sie gelten auch dann als Zuschauertext, wenn `read_user_text=false`: dann entfallen sie aus dem **gesprochenen** Text, werden aber in der Anzeige weiterhin als reiner Text gezeigt (7.3). `{name}` und `{category}` sind Fremdtext und unterliegen derselben Richtlinie, sobald sie gesprochen werden.

`{event}`-Phrasen (deutsch, `eventPhrase` in `src/shared/compose.ts` für Stream, Vorschau und Aktionen; fehlt ein Wert, gilt der Satz nach „ohne“):
- raid: "raidet mit {viewers} Zuschauern" (1: "Zuschauer"; ohne: "raidet")
- follow: "folgt jetzt"
- subscribe: "hat abonniert (Stufe n)" (ohne: "hat abonniert")
- gift: "verschenkt {amount} Subs" (1: "verschenkt einen Sub"; ohne: "verschenkt Subs")
- resub: "ist seit {months} Monaten dabei" (1: "ist seit einem Monat dabei"; ohne oder 0: "hat erneut abonniert")
- cheer: "schenkt {amount} Bits" (1: "1 Bit"; ohne: "schenkt Bits")
- bits.use: "nutzt {amount} Bits" (1: "1 Bit"; ohne: "nutzt Bits"; Art power_up/custom_power_up: "nutzt Bits für ein Power-up")
- redemption: "löst {reward} ein" (ohne: "löst eine Belohnung ein")
- shoutout.create: "bekommt einen Shoutout"; shoutout.receive: "gibt dir einen Shoutout"
- hype_train.begin: "Hype Train gestartet"; progress: "Hype Train Level {level}" (ohne: "Hype Train läuft"); end: "Hype Train beendet bei Level {level}" (ohne: "Hype Train beendet")
- chat: "schreibt {command}" (ohne: "schreibt im Chat"); test: "testet Alertwerk"; follow_wave: "{count} neue Follower" (1: "1 neuer Follower"; ohne: "neue Follower")

Der Befehl ist Zuschauertext. "schreibt im Chat" gilt auch bei blockiertem Zuschauer und wenn der Befehl einen Sperrbegriff oder eine Adresse enthält (Overlay, Chat, Webhook, KI). In `{event}` steht er bereinigt wie jeder Zuschauertext; die Stimme und die KI-Ansage bekommen den Satz ohne ihn. Die Zusammenfassung im Event-Log zählt Geschenke als "1 Sub" / "5 Subs".

### 7.3 Neutraler Render und Sprechtext-Richtlinie

**Neutraler Render (blockiert).** Bei `blocked=true` (Abschnitt 5.1; Entscheidung D5) **und bei anonymen Cheers** (`is_anonymous=true`, lokaler Alert) wird die Komposition im Zustand `neutral` aufgelöst: nur Ebenen mit `"neutral"` in `states` erscheinen (Avatar- und Namens-Ebenen sind typischerweise `["normal"]`), Platzhalter ohne `{name}` (`{recipient}` wird bei einem Sub zu „jemanden“), keine KI, kein TTS (auch kein `read_user_text`), kein Override. Der Server entfernt nicht sichtbare Ebenen **vor** dem Senden aus der Szene: Avatar-URL, Name und Zuschauertext erreichen das Overlay im neutralen Zustand gar nicht. Sound und Medien-Ebenen laufen normal. `render.neutral=true`, `last_greet.kind="neutral"`. Die Blocklist-Prüfung betrifft zusätzlich die Claude-Ausgabe: Trifft sie `block_terms`, wird der Ebenentext genommen.

**Zuschauertext.** Als Zuschauertext zählen `{message}` und `{args}` (sowie jedes Feld, aus dem sie stammen: Cheer-/Resub-/Bits-Nachricht, Redemption-Eingabe, Chat-Text), unabhängig davon, ob sie in einer Vorlage, im Override oder im KI-Text auftauchen. Anzeige: Zuschauertext wird im Overlay **ausschließlich als Text** gesetzt (`textContent`, nie `innerHTML`, nie Markup, nie als Attribut), Länge je Text-Ebene durch `max_lines` begrenzt.

**Sprechtext-Priorität** (höchste zuerst): neutral/blocked spricht nie; sonst akzeptierte KI-Ausgabe; danach `rule.text_override`; danach nichtleeres `tts.text`; danach der Text der `main`-Ebene; zuletzt die Ereignisphrase. KI benötigt weiterhin eine `main`-Ebene. `tts.text` erlaubt TTS ohne `main`; es ändert weder die angezeigte Text-Ebene noch `last_greet`. Die Anzeige und Begrüßung behalten ihre bisherige Vorlage und ihren bisherigen Fallback.

**Eine Richtlinie auf den fertigen Sprechtext** (`speakPolicy(finalString)` in `src/voice.ts`; gilt für **jeden** gesprochenen Text, Vorlage, Override, KI und Zuschauertext gleichermaßen):
1. **Zusammenbau**: Sprechvorlage = der höchstrangige gesetzte Text gemäß der Priorität oben. `{message}`/`{args}` werden **nur** eingesetzt, wenn `read_user_text` wirksam ist (Alert-Wert, durch `rule.tts_user_text` überschreibbar); sonst werden sie **aus dem Sprechtext entfernt** (die Anzeige im HTML zeigt sie weiterhin als Text). Bei `read_user_text=true` wird ein vorhandener Zuschauertext zusätzlich angehängt, falls die Vorlage ihn nicht enthält; der Zuschauertext-Anteil wird vorab auf 200 Zeichen gekürzt. Nennt die Vorlage `{command}`, aber weder `{message}` noch `{args}`, wird nur der Rest hinter dem Befehl angehängt, damit er nicht zweimal erklingt; bei `tts.order` gilt das für jede Vorlage mit `{command}`, weil die Ansage Nachricht und Zusatz nicht trägt.
2. **Prüfung des fertigen Strings** (nicht nur des Zuschauertext-Anteils): Normalisierung (`NFKC`, Zero-Width- und Steuerzeichen entfernt, Leerraum zusammengefasst); Treffer auf `block_terms` (normalisiert) -> abgelehnt; jede URL oder domain-ähnliche Zeichenfolge (`https?://`, `www.`, `<label>.<tld>`) -> abgelehnt; Byte-Grenze `tts_max_bytes` = 400 (UTF-8) -> an Wortgrenze gekürzt; Zeichen `<`, `>`, `&` und Steuerzeichen werden entfernt.
3. **Bei Ablehnung**: der Zuschauertext-Anteil wird entfernt und der Rest erneut geprüft; scheitert auch das, wird **kein** TTS erzeugt (`render.fx` `tts:"policy"`, Alert läuft ohne Stimme). Es gibt keinen "teilweise gesprochenen" Pfad.
4. **Reine Textsynthese**: Google erhält `input.text`, **nie** SSML; Zuschauertext kann kein Markup einschleusen.
5. Der TTS-Cache-Key ist `sha256(provider, voice, gesprochener Text)`; die Richtlinie läuft **vor** dem Cache. Der gesprochene Text ist `finalString`, bei deutschen Stimmen mit ausgeschriebenen Ordnungszahlen (Punkt 6).
6. **Ordnungszahlen** (`src/ordinals.ts`, nur Stimmen mit Sprache `de`): Die Stimme liest den Punkt in „im 6. Monat“ sonst als Satzende, sie bekommt deshalb „im sechsten Monat“. Ersetzt werden 1 bis 999 mit Punkt nur zwischen einem Beugungswort, das die Endung festlegt, und einem folgenden Wort; alles andere bleibt, wie es ist. Nur Google und der Cache-Key sehen den ausgeschriebenen Text; Anzeige, `render.tts_text`, Richtlinie, Kürzung und Budget arbeiten mit dem ursprünglichen.

**Frist bei der Zustellung:** Jedes Audio eines Alerts, auch das einzelne am Anfang, entsteht über `speakParts` (`src/voice-parts.ts`) unter einer Frist von 4 s, nie länger als der Tick, einschließlich Anmeldung, Google sowie Lesen und Schreiben in R2. Danach geht der Alert ohne das fehlende Audio hinaus, ein hängender Speicher hält die Bühne also nicht auf.

**Ansage und Nachricht getrennt** (nur mit `tts.order`, `alertSpeechParts` in `src/shared/speech-parts.ts`; ohne das Feld gilt alles oben unverändert):
- **Teile:** Die Ansage ist der höchstrangige Sprechtext mit leerem `{message}` und `{args}`; ein KI-Text ist immer Ansage. Die Nachricht ist der Zuschauertext, wenn `read_user_text` wirksam ist. Stehen beide an derselben Stelle, werden sie in dieser Reihenfolge zu einem Audio verbunden, sonst entstehen zwei.
- **Budget:** zusammen 200 Zeichen und 400 Bytes, zuerst für die Ansage. Gekürzt wird also die Nachricht.
- **Prüfung:** Sperrbegriffe und Domains werden je Teil und über beide zusammen geprüft. Fällt die Nachricht oder nur die Verkettung durch, entfällt die Nachricht; bleibt danach nichts zu sagen oder fällt die Ansage durch, spricht der Alert nicht (`tts:"policy"`). Ein leerer Teil entfällt ohne Eintrag im Event-Log.
- **Frist:** Zwei Audios entstehen gleichzeitig unter der einen Frist von oben. Fehlt eines, spricht das andere, und im Event-Log steht `tts:"announcement_unavailable"` oder `tts:"message_unavailable"`; fehlt alles, was zu sagen war, `tts:"unavailable"`. `render.tts_text` nennt beide Teile hintereinander, `cache_hit` gilt nur, wenn alle aus dem Cache kamen.

### 7.4 Audio-Reihenfolge und Deadline

- Sound (`sound_media_id`) und Video-Ton (Video-Ebene mit `audio:true`) starten mit dem Alert (t = 0).
- TTS startet nach dem Sound: `t_tts = min(sound_ms, 4000)`; ohne Sound `t_tts = 0`. Die Sprechanzeige-Ebene ist von `t_tts` bis `t_tts + tts_ms` aktiv.
- Die sichtbare Dauer `visible_ms` ist `max(visual_ms, t_tts + tts_ms + 2000)`, wenn TTS vorhanden ist; sonst `visual_ms`. Der Ausgang (7.1) endet genau bei `visible_ms`, bei einem vorzeitigen Ende (7.5) an dessen Ende.
- `tts_ms` aus der R2-Objektgröße (MP3, 24 kHz, 32 kbps): `bytes * 8 / 32000 * 1000`.
- Deadline je Alert: `deadline_ms = min(60000, max(visual_ms, media_ms) + tts_ms + 2000)`. Bei `duration.exact` (7.1) ist `deadline_ms = min(60000, visible_ms + 4000)`: die sichtbare Länge einschließlich TTS-Vorlauf, 2 s Startreserve und 2 s wie sonst. Das Overlay zählt `deadline_ms` ab `started` und bricht Medien danach selbst ab; der Server hält den Halter bis `deadline_ms + 3 s` (5.2).
- **Ablauf nach der Stimme:** Hat die Szene eine Stimme und mindestens eine sichtbare Ebene mit `start` oder `end` (7.1), rechnet `voiceOrderLengths` (`src/shared/voice-order.ts`) die Länge: `visible_ms = max(min_visible_ms, voice_end_ms + rest_ms)`, höchstens 58 s, mit Startreserve 56 s. `voice_end_ms` ist `t_tts + tts_ms`. `rest_ms` ist die Länge der späten Ebenen nach der Dauer-Einstellung; ohne späte Ebenen 2 s Nachlauf, und wenn alle Ebenen mit der Stimme enden, deren längste Ausgangsanimation. `min_visible_ms` ist die Länge, die sofort startende Ebenen unabhängig von der Stimme brauchen; bei fester Dauer mit späten Ebenen ist sie 0. Bleibt nach der Stimme weniger als 1 s, entfallen die späten Ebenen. Eine Startreserve lösen nur sofort startende Videos aus.
- **Frist mit Ablauf:** Startreserve + spätestes reguläres Ende + 2 s, höchstens 60 s. Das späteste Ende rechnet 2 s für eine hängende Stimme oder ein langsam ladendes spätes Video ein. Ohne diese Felder bleiben Länge und Frist, wie oben beschrieben.
- **Ablauf mit `tts.order`:** Hat die Szene mindestens ein Audio, legt `voicePartsTiming` (`src/shared/voice-parts-plan.ts`) den Zeitplan an. Plan und Overlay folgen denselben Schrittregeln (`src/shared/voice-parts-run.ts`): Teile davor laufen zuerst und halten das Video zurück; ein Teil „zum“ beginnt frühestens mit dem Start, ein Teil „nach“ frühestens mit dem Ende des Videos, beide nach dem vorigen Teil; der erste wartet außerdem `min(sound_ms, 4000)` ab. „Das Video“ sind alle Video-Ebenen und die Ebene mit der Medienliste; sein Ende bestimmt der gewählte Eintrag, sonst das zuletzt endende Video, höchstens die Obergrenze der Dauer-Einstellung. Ohne Video folgen die Teile direkt aufeinander. Andere Ebenen mit `start` oder `end` setzen nach dem letzten gesprochenen Teil ein, bei letzter möglicher Stelle „nach“ frühestens am Ende des Videos.
- **Ende mit `tts.order`:** das Späteste aus letztem Teil + 2 s, Start des Videos + geplanter Länge, Einsatz der anderen Ebenen + deren Länge oder Ausgang und der Mindestlänge der übrigen Ebenen. Zeigt die Szene die Ebene mit der Medienliste, zählt auch für diese Mindestlänge und für `visual_ms` unter den Videos allein der gewählte Eintrag. Enden alle Ebenen mit der Stimme, zählt nur ihre längste Ausgangsanimation. Das echte Ende des Videos verlängert den Alert nur, solange noch ein Teil oder eine Ebene darauf wartet. Spätestens 58 s nach dem Empfang ist Schluss, geplant wird mit 56 s bei Startreserve; was dann läuft, wird abgeschnitten, und der Alert meldet `ok`. `deadline_ms` ist immer 60000. Die Startreserve gilt, sobald die Szene ein Video zeigt und kein Teil davor steht, auch ohne `exact`.
- **60 s Bühnenbelegung:** 60 s begrenzen die gesamte Belegung ab Empfang. Ohne `exact` rechnet `media_ms` mit den gespeicherten Dateilängen, auch bei zugeschnittenen Videos: Ein Zuschnitt verkürzt diese Frist nie, ein Sound ohne gespeicherte Länge behält sein Budget. Hat ein Video der Szene einen Start im Zuschnitt, bekommt die Szene auch ohne `exact` die Startreserve (`start_wait_ms`); die sichtbare Länge ist dann auf 56 s begrenzt, die Frist um die Reserve länger und mindestens `visible_ms + start_wait_ms + 2000` wie bei `exact`, weil die Frist ab Empfang zählt, das reguläre Ende aber ab dem Start der Uhr (höchstens 60 s), und `audio_end_ms` (gleich `visible_ms`) beendet Sound und TTS spätestens dort, damit der Alert regulär endet statt mit `timeout`. Die Warteschlangenfrist (120 s ab Empfang) bleibt unverändert.
- **Start und Sound-Ende bei `exact`:** Enthält die Szene ein Video (`scene.start_wait_ms`, 2000), wartet das Overlay hinter unsichtbarer Leinwand, bis alle Videos an ihrer Startposition abspielbar sind oder fehlerhaft melden (7.5), höchstens `start_wait_ms`. Dann beginnen Uhr, Eingangsanimationen, Sound, Video und TTS gemeinsam, und erst jetzt meldet das Overlay `started`. Der Frist-Timer (`deadline_ms`) läuft schon ab Empfang. Beim Wiederverbinden meldet es `started` nur für bereits begonnene Wiedergaben; reißt die Verbindung in der Wartephase ab, verwirft das Overlay den Alert, und er kommt nicht noch einmal. Ohne `start_wait_ms` startet das Overlay wie bisher beim Empfang. Der feste Sound hat bei `exact` die Abspiellänge `scene.sound.ms` (gleich `visible_ms`); sein Abschneiden zählt als normales Ende, nicht als Fehler.
- Zustandsübergänge: Tabelle in 5.2 (`queued -> playing/prep -> playing/sent -> done | failed | expired`).

### 7.5 Alert-Box `/o/<token>` und `/s/<token>`

- Das URL-Token trägt Kanal-ID, Rolle und Generation: `<broadcaster_id>.<role><gen>.<mac>`, `role` ist `o` oder `g`; `mac = HMAC(LINK_KEY, "link1|id|role|gen")`. Der Worker validiert es vor jedem Channel-DO-Zugriff; das DO verwirft eine veraltete Generation. Besitzer und Super-Admin können je Rolle rotieren; Manager dürfen Links ansehen, aber nicht rotieren. Eine Rotation von `o` schließt nur die Seiten der ersten Szene.
- Jede weitere Szene hat `/s/<token>`: `<broadcaster_id>.s<link_id>.<mac>`, `mac = HMAC(LINK_KEY, "link1|id|s|link_id")`, `link_id` sind 128 zufällige Bit aus der Zeile der Szene. Das DO prüft, ob es die Kennung gibt. Die Seite ist dieselbe wie unter `/o/`.
- Medien liegen kanalbezogen unter `c/<broadcaster_id>/media/<uuid>` oder `tts/<broadcaster_id>/<sha256>.mp3`; Overlay-Zugriff prüft Token-Kanal gegen Schlüsselpräfix. `default/*` bleibt gemeinsam.
- Eine **Szenen-Leinwand**: Eine Seite rendert Alerts in der Größe ihrer Szene; die erste Szene hat die aus `config.alert_box`, jede weitere `w` und `h` ihrer Zeile. In einer weiteren Szene trägt jeder Alert `scene.place`: den Platz der Szene, sonst den aus `frame`, ohne `frame` links oben über die volle Breite. Für die erste Szene gilt: Ohne `alert.doc.frame` füllt der Alert die ganze Szene, exakt wie bisher. Mit `frame` rendert die Szene den Rahmen in dessen Pixelmaßen und setzt ihn anhand von `scene.place` in die OBS-Browserquelle. Die Quelle selbst bleibt transparent und wird als **eine Szene** in OBS (oder SA/SE) angelegt und dort positioniert und skaliert.
- **Vorbereitete Alerts und ein neuer Platz:** Vor dem Senden liest der Server den Alert und die Größe der Szene frisch. Unterscheidet sich das Dokument nur in `frame`, gilt der neue Rahmen; wurden auch Ebenen geändert, spielt der Alert wie vorbereitet.
- **Widgets** liegen in einer eigenen Schicht in der Größe der Szene, über dem Topfi-Widget und unter den Alerts. Ein Widget steht dort, wo ein Alert mit denselben `x`, `y`, `sw` stünde, gerechnet mit den Maßen seiner Art (`src/shared/widget-render.ts`). Mit `hide_at` entfernt die Seite es auch ohne Verbindung, und dort laufen auch Wechsel und Zeitplan weiter. Ein Zeitgeber für alle Widgets wartet auf das Nächste, höchstens eine Stunde (`setTimeout` feuert jenseits von 2^31−1 ms sofort). Die Seitenuhr zählt ab der Zeit, zu der der Server die Seite gebaut hat; liegt sie hinter dem `now` einer Nachricht `widgets`, etwa nach einem Ruhezustand des Rechners, stellt die Seite sie darauf vor, nie zurück. Schließt der Server den Socket, weil der Link neu erzeugt oder der Kanal gesperrt wurde, leert sie die Schicht und verbindet sich nicht mehr. Geschieht das, während sie getrennt ist, erfährt sie es durch Nachfragen: Nach jedem fünften gescheiterten Verbindungsversuch in Folge ruft sie ihre eigene Adresse ab, und ein `404` leert die Schicht. Bei jeder anderen Antwort und ohne Netz bleiben die Widgets stehen. Nur der erste dieser Abrufe kann mehr bewirken, und nur, wenn sich die Seite nicht schon in den letzten 5 Minuten neu geladen hat, ohne danach 20 Sekunden stabil verbunden gewesen zu sein: Bei `404` verbindet sie sich nicht mehr, bei `200` lädt sie neu. In allen anderen Fällen versucht sie es weiter, auch nach einem `404`; gelingt es, etwa nach dem Ende einer Sperre, nennt die Antwort auf `hello` die dann eingeblendeten Widgets.
- **Fremde Seiten:** Jedes Widget `web_page` ist eine Hülle in Größe und Platz wie jedes Widget, darin ein iframe mit `sandbox="allow-scripts allow-same-origin"`, `allow="autoplay"` und `referrerpolicy="no-referrer"`, ohne `name` und `title`. Hülle mit gleicher `id`, Adresse und `since` bleibt stehen und wird nie neu eingehängt; die Reihenfolge kommt aus `z-index`. Keinen Rahmen gibt es ohne `https`-Adresse, ohne `since`, mit Topfis Herkunft (in der Topfi-Szene) und bei zu hohen Seitenberechtigungen in OBS. Das Dashboard zeichnet nie einen.
- **CSP, Rahmen:** `/o/` und `/s/` erlauben `frame-src https:`, mit Topfi zusätzlich dessen Herkunft. Jede HTML-Seite von Alertwerk, auch die Goal-Seite, trägt `frame-ancestors 'none'`. Die CSP des Dashboards nennt kein `frame-src`.
- **CSP, Bilder:** `img-src` der Alert-Box erlaubt `'self'`, `data:`, `https://static-cdn.jtvnw.net` und `https://cdn.7tv.app` (Emotes in Hot Words). Die Dashboard-CSP nennt 7TV nicht.
- **Seitenverhältnis (Größe der Szene, unter „Szenen“)**: Voreinstellungen 16:9 (1920×1080, Standard), 4:1 (1600×400), 3:1 (1500×500), 1:1 (1080×1080), 9:16 (1080×1920) oder benutzerdefiniert W×H (je 200..4096). Die Einstellungsseite zeigt zu jeder Wahl die **passende OBS-Quellgröße** (die W×H-Werte, kopierbar). Das ersetzt das frühere adaptive breit/hoch-Layout vollständig.
- Die Seite baut eine Szenen-Leinwand `W×H px` und passt sie zentriert in den Browser-Viewport ein. `#canvas` liegt mit `left:0; top:0; transform-origin:0 0`; bei Vollbild-Alerts entspricht der Fit der bisherigen zentrierten Skalierung. Bei gesetztem `place` wird der Rahmen relativ zur eingepassten Szene positioniert und proportional skaliert. Ebenen sind absolut positioniert in %, Schriftgröße `size_pct` bezieht sich auf die jeweilige Alert-Leinwandhöhe (keine Mindestschrift). Überstehende Ebenen werden am Alert-Rahmen abgeschnitten (`overflow:hidden`); Slide-Animationen starten damit an der Rahmenkante.
- `config.scene_bg` ist nur für die Szenen- und Rahmenvorschau im Editor bestimmt und wird nicht vom Live-Overlay gelesen oder über WebSocket übertragen. Fehlendes Feld bedeutet Schachbrett im Editor.
- **Renderer** in `src/stage.ts` (reine DOM-Funktion `renderScene(canvasEl, scene, clock)`): wird von der Alert-Box **und** der Vorschau im Editor benutzt, damit Vorschau und Stream identisch sind. Video/Bild mit `object-fit`; Text ausschließlich über `textContent`; Avatar als `<img referrerpolicy="no-referrer">` nur von der erlaubten Twitch-CDN-Domain (serverseitig geprüft); Animationen über Timer, `requestAnimationFrame()` und CSS-Transitions mit `delay_ms` ab Wiedergabebeginn. Fehlende Medien lassen die Ebene aus, brechen den Alert nie ab.
- **Zugeschnittene Videos im Renderer:** Trägt eine Video-Ebene `media.trim`, markiert `renderScene` das `<video>` mit `data-trim-start-ms`, `data-trim-end-ms` (fehlt bei offenem Ende) und `data-trim-loop`; `readVideoTrim` liest genau diese Attribute zurück. Das native `loop` ist dann aus, ein Wächter am Element liest die Attribute bei jedem Aufruf neu: bildgenau über `requestVideoFrameCallback`, sonst über `timeupdate`. Den Abstand zum nächsten Bild schätzt er nur aus aufeinanderfolgenden Stellen während der Wiedergabe; ein Sprung, `pause` und `play` beginnen die Reihe neu, eine angesprungene Stelle (Scrubbing) prüft er so, wie sie ist. Am Ende des Ausschnitts oder bei `ended` springt er mit „Video wiederholen“ an den Start zurück, sonst hält er auf dem letzten Bild und meldet am Element das Ereignis `aw-clip-end` (ebenso, wenn er einen Ausschnitt als leer erkennt); das Dateiende zählt als Ende eines offenen oder zu langen Ausschnitts. Kommt die Meldung erst, wenn schon ein Bild hinter dem Ende zu sehen ist, verbirgt er das Video bis zum Ende des Sprungs; ein gehaltenes Video springt dazu auf ein Bild knapp vor dem Ende, das Standbild stammt also immer aus dem Ausschnitt. Ein neues Element springt sofort an den Start und nach den Metadaten einmal nach, ein wiederverwendetes (Editor, Vorschauen) nur bei geändertem Start und angehaltenem Video, ein entfernter Zuschnitt gilt dabei als Start 0; die Stelle des Abspielkopfs und das Standbild setzt danach die Vorschau (8.2). Bis das Video an seinem Start steht, ist es unsichtbar. Der Start bleibt die Untergrenze: Steht das Video davor, etwa weil `play()` ein beendetes Video bei 0 neu beginnt, ist es wieder unsichtbar, und ein laufendes springt an den Start zurück. So ist nie ein Bild außerhalb des Ausschnitts zu sehen. Liegt der Start am oder hinter dem Dateiende, bekommt das Element `data-trim-error="empty"`, bleibt unsichtbar und spielt nicht, die übrige Szene läuft regulär zu Ende. Die Startregel `videoStartReady` (abspielbar, kein Sprung läuft, an der Startposition; Fehler und leerer Ausschnitt gelten als bereit) teilen Overlay und Editor-Vorschau. Das Overlay beginnt Uhr, Sound und TTS erst, wenn alle Videos danach bereit sind, spätestens nach `start_wait_ms`; ein Video, das dann noch springt, erscheint, sobald es seinen Start erreicht. `audio_end_ms` beendet Sound und TTS spätestens dort als reguläres Ende. Bei `end_uncertain` endet die sichtbare Phase vorzeitig, wenn alle in `early_end.layers` genannten Videos ihren Ausschnitt beendet haben (`aw-clip-end`, an der Schnittkante oder am Dateiende) oder nicht spielen können (Ladefehler, leerer Ausschnitt; geprüft bei jeder dieser Meldungen und einmal beim Start der Uhr): ein Ausblendfenster nach dem letzten dieser Enden, frühestens bei `early_end.min_ms` und nie nach `visible_ms`. Der Ausgang läuft dann wie regulär im Ausblendfenster vor diesem Ende, in seiner vollen Länge; der Sound endet mit der sichtbaren Phase, ein TTS behält seinen Nachlauf, und das Overlay meldet danach `done` mit `ok`, innerhalb der Frist. Liegt das letzte Ende schon im regulären Ausblendfenster, bleibt es beim regulären Ende. Andere Video-Ebenen beenden nichts. Fehlt `early_end`, ist eine genannte Ebene nicht zu sehen oder wird sie wiederholt, endet die sichtbare Phase nie vorzeitig. Ohne `media.trim` und ohne die neuen Szenenfelder bleibt alles wie zuvor.
- **Ablauf nach der Stimme im Overlay:** Trägt die Szene `after_voice` (7.6), lädt das Overlay die Stimme schon beim Empfang und schließt sie genau einmal ab: gesprochen (zu Ende, Fehler nach dem Beginn, 2 s nach `voice_end_ms` noch nicht zu Ende) oder ausgefallen (lädt nicht, 2 s nach dem geplanten Beginn nicht zu hören). Wurde gesprochen, beginnt sofort der Ausgang der Ebenen mit `end: "with_voice"`; sonst bleiben sie bis zum Schluss. Späte Ebenen sind bis zum Übergang unsichtbar, ihre Videos stumm und angehalten am Startpunkt. Der Übergang folgt auf den Abschluss, sobald ihre Videos bereit sind, höchstens 2 s später. Erst dort legt das Overlay das Ende fest, immer innerhalb von 58 s ab Empfang: Die späten Ebenen behalten ihre volle Länge, auch wenn die Stimme kürzer oder länger läuft als berechnet. Ein regulär beendeter Alert meldet `done` mit `ok`, auch nach einem Ausfall der Stimme.
- **Ansage und Nachricht im Overlay:** Trägt die Szene `voice_order` (7.6), lädt das Overlay alle Audios beim Empfang; das erste spielt es aus `scene.tts.url`, weitere aus `parts[].url`. Maßgeblich sind die tatsächlichen Enden von Video und Audios, die geplanten Zeiten sichern nur ab. Nach seinem Ende steht das letzte Bild des Videos stumm bis zum Schluss, ein wiederholtes Video läuft stumm weiter. **Störungen:** Meldet das Video einen Fehler, darf es nicht abspielen oder ist sein Ausschnitt leer, gilt es sofort als zu Ende; ebenso, wenn es 2 s nach seinem Start nicht läuft oder 2 s über sein erwartetes Ende hängt. Folgt dann noch ein Teil „nach“, bleibt ein Video, das nie lief, verborgen. Ein Audio, das nicht lädt, nicht binnen 2 s beginnt oder 2 s über seine Länge hängt, gilt als erledigt, der nächste Schritt folgt. Ein Ausfall verkürzt den Alert nicht unter die geplante Videolänge. War kein Teil zu hören, bleiben Ebenen mit `end: "with_voice"` bis zum Schluss.
- Schriften: selbst gehostet unter `assets/fonts/`, erlaubt sind die Familien aus `src/shared/compose.ts`; die Schriftliste des Editors ist genau diese.
- **Vorladen** (begrenzt): beim `hello` sendet der Server `{t:"prefetch", urls:[...]}` nur mit den Medien der Alerts, die von **aktivierten Regeln** referenziert werden, höchstens 10 Dateien und 40 MB zusammen (kleinste zuerst); die übrige Bibliothek wird nie vorab geladen. Das Overlay lädt in den HTTP-Cache (`fetch(..., {cache:"force-cache"})`; `Cache-Control: private, max-age=604800`). TTS-Clips werden nicht vorab geladen. Der Server sendet `{t:"prefetch", media:[{url, kind, full?}]}` für den nächsten wartenden Alert an jede Zielseite, mit dem Medien-Token ihrer Szene. Der nächste ist das erste wartende Ereignis, das nicht verfiele, käme es jetzt an die Reihe; geprüft werden höchstens zehn (`prefetchIfDue`, angestoßen vom Scheduler und nach dem Abschluss einer Wiedergabe, nie vom Webhook-Pfad): zuerst den Eintrag, den der Alert danach spielt (hat das Ereignis schon eine Wahl, dieser; sonst wird `media_next_id` festgelegt), dann übrige Ebenen und den festen Sound, nie die ganze Liste. `full: true` kennzeichnet ein Video, das ganz geladen wird statt nur seine Metadaten; das gilt für den gewählten Eintrag, solange Topfi das Ereignis nicht übernehmen kann. Hat dieses Video einen Start im Zuschnitt und melden alle Ziele `trim`, trägt es `start_ms`, und das Overlay puffert ab dieser Stelle. Die Wahl geschieht einmal für alle Seiten. Je Stand der Warteschlange wird an jede Seite höchstens einmal vorgeladen, auch wenn der Versuch scheitert; zum Stand gehört der Startpunkt des gewählten Eintrags, ein geänderter Start lädt ihn also genau einmal neu.
- WebM ist das einzige Format mit Alpha-Kanal; die Medienbibliothek zeigt bei MP4 den Hinweis "Kein Alpha".
- Reconnect: Backoff 750 ms bis 30000 ms (verdoppeln, plus Zufallsanteil); der Server stellt einen offenen `queued`-Alert beim `hello` zu (5.2).
- Autoplay: OBS-CEF spielt Medien ohne Geste; E2E-Chromium mit `--autoplay-policy=no-user-gesture-required`. `speechSynthesis` wird nicht benutzt.

### 7.6 WebSocket-Protokoll (`src/shared/types.ts`)

Upgrade `GET /ws` mit `Sec-WebSocket-Protocol: alertwerk.v1, tok.<TOKEN>`; der Worker prüft signiertes Link-Token und Generation, bevor er das numerisch benannte Channel-DO öffnet. `r=overlay|goal` muss zur Token-Rolle passen (`overlay`: `o` oder `s`; `goal`: `g`; sonst 404), bei `goal` zusätzlich `c=<counter>`. Die Szene eines Sockets (`overlay` im Attachment, ohne Angabe `main`) folgt allein aus dem geprüften Token. Eine Rolle kann nie die Nachrichten einer anderen senden: das DO verwirft und schließt Sockets, die Nachrichten ihrer Rolle fremder Typen senden. `topfi_msg` zählt nur vom Besitzer-Socket, der Seite der Topfi-Szene; von anderen Seiten wird es verworfen. Hibernation: `ctx.acceptWebSocket(ws, [role])`, `serializeAttachment({role, helloAt, ownerGen, caps?, overlay?})`, Ping/Pong über `setWebSocketAutoResponse`.

Overlay -> Server: `{t:"hello", v:1, w, h, caps?}`, `{t:"started", id, delivery_id}`, `{t:"done", id, delivery_id, reason:"ok"|"error"|"timeout"|"stopped"}`, `{t:"fx_result", id, ok, error?}`.
`caps` nennt Fähigkeiten der Overlay-Seite: höchstens 12 Einträge (heute sendet eine Seite höchstens 8) aus Kleinbuchstaben und `_`, je höchstens 16 Zeichen, andere Form schließt den Socket mit `foreign_message`. Bekannt sind `trim` (spielt zugeschnittene Videos), `after_voice` (hält den Ablauf nach der Stimme ein), `voice_parts` (spielt `voice_order`), `widgets` (zeigt Widgets), `text_image` (zeigt die Art „Text und Bild“), `web_page` oder `web_page_denied` (zeigt fremde Seiten bzw. kennt die Art, darf sie aber nicht zeigen), `volume` (wendet die Lautstärke einzelner Videos an) und `obs` (kann die Szene in OBS wechseln, ihre Adresse trägt `#obs=…`); unbekannte Einträge werden ignoriert, ein `hello` ohne `caps` bleibt gültig und `v` bleibt 1. Der Server hält die bekannten Einträge im Hibernation-Attachment des Sockets. Eine Seite ohne `trim` wird weder zum Neuladen gezwungen noch geschlossen: Sie bekommt alles ungeschnitten. Gebaut wird je Zustellung einmal, mit `trim` und `voice_parts` nur, wenn alle Ziele sie melden. `GET /status` meldet in `overlay_socket` zusätzlich `trim_outdated`: die Seite irgendeiner Szene ohne `trim`, solange mindestens ein Video des Kanals zugeschnitten ist, `volume_outdated`: die Seite irgendeiner Szene ohne `volume`, solange mindestens ein Video des Kanals eine eigene Lautstärke hat, und `order_outdated`: eine solche Seite ohne `after_voice`, solange mindestens ein Alert eine Ebene mit `start` oder `end` hat, oder ohne `voice_parts`, solange ein Alert `tts.order` trägt; Alerts mit ausgeschalteter Sprachausgabe zählen nicht. Mit und ohne `after_voice` bekommt die Seite dieselbe Szene; ohne ignoriert sie den Block und spielt alle Ebenen ab Beginn. Für eine Seite ohne `voice_parts` baut der Server den Alert dagegen wie ohne `tts.order`, mit einem Audio am Anfang. Kann beim Senden ein Ziel die schon vorbereiteten Sprachteile nicht, oder ist kein reserviertes Ziel mehr da, geht das Ereignis mit `owner_changed` zurück in die Warteschlange und wird neu gebaut; sonst geht es an alle Ziele, die es dann gibt. Vor jedem fremden Rahmen fragt die Seite in OBS einmal beim Start `window.obsstudio.getControlLevel`: Nur 0 und 1 ergeben `web_page`; 2 bis 5, keine Zahl, eine fehlende oder werfende Funktion und 2 s ohne Antwort ergeben `web_page_denied`, auch für spätere Verbindungen. So lange wartet das erste `hello`; ohne `window.obsstudio` geht es sofort hinaus. Die Goal-Seite sendet keine `caps`.
Server -> Overlay: `{t:"alert", id, delivery_id, deadline_ms, scene}` mit
```
scene = { canvas:{w,h}, place?:{scene:{w,h},x,y,sw}, state:"normal"|"neutral", visual_ms, visible_ms, volume,
          sound:{url, ms?}|null, tts:{url, start_ms, ms}|null, start_wait_ms?, audio_end_ms?, end_uncertain?:true,
          early_end?:{layers:[layer_id], min_ms},  // nur mit end_uncertain (7.1, 7.5)
          after_voice?:{voice_end_ms, wait_ms, min_visible_ms, rest_ms},  // Ablauf nach der Stimme (7.4)
          voice_order?:{ parts:[{url, ms, at:"before"|"with"|"after"}],  // Ansage und Nachricht (7.4), in Abspielreihenfolge
                         plan:{first_ms, sound_wait_ms, wait_ms, last_at, min_visible_ms, late_ms,
                               video:{layers:[layer_id], ends:[{id, ms|null, by:"clip"|"time"}], ms, cap_ms}|null} },
          layers:[ { id, type, x, y, w, h, z, fit, opacity, enter, exit, start?, end?,
                     media:{url,kind,trim?:{start_ms,end_ms}}|null,  // video/image; trim nur an Videos
                     text?:string, inserted?:{color, ranges:[[start,end]]},  // UTF-16-Stellen in text, nur mit value_color
                     style?:{font,weight,size_pct,color,stroke,shadow,align,valign,max_lines,bg},
                     fx?:{type:"shiny",color,period_ms,direction}|{type:"split"|"decrypt",duration_ms,direction}|{type:"wave",amplitude_em,period_ms,direction}|{type:"aurora",color_a,color_b,period_ms,direction}|{type:"particles",color,count,period_ms,direction},
                     avatar_url?:string, shape?:string, audio?:bool, loop?:bool,  // avatar/video
                     speaking?:{style,color} } ] }      // nur sichtbare Ebenen des Zustands, Platzhalter aufgelöst
```
`sound.ms` (Abspiellänge des Sounds) steht nur bei `duration.exact`. `start_wait_ms` (gemeinsamer Start nach Ladewartezeit, 7.4) steht bei `duration.exact`, wenn die Szene ein Video enthält, immer, wenn ein Video der Szene einen Start im Zuschnitt hat, und bei `voice_order` wie in 7.4; `audio_end_ms` (7.4) nur im zweiten Fall ohne `exact` und in jeder Szene mit `after_voice` oder `voice_order` ohne `exact`. Dort gleicht es `visible_ms` und gilt nur für Seiten, die den Block nicht kennen. Mit `after_voice` gibt es weder `end_uncertain` noch `early_end`; ohne Stimme fehlen der Block und die Felder `start` und `end`. Ältere Overlay-Seiten ignorieren diese Felder bis zum Neuladen der OBS-Quelle und spielen dann wie bisher. Die Szene enthält nie eine `media_list`: die Wahl ist bereits angewendet.
**`inserted`:** steht nur an Text-Ebenen mit `value_color`, in denen etwas eingesetzt ist. `text` bleibt immer der ganze Text; eine Seite, die das Feld nicht kennt, zeigt ihn bis zum Neuladen der OBS-Quelle einfarbig.
**`voice_order`:** Der Block steht nur in Szenen mit `tts.order` und mindestens einem Audio und schließt `after_voice`, `end_uncertain` und `early_end` aus. Ebenen „des Videos“ tragen dann weder `start` noch `end`. `scene.tts` bleibt mit dem ersten Teil und seinem geplanten Start gefüllt, bei einem Zuschnitt mit dem früheren der beiden Starts; danach spielen nur Seiten, die den Block nicht kennen. Kann ein Ziel `voice_parts` nicht, bekommt kein Ziel den Block, auch nicht beim Replay: Die Seiten spielen dann nur den ersten Teil. Vor einem Replay bekommen alle Sprachadressen das aktuelle Medien-Token.
**Zuschnitt in der Szene:** Nur wenn alle Ziele `trim` melden, bekommen sie die zugeschnittene Fassung: `media.trim` an den Video-Ebenen, Länge, Frist und Zeitwerte des Ausschnitts, `end_uncertain` und `early_end` (7.1). Sonst bekommen alle die Szene ungeschnitten in Dateilänge. Gespeichert wird je Ereignis nur die ungeschnittene Szene (`render.scene`, `render.deadline_ms`) und, wenn ein gezeigtes Video zugeschnitten ist, `render.trim = {layers:[{id, start_ms, end_ms, ms}], visual_ms, visible_ms, start_wait_ms, audio_end_ms, end_uncertain, early_end, deadline_ms}` (fehlende Angaben `null`; ein gespeicherter Stand ohne `early_end` gilt als `null` und endet nie vorzeitig). Mit Ablauf nach der Stimme kommt `after_voice` mit den Werten der zugeschnittenen Fassung dazu, mit `voice_order` stattdessen `voice_plan`: der Plan der zugeschnittenen Fassung ohne Adressen, die Teile stehen nur in `render.scene`. Ohne Ablauf fehlen beide Felder. Beim Senden erzeugt `applySceneTrim` (`src/shared/scene-trim.ts`) daraus die zugeschnittene Fassung; sie ist gleich der Szene, die direkt mit den Ausschnittlängen aufgelöst wird. Jede reguläre Zustellung ersetzt Szene, Frist und `render.trim` gemeinsam und löscht `render.trim` ohne Zuschnitt. Ein Replay baut nichts neu und entscheidet nach den Fähigkeiten der aktuellen Ziele. Medien, Länge, Zuschnitt und Fähigkeiten liest das DO in einem synchronen Abschnitt nach der letzten Halter- und Zielprüfung, unmittelbar vor dem Speichern und Senden: Ein Zuschnitt, der vorher gespeichert wird, gilt für diese Zustellung, einer danach für die nächste.
`scene.canvas` ist bei `frame` dessen Pixelgröße, sonst die Größe der ersten Szene. Für die erste Szene enthält `scene.place` deren unveränderte Größe und `x`, `y`, `sw` aus `frame`; fehlt es, füllt der Alert die Szene und folgt dem bisherigen Overlay-Pfad. Für eine weitere Szene steht `place` immer da, mit ihrer Größe und ihrem Platz (7.5).
`fx` ist nur bei sichtbaren Text- und Formebenen vorhanden und wird nach Zustandsfilterung und Textauflösung angefügt. Neutrale Szenen können daher Aurora oder Partikel enthalten, ohne private Text- oder Avatar-Daten mitzusenden. Ältere Overlay-Seiten ignorieren `fx` und rendern die vorhandenen Text- und Formfelder.
`{t:"stop", delivery_id}` (Abbruch: Medien anhalten, `done reason:"stopped"`; der Server sendet es nur an einen Socket, dessen `started` zu spät kommt, 5.2), `{t:"mirror", ...}` (Nicht-Besitzer, gleiche Szene nur zur Anzeige), `{t:"obs", id, scene, return_scene, after_ms}`, `{t:"prefetch", media:[{url, kind, full?, start_ms?}]}`.
Der aktuelle Besitzer erhält zusätzlich `{t:"topfi_config", version, src, scene:{w,h}}` mit der Größe der Topfi-Szene: `src` ist die vollständige Topfi-Widget-URL samt Fragment, oder `null`, wenn die Delegation aus ist oder Zugangsdaten fehlen. Dieses `null` geht nach dem Ausschalten und Entfernen an alle offenen Overlays, denn jedes kann das Widget beim Laden eingebettet haben, und Topfi bedient nur eines. Direkt davor erhält jedes dieser Overlays den Bühnenstand (`stage_expect` oder `stage_clear`), damit auch ein Overlay ohne Bühnenbesitz einen laufenden Auftrag zu Ende sprechen lässt; `stage_clear` geht immer an alle offenen Overlays, spätestens die Bühnenfrist beendet den Aufschub im Overlay selbst. Seiten anderer Szenen bekommen `stage_clear` und `src: null` auch ohne Ausschalten (6.2). Diese URL mit Widget-Schlüssel darf ausschließlich an den authentifizierten Overlay-Besitzer gesendet werden, niemals an Goal-Sockets oder das Dashboard. `version` steigt bei Credential-, Embed- oder Szenengrößen-Änderungen und beim Ein- und Ausschalten der Delegation; ein neuer Besitzer erhält stets den aktuellen Stand. Bei jeder erneuten Besitzerwahl nach einer Änderung der Heartbeat-Frische sendet das DO ebenfalls den Zustand und die aktuelle Konfiguration an den neuen Besitzer. Das Overlay setzt `src` nur bei einer Änderung, aktualisiert die Szenegeometrie und den Relay-Origin gemeinsam. Weicht die neue Origin von der beim Rendern gesetzten ab, lädt das Overlay erst neu, wenn lokale Wiedergabe, Topfi-Auftrag und OBS-`return_scene`-Aktion abgeschlossen sind; kehrt eine neuere Konfiguration davor zur bisherigen Origin zurück, wird nur dieser CSP-bedingte Reload aufgehoben.
Server -> Overlay, an **jedes** offene Overlay mit `widgets`, nicht nur an die Seite, die Alerts bekommt: `{t:"widgets", now, scene:{w,h}, items:[{id, kind, v, name, place:{x,y,sw}, shown_at, hide_at, settings, data}]}` nennt die in der Szene der Seite eingeblendeten Widgets, mit Größe und Plätzen dieser Szene, und ersetzt die ganze Schicht (`now`: Serverzeit beim Senden; `shown_at`: Beginn des Laufs). `{t:"widget_data", id, data}` nennt nur den Stand eines davon und geht nur an Seiten der Szenen, in denen es eingeblendet ist. `widgets` geht nach jedem `hello` (auch leer) und sobald sich ändert, was angezeigt wird: Ein- und Ausblenden, Ablauf von `hide_at`, Ändern oder Löschen eines eingeblendeten Widgets, neue Szenengröße, geänderte Sperrbegriffe, die ersetzte Datei eines gezeigten Bilds, Import und Zurückholen. `settings` enthält nur, was die Anzeige braucht, und `data` ist, was die Art aus ihrem gespeicherten Stand ableitet, nie dieser selbst. Bei Hot Words ist es `{persons, rows:[{label, emote_id|null, seventv?:{id, animated}, n}], fixed?}` (`fixed`: feste Antworten, auch Zeilen mit 0); `widget_data` folgt dort den Zählungen und Rücknahmen, höchstens einmal je Sekunde und nur, wenn sich daran etwas ändert. Bei Text und Bild ist `data` `{media: {<media_id>: url}}` mit Adressen samt Medien-Token der Szene; für ein Bild, das fehlt, fehlt der Schlüssel. Bei einer fremden Seite ist `data` `{address, since}`: `since` sagt, seit wann das Widget in dieser Szene zu sehen ist, und wächst bei jedem neuen Einblenden. Solche Einträge gehen nur an Seiten, deren `caps` `web_page` nennen; alle anderen Einträge sind für jede Seite gleich. `widget_data` gibt es für diese Art nicht. Vor dem Senden prüft der Server die Herkunft noch einmal gegen `TOPFI_ALLOWED_ORIGINS`; gesperrt fehlt der Eintrag. Eine unbekannte Art oder eine höhere `v` lässt die Seite aus. Ein Widget löst keine Besitzer- oder Ack-Regel aus; an einer laufenden Wiedergabe ändert es nichts.
Server -> Goal: `{t:"counter", name, value, goal, label}` (beim `hello` sofort der Ist-Stand).
Overlay -> Server: zusätzlich zum Alert-Protokoll ein validiertes `{t:"topfi_msg", type:"ready"|"offline"|"accepted"|"speaking"|"done"|"discarded", job_id?, event_id?, duration_ms?, latest_end_at?, reason?, sent_to_widget?}` (7.7). Server -> Overlay: `{t:"stage_expect", event_id:string, job_id:string|null, deadline_at:number}` (aktiver Topfi-Auftrag; `job_id` wird nach der validierten HTTP-Antwort nachgereicht, `deadline_at` ist die Reservierungsfrist in Unix-Millisekunden; **bei jedem `hello` und Reconnect erneut gesendet**). Das Overlay gibt den Erwartungszustand bei `stage_clear` oder Ablauf der Frist frei und versucht dann vorgemerkte Reloads erneut. Der Server sendet außerdem `{t:"stage_clear"}`. Der Socket der Topfi-Szene trägt neben ihren Alerts den Erwartungszustand und das Topfi-Relais.

Ack-Regeln: `started`/`done` zählen nur mit der `delivery_id` der Zustellung, die vor deren Frist die Bühne hält, und nur für eine Zielszene (5.2); die Seitengeneration spielt dafür keine Rolle. Jede `reason` außer `ok` ist ein Fehler. Eine Quittung, die nicht passt, ändert nichts; geschlossen (`not_owner`) wird der Socket dafür nur, wenn er nicht die aktuelle Seite seiner Szene ist; ein `fx_result` schließt nie. Die Zustellung wird **vor** dem Senden persistiert.

### 7.7 Topfi-Widget im Alert-Overlay

- OBS benötigt für Topfi nur die Browserquelle der Topfi-Szene (`/o/<token>` oder `/s/<token>`). Der Worker prüft den MAC vor dem DO-Zugriff und rendert Topfi nur dort und nur, wenn der Kanal konfiguriert ist. Eine zweite Browserquelle oder ein Stage-Link ist nicht erforderlich.
- Das Topfi-iframe liegt als transparente Vollbildschicht in der Größe der Topfi-Szene (in der ersten `config.alert_box`, Standard 1920x1080) unter der Alert-Leinwand. Seine Platzierung und Größe verwenden dieselbe Szenengeometrie wie der Szeneneditor. Das iframe bleibt dauerhaft gerendert, hat `allow="autoplay"` und `referrerpolicy="no-referrer"`; es deckt lokale Alerts weder ab noch verschiebt es deren Darstellung.
- Nach einem gültigen Overlay-`hello`, bei jedem Besitzerwechsel einschließlich einer Wahl nach geänderter Heartbeat-Frische sowie nach Änderungen an Topfi-Zugangsdaten, Delegationsschalter, Embed-Einstellungen oder `alert_box`-Breite/Höhe sendet das DO `{t:"topfi_config", version, src, scene}` an den aktuellen Besitzer; ein `src: null` geht nach dem Ausschalten oder Entfernen an alle offenen Overlays und sonst an die Seiten anderer Szenen (6.2). Bei der Origin vom Rendern passt das Overlay iframe-`src`, Geometrie und Relay-Origin in place an; die Seite und laufende lokale Alerts bleiben erhalten. Für eine andere Origin lädt es vollständig neu; der CSP-bedingte Reload wartet, bis keine lokale Wiedergabe, kein Topfi-Auftrag und keine OBS-`return_scene`-Aktion mehr läuft. Die OBS-Aktion gilt ab dem Beginn der Szenenänderung als offen, damit auch die erste WebSocket-Verbindung und Bestätigung vor dem Rückkehr-Timer geschützt sind. Ändert eine neuere Konfiguration die Ziel-Origin zurück auf die vom Rendern, entfällt der vorgemerkte CSP-bedingte Reload.
- Der verschlüsselte Block enthält `{overlay_url, api_url, api_key}`. Der Worker prüft den HTTPS-Origin beider URLs gegen `TOPFI_ALLOWED_ORIGINS` mit exaktem Originvergleich. Alte `{origin,api_key,widget_key}`-Blöcke werden als `api_url = origin` und `overlay_url = origin + "/widget#key=" + widget_key` gelesen. Der gerenderte iframe-`src` startet mit `overlay_url`; `topfiX`, `topfiFuss`, `topfiGroesse`, `untertitel` und `sichtbar` werden im Fragment überschrieben, auch wenn sie in `overlay_url` fest eingetragen sind; alle anderen Parameter wie `key` bleiben erhalten. Die URL mit Fragment erscheint im initialen HTML des signierten Overlays und in versionierten `topfi_config`-Nachrichten ausschließlich an dessen authentifizierten Besitzer-Socket. Sie wird nicht geloggt und nicht als Klartext über die Dashboard-API zurückgegeben. CSP erlaubt in jeder Overlay-Seite `frame-src https:`, mit Topfi steht dessen Origin zusätzlich da. Weil Topfis iframe kein `sandbox` hat und sein Schlüssel im Fragment bei einer Weiterleitung mitginge, gilt als Auflage an Topfi: Die Overlay-Adresse leitet nie auf einen anderen Host um, und unter Topfis Host gibt es keine offene Weiterleitung. Nimmt Topfis Widget je Nachrichten an, muss es deren Herkunft prüfen, denn auch der Rahmen einer fremden Seite kann ihm welche schicken.
- **Lage im 1920×1080-Raster**: Das iframe hat Szenengröße, die Widget-Seite erwartet `topfiX`, `topfiFuss` und `topfiGroesse` aber im Raster 1920×1080 und skaliert selbst mit `min(Szenenbreite/1920, Szenenhöhe/1080)`. `topfiFrameSource` rechnet die Lage deshalb in Szenenpixel um, teilt sie durch diesen Faktor und rundet erst dann. Bei 1920×1080 und jeder anderen 16:9-Szene entsprechen die gesendeten Werte den gespeicherten Embed-Werten; bei flachen oder schmalen Szenen können sie weit über 1920 liegen. Umgerechnet wird nur an dieser Stelle; gespeicherte Werte, `scene_place` und Editor-Vorschau bleiben unverändert.
- **Sichtbarkeit der OBS-Quelle**: `visibilitychange` kommt beim Ausblenden in OBS zu spät. Das Overlay wertet deshalb `obsSourceVisibleChanged` (`detail.visible`) und `obsSourceActiveChanged` (`detail.active`) an seinem eigenen `window` aus und setzt im iframe-Fragment `sichtbar=0`, sobald eines davon falsch ist, sonst `sichtbar=1`. Ein noch nicht gemeldeter Wert gilt als wahr, außerhalb von OBS bleibt es also bei `1`. Geschrieben wird nur bei einer Änderung und sofort, auch während eines Topfi-Auftrags; es ändert sich nur das Fragment, das iframe lädt nicht neu. Voraussetzung ist, dass `overlay_url` die endgültige Adresse ist: Leitet sie weiter, lädt jede Fragment-Änderung das iframe neu, und das Overlay kann die Zieladresse des fremden Origins nicht lesen. Der Worker kennt den Zustand nicht und sendet immer `sichtbar=1`; das Overlay setzt seinen Stand in jede `topfi_config`-URL ein, auch in eine bis zum Auftragsende zurückgestellte. Lädt die Overlay-Seite selbst neu, gilt die Quelle bis zum nächsten Ereignis als sichtbar.
- Topfi ist ein fester Szeneninhalt und hat keinen löschbaren Eintrag in `config`. Die Einstellungs-API gibt zusätzlich die normierte Platzierung zurück: `scene_place = { scene:{w,h}, x, y, sw }`, wobei `x`, `y`, `sw` Prozentwerte wie bei `scene.place` sind. `PUT /api/c/:id/topfi` akzeptiert `scene_place` mit einem oder mehreren der Schlüssel `x`, `y`, `sw`; nicht übermittelte Koordinaten bleiben unverändert. `expected_scene_place` kann dazu die beim Beginn der Bearbeitung gelesenen drei Koordinaten enthalten. Weicht die gespeicherte Platzierung davon ab, antwortet der Worker mit `409 revision_conflict` und schreibt nichts. `scene_place:null` ist ungültig. Die UI kann `scene_place` lesen und schreiben, während Untertitel über `embed.subtitles` erhalten bleiben.
- Das Topfi-iframe wird nur bei aktiver Delegation gerendert. Schaltet jemand sie aus, verschwindet es aus dem offenen Overlay, bei einem laufenden Auftrag erst nach dessen Ende. Beim Wiedereinschalten entsteht es ohne Neuladen im selben Dokument, solange es die Origin vom Rendern ist.
- Fehlt die gespeicherte Topfi-Konfiguration oder ist sie nicht entschlüsselbar, bleibt die Alert-Leinwand unverändert und es wird kein Topfi-iframe gerendert; `/api/c/<id>/topfi/status` meldet "Topfi nicht eingerichtet".
- Topfis Widget sendet an das Elternfenster `postMessage`-Objekte `{source:"topfi", version:1, type, job_id?, event_id?, duration_ms?, latest_end_at?, reason?, sent_to_widget?}` mit `type` aus `ready`, `offline`, `accepted`, `speaking`, `done`, `discarded`. Das Widget akzeptiert selbst keine Nachrichten.
- **Strenge Prüfung** (Pflicht f) im `message`-Handler des Overlays, in dieser Reihenfolge, sonst verwerfen: (1) `event.origin` entspricht exakt dem für diesen Kanal gespeicherten, allowlist-geprüften Topfi-Origin (kein Wildcard, kein `startsWith`); (2) `event.source === iframe.contentWindow`; (3) `data.source === "topfi"`, `data.version === 1`, `type` aus der Aufzählung, Felder vom erwarteten Typ, **`sent_to_widget` bei `discarded` ein Boolean**; (4) bei `accepted`/`speaking`/`done`/`discarded`: `event_id` entspricht dem per `stage_expect` gemeldeten aktiven Auftrag, und `job_id` stimmt, sobald `stage_expect` ihn trägt. `ready` und `offline` (ohne Auftragsbezug) gehen nach (1) bis (3) durch.
- **Frühe Nachrichten**: Topfis Widget kann `accepted`/`speaking` melden, bevor die HTTP-Antwort mit der `job_id` bei Alertwerk angekommen ist. Das DO puffert diese Nachrichten (höchstens 20, höchstens 30 s, je `event_id`) und wertet sie erst aus, wenn ein validierter HTTP-Job `job_id` und `event_id` festgelegt hat und beide zur Nachricht passen. Bei einem als ungewiss markierten POST darf ein terminales `done` oder `discarded(sent_to_widget=false)` die Reservierung schon vorher freigeben (bei `discarded` mit Ersatz nach 6.2), wenn `event_id` zum Halter und `job_id` zum Topfi-ID-Muster passt; `accepted`, `speaking` und `discarded(true)` bleiben bis zur HTTP-Validierung ohne Wirkung.
- Das Overlay leitet validierte Nachrichten als `topfi_msg` über seinen Socket an das DO. Das DO prüft **erneut**, dass nur der aktuelle Overlay-Besitzer sendet, sowie `event_id` und `job_id` gegen den Halter (Zeile mit `deadline_at`), und wendet die Freigaberegel aus 6.2 an: `done` und `discarded` mit `sent_to_widget=false` geben frei, Letzteres reiht zugleich den Ersatz ein (6.2), `discarded` mit `true` nicht (erst `latest_end_at`), `speaking` verlängert nichts (Ende bleibt `latest_end_at`).
- Reconnect wie das Overlay (Backoff 750..30000 ms); `stage_expect` wird nach jedem `hello` erneut gesendet. Während das Overlay nicht verbunden ist, meldet Topfi `GET /api/v1/status` typischerweise `ready=false/no_widget`; dann spielen Alerts lokal.
- OBS-Ton in einem fremden iframe ohne Nutzergeste ist ungeprüft (Abschnitt 14).

---

## 8 Einstellungsseite

### 8.1 Informationsarchitektur und Layout

- Seite `/settings/<id>`, React-App in `src/dashboard/`. Design-System in [DESIGN.md](../../DESIGN.md): Farb-Tokens `--color-*` im Block `@theme static` in `app.css`, `--color-line` nie für Text. Schibsted Grotesk (UI), Commit Mono (Zahlen, Werte, Code), selbst gehostete WOFF2. Typskala 11/12/13/14/16/20/28 px, Abstände 4/8/12/16/24/32/48, Radius 4 (Controls), 8 (Dialoge/Toasts), 999 (Chips); Controls 32 px, Primärbutton 44 px; Bewegung nur Opacity (120/150/200 ms), `prefers-reduced-motion` schaltet sie ab; `color-scheme: dark`; Fokus 2 px Akzent mit 2 px Versatz.
- Navigation links 200 px, Formular mittig. Regeln, Topfi, Stimme und Verbindung/Status haben rechts eine Seitenspalte von 300 bis 360 px, jeder Bereich mit eigenem Inhalt: Regeln Vorschau und Test, Topfi die Szene mit dem Widget samt „In der Szene platzieren“, „Verbindung prüfen“ und letzte Delegation, Stimme „Vorhören“, Verbindung/Status OBS-Hilfe, Test, Warteschlange und letzter Alert. Ab 1280 px geht der Kopf des Bereichs (Überschrift, Unterzeile, bei Regeln die Ereignis-Reiter) über die volle Breite; darunter beginnen Inhalt und Spalte auf derselben Höhe und scrollen gemeinsam mit der Seite, ohne eigenen Scrollbereich der Spalte. Alerts, Szenen, Widgets, Event-Log, Listen, Zähler und Medien haben keine Spalte und nutzen die volle Breite; dort sind Textfelder höchstens 520 px, Zahlenfelder höchstens 160 px und Fließtext höchstens 57ch breit. Unter 1280 px wird die Navigation zu einer festen Leiste oben (horizontal scrollbar), und die Spalte steht unterhalb des Formulars als einklappbares Fach mit einer Aufklappzeile je Bereich. Zu Beginn ist nur die Spalte der Stimme offen. Jeder Bereich merkt sich bis zum Neuladen, was der Nutzer gewählt hat; umgeschaltet wird nur beim Überschreiten von 1280 px, nicht bei jeder Größenänderung. Im Bereich Alerts nimmt der Kompositions-Editor die ganze Breite ein.
- Navigation: acht Orte, **Live**, **Regeln**, **Szenen**, **Alerts**, **Widgets**, **Material**, **Kanal** und **Änderungen** (`src/dashboard/shell/views.ts`), jede Ansicht mit eigener Adresse im Fragment. „Szenen“ beginnt unter `#szenen` auf der Liste, `#szenen/<key>` öffnet den Editor einer Szene; `#alerts/szene` führt zur Liste.
- Explizites Speichern: feste Speicherleiste unten ("Speichern", "Verwerfen", Zustand "Ungespeicherte Änderungen"). Toasts in einer festen Region oben rechts (`role="status"`, 150 ms Opacity), Fehler als `role="alert"`.
- UI-Regel (global): nichts springt. Platz reservieren, Meldungen als Toast oder an fester Stelle, Overlay statt Einschub, Listen dürfen wachsen, Aktionen und Pagination stehen über oder in festem Kopf/Fuß der Liste. Nutzerausgelöste Änderungen an derselben Stelle sind erlaubt.
- Login über Twitch-OAuth; Mitglieder und Super-Admins erhalten eine zustandslose Session. `/channels` listet eigene und eingeladene Kanäle; nach dem Login führt ein einzelner aktiver Kanal ohne offene Einladungen direkt zu `/settings/<channel_id>`.
- Autorisierung: eingeladener Besitzer meldet sich mit dem Broadcaster-Konto an und durchläuft `/auth/authorize?c=<channel_id>`. Manager und Super-Admins benötigen keine Kanal-Scopes. Jeder API-Aufruf prüft Directory-Mitgliedschaft, Kanalstatus und Rolle.

### 8.2 Abschnitte

**Regeln**
- Oben Tabs je Event-Typ (alle Typen aus 1.2, jeder Tab zeigt Anzahl aktiver Regeln). Je Tab eine Liste mit Ziehgriff (`<button aria-label="Verschieben">`, zusätzlich "nach oben/unten"-Buttons für Tastatur, Neuordnung per `POST /api/c/<id>/rules/reorder`), Ein/Aus-Schalter, Name, **generiertem deutschem Satz** und Zeilenkennzeichen (Priorität hoch, Cooldown, Topfi). Die "Sonst"-Regel steht fix am Ende, ohne Ziehgriff, ohne Löschen.
- **Duplizieren:** Im Menü einer Regel unter „Bearbeiten“, nicht bei „Sonst“ und „Alle Verlängerungen“. Es öffnet eine Kopie als neue, nicht gespeicherte Regel mit dem Zusatz „(Kopie)“ im Namen. Kopiert wird, was der Editor zu der Regel zeigt, auch ein ungespeicherter Entwurf, samt Bedingungen, Tabelle „Video je Person“, Varianten, Zusatzaktionen, Cooldown, Haken für verschenkte Subs und Ein/Aus. Ist schon eine neue Regel begonnen, fragt das Dashboard wie bei einer Vorlage vor dem Ersetzen. „Speichern“ legt die Kopie direkt unter dem Original an; wurde es inzwischen gelöscht, steht sie dort, wo neue Regeln hinkommen.
- **Sub-Regeln für Geschenke:** Im Editor einer Sub-Regel steht der Haken „Gilt auch für verschenkte Subs“ (nicht bei „Alle Verlängerungen“). Gesetzt, erklärt ein Hinweis, dass `{event}` sich dem Ereignis anpasst und `{months}` leer ist; enthält die Regel eine Bedingung auf ein Feld, das es nur bei Subs gibt, warnt ein zweiter Hinweis, dass sie bei Geschenken nie zutrifft (Speichern bleibt möglich). Die Liste markiert solche Regeln mit „auch Geschenke“. Der Tab „Verschenkte Subs“ zeigt sie schreibgeschützt mit „aus Subs“ an der Stelle, an der ein Geschenk sie prüft (Reihenfolge nach 5.1, nicht sortierbar, „Öffnen →“ springt zur Sub-Regel); der Zähler am Tab zählt nur die eigenen Regeln. Persönliche Regeln tragen „Persönlich“; eine aktive Regel ohne Bedingungen darüber ergibt in jedem Reiter die Warnung „Wird nie erreicht, weil … darüber für alle gilt.“ (hat die verdeckte Regel selbst keine Bedingungen, mit dem Zusatz „Soll mal das eine, mal das andere laufen, nimm beide in eine gemeinsame Regel.“, im Sub-Reiter nur bei gleichem Haken; nicht bei „Sonst“). Im Sub-Reiter steht statt „nie erreicht“ der Hinweis „Greift nur noch bei verschenkten Subs, weil … darüber für alle Subs gilt.“, wenn die Regel den Haken hat, keine Sub-only-Bedingung trägt und in der Prüfreihenfolge der Geschenke nicht ebenfalls von einer Regel ohne Bedingungen verdeckt wird. Im Tab „Verschenkte Subs“ steht die Warnung „Wird nie erreicht“ ebenso für übernommene Regeln. Ein „Sonst“ der Geschenke, das ein „Sonst“ der Subs mit Haken verdeckt, trägt die Warnung „Wird nie erreicht, weil das „Sonst“ der Subs darüber auch für verschenkte Subs gilt.“ Beim Testen einer gespeicherten Sub-Regel mit Haken wählt „Testen als“ zwischen „Als Sub“ und „Als Geschenk“ (`as`, Abschnitt 9). Das Event-Log nummeriert die Schritte eines Geschenks nach dieser Prüfreihenfolge.
- Generierter Satz (aus Bedingungen und Aktionen, `catalog.ts`-Labels): z. B. "Wenn ein Sub von Alice, Bob oder Carol kommt: Alert 'VIP-Sub'." oder "Wenn Stufe 3, dann 70 % Alert 'Standard', 20 % Alert 'Party', 10 % Alert 'Jackpot' + Chat-Antwort."
- Neue Regel: Button "Regel hinzufügen" im festen Kopf der Liste; "Aus Vorlage" (Bot-Schutz, Stammraider, Erster Sub und "Topfi teilweise" für `channel.subscribe` mit 30 % Topfi und 70 % lokalem Alert).
- **Follow-Welle** (Karte im Tab "Follow", nicht verschiebbar): Schwelle (Standard 10) und Fenster (Standard 60 s) einstellen; der Zusammenfassungs-Alert ist die Aktion der "Sonst"-Regel des Typs "Follow-Welle" (`alertwerk.follow_wave`, Standard-Alert "Follow-Welle" mit `{count} neue Follower`) und dort frei wählbar.
- **Regel-Editor** steht unter der Liste, bleibt beim Wechsel der Auswahl an derselben Stelle und speichert über die feste Speicherleiste. Er enthält Name, aktiv, Bedingungszeilen, einen unabhängigen Text-Override, Zuschauertext-Einbeziehung („Nachricht des Zuschauers“, `tts_user_text`: Alert-Einstellung/an/aus), Cooldown (Sekunden, Scope Regel/Nutzer), Priorität („Wenn mehrere Alerts warten“: der Reihe nach/vor den normalen Alerts), "Immer ausführen" (Aktionsliste) und "Varianten" (Liste von Gewichtsblöcken). Ob ein Alert spricht, steuert weiterhin dessen eigene TTS-Einstellung (`tts.enabled`). Rechts stehen Vorschau, Prüfung, Testversand und Status.
  - **Erhalt vorhandener Regeln** ist verbindlich: Laden und Normalisieren darf keine gespeicherte Aktion, Bedingung, Ausführungsebene oder Variante stillschweigend ändern oder entfernen. Beim Speichern bleiben nicht darstellbare Teile unverändert erhalten und werden im Editor mit einer klaren Notiz sichtbar gemacht. Dazu gehören gezählte `ignore`-Aktionen samt ursprünglicher Ausführungsebene, Aktionen innerhalb von Varianten, numerische Zähler-Deltas außer `1` und `{amount}`, mehrwertige `in`/`nin`-Bedingungen, leere Varianten, Regeln an der Aktionsgrenze und Regeln mit leerer `choices`-Liste. Wo es passt, bleiben diese Teile bearbeitbar: Variantenzusatzaktionen in den Variantendetails, numerische Deltas als Zahlenfeld und mehrwertige Mitgliedschaftsbedingungen als Text- oder Chip-Liste, die erst beim Speichern geparst wird. Nicht bearbeitbare Teile bleiben sichtbar und schreibgeschützt.
  - **Bedingungszeile** = drei Dropdowns/Felder: Feld (Gruppen "Häufig", "Alle Felder", "Kontext", mit deutschen Labels), Operator (nur gültige für den Feldtyp), Wert (typgerechtes Eingabefeld: Zahl, Enum-Mehrfachauswahl, Text, Nutzerliste, Zeitfenster). "+ Bedingung" fügt eine UND-Zeile hinzu, höchstens 12.
  - **Beispiel "Sub von A, B oder C -> Alert X"** (Event-Tab "Neuer Sub"): Zeile "Abonnent (Nutzer) | ist einer von | [Alice] [Bob] [Carol]" (Eingabe per Login, Auflösung über Get Users, gespeichert werden IDs; oder "ist in Liste | VIPs"). Aktion unter "Immer ausführen": `Alert abspielen -> X`. Generierter Satz: "Wenn Abonnent einer von Alice, Bob, Carol ist: Alert X." Die Regel steht in der Liste vor "Sonst".
  - **Beispiel 70/20/10** (Tab "Verschenkte Subs", Bedingung "Gift-Anzahl mindestens 5"): "Varianten": Block 1 Gewicht 70, Aktion Alert "Standard"; Block 2 Gewicht 20, Alert "Party"; Block 3 Gewicht 10, Alert "Jackpot" und Chat-Antwort. Der Editor zeigt die Summe live ("70 + 20 + 10 = 100", grün bei 100, rot sonst); "Speichern" der Regel ist bei Summe ungleich 100 gesperrt, der Zustand steht in fester Zeile unter den Varianten (`aria-live="polite"`). Knopf "Gewichte angleichen" verteilt Rest auf den letzten Block.
  - **Topfi-Aktion** ist nur bei Sub, Resub, Gift und Cheer wählbar. `fallback_alert_id` wählt den lokalen Alert. `after_busy` wählt in einem festen Feld, ob nach Freigabe lokal abgespielt oder derselbe Auftrag nochmals an Topfi gesendet wird. Statushinweise nutzen reservierten Platz; ein Statuswechsel verschiebt keine Felder.
  - **Vorschau der Regel** (Seitenspalte, kein Server-Aufruf): zeigt die gewählte Regel mit ihren ungespeicherten Änderungen in der Szene; ohne Auswahl die erste Regel des Ereignisses, sonst die Sonst-Regel, bei einer neuen Regel den Entwurf. Gewählt wird die unter „Variante“ in den Testwerten gewählte, auch mit 0 % oder ohne Alert, sonst die erste mit Anteil über 0 %, die einen Alert oder Topfi spielt; ein Alert unter „Immer ausführen“ zählt mit, und die Anteile müssen nicht 100 % ergeben. Gilt die erzwungene Nummer im Entwurf nicht mehr, wählt die Vorschau selbst; nach Löschen der Regel und nach „Vorlage“ ist die Erzwingung zurückgesetzt. Angezeigt wird der Alert mit Beispielwerten des Ereignisses (bei Sub-Regeln passend zur Art der Bedingungen), der eigene Text der Regel ersetzt den Haupttext, aus einer Medienliste steht ihr Standardeintrag. Verlangen die Bedingungen eindeutig „Anonym = ja“ (nur Cheer) oder „Gesperrt = ja“, steht wie live die neutrale Szene ohne Namen, Avatar und eigenen Text. Hat der Alert KI aktiv und die Regel einen eigenen Text, steht der KI-Text im Bild und darunter der Hinweis, dass der eigene Text nur bei Ausfall der KI erscheint. Sie nimmt dieselben Testwerte wie Prüfen und Abspielen, auch Art, Person und „Testen als Geschenk“. Bei verschenkten Subs hat „Testwerte“ das Feld „Beschenkter“; es wirkt nur bei Anzahl 1 und ist sonst gesperrt, mit dem Hinweis „Nur bei genau einem verschenkten Sub“. Im Chat zeigt sie zur Beispielnachricht in `{command}` und `{args}` einen Beispielbefehl; bei jeder anderen Nachricht ohne Befehl bleiben beide leer. Delegiert die Variante an Topfi, steht die Topfi-Vorschau mit „Topfi spielt diesen Alert.“; spielt sie nichts, „Diese Regel zeigt keinen Alert.“ (bei gezielt erzwungener Variante unter mehreren „Diese Variante zeigt keinen Alert.“); fehlt der Alert, „Der Alert dieser Regel fehlt.“. Bei mehreren Varianten steht zusätzlich „Variante 2 von 3 · 25 %“. Beim Tippen wird nur neu gezeichnet und kein Medium neu geladen, wenn sich die Szene nicht ändert. Die Bildunterschrift hängt nicht an der Prüfung der Regel; deren erzeugter Text steht in den Einzelheiten des Ergebnisses.
  - **Testen** (Vorschau und Pipeline getrennt, 5.6): Neben den Testwerten steht von selbst, ob die geöffnete Regel damit greift. Hat sie Bedingungen außer der Tabelle „Video je Person“, ruft das Dashboard dafür `POST /api/c/<id>/rules/:id/preview` (neue Regel: `/rules/preview`; rein, keine Zeile, liefert je Bedingung wahr/falsch, den Plan und den gerenderten Text), einmal je Stand von Regel, Testwerten, Art, Person, „Testen als“, Variante, Alert, dessen Text erscheint (bei Topfi der Ersatz-Alert), und bei Bedingungen zum Stream oder zur Session dem Live-Status, sobald die Eingaben 400 ms ruhen; eine überholte Antwort wird verworfen. Diese Prüfungen lassen den Vergleich mit echten Ereignissen weg (`history: false`); ihn holt eine frische Prüfung beim Aufklappen der Einzelheiten und, solange sie offen sind, jeder neue Stand. Die Prüfung gilt für die Variante, die die Vorschau zeigt (`force_choice`, nur bei vorhandenen Varianten; „In OBS abspielen“ bleibt zufällig). Ohne solche Bedingungen steht die Antwort ohne Anfrage fest: „greift immer“, mit der Tabelle allein „greift bei den Personen der Liste“, mit leerer Tabelle „greift bei niemandem“; mit Cooldown entfällt „immer“, und es folgt „außer im Cooldown“. Regeln darüber prüft der Server dabei nicht: Stehen dort eingeschaltete oder sind die Regeln dafür nicht geladen, folgt „wenn keine Regel darüber passt“; bei verschenkten Subs gilt deren Reihenfolge samt den Sub-Regeln mit Haken (`src/shared/gift-rules.ts`), für eine neue Regel die Stelle, die sie beim Speichern bekommt. „In OBS abspielen“ ruft `POST /api/c/<id>/test` mit `force_rule_id` dieser Regel und dem gezeigten Stand (`force_rule_record_id`, `force_rule_revision`). Prüfung und Test schicken dieselben `fields`: Werte, die die Bedingungen erfüllen (ganzzahlige inklusive Grenzen bleiben ganzzahlig), darüber die eigenen aus „Testwerte“, darüber die gewählte Person. An einer Sub-Regel wählt man dort „Neuer Sub“ oder „Resub“, vorbelegt aus den Bedingungen; wer die Vorgabe wählt, folgt ihnen wieder. Eigene Werte gelten, bis eine andere Regel oder ein anderer Entwurf offen ist, und werden nicht gespeichert; passen sie nicht zu den Bedingungen, sagt das die Prüfung, abgespielt wird trotzdem. Abspielen ist nur mit gespeicherter Regel und gespeicherten Varianten aktiv; gleichwertige Editor- und Serverdarstellungen gelten als gespeichert, auch wenn der Editor für eine leere Variantenliste eine reversible Platzhalter-Variante zeigt. Der Test führt keine zwischenzeitlich entfernten Aktionen aus. Bei Zählern bleibt `delta: "{amount}"` als sichtbarer Modus erhalten. Alle Einstellungen des Tests stehen im Fenster „Testwerte“, auch „Testen als“, „Person“, „Variante“ (Vorgabe „Zufällig wählen“) und „Zusatzaktionen ausführen“ (Standard aus; ohne oder mit verborgenem Haken geht immer `run_fx: false` mit). Den Haken gibt es nur, wenn die gewählte Variante oder „Immer ausführen“ eine Zusatzaktion hat oder der Zufall bei Topfi landen kann (`src/shared/rule-test.ts`, derselbe Maßstab wie im Server, 5.6); „Zurücksetzen“ gilt für alle. Es öffnet sich über den Text mit dem Regler-Symbol, der Person oder Name und die Werte nennt, etwa „Kim · Neuer Sub · Stufe 1“. Ist die Regel nicht gespeichert, steht an „In OBS abspielen“ „Zum Abspielen erst speichern“. Ergebnis als Toast und im Event-Log. Bei ungültigem Gewicht deaktiviert.
  - Nach erfolgreichem Speichern übernimmt der Editor die serverseitige Reihenfolge vor "Sonst", aktualisiert aktive Anzahlen und benachrichtigt Alert-Kacheln über Regelreferenzen. Eine vorhandene Variante mit leerer Aktionsliste bleibt beim Bearbeiten leer; nur eine neu angelegte Variante erhält eine Standardaktion.

**Alerts**: Die Galerie enthält Alert-Kacheln mit einer Mini-Vorschau aus dem gemeinsamen `renderScene`, Namen, verwendenden Regeln sowie Aktionen zum Öffnen, Duplizieren und Löschen. Video-Vorschauen laden keine Videodaten vorab und werden erst beim Sichtbarwerden gerendert. "Alert anlegen" ist der einzige Erstellungsweg. Die initiale "Standard"-Kachel nutzt die Beispiel-Raid-Komposition aus Panel (14/62/72/26 %), Avatar, Titel, Subline und Sprechanzeige statt eines bildfüllenden Platzhalters. Ab zwei Szenen nennt jede Kachel, wo der Alert an ist (ab drei als Zahl), und die Kachel von Topfi dessen Szene. Ist ein Alert in keiner Szene an, steht dort der Grund: „Liegt in keiner Szene, spielt nirgends“ oder „In keiner Szene eingeschaltet, spielt nirgends“, dazu „Zu den Szenen“ (die erste Szene, in der er liegt, sonst die erste überhaupt). Liegt er dort, ist er gewählt, sonst öffnet sich das Fenster „Hinzufügen“ mit seinem Namen in der Suche. Dieselbe Warnung steht im Alert-Editor, sobald der Alert gespeichert ist, im Regel-Editor an der Wahl des Alerts und im Pult unter „Test senden“ für jeden Alert einer eingeschalteten Regel, auch als Ersatz für Topfi (höchstens zwei, dann die Zahl der übrigen mit „Zu den Alerts“). Speichern bleibt erlaubt.

**Szenen**: Die Liste nennt je Szene Name, Größe, die Zahl der dort eingeschalteten Alerts und liegenden Widgets, ob Topfi dort liegt und ob eine Seite verbunden ist („verbunden“, „nicht geöffnet“, „unbekannt“), dazu „URL kopieren“ und „Bearbeiten“. „Szene hinzufügen“ fragt Name, Inhalt (leer oder Kopie einer Szene) und Größe; ab der Höchstzahl ist es mit Grund gesperrt. Darunter steht der Hinweis zu OBS.

Der Kopf des Editors hat den Weg zurück, den Namen der Szene, „Gespeicherten Stand zeigen“ und „Testen“. Der Editor hat drei Spalten: links „In dieser Szene“, in der Mitte die Bühne, rechts die Einstellungen; die Seitenspalten lassen sich einklappen, und bis 899 px stehen Bühne, Liste und Einstellungen untereinander. Rechts ohne Auswahl, so öffnet eine Szene, stehen „Umbenennen“ (wirkt sofort), Format und Größe, „URL kopieren“ (liest die Adresse vorher neu und zeigt sie zum Markieren, wenn der Browser das Kopieren ablehnt), „Neue Adresse“ (nur Besitzer und Super-Admins) und „Szene löschen“ (auch Manager). Die beiden letzten fragen nach; die erste Szene hat kein Löschen und sagt das, solange es weitere gibt. In der Liste der Szenen hat jede weitere Szene „Löschen“. Liegt Topfi in der Szene, ist das Löschen gesperrt, mit Grund. Die Rückfrage nennt, wie viele Alerts nur dort eingeschaltet sind und danach nirgends spielen. „Rückgängig“ in der Meldung holt die Szene zurück, mit neuer Adresse.

Die Größe **dieser** Szene (16:9, 4:1, 3:1, 1:1, 9:16 oder benutzerdefiniert W×H, je 200..4096) steht rechts mit „Größe kopieren“ für OBS und gehört zum Entwurf der Szene (unten). Unter der Bühne steht der Editor-Hintergrund (Schachbrett, Schwarz, Weiß oder Bild aus Medien). Er gilt für alle Szenen, wird sofort über `PUT /config` gespeichert, ohne Live-Rückfrage, und erscheint nicht im Live-Overlay.

Die Bühne zeigt die Alerts und Widgets, die in dieser Szene an sind. Ausgeschaltetes und Entferntes fehlen, auch gewählt; der gestrichelte Umriss eines Ausgeschalteten erscheint nur, solange Zeiger oder Fokus auf seiner Zeile oder einem seiner Platzfelder ist (bis 899 px nur beim Fokus), und lässt sich ziehen. Ein Alert steht an seinem Platz in dieser Szene, sonst dort, wo `frame.x`, `frame.y`, `frame.sw` sagen; seine Leinwand ist `frame`, ohne `frame` die Größe der ersten Szene. Widgets stehen unter den Alerts, gezeichnet mit den Beispieldaten ihrer Art von derselben Funktion wie im Overlay (`renderWidgets`); eine fremde Seite ist ein Platzhalter mit Name und Host und wird nie geladen. Topfi liegt in genau einer Szene und hat keinen Schalter. Ziehen verschiebt, Eckgriffe skalieren proportional; Einrasten gilt für Mitte und Kanten der Szene und für andere Rahmen, `Alt` schaltet es aus. Pfeiltasten verschieben um 0,5 %, mit `Umschalt` um 5 %. „Nur Gewähltes“ unter der Bühne ändert nichts am Stream.

**Liste:** Sie zeigt nur, was hier liegt, in den Gruppen Widgets, Topfi und Alerts, mit Suche. Je Zeile stehen Auge, Name, Zustand in Worten und „Entfernen“; Topfi hat weder Auge noch „Entfernen“. Das Auge schaltet Alert oder Widget nur für diese Szene; ein Widget, das sich nicht einblenden lässt, nennt den Grund. Zurück auf den gespeicherten Stand geht das Auge immer. Entferntes bleibt bis zum Speichern durchgestrichen mit „Zurückholen“ stehen. Für die Tabulatortaste ist die Liste ein Ziel: Pfeile wählen, Leertaste schaltet, `Entf` entfernt. Ist ein Alert mit dem Entwurf in keiner Szene an, sagt seine Zeile „spielt nirgends“, und verliert er dabei seinen letzten eingeschalteten Platz, nennt die Zeile über der Bühne die Zahl. Mehrere Alerts (`Umschalt`-Klick oder „Mehrere wählen“) lassen sich zusammen verschieben, hier ein- oder ausschalten und entfernen.

**Rechte Spalte mit Auswahl:** Schalter, „Entfernen“ und die Zahlenfelder für X, Y und Breite (übernommen bei Enter und beim Verlassen), der Auswahlweg bei überlappenden Rahmen. Darunter steht beim Alert und bei Topfi der Weg zum Inhalt, „Im Alert-Editor bearbeiten“ oder „Topfi einstellen“; ein Doppelklick auf der Bühne öffnet den Alert ebenso. Den Inhalt eines Widgets (Name, Einstellungen, bei einer fremden Seite eine neue Adresse) stellt die Spalte selbst ein, mit den Feldern von „Widgets“; ein Doppelklick führt in das erste. Er gilt in allen Szenen, in denen das Widget liegt. Ein Widget, das erst im Entwurf eingeschaltet ist und sich nicht mehr zeigen lässt (letzter Eintrag gelöscht), sperrt „Speichern“ mit dem Grund am Schalter; ausschalten geht immer. Hält „Widgets“ oder der Entwurf der Szene Eingaben zu einem Widget, ist es in der jeweils anderen Ansicht gesperrt. Eine getippte Adresse steht bis zum Speichern nur in ihrem Feld und lebt nur im Speicher des Tabs.

**Hinzufügen:** Der Knopf am Kopf der Liste öffnet ein Fenster mit allem, was nicht in dieser Szene liegt (Topfi, Widgets, Alerts), je mit dem, wo es sonst liegt, dazu Filter und Suche. Die Wahl legt es in den Entwurf und wählt es. Ein hinzugefügter Alert ist an, ein hinzugefügtes Widget, soweit es sich zeigen lässt; bleibt es beim Speichern aus, nennt eine Meldung den Grund, und alles andere ist gespeichert. Topfi hinzuzufügen verlegt ihn hierher. Das Fenster legt auch Widgets neu an: `POST /widgets` sofort, mit dem ersten freien Namen, danach liegt das Widget im Entwurf; „Verwerfen“ lässt es in der Bibliothek. Mit der Antwort ist es angelegt, die Listen laden im Hintergrund nach. Enthält eine Erfolgsantwort kein ganzes Widget, wartet das Fenster höchstens 3 Sekunden auf die Liste und sagt sonst, dass das Widget unter „Widgets“ steht. Bleibt die Antwort 15 Sekunden aus, fehlt sie ganz oder ist sie ein 5xx, ist der Ausgang unklar: Die Oberfläche lädt die Widgets neu, sagt das, übernimmt nichts von selbst und versucht es nicht noch einmal. Neue Alerts legt man unter „Alerts“ an.

**Testen:** „Testen“ öffnet das nicht modale Fenster „Alert testen“ mit den Alerts der Szene. „Abspielen“ spielt den gewählten gespeicherten Alert im Szenenbild am Platz und in der Größe aus dem Entwurf, mit Ton und Stimme und dem Ereignis, das der Alert-Editor für ihn vorschlägt; OBS bekommt nichts. Mit dem Haken „Auch in OBS abspielen“ (beim Öffnen der Szene aus) geht zusätzlich ein Test wie im Alert-Editor hinaus, mit Live-Rückfrage; er spielt in allen Szenen, in denen der Alert gespeichert an ist. „Anhalten“ und `Escape` halten nur das Szenenbild an.

**Entwurf und Speichern:** Auge (Alerts und Widgets), Platz und Größe von Alerts, Widgets und Topfi, „Hinzufügen“ (auch Topfi hierher), „Entfernen“, die Größe der Szene und der Inhalt von Widgets ändern nur den Entwurf der gezeigten Szene. „Speichern“ im Speicherstand schickt ihn mit einer Anfrage (`PUT /overlays/<key>/content`), bei laufendem Stream oder unbekanntem Status nach genau einer Rückfrage; „Verwerfen“ stellt alles zurück. Wer mit Ungespeichertem zu anderer Szene, Liste, Alert oder Ort wechselt, wählt „Abbrechen“, „Verwerfen“ oder „Speichern“; gewechselt wird erst nach „Verwerfen“ oder gelungenem Speichern, auch nach einem „Zurück“ im Browser. Sofort wirken Anlegen, Umbenennen, neue Adresse, Löschen und Hintergrund. Der Entwurf hält nur, was angefasst wurde, jedes Feld mit dem Wert beim ersten Anfassen (`from`) und dem gewünschten (`to`); was dem gespeicherten Stand gleicht, fällt heraus. Was entfernt wird, behält Auge und Platz bis zum Speichern, Verwerfen oder Wechsel der Szene; geschickt wird davon nur das Entfernen, und „Hinzufügen“ bringt beides zurück. Die Zeile der Liste nennt in Worten, was sich ändert, eine Zeile über der Bühne sagt, dass im Stream noch der alte Stand gilt, und „Gespeicherten Stand zeigen“ zeigt ihn. Während des Speicherns ist der Editor gesperrt. Ändert jemand anderes dasselbe Feld, ist nichts gespeichert: Der Editor lädt neu, behält den Entwurf und nennt über der Bühne je Element den fremden Wert. Gespeichert wird erst wieder nach „Meine Werte behalten“ (gegen genau den gezeigten Stand) oder „Stand von nebenan übernehmen“. Ebenso, wenn Topfi inzwischen in einer anderen Szene liegt. Beim Inhalt eines Widgets gleicht der Editor je Feld ab (die oberste Ebene, eine Liste als ein Feld): Was nur nebenan geändert ist, übernimmt er; haben beide dasselbe Feld geändert, wartet „Speichern“ auf „Meine Eingaben behalten“ oder „Stand von nebenan übernehmen“. Inhalt eines im selben Entwurf entfernten Widgets wird nicht gespeichert. Gelöschte Elemente fallen mit Meldung heraus. Einen Alert oder ein Widget, das jemand anderes inzwischen entfernt hat (`alert_not_placed`, `widget_not_placed`), legt der Editor nicht von selbst zurück: Die Änderung bleibt im Entwurf, seine Zeile bleibt und nennt den Konflikt, und gespeichert wird erst wieder, wenn es dort mit „Wieder hinzufügen“ zurückkommt oder „Änderung verwerfen“ sie aufgibt. Ein gespeicherter Entwurf wird nie noch einmal geschickt. Fehlt die Antwort, lädt der Editor neu und gleicht ab.

Eine Kachel öffnet den Kompositions-Editor als eigene Vollbildansicht ohne Seitenscrollen. Oben stehen Zurück-Navigation und eine 48-px-Werkzeugleiste; darunter liegen Ebenen links, die große Leinwand mittig und Eigenschaften rechts; die Timeline nimmt die gesamte Breite am unteren Rand ein. Ab 1440 px gilt das Raster 192|1fr|400, bei 1280–1439 px 192|1fr|340 und bei 900–1279 px 192|1fr|300. Die Leinwand behält die Mindestbreiten der Capture-Spezifikation. Unter 900 px stapeln sich Leinwand, Ebenen, Eigenschaften und Timeline. Der Editor scrollt nur innerhalb seiner Bereiche; bei weniger Höhe werden Timeline-Zeilen intern scrollbar. Auf kurzen Telefonansichten scrollt bei Bedarf die gestapelte Mittelzone mit Leinwand, Ebenen und Eigenschaften; die feste Speicherleiste bleibt erreichbar.

*Kompositions-Editor* (bearbeitet `alert.doc` v2, 7.1; alles im Speicher bis "Speichern" in der festen Leiste; Rückgängig/Wiederholen mit `Strg+Z`/`Strg+Umschalt+Z` oder `Strg+Y`, 50 Schritte; `Entf` löscht die gewählten Ebenen ohne Rückfrage, am Mac auch die Rücktaste, gesperrte nicht; `Strg+G` gruppiert, `Strg+Umschalt+G` löst auf; die Tasten wirken bei offenem Editor unabhängig vom Fokus, außer in Dialogen; in Textfeldern gelten die des Browsers, und in Feldern und offenen Menüs löschen sie keine Ebene):
- **Leinwand-Vorschau** zeigt den Rahmen im Seitenverhältnis von `doc.frame`, oder die Größe der ersten Szene bei Vollbild; Schachbrett kennzeichnet Transparenz, Zoom 25–100 %. Die Werkzeugleiste enthält ein Popover **"Rahmen"** mit Vollbild, Banner 800×200, Karte 600×400 und Benutzerdefiniert, Breite/Höhe sowie **"An Inhalt anpassen"**. Preset-Maße ändern ohne Crop nur den Rahmen und lassen Ebenen-Prozentwerte stehen; Crop passt die Ebenengeometrie an und erhält die Pixelpositionen der Inhalte soweit Wertebereiche es erlauben. Ein Statushinweis meldet Begrenzungen. Der Hintergrund (Schachbrett, Schwarz, Weiß, Bild aus Medien) ist derselbe Szenenhintergrund wie unter „Szenen“.
- Ebenen per Ziehen **verschieben**, über acht Griffe **skalieren** (`Umschalt` hält das Seitenverhältnis; bei Video und Bild halten die Ecken es von selbst und `Umschalt` gibt sie frei, an den Kanten gilt es wie sonst; Rahmen und Griffe der gewählten Ebene liegen über allen Ebenen und bekommen den Zeiger zuerst, daneben wählt ein Klick die oberste Ebene; neue Video- und Bildebenen starten 16:9 auf der Leinwand); **Einrasten** an Leinwandmitte (horizontal/vertikal), Leinwandkanten und an Kanten bzw. Mitten anderer Ebenen (Schwelle ca. 1 % der Leinwand, `Alt` hält das Einrasten aus); Hilfslinien erscheinen als Overlay (verschieben nichts). Pfeiltasten verschieben die gewählten Ebenen um 0,5 %, mit `Umschalt` um 5 %. Gesperrte Ebenen lassen sich nicht ziehen.
- **Mehrere Ebenen**: `Umschalt`-, `Strg`- oder `Cmd`-Klick auf Bühne, Ebenenliste oder Zeitleiste nimmt eine Ebene dazu oder heraus, in der Liste auch jeder Klick, solange „Mehrere wählen“ an ist. Auf der Bühne entscheidet sich das erst beim Loslassen ohne Bewegung; mit Bewegung ist es ein Zug. Ein Klick auf eine schon mitgewählte Ebene ohne Zug wählt nur sie. Ziehen und Pfeiltasten verschieben alle gewählten Ebenen um denselben Versatz: Am Rand des Wertebereichs endet er für alle zugleich, beim Einrasten zählt die gemeinsame Umrandung, und Mitgewählte sind kein Ziel. Löschen und Duplizieren gelten für alle; jede dieser Änderungen ist ein Schritt im Verlauf. Würden die Kopien eine Grenze des Dokuments (24 Ebenen, 4 Videoebenen, 64 KB) überschreiten, wird nichts dupliziert und der Grund genannt. Haupttext, Ton und Medienliste bleiben am Original. Nach Rückgängig sind zurückgeholte Ebenen gewählt. Skaliergriffe gibt es nur bei genau einer gewählten Ebene, und statt der Eigenschaften stehen bei mehreren nur Anzahl, Gruppieren oder Auflösen, Duplizieren und Löschen.
- **Gruppen** (`group`, 7.1): Ein Klick auf ein Mitglied wählt die ganze Gruppe, ein Doppelklick die einzelne Ebene darin; in der Ebenenliste wechselt die Eingabetaste zwischen beidem. Ist eine Ebene der Gruppe einzeln gewählt, bleibt sie es bei weiteren Klicks auf sie. Kopien einer Gruppe bilden eine neue Gruppe. Eine Gruppe mit nur noch einem Mitglied löst sich bei der nächsten Änderung auf. Gruppen gibt es nur im Editor, sie sind nicht verschachtelt und haben keine gemeinsame Größe oder Animation.
- **Gesperrt in der Auswahl**: Ist eine der gewählten Ebenen gesperrt, bleibt die ganze Auswahl stehen und wird nicht gelöscht, damit die Abstände stimmen; Meldung und Eigenschaften nennen die gesperrte Ebene.
- **Ebenenliste** (z-Reihenfolge, oberste zuerst): Neuordnen per Ziehgriff und "nach oben/unten"-Buttons (ändert `z`), Sichtbarkeit ein/aus (nur im Editor) und Sperren (nur im Editor); Hinzufügen (Video, Bild, Text, Avatar, Sprechanzeige), Duplizieren, Löschen, Umbenennen (Doppelklick auf eine einzeln gewählte Ebene). Mitglieder einer Gruppe tragen in der zweiten Zeile „Gruppe 1“, „Gruppe 2“ …, gezählt von oben. Auswahl in Liste und Leinwand sind gekoppelt.
- **Eigenschaften** (fester Bereich mit eigenem Scroll, darüber die Reiter „Ebene“ und „Alert“). Unter „Ebene“: exakte Zahlenwerte für `x`, `y`, `w`, `h` (%, 0,1er-Schritte), `z`, `opacity`, `fit`; Medienwahl aus der Bibliothek (jede Video-Zeile hat neben „In der Vorschau zeigen“ den gleich großen Knopf „Zuschneiden“ für den Dialog „Video zuschneiden“, Bild-Zeilen an dieser Stelle eine leere Zelle; ein zugeschnittenes Video nennt unter dem Namen seinen Bereich, etwa „Video · 0:02–0:08 · zugeschnitten“; die Hinweise „Länge unbekannt“ und „wird nach 30 s abgeschnitten“ richten sich nach der Länge des Ausschnitts; Speichern im Dialog ändert weder den Alert noch seinen Verlauf oder die Speichern-Leiste, Liste und Vorschau folgen dem neuen Zuschnitt, das Video steht danach an der Stelle des Abspielkopfs, angehalten bei 0 auf dem Standbild); Zustandssichtbarkeit unter „Sichtbar in“ („Normal“, „Ohne Namen“ für `neutral`, mit dem Satz „Ohne Namen: bei anonymen Cheers und gesperrten Namen.“); Ablauf mit „Start“ („Sofort“, „Am Sprachende“) und „Ende“ („Am Ende des Alerts“, „Am Sprachende“), nicht an der Sprechanzeige (bei Video-Ebenen und der Ebene mit der Medienliste ist „Start“ gesperrt, „Ende“ nur frei, wenn Ansage und Nachricht zum Video sprechen); Animation Ein/Aus (Art, Richtung, Verzögerung, Dauer); typabhängig: Text (Platzhalter-Chips nur gültige für den Vorschau-Typ, Rolle „Haupttext“ mit einem Satz, was die Stimme liest, und bei ausgeschaltetem Vorlesen dem Weg zur Sprachausgabe, Schrift, Größe, Farbe, Kontur, Schatten, Ausrichtung, max. Zeilen, Hinterlegung), Video (Ton, Wiederholen), Avatar (Form), Sprechanzeige (Stil, Farbe).
- **Timeline (kompakt)**: je Ebene eine Zeile mit einem Sichtbarkeitsbalken von ihrem Start bis zu ihrem Ende, darauf Balken für Eingang (`delay_ms`..`+duration_ms`) und Ausgang; Balken und Kanten ziehen ändert Verzögerung und Dauer (Raster 50 ms). Hat der Alert beim gewählten Vorschauereignis etwas zu sprechen, zeigt eine Sprachspur ab `t_tts` eine Beispielstimme von 5 s, mit `tts.order` geteilt in je eine Zeile „Ansage“ (2 s) und „Nachricht“ (3 s), nach dem ersten Abspielen mit Ton in der echten Länge, und eine gestrichelte Linie „Sprachende“ läuft über alle Spuren; mit `tts.order` steht sie dort, wo die anderen Ebenen einsetzen, und entfällt, wenn dieser Einsatz an der Grenze liegt ([Bedienung](sprachausgabe-ablauf.md#7-bedienung)). `start` und `end` zeigt die Zeitleiste nur an (der Balken beginnt oder endet am Sprachende), eingestellt werden sie unter „Ebene“. Ein Klick auf eine Zeile wählt die Ebene (mit ihrer Gruppe) und öffnet „Ebene“; ein Klick auf eine Sprachzeile öffnet „Alert“ und setzt den Fokus in ihr Feld unter „Sprachausgabe“. Kommt ein Video vor dem Ende des Alerts zur Ruhe, ist der Rest seines Balkens schwächer (Standbild); ruhen alle, steht dort eine gestrichelte Linie „Videoende“ ([Regeln](alert-ablauf.md#ebenen-auf-der-zeitleiste)). `visible_ms` steht in der Anzeige über der Zeitleiste; der Abspielkopf bewegt sich während der Vorschau, bleibt am Ende stehen und lässt sich während des Abspielens durch Ziehen übernehmen. Ein nicht wiederholter Ausschnitt, der am Abspielkopf schon zu Ende ist, hält beim Fortsetzen sein letztes Bild. Endet die Szene nach einem neuen Zuschnitt vor dem Abspielkopf, beginnt die laufende Vorschau über die Startphase neu bei 0, die Videos mit ihr.
- **Vorschau abspielen**: Knopf "Abspielen" (Schleife optional) rendert mit `renderScene` und Beispielwerten des Ereignisses unter „Vorschau mit:“ im Kopf (gilt nur für Vorschau und „In OBS abspielen“ und wird nicht gespeichert; wann der Alert kommt, legen die Regeln fest; beim Öffnen steht dort das Ereignis der ersten Regel, die den Alert nutzt), Umschalter Zustand „Normal“/„Ohne Namen“ (ist dafür keine Ebene eingeschaltet, sagt das die Bühne samt Weg „Ebene“ → „Sichtbar in“), Video/Sound stumm (Klick schaltet Ton). Der Regler neben „In OBS abspielen“ öffnet „Testwerte“ zu diesem Ereignis: Eigene Werte gelten ab „Fertig“ je Ereignisart für Bühne, Stimme und Test in OBS, bis der Alert geschlossen wird; „Extremwerte“ überschreibt sie nur in der Vorschau. Beim Ereignis „Test“ fehlt der Regler, weil es keine Platzhalter füllt. Den Beispielbefehl im Chat zeigt nur die Bühne, die Stimme spricht ihn nie, wie im Test. Die Vorschau folgt dem berechneten Ablauf. Mit eingeschaltetem Ton spricht die echte Stimme den Beispieltext, geteilt, gekürzt und so laut wie im Stream; was noch fehlt, holt „Abspielen“ über `POST /voices/preview` und wartet darauf höchstens 6 s („Stimme wird geladen …“). Danach rechnen Szene und Zeitleiste mit der echten Länge. Eine geholte Stimme bleibt, bis die Seite verlassen wird; in der Schleife wird ein geänderter Text erst geholt, wenn er 1,5 s ruht. Bleibt die Stimme aus, läuft die Vorschau stumm mit der angenommenen Länge, und ein Hinweis nennt je Abspielen einmal den Grund. Späte Videos stehen bis zum Übergang still und unsichtbar. Mit `tts.order` rechnet die Vorschau wie das Overlay: Ein Video hinter einem Teil davor beginnt danach von vorn, nach seinem Ende steht das letzte Bild ohne Ton, ein wiederholtes läuft stumm weiter. Eine Änderung während der Wiedergabe lässt einen unveränderten Sound weiterlaufen.
- Alert-weite Felder (Lautstärke, Sound, Dauer, „Bilder und GIFs zeigen“, KI, TTS) stehen in den Eigenschaften unter dem Reiter „Alert“. Die erste Gruppe **"Text"** zeigt die Textvorlage der Haupt-Ebene nur zum Lesen, mit KI als „Ersatztext“, dazu Beispielvorschau und KI-Prompt; „Bearbeiten“ wählt die Haupt-Ebene und setzt den Fokus in ihr Textfeld unter „Ebene“, den einzigen Ort zum Ändern. Ohne Haupttext bietet sie "Haupttext anlegen". Im TTS-Bereich ist **"Gesprochener Text (optional)"** eine separate Vorlage mit eigenen Platzhalter-Chips, die nur vorgelesen und nicht eingeblendet wird; leerer Inhalt wird als nicht gesetzt gespeichert. Die Hilfe zeigt die Sprechtext-Priorität aus 7.3. Darüber stehen bei eingeschalteter Sprachausgabe die Felder „Ansage“ und „Nachricht des Zuschauers“ mit einem Satz zum Ablauf und Hinweisen ([Bedienung](sprachausgabe-ablauf.md#7-bedienung)); neue Alerts starten mit Video, Ansage, Nachricht. „Verwendet in“ nennt die Regeln des Alerts; ohne Regel steht dort, dass er im Stream nie kommt, mit Link zu „Regeln“. Validierungsfehler stehen in einer festen Zeile und markieren die betroffene Ebene. Löschen prüft Referenzen; beim Duplizieren werden Komposition und Einstellungen kopiert und der neue Alert erhält einen eigenen Namen.
- Alle Zeigeraktionen haben Tastaturalternativen (Liste, Pfeiltasten, Zahlenfelder); der Editor springt nie: Leinwand, Liste, Eigenschaften und Timeline haben feste Bereiche mit eigenem Scroll.

**Widgets**: ab zwei Widgets eine Liste neben dem gewählten; Einstellungen, Ein- und Ausblenden und Löschen; den Platz stellt die Szene ein („In der Szene platzieren“, ab zwei Szenen „Platzieren in“ mit einem Sprung je Szene, in der es liegt; liegt es nirgends, „In einer Szene platzieren“). "Widget hinzufügen" nennt die Arten, angelegt wird mit dem Namen der Art (ist er vergeben, mit der ersten freien Zahl ab 2) und den Vorgaben des Servers. Wer mit ungespeicherter Eingabe wechselt oder anlegt, wird gefragt. Text und Bild hat „Name“, „Format“, „Zeigen“ (dauernd oder nach Zeitplan), ab zwei Einträgen „Wechsel“ und die Einträge mit Vorschau. Hot Words hat die Felder „Name, auch im Overlay“, „Einträge“, „Wort erscheint ab“, „Selbst ausblenden nach“, „Im Chat bedienen“, „Eigene Füllwörter“ und „Bots, die nicht zählen“ ([Einstellungen](widgets-und-hot-words.md#61-einstellungen)). Fremde Seite hat „Name“, „Adresse“ (nach dem Speichern leer, mit dem eingetragenen Host) und „Größe“. Gespeichert wird über die Speicherleiste gegen den Stand, mit dem die Eingabe begann: Hat jemand anderes inzwischen Name oder Einstellungen geändert, bleibt die Eingabe stehen, bis „Neu laden“ sie verwirft; ein neuer Platz stört nicht.

Neben „Einblenden“ und „Ausblenden“ steht der Zustand in Worten, dazu der des Chats (`chat`, Abschnitt 9). Ohne Chat ist nur das Einblenden gesperrt, mit Grund, ebenso bei Text und Bild ohne Eintrag und bei einer fremden Seite ohne Adresse. Fehlt der Chat-Platz oder ist das Abo fehlgeschlagen, stoßen Besitzer, Manager und Super-Admins mit „Erneut versuchen“ den Abgleich an (`POST /subscriptions/reconcile`). Einblenden fragt bei laufendem Stream oder unbekanntem Status nach, Ausblenden nie. Kennt das offene Overlay Widgets oder die Art des Widgets noch nicht (`overlay_outdated`), steht beim eingeblendeten Widget, dass die Browserquelle neu geladen werden muss. Darf sie keine fremden Seiten zeigen (`overlay_denied`), steht dort, dass ihre Seitenberechtigungen zu hoch sind. Dieselbe Zeile steht je Widget im Pult; Seite und Pult fragen den Stand alle 5 s ab, solange sie sichtbar sind. Beide schalten in allen Szenen, in denen das Widget liegt. Ab zwei Szenen nennt der Zustand sie beim Namen oder als „in 1 von 2 Szenen“; läuft es nur in einem Teil, holt „Überall einblenden“ die übrigen dazu (`show` ohne `overlay`). Liegt es in keiner Szene, ist „Einblenden“ gesperrt.

**Pult und Ereignisse**: Ab zwei Szenen hat die Bühne im Pult die Wahl „Szene“, je Kanal für den Tab gemerkt, voreingestellt die erste. Sie zeigt das jüngste Ereignis, das dort lief (bei einem abgeschlossenen zählt eine Szene nicht, die über `sent` nicht hinauskam), in der Größe der Szene und am Platz aus `playback.overlays` (in der ersten Szene am Platz der gespeicherten Szene), sonst „In dieser Szene lief zuletzt nichts.“, und sagt, wenn die Szene nicht geöffnet ist. Welche Ereignisse in Frage kommen, entscheidet `overlays` aus der Liste; höchstens sechs werden einzeln geholt. Ereignisse ohne Angabe zu Szenen zählen zur ersten. Ab zwei Szenen steht an „Nochmal abspielen“ und „Erneut abspielen“, dass die Wiedergabe in allen Szenen des Alerts spielt, auch in der Live-Rückfrage. Diese nennt die Reichweite auch, solange nicht bekannt ist, wie viele Szenen es gibt; ohne die Liste zählt `scenes` aus `GET /status`. Die Ereignisdetails nennen unter „Abspielen“ eine Zeile „Szenen“ mit Name und Stand („gesendet“, „gestartet“, „beendet“; gelöscht: „gelöschte Szene“; die Namen kommen aus der Liste der Szenen, wenn sie neuer ist als die Einzelheiten), außer wenn es nur eine Szene gibt und das Ereignis nur dort lief.

**Änderungen und Import**: Einträge nennen Szenen beim Namen, eine kopierte als „Szene „IRL“ als Kopie angelegt“ (lag in der Vorlage weder ein Alert noch ein Widget, nur als „angelegt“), eine neue Adresse je nach Ziel (erste Szene, Goal-Link oder die benannte Szene). Der Import-Dialog sagt immer, dass Adressen fremder Seiten verloren gehen, dass weitere Szenen nach dem Namen zugeordnet werden, eine umbenannte neu angelegt wird und neu angelegte beim Zurücknehmen stehen bleiben.

**Listen**: Liste der Listen (System-Liste `blocklist` oben, markiert, nicht löschbar), Mitglieder rechts mit Suche und Seitennummer **über** der Tabelle. Hinzufügen per Login (mehrere, Komma/Zeilenumbruch): `POST /api/c/<id>/lists/:id/members {logins[]}` -> Get Users (je 100 pro Aufruf) -> IDs gespeichert; unbekannte Logins werden als Fehlerzeilen im Dialog gelistet. Aus dem Event-Log: Button "Zur Liste..." je Zeile (`POST /api/c/<id>/lists/:id/members {user_ids[]}`). Sperrbegriffe (`block_terms`) als Chip-Eingabe in "Listen > Sperrliste".

**Medien**: Raster mit Upload-Zone (Drag&Drop + Dateiauswahl), Name editierbar, Art-Badge, Größe, Dauer, "Benutzt von" (je Alert, Regel, Widget, Szene oder Topfi ein Link dorthin). Ein geänderter Name wird erst mit „Speichern“ oder Enter gespeichert, „Abbrechen“ oder Escape stellt den alten wieder her. Die beiden Knöpfe erscheinen nur bei einer Änderung, anstelle von Art und Größe, damit die Karte ihre Höhe behält. Verlassen des Feldes oder Bereichswechsel lässt den Entwurf stehen, vor dem Verlassen der Seite warnt der Browser. Die Speichern-Leiste speichert und verwirft Namen nicht, meldet aber einen offenen Namen als ungespeicherte Änderung (im Bereich Medien mit gesperrten Knöpfen, in anderen Bereichen als „Ungespeicherte Änderungen in einem anderen Bereich“). Eine leere Datei nennt „Datei ist leer.“, ein Upload ohne Antwort nennt das Kontingent nur, wenn die Belegung danach wieder geladen werden konnte und die Datei vor dem Upload nicht gepasst hätte. Das Raster wächst mit seinem Inhalt, es scrollt nur die Seite. Bilder laden erst kurz vor dem sichtbaren Bereich, Videos ebenso und nur ihre Metadaten. Upload: Fortschrittsbalken im Karten-Platzhalter; bei Videos zeigt die Karte "Kein Alpha" für MP4. Die Upload-Zone nennt die Grenze je Datei (50 MB). Die Kanalgrenzen (höchstens 100 eigene Medien, zusammen 500 MB, gemeinsame Standardmedien zählen nicht mit) stehen in der Belegung darunter: „12 von 100 eigenen Medien · 184 von 500 MB belegt · 316 MB frei“ mit einem Balken für die knappere der beiden Grenzen. „Frei“ wird immer abgerundet. Ab 90 % sind Balken und Hinweis bernsteinfarben („Fast voll.“), bei voll sagt der Hinweis, was zu tun ist. Ohne bekannte Belegung (Laden, Fehler) stehen dort nur die Grenzen. Videokarten haben unter „Benutzt von“ den Knopf „Zuschnitt und Ton“; ein zugeschnittenes Video zeigt darüber seinen Bereich („0:02–0:08 · zugeschnitten“, offenes Ende als „Ende“), ein leiser gestelltes „50 % Lautstärke“ bzw. „stumm“ (auch in der Medienliste und bei den Videos je Person), und die Längenangabe nennt den Ausschnitt. Der Knopf öffnet den Dialog „Zuschnitt und Ton“ (`src/dashboard/sections/VideoTrimDialog.tsx`): das Video mit Bedienelementen, das mit der eingestellten Lautstärke spielt (ebenso die Wiedergabe unter „Videos für …“ und, sobald man die Stummschaltung aufhebt, die Videos in Mediathek und Papierkorb), darunter die Länge der Datei (aus dem Video, sonst gespeichert: „Video: 18,0 s“, „Video: mindestens 60,0 s“, „Länge des Videos unbekannt“), die Felder „Start bei“ und „Ende bei“ in Sekunden (0,1-s-Schritte, leer heißt ohne Grenze) mit „Start hier“ und „Ende hier“ für die aktuelle Stelle („Ende hier“ am Dateiende leert das Feld), „Ausschnitt abspielen“ mit den Feldwerten und die Länge des Ausschnitts. Geprüft wird wie in der API; kennt der Dialog die echte Länge aus dem Video, gilt sie als Dateiende, auch über der Upload-Grenze von 60 s. Ist die gespeicherte Länge gekappt oder unbekannt, die echte bekannt und nur ein Start gesetzt, speichert der Dialog das echte Dateiende (auf 0,1 s abgerundet) als Ende mit; ohne echte Länge verlangt er ein „Ende bei“. Ohne Metadaten sind „… hier“ und „Ausschnitt abspielen“ gesperrt, die Felder bleiben nutzbar. Fehler stehen in Worten in einer reservierten Zeile. Darunter liegt der Regler „Lautstärke“ (0–100 %). Gespeichert wird nur, was geändert ist. Stellt sich ein gespeicherter Zuschnitt erst mit den Metadaten als ungültig heraus und sind beide Felder unberührt, sperrt er das Speichern der Lautstärke nicht; gesendet wird dann nur `volume`. „Zuschnitt zurücksetzen“ leert nur die beiden Felder und lässt die Lautstärke stehen, gespeichert wird erst mit „Speichern“ oder Enter, und zwar sofort, nicht über die Speichern-Leiste; danach folgen Mediathek, Vorschauen und der Hinweis „Overlay veraltet“. Escape und „Abbrechen“ schließen ohne Nachfrage, Tastendrücke verlassen den Dialog nicht, und der Fokus geht zurück auf den auslösenden Knopf.

**Lautheit der Videos** (`src/dashboard/loudness/`, Verhalten in [videolautheit.md](videolautheit.md)): Der Browser misst nach ITU-R BS.1770-5 nach dem Hochladen und Ersetzen, nach dem Speichern eines geänderten Zuschnitts und auf „Lautstärke messen“, immer ein Video zur Zeit, Dateien bis 3 Minuten. Einen Fehlschlag meldet nur, was mit einem Knopf verlangt wurde („1 Video konnte nicht gemessen werden.“); inzwischen Gelöschtes oder Ersetztes wird still verworfen. Verglichen wird im Dashboard: Maßstab ist der untere Median dessen, was die gemessenen Videos mit ihrer Lautstärke hören lassen (mindestens drei), „deutlich lauter“ ab 3 LU darüber. Kachel, Karte und Medienliste eines Alerts nennen das; der Dialog „Zuschnitt und Ton“ schlägt in einer Zeile fester Höhe einen Wert vor, „Übernehmen“ stellt nur den Regler.

**Stimme**: Standardstimme (feste Liste), Anbieter (nur Google), Hinweis zur Freimenge. Test-Satz und "Vorhören" stehen in der Seitenspalte (erzeugt einen TTS-Clip über `POST /api/c/<id>/voices/preview`) und spielen die Stimme aus dem Entwurf; bei einer ungespeicherten Stimme steht neben dem Knopf "Ungespeicherte Stimme". Ein Stimmwechsel, "Verwerfen" und das Verlassen des Bereichs beenden eine laufende Probe, eine verspätete Antwort spielt nicht mehr. Der Test-Satz gehört nicht zum Entwurf und macht die Speicherleiste nicht unruhig.

**Topfi**: Seite mit Karte „Topfi“ (Status-Chip, Schalter "Delegation aktiv", Untertitel `embed.subtitles`, Vorschaubild) und Karte „Zugangsdaten“. Die Platzierung (`scene_place`) ändert nur „Szenen“; Widget-X, -Fuß und -Größe gibt es auf der Seite nicht, das Dashboard sendet aus `embed` nur `subtitles`. Die bisherigen `embed.x`, `embed.foot`, `embed.size` bleiben als gespeicherte Pixelkoordinaten und werden in die Szenenkoordinaten konvertiert. Der Chip zeigt immer den Zustand, nie eine Fehlermeldung einer Prüfung. Bei ausgeschalteter Delegation steht dort „Delegation ist aus“, denn ohne eingebettetes Widget meldet Topfi immer „nicht bereit“; meldet Topfi bei aktiver Delegation `no_widget`, steht dort „Kein Overlay mit Topfi verbunden“. Der Hinweis unter dem Schalter nennt je nach Lage die fehlenden Zugangsdaten, dass das Widget erst mit aktiver Delegation erscheint, „Topfi läuft im Alert-Overlay“ oder „Status nicht abrufbar“. Besitzer, Manager und Super-Admins erhalten leere Felder "Overlay-URL", "API-URL" und "API-Key". Sie gehören nicht zum Entwurf, „Verwerfen“ lässt ihre Felder stehen. Ihr Speichern wirkt sofort, die Eingaben werden nur verschlüsselt über den bestehenden Kanal-KV-Pfad gespeichert, nach dem Speichern geleert und nie wieder ausgelesen; konfigurierte Werte werden nur als Platzhalterpunkte angezeigt. Erfolg und Fehler kommen als Toast mit deutschem Text (`topfi_origin_not_allowed`, `invalid_topfi_secret`), bei einem Fehler bleiben die Eingaben stehen. „Zugangsdaten entfernen“ erscheint nur mit gespeicherten Zugangsdaten, auch wenn sie nicht mehr nutzbar sind (`credentials_stored` im Status, ohne Angaben zum Inhalt), und wirkt nach einer Rückfrage sofort; andere ungespeicherte Topfi-Einstellungen bleiben im Entwurf. Im fremden Kanal nennen Knöpfe, Rückfrage und Meldungen den Kanal. Die HTTPS-Origins beider URLs müssen in `TOPFI_ALLOWED_ORIGINS` stehen. Manager, Besitzer und Super-Admins dürfen Topfi ein-/ausschalten und die Widget-Platzierung ändern. Topfi läuft im Alert-Overlay, eine zusätzliche OBS-Quelle ist nicht erforderlich. Im Regel-Editor ist die Aktion "Topfi" nur bei Sub, Resub, Gift und Cheer wählbar.

Ab zwei Szenen nennt die Überschrift der Vorschau die Szene von Topfi („So erscheint Topfi in „IRL““), und ist nur diese nicht geöffnet, meldet die Station „Overlay“ das beim Namen. In der Seitenspalte stehen drei Karten. „Vorschau“ zeigt Topfis Szene in ihrem gespeicherten Seitenverhältnis mit der Topfi-Box an ihrer gespeicherten Stelle (Untertitel und Vorschaubild aus dem Entwurf) und „In der Szene platzieren“; fehlen Szenengröße oder Platzierung, steht dort „Die Vorschau ist nicht verfügbar.“, eine Standardlage wird nie erfunden. „Verbindung“ hat den Knopf „Verbindung prüfen“ (reiht eine Prüfung ein; nur der Alarm-Tick ruft Topfi auf) und eine Ergebniszeile mit „Letzter Verbindungsstatus: Bereit · 14:32“, bei einem anderen Tag mit Datum. Die Zeile bleibt neutral, denn auch jede Delegation fragt den Status ab und aktualisiert `last`; sie verspricht kein Ergebnis der eigenen Prüfung. Der Chip ist keine Live-Region, nur die Ergebniszeile ist eine. Das Dashboard fragt `GET /topfi/status` beim Öffnen der Seite und danach alle 15 Sekunden ab, solange der Tab sichtbar ist; während einer Prüfung jede Sekunde. „Letzte Delegation“ zeigt Ereignis, Datum und Uhrzeit, Ergebnis (Text, die Farbe nur zusätzlich) und den Link „Im Event-Log ansehen“, der das Ereignis dort auswählt. Ohne Delegation im Log steht „Keine Delegation im Event-Log.“, fehlt das Feld in der Antwort „Nicht verfügbar.“. Scheitert ein späterer Abruf, bleibt der letzte Stand mit „Stand von …“ stehen. Ohne Zugangsdaten antwortet der Server mit 503 samt Antwortkörper; das Dashboard behandelt das als normalen Status (`configured: false`).

**Verbindung/Status**: Twitch-Verbindung je Kanal (Broadcaster-Konto, Scopes, fehlende Scopes -> "Neu autorisieren"), EventSub-Abos des Kanals (die Zahl steht nur in der Twitch-Karte; Stand und Abgleich auch für Manager), WebSocket-Zahl und Overlay-Besitzer, Kanalstatus. Die Seitenspalte hat die Karten „OBS einrichten“ (drei Schritte: Browserquelle hinzufügen, unter „Szenen“ bei der Szene „URL kopieren“ und einfügen, Breite und Höhe der Szene eintragen und „Audio über OBS steuern“ anhaken; nur mit einer Szene nennt der dritte Schritt ihre Zahlen), „Testen“ (allgemeiner Testalert) und „Status“ (Queue-Größe und letzter Alert). Unter „OBS-Browserquellen“ steht je Szene eine Zeile mit Name und Zustand, darunter „Zu den Szenen“: Adressen der Szenen werden nur dort kopiert und erneuert. `GET /links` stellt die signierte Goal-Browserquellen-URL bereit; sie bleibt hier kopierbar, und Besitzer und Super-Admins erzeugen sie neu. Ohne verbundene Szene führt die Station „OBS“ mit „Zu den Szenen“ dorthin. Topfi läuft innerhalb der Overlay-Quelle und benötigt keinen zusätzlichen OBS-Eintrag. `GET /status` liefert `overlay_socket: {connected, count, ready}` (offene hibernierbare Overlay-Sockets; `ready`: ein Overlay kann abspielen), `queue_size` (Events mit `status = queued`) sowie `last_alert: {at, type} | null` (Empfangszeit und Ereignistyp des jüngsten nicht-Test-, nicht-Stream-Events mit Alert- oder Topfi-Aktion oder gespeicherter Alert-Szene). Abmelden sendet einen gleichursprünglichen JSON-POST an `/auth/logout`. Chat-Befehle dürfen höchstens auf zwei Kanälen aktiviert sein (D15). Besitzer können Manager einladen und entfernen; Super-Admins verwalten Kanäle, sperren sie und konfigurieren Topfi-Secrets. Die Teamverwaltung bleibt nach dem Demo geplant. Ist die verbundene Overlay-Seite älter als der Zuschnitt (`overlay_socket.trim_outdated`), zeigt der Status-Chip im Kopf „Overlay veraltet“ im Warnzustand (nicht im Fehlerzustand) und führt wie ohne verbundene Szene hierher; unter der Liste der Szenen steht der Hinweis, die Browserquelle in OBS neu zu laden, bis dahin liefen zugeschnittene Videos in voller Länge. Ebenso bei `overlay_socket.volume_outdated`, mit dem Hinweis, dass leiser oder stumm gestellte Videos bis dahin in der Lautstärke des Alerts spielen. Dasselbe gilt für eine Seite, die den Ablauf nach der Stimme nicht kennt (`overlay_socket.order_outdated`), mit eigenem Hinweis. Der Chip nennt mit einer Szene „Overlay verbunden“ samt Zahl der Seiten, ab zwei „1 von 3 Szenen verbunden“; Ist eine Seite offen, aber keine spielbereit (`connected` ohne `ready`), steht dort „Overlay nicht bereit“ mit dem Rat, die Browserquelle neu zu laden, ebenso an der Station „OBS“ und auf der Bühne im Pult. „Keine Szene verbunden“ erscheint erst, wenn gar keine Seite offen ist, und bietet ab zwei Szenen „Zu den Szenen“ statt einer Adresse.

### 8.3 Zustände je Bereich

| Bereich | Laden | Leer | Fehler | Erfolg |
|---|---|---|---|---|
| Regel-Tab | Skelettzeilen (feste Höhe 56 px je Zeile) | nur "Sonst"-Regel sichtbar, Hinweis "Noch keine eigenen Regeln" im reservierten Textbereich | Zeile "Konnte nicht geladen werden" + "Erneut" an fester Stelle über der Liste | Toast "Gespeichert", Zeile bleibt an ihrem Platz |
| Regel-Editor | Felder deaktiviert, Platzhalter | n/a | Inline-Fehler in fester Zeile je Feld (Platz reserviert), Toast bei Serverfehler | Toast, Dialog bleibt offen bis "Schließen" |
| Alerts | Kachel-Skelette | Hinweis + "Alert anlegen" | Toast + "Erneut" | Toast |
| Szenen | Skelettzeilen; im Editor "Szene wird geladen …" | die erste Szene gibt es immer | "Szenen konnten nicht geladen werden." + "Neu laden"; "Diese Szene gibt es nicht mehr." + "Zu den Szenen" | Toast, nach dem Löschen mit "Rückgängig" |
| Kompositions-Editor | Leinwand-Skelett im festen Rahmen, Eigenschaften deaktiviert | leere Leinwand mit Hinweis "Ebene hinzufügen" | Fehlerzeile `invalid_composition` mit Pfad, betroffene Ebene markiert | Toast "Gespeichert", Auswahl bleibt |
| Widgets | Skelettzeilen | "Noch kein Widget." + "Widget hinzufügen" | "Widgets konnten nicht geladen werden." + "Neu laden"; Fehler am Feld in reservierter Zeile | Toast, nach dem Löschen mit "Rückgängig" |
| Listen | Zeilen-Skelette | "Keine Mitglieder" | Fehlzeilen im Hinzufügen-Dialog | Toast "N hinzugefügt" |
| Medien | Kachel-Skelette | Upload-Zone mit Text | Karte zeigt Fehlerzustand (413/415 Text), Toast | Karte wird fest ersetzt (Platz bestand) |
| Stimme | Felder deaktiviert | n/a | Toast bei Vorhören-Fehler | Vorhören spielt, Toast "Fertig" |
| Topfi | Status und Rückmeldung in reservierten Zeilen; Geheimnisfelder bleiben sichtbar | "Nicht konfiguriert", leere Schreibfelder für Besitzer, Manager und Super-Admins | Statusfehler als „Status nicht abrufbar“ im Chip und im Hinweis, Speicherfehler als Toast | gecachter Status; gespeicherte Werte werden nie in die Felder geladen |
| Verbindung | Skelett; „Szenen werden geladen …“ | "Nicht verbunden", Knopf "Mit Twitch verbinden" | Zeilen mit Ursache; „Szenen konnten nicht geladen werden.“ + „Erneut laden“ | "Verbunden" |
| Bühne im Pult | „Bühne wird geladen …“ | „Noch nichts gespielt. Sende unten einen Test.“, je Szene „In dieser Szene lief zuletzt nichts.“ | „Die Bühne konnte nicht geladen werden.“ + „Neu laden“ | das letzte Ereignis als Bild |
| Vorschau/Test | Knopf zeigt Spinner im Knopf (Breite fix) | n/a | Toast "Test fehlgeschlagen" | Toast "Test gesendet" |
| Event-Log | Skelett | "Noch keine Events" | Fehlerzeile | Zeilen erscheinen oben (Liste wächst, Kopf bleibt) |

### 8.4 Barrierefreiheit und Responsives Verhalten

- Alle Bedienelemente per Tastatur; Drag-Alternative (nach oben/unten); `aria-live` für Gewichtssumme und Toasts; Beschriftungen an allen Eingaben; Kontraste nach Token-Tabelle (Text >= 7:1); Fokus sichtbar; Tabs mit `role="tablist"`; Dialoge mit Fokusfalle und `Esc`.
- Breakpoint 1280 px (Navigation oben, Seitenspalte unter dem Formular und einklappbar), unter 720 px einspaltig; keine horizontale Seitenscrollung außer in Tabellen mit eigenem Scroll.
- Medienvorschau: Videos stumm per Standard (Klick schaltet Ton).
- Kompositions-Editor: jede Zeigeraktion hat eine Tastaturalternative (Ebenenliste mit Auswahl, `Umschalt`- oder `Strg`-Eingabe für mehrere Ebenen und "nach oben/unten", Pfeiltasten für Position, Zahlenfelder für exakte Werte, Timeline-Werte als Felder); Ebenen und Griffe tragen Beschriftungen; Auswahl und Fokus sind getrennt sichtbar.

---

## 9 API-Routen

Auth-Arten: SIG (Twitch-HMAC), LINK (signiertes Link-Token mit Kanal-ID/Rolle/Generation), SES (zustandslose Session-Cookie, deren Benutzer-Epoche im Directory geprüft wird), ADM (Super-Admin-Session oder ADMIN_TOKEN-Bearer), PUB (öffentlich). Geschützte Pfade laufen zwingend über den Worker, damit Assets die Prüfung nicht umgehen.

| Methode, Pfad | Auth | Zweck |
|---|---|---|
| GET /health | PUB | L0-Probe und no-store |
| POST /eventsub | SIG | HMAC über rohe Bytes, Timestamp-Prüfung und Abgleich des Abos; Challenge wird ohne DO beantwortet. Notification bestimmt die Kanal-ID aus der Broadcaster-Bedingung (bei Raid aus to_broadcaster_user_id) und leitet an genau dieses Channel-DO weiter. |
| GET /o/<token>, /s/<token>, /goal/<token> | LINK | Kanalbezogenes Overlay der ersten bzw. einer weiteren Szene (das Topfi-Widget nur in der Topfi-Szene) und Zielleiste. MAC wird vor jedem DO-Zugriff geprüft; Generation bzw. Link-Kennung im DO geprüft. `/stage/<token>` antwortet mit 404. |
| GET /ws | LINK | tok.<token> im Subprotokoll; Rolle und optionaler Counter müssen passen. |
| GET /media/c/<id>/<key>?t=<token> | LINK oder SES | Kanalpräfix muss zum Link oder zur autorisierten Session passen; default/* bleibt gemeinsam. Range-Auslieferung wie in 10.1. |
| GET /auth/login, GET /auth/callback | PUB | Twitch-Login. OAuth-State, Identitäts- und Scope-Prüfung, Directory-User und signierte Session; Login führt zum einzelnen aktiven Kanal ohne Einladungen oder sonst zu `/channels`. |
| GET /auth/authorize?c=<id> | SES | Nur der eingeladene Besitzer, dessen Session-ID der Kanal-ID entspricht, darf Twitch-Scopes für diesen Kanal freigeben; Callback aktiviert nach erfolgreicher Prüfung den Kanal und führt zu `/settings/<id>?eventsub=<status>`. |
| POST /auth/logout, GET /auth/me | SES | Session-Cookie löschen bzw. Benutzer und Kanäle anzeigen. |
| GET /channels | PUB | Kanalauswahl mit eigenen und eingeladenen Kanälen; ohne Session Login-Aufforderung. |
| GET /settings/<id> | PUB | Einstellungsseite für einen Kanal; ohne Session Login-Aufforderung. |
| GET /api/channels | SES | Eigene und eingeladene Kanäle aus dem Directory; `super_admin` (Boolean, aus `SUPER_ADMIN_IDS`) steuert nur die Anzeige des Formulars „Kanal hinzufügen“ auf `/channels`, die Berechtigung prüft allein `POST /admin/channels`. |
| /api/c/<id>/catalog, config, alerts, rules, lists, media, voices, events, test, topfi, webhook-targets, counters, subscriptions, status | SES + Kanalrolle | Dieselben CRUD- und Validierungsrouten wie in den jeweiligen Abschnitten; jeder Aufruf autorisiert Session-Epoche, Kanalstatus und Rolle vor dem Channel-DO. Schreibzugriffe zusätzlich mit Origin == PUBLIC_BASE_URL und application/json. |
| GET /api/c/<id>/members | SES + Kanalrolle | Team mit Login, Rolle und Zeitpunkt; Besitzer und Super-Admin bekommen dazu die Twitch-ID zum Entfernen. |
| POST /api/c/<id>/members | Owner oder Super-Admin | Login per Helix auflösen und als Manager eintragen; Manager dürfen keine Mitglieder verwalten. |
| DELETE /api/c/<id>/members/<user_id> | Owner oder Super-Admin | Manager entfernen. |
| PUT /api/c/<id>/topfi/secrets | Besitzer, Manager, Super-Admin | `{overlay_url,api_url,api_key}` über den verschlüsselten KV-Pfad setzen; beide HTTPS-Origins müssen in `TOPFI_ALLOWED_ORIGINS` stehen. Werte werden weder gelesen noch unmaskiert ausgegeben. |
| DELETE /api/c/<id>/topfi/secrets | Besitzer, Manager, Super-Admin | Zugangsdaten entfernen und Delegation ausschalten (6.2); antwortet mit 204, auch wenn keine gespeichert sind. |
| GET /api/c/<id>/topfi/status | SES + Kanalrolle | Kanalbezogenen gecachten Topfi-Status aus dem Channel-DO; kein Topfi-Netzwerkaufruf. Enthält `last_delegation: {seq, at, type, outcome} \| null`, auch im Körper der 503-Antwort `topfi_not_configured`. `outcome` ist `running`, `played`, `unconfirmed` (Ende nicht bestätigt), `fallback` (Ersatz-Alert) oder `failed`. Das ist das jüngste echte Ereignis (nicht `is_test`), das nachweislich an Topfi gesendet wurde: `plan.topfi.sent_at` ist gesetzt, bei Altzeilen ersatzweise `job_id`, `may_play_until` oder eine Zahl in `render.topfi.status`; `attempts` allein belegt das nicht. Die Suche liest je Zeile vom Index `event_recent` bis zum ersten Treffer. `failed`, `expired` und `ignored` ergeben `failed`; ein gewählter Ersatz-Alert (`plan.topfi.local`) `fallback`; `delegated` ohne `deadline_at` ergibt `played`, wenn `render.topfi.state` `done` ist, sonst `unconfirmed`; alles andere `running`. |
| POST /api/c/<id>/topfi/check | SES + Kanalrolle | Statusprüfung für einen Alarm-Tick einreihen; die Oberfläche liest den gecachten Status. |
| POST /api/c/<id>/topfi/test | SES + Kanalrolle | Synthetisches Test-Event einreihen; mit `run_fx=true` kann Topfi im Stream tatsächlich sprechen, so sendet es „Topfi testen“ immer. Ohne läuft der Ersatz-Alert. |
| GET /api/c/<id>/topfi/jobs/:event_id | SES + Kanalrolle | Lokalen Status eines Topfi-Events ohne Geheimnisse lesen. |
| GET/PUT /api/c/<id>/topfi | SES + Kanalrolle | Liest und schreibt die Topfi-Widget-Einstellungen; `GET` nennt dazu den Platz `scene_place`. `PUT` nimmt `enabled`, `embed` und `preview_media_id`; das feste Widget hat keinen delete-Pfad. |
| GET/POST /api/c/<id>/widgets | SES + Kanalrolle | Widgets auflisten bzw. eines anlegen (201). |
| PUT/DELETE /api/c/<id>/widgets/<widget_id> | SES + Kanalrolle | Ändern bzw. löschen (204), nur mit `expected_revision` und `expected_record_id`. |
| POST /api/c/<id>/widgets/<widget_id>/show, …/hide | SES + Kanalrolle | In allen Szenen, in denen es liegt, ein- bzw. ausblenden (204), optional nur das mit `expected_record_id` gemeinte Widget. |
| GET/POST /api/c/<id>/overlays, PUT /api/c/<id>/overlays/<key> | SES + Kanalrolle | Szenen auflisten, anlegen (201) bzw. ändern. |
| DELETE /api/c/<id>/overlays/<key> | SES + Kanalrolle | Szene löschen (204). |
| POST /api/c/<id>/overlays/<key>/rotate | Owner oder Super-Admin | Der Szene eine neue Adresse geben. |
| PUT /api/c/<id>/overlays/<key>/content | SES + Kanalrolle | Alles Geänderte einer Szene speichern, alles oder nichts (204). |
| PUT /api/c/<id>/topfi/overlay | SES + Kanalrolle | Topfi in eine andere Szene legen. |
| GET /api/c/<id>/links, POST /api/c/<id>/links/<role>/rotate | Kanalrolle; Rotation Owner oder Super-Admin | URLs anzeigen bzw. Link-Generation erhöhen (Overlay-Link der ersten Szene und Goal-Link). |
| GET /admin/channels, POST /admin/channels | ADM | Kanäle auflisten bzw. mit {login} anlegen. Helix löst Login zu Broadcaster-ID auf; neuer Eintrag ist invited und erhält den Broadcaster als owner. POST nutzt einen injizierbaren Helix-Resolver. |
| POST /admin/channels/<id>/suspend | ADM | `{suspended:true}` oder ohne Feld: Kanal sperren; Directory-Status und Channel-DO werden aktualisiert, Sockets geschlossen, Alarm gelöscht. `{suspended:false}`: Kanal freigeben (siehe unten). |
| GET /admin/c/<id>/export, POST /admin/c/<id>/import | ADM | Konfiguration ohne Secrets sichern bzw. vollständig ersetzen (siehe unten). |
| GET /admin/c/<id>/topfi/status | ADM | Status einer bestehenden Kanal-Topfi-Konfiguration samt `last_delegation`; unbekannte Kanal-ID wird vor dem DO-Lookup abgewiesen. |

Sperren und Freigeben laufen vollständig im Channel-DO unter dem EventSub-Lease, samt Directory-Status. Die Freigabe setzt zuerst den Directory-Status (`active`, wenn der Kanal im Channel-DO aktiviert ist, sonst `invited`) und hebt die lokale Sperre als letzten Schritt auf; scheitert sie vorher, war der Kanal nie offen. Fehler: `409 active_channel_limit`, `503 directory_unavailable`, `503 channel_unavailable`; bricht ein Vorgang ab, stellt der Alarm die Sperre auf beiden Seiten wieder her. Die Antwort nennt den Status, ein nicht gesperrter Kanal bleibt unverändert. Danach gelten Links und laufende Sessions wieder und der EventSub-Abgleich läuft an. Events aus der Sperrzeit werden nicht nachgeholt; bei der Sperrung getrennte Overlay- und Zielleisten-Quellen müssen in OBS neu geladen werden.

Status, Abo-Abgleich und Test gibt es für angemeldete Nutzer unter `/api/c/<id>`.

**Export und Import.** Beide Routen sind nur für Super-Admins (wie `/admin/channels`: `ADMIN_TOKEN` oder Super-Admin-Sitzung; der Import prüft zusätzlich Origin und `application/json`). Eine unbekannte Kanal-ID wird vor dem DO-Lookup abgewiesen.

- `GET /admin/c/<id>/export` liefert ein JSON mit den Schlüsseln `format` (`alertwerk-channel-export`), `version` (`2`), `rules`, `overlays`, `alerts`, `lists`, `counters`, `webhook_targets`, `media` und `settings`, dazu `widgets` (`{kind, name, settings, places:[{overlay,x,y,sw}]}`), wenn der Kanal welche hat. `overlays` nennt die Szenen (`{key, name, w, h}`, für `main` nur `key` und `name`, nie eine Adresse), auch wenn es nur die erste gibt. Jeder Alert hat `places` mit jeder Szene, in der er liegt, `main` eingeschlossen (`{overlay, on, x?, y?, sw?}`; `x`, `y`, `sw` nur für einen eigenen Platz und nie in `main`); eine leere Liste heißt, er liegt nirgends. Je Widget stehen die Plätze in allen Szenen. Adressen fremder Seiten sind nie dabei, `address` in einer Datei ist ein unbekannter Schlüssel. `rules` und `alerts` tragen ihre Dokumente unverändert; `lists` enthalten die Mitglieder (Twitch-ID, Login, Anzeigename), `counters` Name, Anzeigename, Stand und Ziel. `settings` enthält Szenengröße (`alert_box`), Hintergrund (`scene_bg`), Zeitzone, Follow-Welle, `platform_gift_user_id`, `suppress_anonymous_gifts`, Warteschlangen- und Chat-Limit (`queue_max`, `chat_global_cap_per_min`), Sperrbegriffe und die TTS-Stimme. Die Listenmitglieder bestehen aus Twitch-IDs und Logins; die Exportdatei ist wie Personendaten zu behandeln. Webhook-Ziele erscheinen nur mit `id` und `name`, Medien nur als Verweis (`id`, `name`, `kind`, `mime`, `bytes`). Nie enthalten sind Topfi-Zugangsdaten und Topfi-Einstellungen, Webhook-URLs, Token, verschlüsselte Blöcke, Dateiinhalte, Ereignisprotokoll, Warteschlange, Statistik, Caches, Sitzungen und Mitglieder oder Rollen. Alle `id`-Felder sind nur Verweisschlüssel innerhalb der Datei.
- `POST /admin/c/<id>/import` (Body höchstens 8 MiB) ersetzt Regeln, Alerts, Listen samt Mitgliedern, Zähler, Widgets, `settings` und die Stimme des Zielkanals vollständig; fehlt `widgets`, gilt die Liste als leer. Szenen ersetzt er nicht (siehe „Szenen im Import“). Eingeblendete Widgets werden dabei ausgeblendet, und alle Adressen fremder Seiten sind danach weg. Widgets unbekannter Art überspringt der Import und nennt sie in der Antwort (`skipped`). Bilder in Widgets werden wie die der Alerts zugeordnet; fehlende nennt die Rückfrage, mit Zustimmung behält der Eintrag nur seinen Text und entfällt ohne. Liegt unter einer solchen ID kein Bild, ist das ein Formfehler (`media_kind`). `install_at` des Zielkanals bleibt unberührt. Gelesen werden die Versionen 1 und 2 (zum Unterschied siehe „Szenen im Import“); unbekannte `format`- oder `version`-Werte und unbekannte Schlüssel werden mit 400 abgewiesen. Ein Stand, der nur Version 1 kennt, lehnt Version 2 mit `unsupported_version` ab, bevor er etwas ändert. Geprüft wird mit denselben Validatoren wie in der normalen API (Regeln, Kompositionen, Listen, Einstellungen), geschrieben wird in einer einzigen Transaktion: jeder Fehler (400, mit `fields`) lässt den Kanal unverändert. Ist noch ein Alert in der Warteschlange oder eine Aktion offen, antwortet der Import mit 409 `channel_busy`. Auf Kanaldaten einer späteren Version antwortet er mit 503 `delete_locked` (3.4).
- Szenen im Import: `main` ist immer die erste Szene, wie sie auch heißt, und übernimmt den Namen aus der Datei. Weitere werden nach dem Namen zugeordnet: Eine gleichnamige bekommt die Größe aus der Datei und behält ihre Adresse, eine fehlende wird angelegt, nicht genannte bleiben bestehen, ohne die neuen Alerts. Ein doppelter Name, auch gegen den künftigen der ersten Szene, ist `400 validation_failed`; wären es danach mehr als 20 Szenen, `409 overlay_limit`, beides ohne Änderung. Version 2 gilt wörtlich: Ohne `overlays` oder ohne die Liste `places` eines Alerts ist es `400 validation_failed`, und ein Alert liegt genau in den genannten Szenen. In Version 1 liegt ein Alert in der ersten Szene und ist dort an, solange die Datei dort nichts anderes nennt; `places` darf fehlen, und ohne `overlays` liegen alle Alerts nur in der ersten Szene. Ein Widget braucht keinen Platz in `main`. Ein Platz in einer Szene, die die Datei nicht kennt, und ein Widget unbekannter Art entfallen ohne Rückfrage; die Antwort nennt sie in `skipped` (`{widgets:[{name, kind}], places:[{kind, name, overlay}]}`), und `imported.overlays` zählt die Szenen der Datei. Topfi bleibt in seiner Szene.
- Interne Ids werden neu vergeben und konsistent umgeschrieben (Regel-, Alert-, Listen- und Medien-Ids sowie Alert-Verweise in Aktionen, Listen-Verweise in Bedingungen und Medien in Kompositionen und Hintergrund). Medien werden im Zielkanal über Name, Art und Größe gefunden, Webhook-Ziele über ihren Namen. Fehlt ein Verweis, antwortet der Import mit 409 `missing_references` und listet `missing_media` und `missing_webhook_targets`. Mit `?allow_missing=1` wird trotzdem importiert: das Alert-Sound-Medium wird geleert, Ebenen mit fehlendem Medium und Webhook-Aktionen ohne Ziel entfallen, ein fehlendes Hintergrundbild wird zum Schachbrett; die Antwort nennt dieselben Listen. Danach leitet der Import bei `tts.order` den Anker am Video ab (7.1), erst dann wird geprüft und geschrieben. Ein Fehler in `settings` meldet nur `settings` mit dem Code `invalid`.
- Nach dem Import haben alle Datensätze neue `record_id`s und die Einstellungsrevision steigt; offene Dashboards laufen damit in einen Konflikt, statt den Import zu überschreiben. Ändert sich der Abo-Bedarf, wird wie beim Anlegen einer Regel einmal ein EventSub-Abgleich eingeplant.

Die Regeln-API akzeptiert für `event_type` Werte aus `rule_event_types`, einschließlich `alertwerk.sub`; neue Regeln mit `channel.subscribe` oder `channel.subscription.message` werden mit `400 invalid_event_type` abgewiesen. Die eingehenden Twitch-Ereignisse behalten ihre EventSub-Typen.

Regeln des Typs `alertwerk.sub` haben das Feld `include_gifts` (boolean, Vorgabe `false`): Beim Anlegen gilt `false`, wenn es fehlt, beim Ändern bleibt der gespeicherte Wert. `POST /rules/:id/preview` nimmt optional `as` an: `"sub"` (Vorgabe, wie ohne `as`) oder `"gift"`. `"gift"` prüft die gespeicherte Regel als `channel.subscription.gift` und lässt Felder weg, die es nur bei Subs gibt, in `fields` wie in `event`; bei `is_anonymous: true` hat das Geschenk keine Person. Es gilt nur für eine Sub-Regel, deren gespeicherter Haken gesetzt ist, sonst `400 validation_failed` mit `field:"as"` und `code:"include_gifts"`. Ein anderer Wert meldet `code:"enum"`.

Die kanalbezogenen CRUD-Unterpfade bleiben gegenüber Rev. 2 gleich, mit `/api/c/<id>` als Präfix:

- `GET /catalog`, `GET/PUT /config`.
- `GET/POST /alerts`, `GET/PUT/DELETE /alerts/:id`; `GET /rules?event_type=`, `POST /rules` (neue Regeln stehen über „Sonst“; mit `after_record_id` in einem Schritt direkt unter dieser Regel desselben Ereignisses, sonst `400 validation_failed` mit `field:"after_record_id"` und `code:"not_found"`), `GET /rules/counts`, `PUT/DELETE /rules/:id`, `POST /rules/reorder`, `POST /rules/:id/preview`.
- Widgets (jede Kanalrolle; schreibend wie oben mit Origin und `application/json`, Body höchstens 16 KiB, unbekannte Schlüssel `400 validation_failed`):
  - `GET /widgets` -> `{widgets: [{id, record_id, revision, kind, name, settings, place:{x,y,sw}, places: [{overlay, place}], shown_in: [key], content_print, live: {shown_at, hide_at, notice}|null, chat, overlay_outdated, overlay_denied, address_host, address_revision}]}`. `places` nennt die Szenen, in denen das Widget liegt, die erste vorn, `shown_in` die, in denen es zu sehen ist; `live` meint den Lauf, gleich in welcher. `chat` sagt, ob das Widget den Chat hört: `not_needed`, `unauthorized`, `local`, `ok`, `pending`, `no_slot` oder `error` (9.1). `notice` ist `capped`, wenn einer Runde von Hot Words an einer Obergrenze Stimmen verloren gingen, sonst `null`. `overlay_outdated` gilt je Widget: Es ist in einer Szene eingeblendet, deren Seite es nicht zeigen kann, weil er `widgets` nicht kennt oder, bei Text und Bild, `text_image` nicht, bei einer fremden Seite weder `web_page` noch `web_page_denied`. `overlay_denied`: Eine solche Seite meldet `web_page_denied`. `content_print` ist ein Fingerabdruck von Name und Einstellungen, ohne Platz, Auge und Adresse. `address_host` ist der Host der Adresse einer fremden Seite, `address_revision` die Revision, mit der sie zuletzt geändert wurde; beide sonst `null`. Darf die gespeicherte Adresse nicht benutzt werden (Herkunft von Topfi), ist nur `address_host` `null`. Die Adresse selbst gibt keine Route zurück.
  - `POST /widgets` `{kind, name, settings?, address?}` legt an; das Widget liegt danach in keiner Szene. Fehler: `400 widget_kind_unknown`, `400 validation_failed` (Name 1 bis 40 Zeichen und je Kanal nur einmal), `409 widget_kind_unavailable`, `409 widget_kind_taken` (Art, die nur einmal geht), `409 widget_kind_limit` (Höchstzahl der Art erreicht), `409 widget_limit`; bei Text und Bild meldet `validation_failed` für ein Bild, das fehlt, im Papierkorb liegt oder keins ist, `items[n].media_id` mit `media_missing`; für eine Art, die den Chat liest, auch `409 chat_capacity` (kein Chat-Platz frei) und `503 authorization_unavailable` (das Verzeichnis antwortet nicht).
  - `PUT /widgets/:id` `{name?, settings?, address?, expected_revision, expected_record_id}` ändert nur, was genannt ist; `settings` als Ganzes. `address` gibt es nur bei einer fremden Seite (sonst `400 validation_failed`, `unknown_key`), auch bei `POST`; ungültig ist es `validation_failed` am Feld `address` mit `url`, `length`, `credentials`, `own_host` oder `topfi_origin`, ohne den Wert zu wiederholen. Den Platz ändert `PUT /overlays/:key/content`. `DELETE /widgets/:id` nimmt die beiden Erwartungen. Fehler wie bei Regeln: `400 invalid_expected_revision`, `409 revision_conflict` (mit `revision`), `409 record_identity_conflict` (mit `revision`, `record_id`), dazu `404 widget_not_found`.
  - `POST /widgets/:id/show` und `…/hide` nehmen optional `{expected_record_id}` und gelten für alle Szenen, in denen das Widget liegt; eine einzelne Szene schaltet `PUT /overlays/:key/content`. `expected_record_id` nennt das gemeinte Widget, weil ein Import die Nummern neu vergibt: Ist es unter dieser Nummer ein anderes, antworten beide `409 record_identity_conflict` (mit `revision` und `record_id`) und schalten nichts; in falscher Form (kein Text, leer, über 64 Zeichen) `400 validation_failed`; ohne Angabe gilt, was die Nummer heute trägt. `show` ändert dort nichts, wo es schon zu sehen ist. `hide` geht auch, wenn nichts eingeblendet ist. Fehler von `show`: `404 widget_not_found`, `409 channel_suspended`, `409 widget_empty` (Text und Bild ohne Eintrag, fremde Seite ohne Adresse), `409 chat_unavailable` (die Art liest den Chat, und `chat` ist weder `ok` noch `local`), `409 widget_not_placed`, wenn es in keiner Szene liegt. Ein Widget ohne Platz geht an kein Overlay, und `!hotwords` schaltet es weder ein noch aus. `place` in der Antwort meint die erste Szene; ohne Platz dort nennt sie den Standardplatz.
- Szenen (schreibend mit Origin und `application/json`, unbekannte Schlüssel `400 validation_failed`; Regeln in 3.1):
  - `GET /overlays` -> `{overlays: [{key, record_id, revision, name, w, h, url, alerts, widgets, topfi, connected}]}`, die erste vorn (`key` `main`, `record_id` und `revision` `null`). `url` ist die Adresse für OBS, `alerts` zählt die dort eingeschalteten, `widgets` die dort liegenden, `topfi` sagt, ob Topfi dort liegt, `connected` die verbundenen Seiten.
  - `POST /overlays` `{name, w, h, copy_of?}` legt an (201, die Szene). Mit `copy_of` (Schlüssel) übernimmt sie alle Alerts, die dort liegen, mit Platz und an oder aus wie dort, und die Widget-Plätze; eingeblendet ist nichts. Fehler: `400 validation_failed`, `404 overlay_not_found` (`copy_of`), `409 overlay_limit`.
  - `PUT /overlays/:key` `{name?, expected_revision, expected_record_id}` benennt um; für `main` ohne Erwartungen. Die Größe ändert `…/content`. Fehler: `400 validation_failed`, `400 invalid_expected_revision`, `409 revision_conflict`, `409 record_identity_conflict`, `404 overlay_not_found`.
  - `POST /overlays/:key/rotate` -> `{url}`; schließt nur die Seiten dieser Szene (`link_rotated`), für `main` wie `POST /links/overlay/rotate`. Fehler: `403 forbidden`, `404 overlay_not_found`, `409 channel_not_active`.
  - `DELETE /overlays/:key` `{expected_revision, expected_record_id}` (204) schließt ihre Seiten. Fehler wie beim Ändern, dazu `403 forbidden`, `409 overlay_required` (`main`), `409 topfi_inside`, `503 delete_locked`.
  - `GET`, `POST`, `PUT` und `rotate` antworten ohne `LINK_KEY` mit `503 link_signing_unavailable`.
  - `PUT /overlays/:key/content` (auch `main`; die Grenze für den Body ist aus den Grenzen für Alerts und Widgets berechnet, jeder gültige Auftrag passt hinein; Antwort 204, mit `shown: "auto"` 200) schreibt alles Geänderte einer Szene: `{size?: {from, to}, alerts?: [{id, record_id, placed?, on?, x?, y?, sw?}], widgets?: [{id, record_id, shown?, placed?, x?, y?, sw?, content?: {from, name?, settings?}, address?: {to, from_revision}}], topfi?: {placed?, from?, x?, y?, sw?}}`, mindestens eines. `size.from` und `size.to` sind `{w, h}`, `x`, `y`, `sw` je `{from, to}`. **Verglichen werden Werte, nicht Revisionen, je Feld:** Ein Feld ist ein Konflikt, wenn der gespeicherte Wert weder `from` noch `to` ist; ist er schon `to`, ist nichts zu tun; geschrieben werden nur genannte Felder. `on`, `shown` und `placed` nennen das Ziel und haben nie einen Konflikt, außer beim Umzug von Topfi. `placed: true` legt ein Widget am Standardplatz in die Szene, einen Alert eingeschaltet am Platz aus `frame`, soweit kein Feld etwas anderes nennt; `false` nimmt es heraus, auch aus `main`, und verträgt sich bei einem Alert mit keinem anderen Feld (`400 validation_failed`, `mutually_exclusive`). Schalter oder Platz eines Alerts, der dort nicht liegt, ergeben ohne `placed: true` `409 alert_not_placed`. In `main` schreibt der Platz eines Alerts `frame` und die Größe `alert_box` samt `preset`. Reihenfolge in einer Transaktion: Größe, Inhalt und Adresse, Plätze und Hinzugefügtes, einblenden, ausblenden, herausnehmen; lehnt etwas ab, ist nichts geschrieben. Alles außer Ein- und Ausblenden steht in einem Eintrag im Verlauf; nur Ein- und Ausblenden schreibt keinen und erhöht keine Revision. Danach bekommt jede betroffene Seite eine `widgets`-Nachricht mit dem Endstand und, wenn betroffen, die Seite von Topfi direkt dahinter `topfi_config`. Geänderter Inhalt eines Widgets geht an die Seiten aller seiner Szenen. Ablehnungen zu einem Element nennen `kind` (`alert`, `widget`, `topfi`) und, für Alert und Widget, `id`: `409 revision_conflict`, `409 record_identity_conflict`, `404 overlay_not_found`/`alert_not_found`/`widget_not_found`, `409 topfi_busy` (ohne `kind`), `409 alert_not_placed`/`widget_not_placed`/`chat_unavailable`/`widget_empty`/`channel_suspended`/`widget_place_limit`, `400 validation_failed` (auch `document_too_large`).
    - **Inhalt eines Widgets** (gilt in allen Szenen): `content.from` ist der gesehene `content_print`, `settings` ersetzt die Einstellungen als Ganzes; `address` gibt es nur bei einer fremden Seite, `from_revision` ist die gesehene `address_revision` oder `null`. Geprüft und geschrieben wird wie bei `PUT /widgets/:id`, Fehler am Feld `widgets[n].name`, `.settings…` oder `.address`, ohne die Adresse zu wiederholen; je Widget gilt für beides zusammen dieselbe Größe wie dort (`validation_failed`, `too_large`). Bei Namen zählt nur, wie die Widgets danach heißen: Sie können im selben Auftrag tauschen oder nachrücken; `duplicate` ist ein Name, den ein anderes Widget behält oder ein früheres im Auftrag neu bekommt. Konflikt (`409 revision_conflict` mit `part`: `content` oder `address`) ist es, wenn weder der gesehene noch schon der gewünschte Stand gespeichert ist. Ohne `placed: true` geht es nur für ein Widget, das hier liegt (`409 widget_not_placed`), nie neben `placed: false` (`mutually_exclusive`). Im Verlauf steht von einer neuen Adresse nur der Host vorher und nachher.
    - **`shown: "auto"`**, nur mit `placed: true`: Ein hinzugefügtes Widget wird eingeblendet, wenn es am Ende der Transaktion geht. Bei `chat_unavailable` oder `widget_empty` bleibt es aus, alles andere wird gespeichert; jeder andere Grund lehnt das Ganze ab. Lag es schon hier, bleibt sein Auge. Steht `"auto"` im Auftrag, ist die Antwort `200` `{not_shown: [{id, record_id, reason}]}`, auch leer.
    - **Topfi:** Ohne `placed` gelten die Platzfelder nur, wenn er hier liegt. `placed: true` und `from` (Schlüssel der Szene, in der der Sender ihn sah) gehen nur zusammen. Liegt er schon hier, ist nichts zu verlegen; liegt er in `from`, zieht er wie bei `PUT /topfi/overlay` um, und mitgesendete Platzfelder werden auch dann verglichen; sonst `409 revision_conflict`. Beschäftigt: `409 topfi_busy` für den ganzen Auftrag.
  - `PUT /topfi/overlay` `{overlay, expected?}` -> `{overlay}`. `expected` nennt die Szene, in der der Sender Topfi sah: Liegt er inzwischen weder dort noch schon am Ziel, `409 revision_conflict` mit `kind: "topfi"`; ohne Angabe wird nicht verglichen. Solange ein Auftrag läuft oder wartet, `409 topfi_busy`; eine fehlende oder unbekannte Angabe `404 overlay_not_found`. Liegt er schon dort, antwortet sie ohne Eintrag mit 200, auch während er spricht. Sonst ein Eintrag (Einstellungen `topfi`): Die Seiten der alten Szene verlieren das Widget, die der neuen bekommen es.
- `GET/POST /lists`, `GET/PUT/DELETE /lists/:id`, `GET/POST /lists/:id/members`, `DELETE /lists/:id/members/:user_id`.
- `POST /voices/preview` `{text, voice}` -> `{url, ms, cache_hit}`: höchstens 200 Zeichen und 400 Bytes wie im Stream (gezählt nach der Bereinigung des Texts), sonst 400. Neu erzeugt werden höchstens 20 Audios je Minute und Kanal, danach 429 `rate_limited`; ein bereits gespeichertes Audio zählt nicht und kommt auch dann noch.
- `GET/POST /media` (GET liefert neben `media` die Belegung `usage: {count, bytes, deleting, max_count, max_bytes}`, gezählt wie beim Upload: ohne `default/*`, mit den zur Löschung vorgemerkten Medien (`deleting` nennt ihre Anzahl, sie fehlen in `media`), ohne laufende Reservierungen), `PATCH/DELETE /media/:id`, `GET/PUT /voices`, `POST /voices/preview`, `GET /events`, `GET /events/:seq`, `POST /events/:seq/replay`, `POST /test` (auch `force_alert_id`, `force_alert_record_id` und `force_media_id`, 5.6).
  - `PATCH /media/:id` benennt um (`name`) und/oder setzt den Zuschnitt eines Videos (`trim_start_ms`, `trim_end_ms`; je `null` oder ganze Millisekunden, nur gemeinsam, beide `null` hebt ihn auf). Die Felder werden gegen die wirksamen Grenzen geprüft (`src/shared/media-trim.ts`): `range`, `order`, `too_short` (Ausschnitt mindestens 1 s), `end_required` (Start mit offenem Ende nur bei bekannter Dateilänge), `not_video`; dazu `required` (ein Feld fehlt) und `unknown_key`. Antwort 200 mit `id`, `name`, `kind`, `bytes`, `duration_ms`, `trim_start_ms`, `trim_end_ms`; vorgemerkte oder fehlende Medien ergeben 404. Gespeichert wird normalisiert (Start 0 und Ende gleich der bekannten Länge werden zu `null`). `GET /media` liefert beide Felder je Eintrag, ein Upload `null`. Alerts bleiben unverändert. `volume` (Zahl 0..1 oder `null`, nur bei Videos, sonst `not_video`; außerhalb `range`) setzt die Lautstärke; gespeichert wird auf volle Prozent gerundet (Hundertstel), was dabei 1 ergibt, als `null`. Was der Body nicht nennt, bleibt; `GET /media` und die Antwort nennen das Feld.
  - `PUT /media/:id/loudness` speichert, was der Browser gemessen hat: `state` (`ok`, `silent`, `unreadable`), nur bei `ok` `lufs` (−70 bis +10), dazu `url`, `trim_start_ms`, `trim_end_ms` der Messung. Rollen und Herkunftsprüfung wie `PATCH`. `404 media_not_found`, `400` mit Feld (auch `not_video`), `409 media_changed`, wenn Datei oder Zuschnitt nicht mehr passen. `unreadable` ersetzt nie ein `ok`, das für dieselbe Datei und denselben Zuschnitt gilt. Antwort 200 mit `id` und `loudness`. Jede Antwort mit einem ganzen Medium nennt `loudness: {state, lufs}` oder `null`, nie den Schlüssel der Datei.
- `GET /media/trash` nennt die Medien im Papierkorb mit Löschzeit, Person und Frist, `POST /media/:id/restore` holt eines zurück, `POST /media/:id/purge` mit `{trashed_at}` aus dieser Liste löscht es vorzeitig (fehlt der Wert oder ist er ungültig, `400 validation_failed` mit `required` bzw. `range`). `GET /changes/media/:id` liefert seine Datei zur Ansicht: nur mit Session und Rolle, nie über einen Overlay-Link, mit `Cache-Control: no-store`.
- Änderungsverlauf (Besitzer, Manager, Super-Admin; Verhalten in [aenderungsverlauf.md](aenderungsverlauf.md), Typen in `src/shared/changes.ts`):
  - `GET /changes?kind=&deleted=1&cursor=&limit=` listet die Einträge, neueste zuerst, 50 je Seite, höchstens 100, je Eintrag höchstens 5 Elemente mit `element_count`; `deleted_count` zählt, was `deleted=1` über alle Seiten zeigt.
  - `GET /changes/<seq>?cursor=&limit=` liefert die Elemente seitenweise mit Stand davor und, wenn er sich belegen lässt, danach (`available`). Fehler beider: `400 invalid_changes_query`, `404 change_not_found`.
  - `POST /changes/restore/plan` prüft und ändert nichts. Body `{seqs, exclude?, rules?, remove_imported?}` mit höchstens 200 Einträgen. Die Antwort nennt je Element `full`, `limited` oder `impossible` mit Gründen, die zugehörigen Regeln, was von einem Import entfernt würde, und `plan_id`, `needs_choice`, `applicable`, `needs_chat_slot`. Fehler: `400 invalid_restore_request`, `404 change_not_found`, `413 body_too_large`, `503 authorization_unavailable`.
  - `POST /changes/restore` wendet an, Body wie oben mit `plan_id`, alles in einer Transaktion mit einem Eintrag. Antwort `{seq, restored, chat_rules: [{record_id, name, state: "active"|"pending"|"off", reason?}]}`. Ohne Änderung: `409 plan_changed` (mit `plan`, `null` nach Ablauf eines Eintrags), `409 restore_not_applicable`, `409 in_use` (mit `used_by`), `409 change_history_full`, `400 invalid_restore_request`, `403 forbidden`, `413 body_too_large`, `500 change_log_failed`, `503 authorization_unavailable`, `503 delete_locked`.
- Regeln tragen in Antworten `activation: "pending" | "failed" | null`: Eine zurückgeholte Chat-Regel bleibt ausgeschaltet, bis der Kanal seinen Chat-Platz bestätigt hat (`pending`), oder dauerhaft, wenn er keinen bekommt (`failed`). Beim Anlegen und Ändern wird das Feld ignoriert.
- `GET/PUT /topfi`, `PUT/DELETE /topfi/secrets` (Besitzer, Manager, Super-Admin), `GET /topfi/status`, `POST /topfi/check`, `POST /topfi/test`, `GET /topfi/jobs/:event_id`; `GET/POST /webhook-targets`, `DELETE /webhook-targets/:id`.
- `GET /counters`, `POST /counters` (Label anlegen, stabilen Slug `[a-z0-9_-]{1,32}` generieren), `PUT/PATCH /counters/:name` (Label ändern und/oder Ziel setzen), `DELETE /counters/:name` (409 mit referenzierenden Regelnamen, solange eine Regel den Zähler verwendet), `POST /counters/:name/reset`; `GET /subscriptions` und `POST /subscriptions/reconcile` (Owner, Manager und Super-Admin); `GET /status`; `GET/POST /members`, `DELETE /members/:user_id`.
- `GET /users/lookup` (jede Kanalrolle, liest nur) mit genau einem von `login` oder `ids` (1 bis 100 verschiedene Twitch-IDs, durch Komma getrennt) -> `{users: [{user_id, login, display_name}], not_found: [...]}`. Ein unbekannter Name ist `200` mit leerem `users`. Fehler: `400 validation_failed` (beides oder keines: `login`, `ambiguous_shape`; falsche Form: `login`, `member` bzw. `ids`, `members`), `502 helix_unavailable`.

Jede Alert-Antwort nennt in `places` je Eintrag `{overlay, on, place}`: jede Szene, in der er liegt, `main` eingeschlossen (Platz aus `frame`); `place` ist `null` ohne eigenen Platz. Eine Szene ohne Eintrag heißt, er liegt dort nicht. `POST /alerts` legt einen Alert an, der in keiner Szene liegt; mit `copy_of` (optional, `record_id` eines Alerts) übernimmt er dessen Szenen, Zustand und Plätze; unbekannt: `400 validation_failed` (`copy_of`, `not_found`). Alert-CRUD behält Revision und `record_id` bei. `GET/POST /alerts` und `GET/PUT /alerts/:id` transportieren `doc.frame` und `doc.tts.text` unverändert, wenn gesetzt; der Alert-Dokumenttyp bleibt `v:2`. Ein Update hat weiterhin `{ "name": "Raid", "doc": { ... }, "expected_revision": 4, "expected_record_id": "<record-id>" }`. Ein Rahmen ist zum Beispiel `{ "w": 800, "h": 200, "x": 10, "y": 70, "sw": 50 }`; der optionale Sprechtext steht als `"text": "{name}, danke!"` in `doc.tts`. Weglassen von `frame` bewahrt Vollbildverhalten. Ungültige Werte antworten mit `400 invalid_composition` samt Feldpfad; Konflikt- und Record-Identity-Prüfungen bleiben unverändert.

`PUT /config` akzeptiert den Editor-Hintergrund zusätzlich zu den bestehenden Feldern: `{ "expected_revision": 1, "scene_bg": { "kind": "checker" } }`, `{ "kind": "black" }`, `{ "kind": "white" }` oder `{ "kind": "image", "media_id": 12 }`. Die Solid-Varianten haben nur das Feld `kind`; die Bildvariante genau `kind` und `media_id`. Ein Bild muss ein nicht zur Löschung markiertes Medium vom Typ `image` sein. Erfolg antwortet mit `{ "config": { ... }, "block_terms": [], "revision": 2 }`; die Revision zählt wie bisher die Konfigurationsänderungen. Fehlt `scene_bg`, verwendet die Oberfläche Schachbrett.
`PUT /config` nimmt außerdem `platform_gift_user_id` (String aus Ziffern, höchstens 25, oder `null`) und `suppress_anonymous_gifts` (boolean) an, jeweils optional und mit derselben Revisionsprüfung. Ungültige Werte antworten `400 validation_failed` mit `field` und `code` (`twitch_id` bzw. `boolean`); die Konfiguration bleibt unverändert.
`PUT /config` nimmt ebenso `queue_max` (ganze Zahl 1 bis 100) und `chat_global_cap_per_min` (ganze Zahl 1 bis 1000) an, optional und mit derselben Revisionsprüfung. Alles andere (Nichtzahl, Bruch, außerhalb des Bereichs) antwortet `400 validation_failed` mit `field` und `code` `range`.

Die Topfi-Platzierung ändert das Dashboard über `PUT /api/c/<id>/overlays/<key>/content` der Szene, in der Topfi liegt. `GET /api/c/<id>/topfi` antwortet zum Beispiel mit `{ "enabled": false, "embed": { "x": 960, "foot": 750, "size": 480, "subtitles": true }, "scene_place": { "scene": { "w": 1920, "h": 1080 }, "x": 50, "y": 25, "sw": 25 } }`. Gespeichert werden ganze Pixel im Raster 1920×1080 (`embed.x` 0..1920, `embed.foot` 0..1080, `embed.size` 100..1920); ein Platz außerhalb wird abgewiesen. `PUT /api/c/<id>/topfi` nimmt `embed` entgegen, die Untertitel stehen in `embed.subtitles`. Es gibt keinen Löschvorgang für Topfi.

`GET /status` enthält für die Einstellungsseite `overlay_socket: {connected, count, ready}` aus den offenen hibernierbaren Overlay-WebSockets aller Szenen, `scenes: [{key, name, connected, count}]` je Szene, `queue_size` als Zahl der Events im Status `queued` sowie `last_alert: {at, type} | null`. `last_alert` wählt den jüngsten nicht-Test-, nicht-Stream-Event mit Status `queued`, `playing`, `done`, `failed`, `delegating` oder `delegated`, dessen Plan eine Alert-Aktion mit gültiger Alert-ID oder Topfi-Aktion mit gültiger Ersatz-Alert-ID enthält, oder dessen Render-Datensatz eine gespeicherte Szene enthält. `at` ist dessen `received_at`, `type` der EventSub-Typ; Chat-Antworten allein und fehlerhafte Events ohne Alert-Aktion oder Szene zählen nicht. `connected` und `count` zählen jeden offenen Socket. `ready` heißt, dass mindestens eine Szene eine Seite nach der Regel der Zustellung hat: `hello` ist angekommen und das Lebenszeichen höchstens 90 Sekunden alt. Die Abfrage ändert den Besitzer nicht und sendet nichts an das Overlay, auch wenn sie das Objekt erst weckt.

Rollenmatrix (D14): Manager, Owner und Super-Admin dürfen Regeln, Alerts, Medien, Listen, Konfiguration, Tests, Discord-Ziele sowie Topfi-Schalter und Widget-Platzierung bearbeiten und Overlay-URLs ansehen. Nur Owner und Super-Admin dürfen Links rotieren und Manager einladen oder entfernen; das Team ansehen, Szenen anlegen, ändern und löschen, Alerts je Szene schalten, Topfi verlegen, Medien im Papierkorb endgültig löschen und die Twitch-Ereignisse sehen und abgleichen dürfen auch Manager. Nur der Owner, wenn er mit dem Broadcaster-Konto angemeldet ist, darf Twitch autorisieren. Topfi-Zugangsdaten (Overlay-URL, API-URL, API-Key) setzen und entfernen Owner, Manager und Super-Admin; nur Super-Admins dürfen Kanäle anlegen, sperren oder freigeben. Eingeladene Kanäle sind bis zur Autorisierung für ihren Owner, ihre Manager und Super-Admins sichtbar; Fremde bleiben ausgesperrt. Owner, Manager und Super-Admins bearbeiten dort Konfiguration, Medien und Topfi-Einstellungen, Owner und Super-Admins laden Mitglieder ein und entfernen sie; Verbindungs-, Link- und Chat-Funktionen antworten bis zur Autorisierung mit `409 channel_not_active`.

Allgemein: JSON-Fehler mit passenden Statuscodes; Antworten no-store. Keine Route schreibt Tokens, Schlüssel oder Webhook-URLs in Antworten oder Logs. Die Kapazitätsprüfung D15 begrenzt aktive Kanäle auf drei und den Chat (Regeln und Widgets, die ihn lesen) auf höchstens zwei Kanäle.

### 9.1 EventSub-Abos

Jedes aktive Channel-DO verwaltet nur seine EventSub-Abos. Der Worker prüft nach HMAC für jede Notification Typ, Version, Callback und die typspezifische Bedingung. Der Kanal ergibt sich aus broadcaster_user_id, außer bei channel.raid aus to_broadcaster_user_id. Unbekannte, gesperrte oder nicht abonnierte Kanäle erhalten 204 ohne Schreibzugriff. Der Worker beantwortet Challenges ohne Directory- oder Channel-DO-Aufruf.

| Typ (Version) | Bedingung je Kanal | Benutzerscope |
|---|---|---|
| `channel.raid` (1) | `to_broadcaster_user_id` | keiner |
| `channel.follow` (2) | `broadcaster_user_id`, `moderator_user_id` = Broadcaster | `moderator:read:followers` |
| `channel.subscribe`, `.subscription.gift`, `.subscription.message` (1) | `broadcaster_user_id` | `channel:read:subscriptions` |
| `channel.subscription.end` (1) | `broadcaster_user_id` | `channel:read:subscriptions` |
| `channel.chat.notification` (1) | `broadcaster_user_id`, `user_id` = autorisiertes Broadcaster-Konto | `user:read:chat` und `user:bot` |
| `channel.cheer`, `channel.bits.use` (1) | `broadcaster_user_id` | `bits:read` |
| `channel.channel_points_custom_reward_redemption.add` (1) | `broadcaster_user_id` | `channel:read:redemptions` |
| `channel.shoutout.create`, `.receive` (1) | `broadcaster_user_id` und `moderator_user_id` | `moderator:read:shoutouts` |
| `channel.hype_train.begin/progress/end` (2) | `broadcaster_user_id` | `channel:read:hype_train` |
| `channel.chat.message` (1) | `broadcaster_user_id`, `user_id` = autorisiertes Broadcaster-Konto | `user:read:chat` und `user:bot` |
| `channel.chat.message_delete`, `.clear_user_messages` (1) | `broadcaster_user_id`, `user_id` = autorisiertes Broadcaster-Konto | `user:read:chat` und `user:bot` |
| `stream.online`, `stream.offline` (1) | `broadcaster_user_id` | keiner |

Abos verwenden das App-Token und PUBLIC_BASE_URL/eventsub. `channel.subscription.gift` wird auch dann abonniert, wenn nur eine aktive Sub-Regel mit gesetztem Haken `include_gifts` Geschenke braucht; fällt sie weg und braucht keine Geschenk-Regel das Abo, wird es abbestellt. `channel.subscription.end` wird genau dann zusätzlich angelegt, wenn `channel.subscribe` nützlich ist. `channel.chat.notification` wird angelegt, wenn `channel.subscribe` nützlich ist oder eine aktive Regel der Geschenk-Reihenfolge (auch eine Sub-Regel mit `include_gifts`), die etwas abspielen kann, `{recipient}` benutzt: im Text, in Aktionen, in Varianten mit Anteil über 0 % oder in deren Alerts samt Ersatz-Alert. Deshalb gleicht auch das Speichern eines Alerts die Abos ab. Eine reine Geschenk-Regel macht den Abo-Zustand nicht nötig und verwirft keinen Sub-Snapshot. Nach Migration 10 stößt ein aktivierter, nicht gesperrter Bestandskanal den bestehenden EventSub-Abgleich für diese Typen an. Das Channel-DO reconciled Abos für seine Broadcaster-ID und entfernt ausschließlich IDs aus seinem eventsub_state. Revocation wird dem betroffenen Channel-DO gemeldet; widerrufene Benutzer-Autorisierung erhöht die Benutzer-Epoche im Directory und macht vorhandene Sessions ungültig. Das Chat-Abo bleibt standardmäßig aus und darf nach D15 nur auf zwei Kanälen aktiviert sein. Die Tabellenwerte und Zusatzscopes in 10.3 bestimmen die Abo- und Aktionsberechtigungen.

**Chat-Bedarf.** `eventSubTypes()` nimmt `channel.chat.message` auf, wenn eine aktivierte Chat-Regel etwas auslösen kann oder ein Widget existiert, das den Chat liest, ob eingeblendet oder nicht. Beide teilen sich den einen Chat-Platz des Kanals; Abo und Platz gehen zurück, wenn beides fehlt. Ein solches Widget braucht außerdem `channel.chat.message_delete` und `channel.chat.clear_user_messages`; eine Chat-Regel nicht. Ohne Platz entfallen alle drei, Platz und `chat` hängen aber allein an `channel.chat.message`. Fehlen einem Kanal mit Widget die beiden Abos, plant das Objekt beim Start einmal einen Abgleich ein. Beide Typen sind keine Regelereignisse: `ingest` reicht sie ohne `seen_id` und Ereignisprotokoll an die Widgets weiter. Beim Anlegen eines Widgets reserviert der Worker den Platz vorher, wie bei einer Regel. Findet der Abgleich keinen freien Platz, steht `chatSlotMissing: true` in seinem Stand (`kv.eventsub_sync_status`). Aus diesem Stand, den aktiven Abos und einem geplanten Versuch folgt `chat` eines Widgets, ohne Frage ans Verzeichnis: `unauthorized` (Kanal nicht autorisiert oder nicht aktiv), `local` (keine öffentliche Adresse), `ok` (Abo aktiv), `pending` (Versuch geplant), `no_slot` (kein Versuch geplant, Platz fehlte), sonst `error`. Aus `no_slot` und `error` führt nur ein neuer Abgleich, etwa `POST /subscriptions/reconcile`, auch wenn inzwischen ein Platz frei ist.

---

## 10 Sicherheit & Secrets

### 10.1 Grundsätze

- Secrets nur über `wrangler secret put` bzw. `.dev.vars` (in `.gitignore`, Commit 1). `.dev.vars.example` enthält ausschließlich Platzhalter. Kein hart codierter Kanal, Account, Client, Gateway oder Token in Code, Fixtures, `wrangler.jsonc` oder Tests (`git grep -nE '[0-9]{6,}'` muss leer sein; Test-IDs sind höchstens 4-stellig).
- `wrangler.jsonc` enthält Bindings, DO-Klassen, Migrationen, Assets und die Custom-Domain-Route `alertwerk.esembe.app`; `workers_dev` ist aus, außer in der Umgebung `test` für eigene Testinstanzen. Die Domain ist Konfiguration, kein Secret. `run_worker_first` schützt die Pfade aus Abschnitt 9. Worker-Logs/Traces dürfen keine URL-Zugangsdaten enthalten.
- `PUBLIC_BASE_URL` steuert Callback und Origin-Prüfung; `TOPFI_ALLOWED_ORIGINS` enthält die erlaubten Topfi-Origins. Es gibt keine globale Broadcaster-ID.
- Zeitkonstante Vergleiche (`crypto.subtle.timingSafeEqual` bzw. Hash-Vergleich) für alle Token, Admin-Token, HMACs.
- **Kanalzugang**: Link-Tokens der Form `<id>.<role><gen>.<mac>` signieren Rolle, Kanal-ID und Generation mit `LINK_KEY`. Der Worker validiert MAC zeitkonstant vor jedem Channel-DO-Zugriff; das DO prüft die Generation. Rollen sind `o` (Overlay) und `g` (Goal). Der Link einer weiteren Szene, `<id>.s<link_id>.<mac>`, hat statt der Generation eine zufällige Kennung (7.5); er öffnet ihre Seite, ihren Socket und das Medien-Tor wie der Overlay-Link. Rollen und Kanäle sind nicht austauschbar. Das Medien-Tor trennt Szenen nicht: Jeder Overlay- oder Szenen-Link öffnet jedes Medium des Kanals, dessen Adresse bekannt ist. Overlay-Seiten setzen `Referrer-Policy: no-referrer` und `Cache-Control: no-store`.
- **Keine Zugangsdaten in Logs**: kein Token, kein Secret, keine vollen Webhook-URLs (nur Host), keine URLs mit Token oder Query.
- OAuth: einmaliger kurzlebiger State im signierten `__Host-aw_oauth`-Cookie, 10 Minuten, beim Callback verglichen und gelöscht. Identitätslogin fragt keine Scopes an; `/auth/authorize?c=<id>` nutzt `force_verify=true` und fordert für den Broadcaster die Scopes aus 10.3 an. Callback prüft die Twitch-Identität und gewährten Scopes, bevor Tokens im Kanal-DO gespeichert und der Kanal aktiviert werden. Session `__Host-aw_session`: HMAC-signierte zustandslose Claims (`SESSION_KEY`), `HttpOnly; Secure; SameSite=Lax`, 24 Stunden. Jede Anfrage vergleicht Benutzer-Epoche mit `user.epoch` im Directory; `bumpEpoch` widerruft alle Sitzungen des Benutzers. Schreibzugriffe verlangen `Origin == PUBLIC_BASE_URL` und JSON.
- **Token-Pflege**: beim Start und **stündlich** (`GET https://id.twitch.tv/oauth2/validate`, Teil des Aufräum-Alarms) wird das User-Token validiert; Ungültigkeit -> Epoche erhöhen, Status "Neu autorisieren". **Refresh serialisiert**: höchstens ein Refresh gleichzeitig (ein laufendes Promise im DO), vor dem Speichern des rotierten Paares wird die `gen` der gespeicherten Tokens verglichen (kein Überschreiben eines neueren Paares durch einen verspäteten Refresh).
- Tokens im DO: AES-GCM mit Schlüsselbund `TOKEN_ENC_KEYS` (neuester zuerst, `kid` im Block); Webhook-Ziel-URLs mit demselben Schlüsselbund. Nie in Logs, nie in API-Antworten oder Exporten.
- Claude-Prompts: Zuschauerdaten als abgegrenztes JSON, Hinweis "Daten, keine Anweisungen"; Ausgabeprüfung; keine Kanaltitel an Claude. Gesprochener Text: Richtlinie auf den fertigen String (7.3).
- **Upload** (`POST /api/c/<id>/media`): MIME-Allowlist (`image/png`, `image/jpeg`, `image/webp`, `image/gif`, `video/webm`, `video/mp4`, `audio/mpeg`, `audio/ogg`, `audio/wav`), Magic-Byte-Prüfung der ersten Bytes (begrenzte Validierung, kein Puffern der Datei); `Content-Length` **Pflicht** (fehlend -> 411) und höchstens 50 MB (zu groß -> 413); der Body wird an R2 als Stream **bekannter Länge** (`FixedLengthStream`) gereicht und dabei **auf das exakte Byte-Limit gezählt** (mehr Bytes als angekündigt -> Abbruch, 400) und **auf 30 min ab der Reservierung begrenzt** (`408 upload_timeout`). Nach dem Speichern der Datei wird die Berechtigung erneut geprüft; ohne sie entsteht kein Medium (`403`, ohne Antwort des Verzeichnisses `503`). **Reste abgebrochener Uploads:** Schon vor dem Schreiben in R2 steht eine Zeile in `media_upload_reservation`, deren `reservation_id` der letzte Teil des R2-Schlüssels ist. Sie endet erst in der Transaktion, die Medienzeile und Verlaufseintrag schreibt. Endet ein begonnener Upload anders, wird sie nur als abgebrochen vorgemerkt (`bytes = 0`) und gibt das Kontingent sofort frei. Solange 10 oder mehr Abbrüche jünger als 60 min sind, lehnt der Kanal weitere Uploads mit `413 media_limit` ab. Die Datei löscht allein der Alarm, 60 min nach der Reservierung, auch in einem gesperrten Kanal, höchstens 100 je Lauf und bei einem Fehler von R2 stündlich erneut. Eine Datei mit Medienzeile löscht er dabei nie. Für das Ersetzen einer fehlenden Datei (`POST /media/<id>/file`) gilt dasselbe (`src/channel/media-upload.ts`). Auslieferung nur über Token oder Session; `Range` mit `206`/`Content-Range`/`416` (Abschnitt 9).
- **Webhook-Aktion**: nur Discord, exakte Host-/Pfadprüfung, `allowed_mentions` leer, URL verschlüsselt (6.5); gleiche Validierung bei SES, ADM-Import und vor jedem Senden; keine Weiterleitungen. OBS-Passwort verlässt den Browser nie.
- **Topfi**: pro Kanal verschlüsselter Block `{overlay_url,api_url,api_key}`; beide HTTPS-Origins müssen exakt in `TOPFI_ALLOWED_ORIGINS` stehen. API-Key bleibt im Channel-DO und wird nur an die API-URL gesendet; ein Widget-Key im Overlay-URL-Fragment wird nur in der signierten Overlay-Seite gerendert. Der Server folgt keinen Weiterleitungen; der Rahmen im Overlay folgt ihnen, die CSP verlangt nur `https` (Auflage an Topfi in 7.7). postMessage-Prüfung nach Abschnitt 7.7. Dashboard-API-Antworten enthalten URL und API-Key nach dem Speichern nicht im Klartext. Zuschauertext bleibt Text und wird escaped.

### 10.2 `.dev.vars.example`

```ini
# Twitch-App (dev.twitch.tv), Redirect-URI = PUBLIC_BASE_URL + /auth/callback
TWITCH_CLIENT_ID=replace-me
TWITCH_CLIENT_SECRET=replace-me
# EventSub-Signatur: 10-100 druckbare ASCII-Zeichen; 32-64 sind ein guter Zufallswert
EVENTSUB_SECRET=replace-me-with-random-ascii-secret
# Twitch-IDs der Super-Admins, kommasepariert
SUPER_ADMIN_IDS=replace-me
# Geheimnisse: min. 32 Zeichen, z. B. `openssl rand -hex 32`
ADMIN_TOKEN=replace-me-random-32-chars-min
LINK_KEY=replace-me-random-32-bytes-base64
SESSION_KEY=replace-me-random-32-bytes-base64
# Schlüsselbund, neuester zuerst: kid:base64(32 Bytes) (Komma-getrennt)
TOKEN_ENC_KEYS=v1:replace-me-base64-32-bytes
# Öffentliche Basis-URL des Workers (lokal http://localhost:22173)
PUBLIC_BASE_URL=http://localhost:22173
# Aktiviert lokale HTTP-Ausnahmen nur in `wrangler dev`; nicht für Deployments setzen.
DEV_MODE=1
# Cloudflare AI Gateway (Claude)
CF_ACCOUNT_ID=replace-me
AI_GATEWAY_ID=replace-me
AI_GATEWAY_TOKEN=replace-me
ANTHROPIC_API_KEY=replace-me
# Google Cloud TTS: setze entweder den API-Schlüssel oder das Service-Konto.
GOOGLE_TTS_API_KEY=replace-me
# Alternative: base64-kodiertes Service-Konto-JSON.
# GOOGLE_SA_KEY_B64=replace-me
# Zulässige Topfi-Origins, kommasepariert; kanalbezogene Secrets werden verschlüsselt im Channel-DO gespeichert.
TOPFI_ALLOWED_ORIGINS=https://replace-me.example
```
Die Topfi-Origin-/Schlüsselwerte werden pro Kanal von Besitzer, Manager oder Super-Admin gesetzt und verschlüsselt gespeichert; sie stehen daher nicht in der Variablenliste. Lokale Entwicklung mit `pnpm dev` auf Port 22173; `PUBLIC_BASE_URL` ist lokal `http://localhost:22173`.

### 10.3 OAuth-Scopes (vollständig)

Für den normalen Login wird zunächst kein Scope angefordert; Twitch muss diesen Ablauf mit leerer Scope-Liste zulassen (Abschnitt 14). Kanalautorisierung fordert anschließend immer alle Scopes aus `OAUTH_REQUIRED_SCOPES` (`src/twitch.ts`) an; fehlt einer, schlägt die Autorisierung fehl. Es sind: `moderator:read:followers`, `channel:read:subscriptions`, `bits:read`, `channel:read:redemptions`, `moderator:read:shoutouts`, `channel:read:hype_train`, `user:read:chat`, `user:write:chat`, `user:bot`, `moderation:read`, `channel:read:vips`. Der Raid selbst läuft mit App-Token; das Chat-Abo `channel.chat.message` und die Abos zur Moderation (9.1) laufen ebenfalls mit App-Token und setzen voraus, dass der Broadcaster `user:read:chat` und `user:bot` gewährt hat. Das Senden von Chat-Nachrichten nutzt das Benutzer-Token (`user:write:chat`). `/auth/me` meldet fehlende Scopes.

---

## 11 Limits & Performance

### 11.1 Cloudflare Free Plan (Richtwerte; vor dem Deploy in der aktuellen Doku gegenprüfen)

D15 begrenzt diesen Worker auf höchstens drei aktive Kanäle; höchstens zwei aktive Kanäle dürfen den Chat lesen, für Regeln oder Widgets. Quoten bleiben kontoweit und müssen über alle Kanäle zusammen überwacht werden.

| Ressource | Limit (Free) | Verbrauch in Alertwerk |
|---|---|---|
| Worker-Requests | 100.000/Tag | je Webhook 1; je Overlay-Seitenaufruf 1; je Medium 1 (Range-Anfragen zählen einzeln, laufen Worker -> R2, nicht über das DO); Chat-Nachrichten: 1 je Nachricht (Abschnitt 11.3) |
| Worker-CPU | 10 ms je Request | Webhook-Pfad: HMAC + DO-Call, deutlich darunter; Base64-Dekodierung von TTS im DO (`Uint8Array.fromBase64`), in `wrangler tail` auf `exceededCpu` prüfen; Upload-/Admin-Pfade im deployten Worker messen |
| Subrequests je Request/Aufruf | 50; sechs gleichzeitige ausgehende Verbindungen | Tick-Kette je Alert höchstens ca. 10 (Token, Users, Channel, Claude, TTS, R2, Topfi (Status + POST je Versuch), Chat, Webhook); der Tick begrenzt Fan-out (2.3 Regel 10) und überträgt Überschuss an den nächsten Alarm |
| DO CPU | 30 s aktive CPU je Aufruf (Standard) | getrennt vom 10-ms-Worker-Limit und von der 8-s-Kettendeadline; Tick bleibt weit darunter |
| Durable-Object-Requests | 100.000/Tag | je Webhook 1 + Tick + WS-Nachrichten (eingehende WS-Nachrichten 20:1 gewichtet) |
| DO SQLite Schreibzeilen | 100.000/Tag; 5 Mio. Lesezeilen/Tag; 5 GB gesamt; 13.000 GB-s/Tag | **Schreibbudget**: je Nicht-Chat-Event ca. 20–40 geschriebene Zeilen inkl. Index-Updates und Statusübergänge (`seen_id`, `event`, Cooldown, `stat`, `recent`, `raider`/`sub_seen`, Übergänge queued/playing/done) und Aufräumlöschungen; Abo-Events ergänzen höchstens wenige Zustands-/Hinweiszeilen; ein irrelevanter Chat-Hinweis schreibt 0 Zeilen, ebenso ein Hinweis auf Beschenkte ohne Regel mit `{recipient}` und jeder aus einer Gift-Bomb. Der Helix-Abgleich liest höchstens drei Seiten je Tick, also bis zu 300 Abos je Tick, und schreibt pro Snapshot-Seite einmal je gültiger Nutzerzeile. Das entspricht grob 2.500–5.000 Events/Tag. Chat ohne passende Regel: 0, in einer Runde von Hot Words höchstens eine je 5 s, außerhalb eine je angenommenem `!hotwords stop` (11.3). Messung je Eventart ist Pflicht (Test `write-budget`, 12) |
| Zusätzliche EventSub-Abos | keine separate EventSub-Kostenbelastung | Pro aktivem Subscribe-Kanal kommen `channel.subscription.end` und `channel.chat.notification` hinzu; die Chat-Meldungen auch, wenn eine Geschenk-Regel `{recipient}` benutzt (9.1). |
| R2 | 10 GB, 1 Mio. Klasse-A, 10 Mio. Klasse-B je Monat (Standard-Speicher) | Medien <= 50 MB je Datei; je Kanal höchstens 100 eigene Medien und insgesamt 500 MB; TTS-Clips (Lifecycle 7 Tage auf `tts/`). **R2 muss im Konto abonniert/eingerichtet sein; die Freimenge hat Überschreitungskosten** (Abschnitt 14) |
| Workers Assets | frei | Einstellungsseite, Overlay |

Pro Raid ca. 2 Worker-Requests, ca. 5 DO-Requests, 6 von 50 Subrequests, <= 200 TTS-Zeichen, ca. $0,0001 Claude (Schätzwerte, vor dem Gate messen).

### 11.2 Zeitlimits externer Aufrufe

Jeder externe Aufruf: `AbortSignal.timeout(min(Stufenlimit, Restzeit))`, `fetcher: typeof fetch` injizierbar, kein SDK-Retry.

| Aufruf | Limit |
|---|---|
| Twitch App-Token, Get Users, Get Channel, Get Streams, Rollen-Abrufe | je 2000 ms (parallel) |
| Claude (`maxRetries:0`, `timeout:3000`, `thinking:{type:"disabled"}`, `output_config:{effort:"low"}`, `max_tokens:200`, kein `temperature`) | 3000 ms |
| Google TTS | 4000 ms |
| Topfi `GET /api/v1/status` (Alertwerk-Wert, kein Cache) | 1500 ms |
| Topfi `POST /api/v1/events` (Alertwerk-Wert; Wiederholung bei unklarem Ausgang je Versuch eigener Tick, bis `stage_deadline = occurred_at + 183 s`; höchstens 30 POST/min) | 3000 ms |
| Chat senden | 2000 ms |
| Webhook-Ziel (Discord) | 3000 ms |
| OBS-Rückmeldung (über Overlay, als persistierter Alarm) | 3000 ms |
| 7TV-Emote-Liste (im Alarm-Tick als eigene Hintergrundaufgabe, außerhalb der gemeinsamen Deadline; zwei Listen nacheinander, höchstens 8 MB je Antwort) | je 10000 ms |
| **Gesamtkette je Tick-Verarbeitung** | **8000 ms gemeinsame Deadline**; jede Stufe bekommt die verbleibende Zeit |
| Wiedergabe-Deadline je Alert | `Medien + TTS + 2 s`, höchstens 60 s; serverseitig `+ 3 s` |
| TTL eines wartenden Events | 120 s (unabhängig von der Verbindung) |
| Reconnect-Backoff Overlay | 750 bis 30000 ms |

Das App-Token wird im DO gecacht (`kv.app_token`, mit Puffer 60 s vor Ablauf erneuert). MP3 24 kHz/32 kbps, TTS-Key `sha256(provider, voice, finalString)`, R2-Lifecycle 7 Tage auf `tts/`; `/media` mit `Cache-Control: private, max-age=604800`.

### 11.3 Chat-Last

**Das Chat-Abo ist standardmäßig aus.** Es wird erst mit der ersten aktivierten Chat-Regel oder dem ersten Widget angelegt, das den Chat liest (9.1), und D15 erlaubt es auf höchstens zwei Kanälen. Jede zugestellte Chat-Nachricht kostet einen Worker- und einen DO-Request und, solange keine Regel passt, **keine** Schreibzeile (Silent-Pfad); passt eine Regel, gelten die Schreibzeilen aus 11.1. Bei 100.000 Requests/Tag gilt eine Obergrenze von etwa 40.000 Chat-Nachrichten pro Tag zusammen mit allen anderen Events; die Nutzung prüft der Betreiber im Cloudflare-Dashboard, Alertwerk zählt und warnt nicht selbst. Vor dem Aktivieren im Betrieb werden Schreibzeilen je Event und die kontoweite Request-Zahl gemessen.

**Hot Words.** Auf einem Kanal ohne Chat-Regel schaltet das Widget diese Last ein, dauerhaft und auch ohne Runde; auf einem mit Chat-Regel kommen keine Requests dazu. Eine Runde schreibt höchstens eine Zeile je 5 s, dazu Ein- und Ausblenden, angenommene Commands und die Alarmzeit: in 10 Minuten etwa 125 Zeilen. Gelesen werden in einer Runde 3 bis 6 Zeilen je Nachricht, dazu höchstens einmal je Sekunde 8 für die Anzeige und je Zwischenstand 3; außerhalb einer Runde keine, außer 3 für ein `!hotwords` und einmal 3 nach einem Start des Objekts oder nach dem Ausblenden. Ein angenommenes `!hotwords stop` schreibt auch dort eine Zeile. An die Overlays geht höchstens eine Nachricht je Sekunde und Seite. Solange etwas zu senden oder zu speichern ist, hält ein Zeitgeber das Objekt im Speicher, höchstens 5 s nach der letzten Zählung. Löschungen und Timeouts kommen als eigene Requests dazu. Die 7TV-Listen werden höchstens alle 10 Minuten geholt, solange eine fehlt oder das Widget eingeblendet ist ([widgets-und-hot-words.md](widgets-und-hot-words.md#8-kosten)).

---

## 12 Tests

Zusätzlich zu den unten aufgeführten allgemeinen Tests deckt `tests/worker/sub-upgrade.test.ts` Abo-Upgrades ab: Stufe 1→3 in allen vier Event-Reihenfolgen mit event- und snapshotgespeistem Vorzustand; Prime→Stufe 3 mit `prime_paid_upgrade`, Helix-/Eventzustand und gewöhnlicher Resub-Meldung; Geschenk→bezahlt; neues Prime-Abo; mehrere Vorauszahlungsmonate; fehlende Meldung mit Hold-Timeout; sofortiger Pfad ohne Upgrade-Regel; doppelte Subscribe-, End- und Chat-Zustellungen; End ohne Subscribe, unbekannter Nutzer und abgelaufene Wechsel-Gnadenfrist; fehlender Token/Scope; Snapshot-Paging, Abschluss, Teilfehler, neuere Eventdaten und Broadcaster-Filter; irrelevante/anonyme Chat-Meldungen; Alarm ohne Schleife und Schreibbudget. RTL-Tests prüfen die vier Bedingungen, Enum-Werte, „Upgrade“-Vorlage und Platzhalter-Chips; Event-Log-Tests prüfen Upgrade-Status und zugeordnete/fehlende Chat-Meldungen. Die Beispielszenarien verwenden ausschließlich anonyme Fixture-IDs und Namen.

Stack wie in Chatwerk: vitest mit `@cloudflare/vitest-pool-workers` bzw. `@cloudflare/vitest-plugin` (`tests/worker/*.test.ts`), Playwright für E2E, kein Twitch-Mock-Server, injizierter Fetcher. Fixtures: `tests/fixtures/eventsub/<typ>.json` (Platzhalterwerte, kurze IDs), eine Datei je Typ **und Version**, unabhängig aus der Twitch-Referenz gewonnen (nicht aus dem Katalog abgeleitet), plus Varianten (anonymer Gift, Resub mit leerem Text, Bits mit Emotes).

L0-Mehrkanaltests: signierte Link- und Session-Tokens (Fälschung, Rolle, Ablauf, Cookie-Attribute); forged MAC darf kein Channel-DO instanziieren; Kanal-A-Token gegen Kanal B ergibt 404; Session-Epoche, Mitgliedschaft, Kanalstatus und Rollenmatrix; Directory-RPCs, Einladung, Manager und Super-Admin; Admin-Kanalanlage mit injiziertem Helix-Resolver; Sperre schließt Sockets, löscht Alarm und stoppt Ingest; Topfi-Secrets werden allowlist-geprüft/verschlüsselt; D15: vierter aktiver Kanal wird abgelehnt und Chat-Regel-Prüfung lässt höchstens zwei Kanäle zu.

Karten im Wertkartenstil (protects / fails_when / why_new / seam / no_claim):

1. `tests/worker/eventsub.test.ts`. protects=nur Twitch löst Kosten und Sprache aus; fails_when=falsche Signatur, Replay über 10 min, Challenge/Revocation brechen oder die Bedingung je Typ wird pauschal geprüft; Fälle: HMAC über rohe Bytes, Raid mit `to_broadcaster_user_id` wird akzeptiert (Raid mit fremdem Ziel verworfen), Chat-Notification nur mit passendem `user_id`, Version/Callback-Abweichung verworfen, Header-Zeitstempel der ersten Zustellung erreicht `ingest`, Revocation erhöht `user.epoch` und stößt den Kanalabgleich an; why_new=kein Code vorhanden; seam=Worker-`fetch`; no_claim=echte Twitch-Signatur.
2. Dedupe (`tests/worker/channel.test.ts`, `write-budget.test.ts`). protects=kein doppelter Alert bei Twitch-Retry; fails_when=Ledger oder Transaktion wandert; Fälle: Wiederzustellung nach **mehr als 500 dazwischenliegenden Events** (Ledger unabhängig vom Log) bleibt ignoriert; Ledger-Eintrag, Merge-Eintrag und Entscheidung entstehen atomar (Abbruch in der Transaktion hinterlässt nichts); Trimmen löscht nie `queued`/`playing`/`pending_eval`/`delegating`, nie den Halter (`deadline_at`), nie Zeilen mit `next_try_at` oder `fx_pending`; seam=DO `ingest`; no_claim=DO-übergreifend.
3. Queue und Bühne (`tests/worker/channel.test.ts`). protects=Alerts überlappen nie, bleiben nie hängen, Priorität überholt ohne zu unterbrechen, der Scheduler dreht nie leer; fails_when=Zustandsmaschine (Tabelle 5.2) regrediert; seam=`runDurableObjectAlarm`; Fälle: jeder Übergang der Tabelle; zweiter Raid während `playing/sent` -> Deadline bleibt; `delivery_id` falsch -> `done` ignoriert; neue Seite während der Wiedergabe (Hibernation: Zustand aus `serializeAttachment` wiederhergestellt) bekommt den laufenden Alert nicht; Abriss vor `started` -> kein zweites Senden; mehrere Ziele: Bühne frei erst nach allen `done` oder an der Frist; Queue-Überlauf (Priorität 0 verdrängt) und **20 wartende Priorität-1-Events -> eingehendes verworfen**; TTL 120 s auch mit verbundenem Overlay; `seq` entscheidet bei gleicher `received_at`; kein Alarm bei nicht-leerer Queue ohne Ziel (Alarm = ältestes `queued` + 120 s); höchstens ein Halter (Unique-Index); no_claim=echte Audiolänge.
4. `tests/worker/rules.test.ts`. protects=genau der richtige Alert für das richtige Event; fails_when=Reihenfolge, Operator, Null-Semantik, Cooldown-ohne-Durchfallen, Gewichtswahl oder Blocklist-Vorfilter regredieren; seam=`evaluate()` rein mit Fixtures; **Fixtures je Event-Typ** (alle 16 Typen aus 1.2), Fälle: first match, Sonst-Fallback (nicht abschaltbar: `enabled=0` -> 400), Cooldown `rule` und `user` (Ablehnung in der Queue gibt ihn nicht zurück), anonym trifft keine Liste, **negative Operatoren über Arrays** (`nin`/`not_in_list`: ein verbotenes Element unter mehreren -> falsch), Blocklist per ID und per Begriff -> `blocked`, `weightedPick` mit festem Zufall (70/20/10, Grenzen 0, 69.99, 70, 99.99; Gewicht 0 nie gewählt; Zufallswert im Plan gespeichert), `force_choice` außerhalb des Bereichs -> Fehler, `force_rule_id`, Summe ungleich 100 abgewiesen, **mehrere Alert-/Topfi-Aktionen über `always_actions` plus jede Variante abgewiesen**, "Sonst" nur `ignore` schreibt außerhalb Chat eine `ignored`-Zeile (und `count_as` zählt), Chat-Spam-Guards; no_claim=Twitch-Realdaten.
5. `tests/worker/conditions.test.ts`. protects=abgeleitete Bedingungen rechnen richtig (`local_time` über Mitternacht und Zeitzone, `first_sub`, `raid_count` vor dem Hochzählen, `session_count` inkl. aktuellem Event, `combo`, `event_rate`, `role` aus Badges bzw. Cache (Follower nur remote), `same_game`, `account_age_days`); fails_when=Cache-Grenzen oder Zählreihenfolge kippen; Fälle: **`pending_eval` nutzt den Snapshot** (Zähler laufen zwischen Ingest und Tick weiter, das Ergebnis ändert sich nicht), lokale Bedingungen zuerst (kein `pending_eval`, wenn eine lokale Bedingung scheitert), Zeitüberschreitung bei entfernten Daten ist `false` plus `enrich_failed`, Cooldown-Reihenfolge je Bereich nach `seq`, Tick-Grenze von ca. 10 Events mit Überlauf in den nächsten Tick; seam=`evaluate()` mit `EvalEnv`-Stubs und `pending_eval`-Pfad im DO.
5b. Follow-Welle (`tests/worker/channel.test.ts`). protects=eine Follow-Flut flutet weder Overlay noch Topfi, und die Zusammenfassung erscheint genau einmal; fails_when=Schwelle, Fenster, Zustand oder Ende regredieren; Fälle: die ersten 10 Follows laufen durch, das 11. ist `ignored` mit `follow_wave` und startet die Welle; ignorierte Follows landen in `recent` und halten die Welle aktiv; Rate fällt unter die Schwelle, nach 60 s darunter genau **ein** `alertwerk.follow_wave` mit `count` = Anzahl ignorierter; ein neues Follow vor dem Ende setzt `below_since` zurück; zweite Welle danach; Konfiguration (`threshold`, `window_s`) wirkt; Zustand überlebt Hibernation/Neustart (Alarm aus `recent` neu berechnet); Test-Follows zählen nicht; Zusammenfassungs-Alert über die "Sonst"-Regel wechselbar; seam=`ingest` + `runDurableObjectAlarm` mit festem Takt.
6. `tests/worker/catalog.test.ts`. protects=Vokabular deckt jedes dokumentierte Payload-Feld ab; fails_when=Katalog und die unabhängig gewonnenen EventSub-Payload-Fixtures je Version auseinanderlaufen; seam=jedes Blattfeld jeder Fixture muss in `catalog.ts` stehen **oder** in der begründeten Liste `catalog.uncoveredLeaves` (je Eintrag Pfad und Grund, z. B. Shared-Chat-Quellfelder); fixiert u. a.: Resub mit **leerem** `message.text` und Emote-`begin`/`end`, Bits-Emotes mit `format[]`, Einlösestatus inkl. `unknown`, Hype Train **v2 ohne `all_time_high_*`** und Beitragsart `other` bei `begin`, Chat ohne `user_intro`; prüft zusätzlich Operatoren je Typ und deutsche Labels (nicht leer).
7. `tests/worker/actions/*.test.ts` für `chat_reply`, `webhook`, `obs_scene` und `counter`; `alert`, `topfi` und `ignore` in `channel.test.ts`, `topfi.test.ts` und `rules.test.ts`: `alert` (Teilergebnisse bei Deadline), `topfi` (siehe 13), `chat_reply` (fixed/claude, Ausgabeprüfung, Fallback-Text, `reply_to_trigger`, Schleifenschutz, `is_sent=false` -> `failed` mit `drop_reason`), `webhook` (Discord-Host/Pfad **exakt**: `discord.com.evil`, `evil.discord.com`, falscher Pfad, Query, Port, Zugangsdaten abgewiesen; Body mit `allowed_mentions.parse=[]`, Weiterleitung = Fehler, Timeout -> `unknown`, URL nie in Antwort/Export), `obs_scene` (Nachricht ans Overlay, `fx_result`, 3-s-Frist als Alarm), `counter` (Delta, `{amount}`, Push an Goal-Socket, Reset, Zustand in derselben Transaktion), `ignore` (`count_as`). Übergreifend: **Zustand je Aktion** und Absturz in `running` -> `unknown`, **nie** erneut gesendet; Aktionen eines Events laufen in Plan-Reihenfolge; fx unabhängig vom Alert; protects=Nebenwirkungen passieren höchstens einmal und ohne Alert zu blockieren; seam=Aktionsmodule mit Mock-Fetcher.
8. `tests/worker/greet.test.ts`. protects=nie leere oder unsichere Begrüßung/Chat-Antwort; fails_when=Ausgabeprüfung fehlt; Fälle: Timeout, Refusal, `max_tokens`, leer, >200 Zeichen, URL, Treffer auf Name und Ausgabe -> `{kind:"template"|"neutral"}`; seam=`greet()` mit Mock-Fetcher; no_claim=Modellqualität. LLM-Eval (ca. 20 Eingaben, von Hand bei Prompt-Änderungen; nicht angelegt).
9. `tests/worker/voice.test.ts`. protects=TTS-Quote, Fallback und **eine Richtlinie auf den fertigen Sprechtext**; fails_when=Stimme fehlt im Hash-Key, 429 wirft, ein Pfad umgeht die Richtlinie; Fälle: Cache-Treffer ohne Aufruf; `{message}`/`{args}` **entfernt** bei `read_user_text=false` (Anzeige-Szene enthält sie weiter als Text); bei `true` Zuschauertext angehängt; Sperrbegriff, URL und domain-ähnliche Zeichenfolge im **fertigen** String (auch aus Vorlage, Override oder Claude-Ausgabe) -> Zuschauertext-Anteil entfernt, danach erneut geprüft, sonst kein TTS; Byte-Grenze (mehrbyte-Zeichen); `input.text` statt SSML, `<`/`>`/`&` entfernt; Rule-Override `tts_user_text`; neutral -> nie TTS; seam=`speak()` mit Test-R2.
10. `tests/worker/index.test.ts`, `oauth.test.ts`, `crypto.test.ts` und `directory.test.ts`. protects=Admin, Overlay, WS, Media und OAuth sind nicht öffentlich und Rollen vermischen sich nicht; Fälle: ungültige MAC auf `/o`, `/goal`, entferntem `/stage` oder `/ws` bzw. `/media` -> 404 ohne Channel-DO-Zugriff; `/stage/<token>` bleibt 404; Link-Antwort enthält nur Overlay und Goal; Kanal-A-Token gegen Kanal B -> 404; Token-Rolle passt zur Route; OAuth-`state` falsch oder **zweimal benutzt** -> 400; falsches Broadcaster-Konto -> abgelehnt; Session-Epoche widerrufen; Rollenmatrix und Origin-Prüfung; Logs enthalten keine Tokens oder URLs mit Token.
11. `tests/worker/index.test.ts`, `channel.test.ts`, `rules.test.ts`, `compose.test.ts` und `topfi.test.ts`. protects=Änderungen sind auf autorisierte Kanäle begrenzt; fails_when=Session-/Origin-Prüfung fehlt; Fälle: CRUD-Validierung (Katalog, Operatoren, 12 Bedingungen, Summe 100), **Kompositions-Validierung** (24 Ebenen, mehrere `main`, Medientyp, Farben, Bereiche, Ton in zwei Videos), Referenzintegrität 409 für Medien/Alerts/Listen und für aktive Events, Sonst-Regel unlöschbar und nicht abschaltbar, Reorder hält Sonst letzte, Listen-Mitglieder per Login mit Get-Users-Batch (100), Seed-Idempotenz, Topfi-Secrets nur durch Super-Admin; `overlay_url` und `api_url` müssen jeweils einen allowlist-geprüften HTTPS-Origin haben, neue Eingabeform wird akzeptiert, alte verschlüsselte Blöcke ergeben dieselbe Widget-URL, keine gespeicherte URL oder API-Key-Klartextantwort; Webhook-Ziel-Validierung identisch bei SES und ADM-Import, Export ohne Secrets.
12. `tests/worker/upload.test.ts` und `media.test.ts`. protects=R2 nimmt nur erlaubte Dateien bis 50 MB an und liefert `Range` korrekt; Fälle: 413, 415, **411 ohne Content-Length**, Body länger als angekündigt -> Abbruch, Streaming ohne Puffern (Stream-Test, bekannte Länge), Magic-Byte-Abweichung, **R2 ok aber SQLite-Fehler -> Datei vorgemerkt, der Alarm löscht sie** (`media-file.test.ts`, `media-upload.test.ts`), Range `206` mit `Content-Range`/`Content-Length`, unerfüllbar -> `416` mit `bytes */<größe>`, MIME aus R2-Metadaten für `tts/` und `default/`, Cache-Header, Token auf `/media`, kein Vorladen der ganzen Bibliothek (Prefetch-Liste <= 10 Dateien/40 MB).
13. `tests/worker/topfi.test.ts`. protects=nie Topfi und lokaler Alert zugleich, nie Ersatz-Clip bei unklarem Ausgang, nie doppelter Dank; fails_when=Halter, Antwortmatrix, `occurred_at`-Wiederverwendung oder Pflichten (d) (e) (g) regredieren; why_new=neuer Vertrag; seam=`topfi.ts` mit Mock-Fetcher gegen die Beispielantworten des Vertrags; no_claim=Topfis echte Implementierung. Fälle: `GET /api/v1/status` `ready=false` mit `no_widget`/`budget_exhausted`, Zeitüberschreitung, non-200 -> kein POST, lokaler Alert sofort; **`busy` -> `wait_job`, nie lokaler Clip, Statusfehler in `wait_job` -> weiter warten**; blockiert -> kein POST, neutraler lokaler Alert; Typ nicht unterstützt, Umschlag > 16 KiB -> kein POST; **Cheer** geht über Status-Abfrage und POST wie ein Sub, bei Statusfehler oder `ready=false` -> kein POST, lokaler Alert sofort, sonst wird der Umschlag unverändert gesendet; bei `422 unsupported_type` rendert der benannte Cheer normal, während der anonyme Cheer neutral ohne Name/Avatar rendert; Bitmenge-Regel matcht weiter; `202`/`200`/`200 duplicate` mit gültigem `Job` (`Job.id`-Muster `job_…`, `event_id` gleich, boolescher `sent_to_widget`) -> `delegated`, Halter bis `done` / `discarded(sent_to_widget=false)` / `latest_end_at`, `discarded(true)`, fehlend oder nicht-boolesch hält bis `latest_end_at`, kein Clip; **`discarded(sent_to_widget=false)` -> genau ein lokaler Ersatz** ohne zweiten POST, gleich ob aus Job-Antwort, Relais, Puffer oder bei ungewissem POST, auch nach Wiederholung, Reconnect und DO-Neustart, nach 120 s `expired`, Nebenwirkungen nicht doppelt; `fallback` `allowed` -> lokal sofort, `after_job` -> lokal erst nach Freigabe gegen `current_job_id`, `forbidden` -> nichts; `retry`/`429`/`503`/Zeitüberschreitung/Netzfehler/`5xx`/HTML-Seite/**3xx/ungültiger Job/unbekannte Antwort** -> gleiche `id` und gleiches `occurred_at` erneut **direkt per POST** nach `Retry-After`, nie über `/status`, kein Ersatz-Clip, Halter bis `stage_deadline`, danach `failed` ohne Clip, Wiederholungen nie nach der Deadline; **Absturz nach gesendetem POST** (Zeile `posting`, Antwort verloren) -> nächster Tick sendet erneut mit derselben ID; **Versuch und `next_try_at` vor dem Senden persistiert**; 30-POST/min-Obergrenze über mehrere Events; Wire-Mapping (legale `aw_…`-ID für Twitch-IDs außerhalb des Musters, RFC-3339-Parsing, anonymer Gift und leerer Resub-Text unverändert durchgereicht); Origin kommt aus der Kanal-Konfiguration und muss allowlisted sein; `X-API-Key` verlässt das Channel-DO nicht und geht nie an Weiterleitungen; Schlüssel nie in Logs/Antworten; Halter atomar (zwei gleichzeitige Events: genau einer); Gift-Empfänger und Plattform-Geschenk gefiltert; Wiederzustellung löst nichts aus; Sub-Merge (`subscribe` dann `message` und umgekehrt, genau 60 s nicht mehr zusammengeführt, 61 s nicht, späte Wiederzustellung, auch wenn das erste lokal lief; nur wenn das erste Ausgabe erzeugte); `topfi`-Aktion im Test ohne `run_fx` sendet nicht, mit `run_fx` über denselben Pfad.
14. `tests/worker/compose.test.ts` (**Kompositions-Auflösung und Render-Daten**). protects=die Szene, die das Overlay bekommt, entspricht der Komposition und leakt im neutralen Zustand nichts; fails_when=Zustandsfilter, Platzhalter-Auflösung, Geometrie oder Zeitplan kippen; why_new=neues Datenmodell (alert.doc v2); seam=`resolveScene(doc, state, event, env)` und `validateComposition()` rein; Fälle: Zustand `normal` zeigt alle `normal`-Ebenen, `neutral` **entfernt** Avatar- und Namens-Ebenen samt Avatar-URL und Zuschauertext aus der Szene (kein Name irgendwo im JSON); neutraler Text-Layer erscheint nur dort; Platzhalter (`{name}`, `{event}`, Singular/Plural, `{message}`); `rule.text_override` und KI ersetzen nur die `main`-Ebene; `z`-Reihenfolge und Gleichstand nach Array-Position; Geometrie unverändert in %; `exit_window` und `t_exit` aus den Ebenen; `visible_ms`, `t_tts`, `deadline_ms`; fehlendes Medium -> Ebene entfällt; Avatar fehlt -> Ebene entfällt; Viewer-Text mit `<script>`-Anteilen bleibt Text (Wert unverändert, Renderer setzt `textContent`).
15. Overlay-Wiedergabe (`tests/e2e/scene.spec.ts`, `tests/worker/stage-render.test.ts`; Chromium, `--autoplay-policy=no-user-gesture-required`): Test-Raid -> Komposition sichtbar, Audio, `done`; OBS-Reload -> Reconnect, Zustellung < 120 s; zwei Raids nacheinander; **eine Leinwand**: bei 16:9 (1920×1080) und 9:16 (1080×1920) liegen Ebenen an den berechneten Pixelpositionen (Geometrie in %), Quelle skaliert proportional bei anderer Fenstergröße; z-Reihenfolge; Eingangs-/Ausgangsanimation (Zustand zu festen Zeitpunkten, `delay_ms`); Video-Ebene füllt 100 %, Bild-Ebene in Teilgröße; Sprechanzeige nur während TTS; Neutral-Alert zeigt keinen Namen und kein Profilbild (DOM-Prüfung); Zuschauertext mit HTML-Zeichen erscheint als Text; Vorladen begrenzt.
15b. `tests/e2e/stage.spec.ts` (Fake-Widget-Seite auf einem zweiten lokalen Origin, Origin in der Allowlist; Browser-E2E bleibt manuell auszuführen). protects=Pflicht (f) beim Topfi-iframe im Alert-Overlay; fails_when=Origin-, Quellen-, Format- oder Auftragsprüfung fehlt; Fälle: Nachricht von falschem Origin oder anderem Fenster verworfen; falsches `source`/`version`/`type` und fehlendes Boolean bei `discarded.sent_to_widget` verworfen; `event_id` oder `job_id` eines anderen Auftrags verworfen; `accepted` vor Job-Antwort gepuffert; `discarded(true)` gibt nicht frei; `stage_expect` wird nach Reconnect auf demselben Overlay-Socket erneut gesendet; nur der aktuelle Overlay-Besitzer kann `topfi_msg` einspeisen; Widget-Key steht nur im iframe-Fragment, nicht in der HTTP-Anfrage; ein `done`-Relay gibt die Bühne frei; OBS-Ereignisse setzen `sichtbar` im Fragment ohne Neuladen, und der Zustand übersteht `topfi_config`.
16. `tests/e2e/settings.spec.ts`: Login-Stub; Regel anlegen "Sub von A, B oder C" und Test; Regel mit 70/20/10 (Summe live, Speichern gesperrt bei 90); Liste per Login befüllen; Medium hochladen; Speichern wirkt beim nächsten Test; Karte "Alert-Box": Voreinstellung wählen/benutzerdefiniert, OBS-Quellgröße stimmt; keine Layoutsprünge (Position der Speicherleiste und der Toast-Region bleibt gleich).
16b. `tests/e2e/composition-editor.spec.ts` (**Editor-E2E**): Ebene hinzufügen (Video, Bild, Text, Avatar, Sprechanzeige); per Ziehen verschieben und über Griffe skalieren (Geometrie in den Eigenschaften stimmt); **Einrasten** an Mitte, Kante und anderer Ebene (Hilfslinie erscheint, Wert exakt), `Alt` schaltet es ab; Pfeiltasten 0,5 %/5 %; Ebenen per Liste und Buttons umordnen (`z`), ausblenden und sperren (gesperrt lässt sich nicht ziehen); exakte Zahlenwerte tippen; Zustandssichtbarkeit; Timeline-Balken ziehen ändert `delay_ms`/`duration_ms`; "Abspielen" in Normal und Neutral (Neutral blendet Avatar/Name aus); Rückgängig/Wiederholen; Speichern, dann Test-Alert im Overlay: **Ebenen-Rechtecke aus Vorschau und Overlay stimmen überein** (gleiche `renderScene`); Validierungsfehler (zwei Haupttexte) in fester Zeile mit markierter Ebene; Leinwand-, Listen- und Eigenschaftsbereich ändern beim Bearbeiten ihre Position nicht.
17. Zielleiste und OBS: Anzeige und Entfernen eines Zählers in `tests/dashboard/goal-overlay.test.ts`, Aktualisierung und Reset in `tests/worker/channel.test.ts`; Nachrichtenformat und Auth-Berechnung für OBS in `tests/worker/actions/obs_scene.test.ts`. Nicht abgedeckt: der OBS-Szenenwechsel gegen einen lokalen obs-websocket-Mock.
18. Chat (`tests/worker/channel.test.ts`, `write-budget.test.ts`): Befehl `!hallo` mit Rollen- und Cooldown-Bedingung, Spam-Guards (Länge, Rate, globales Limit), blockierter Nutzer, `message_type`-Filter; **keine Schreibzeile bei nicht passendem Chat**; Chat-Abo wird nur mit der ersten aktivierten Chat-Regel angelegt und danach entfernt.
19. `tests/worker/write-budget.test.ts`. protects=der Free-Plan reicht; fails_when=ein Pfad schreibt unbemerkt mehr Zeilen; seam=Zählen der geschriebenen Zeilen je Eventart (`rowsWritten`) gegen Obergrenzen (Chat ohne Treffer 0, Follow/Raid/Sub höchstens die Werte aus 11.1), inklusive Aufräumen.

Manuell (kein CI): Generalprobe Abschnitt 13 (T8), OBS-CEF-Probe (iframe-Ton, WebM-Alpha, mehrere Video-Ebenen, Text- und Animationsdarstellung) und die Tag-1-Probe aus Abschnitt 13.

---

## 13 Implementierungs-Reihenfolge

> Historisch: Dieser Abschnitt hält den Plan bis zum Demo fest und wird nicht nachgeführt. Die dort genannten `api.ts`, `obs.ts`, `goal/` und `settings/` sowie einige Testdateien gibt es nicht; den heutigen Aufbau zeigt Abschnitt 2.4.

Umsetzung durch Luna (`gpt-6-luna`, xhigh), Review durch Fable, Zweitreview `gpt-6.2-sol`. Annahme Aufwand mit Coding-Agent: Scaffolding ~100x, Features ~30x, Tests ~50x schneller als manuell. Der **Umfang bleibt "alles bis 2026-12-07"** (Entscheidung von sb); das Risiko wird über die Reihenfolge begrenzt: **vertikale Scheiben auf dem schon deployten Worker, das Riskanteste zuerst**, jede Scheibe endet mit etwas, das man in OBS sieht oder testet.

### 13.1 Scheiben und Termine

Entscheidung von sb, 2026-11-28: **„Topfi-Integration kommt zuletzt, wenn alles andere läuft.“** Topfi-Proben sind bis zur letzten Scheibe vertagt; der 12-03-Slot ist für Aktionen und Editorarbeit vorgesehen.

| Tag | Scheibe | Inhalt | Verify |
|---|---|---|---|
| 2026-11-29 | **L0: finales Schema + Mehrkanal-Skelett** | Alle Tabellen (3.1), Channel- und Directory-DOs, Rollen-/Link-Prüfung, D15-Kapazitäten, EventSub je Kanal, Seeds (3.5), Assets (`run_worker_first`), Custom Domain `alertwerk.esembe.app`, `workers_dev: false`, `.dev.vars.example`. Topfi-Liveprobe und Audio-Probe sind bis zur letzten Scheibe vertagt. | `pnpm test`, `pnpm typecheck`, `pnpm lint` grün; Digit-Gate ohne Treffer; `/health` antwortet |
| 2026-12-01 | **Raid Ende zu Ende** (= Fallback-Demo) | `/eventsub` (HMAC, Bedingung je Typ), `ingest` mit geseedeten Sonst-Regeln, lokale Bühnenmaschine (5.2), Alert-Box mit **einfacher Ebenen-Darstellung** (Video/Bild/Text/Avatar/Sprechanzeige aus der Seed-Komposition, eine Leinwand, 16:9), Test-Knopf; **Follow und Kanalpunkte live**; Reload während der Wiedergabe | Test-Raid hörbar/sichtbar auf dem deployten Worker, echter Follow und echte Einlösung erscheinen, Reload mitten im Alert hängt nicht |
| 2026-12-02 | **Vollständiges `evaluate()`** | Katalog komplett, alle Typen über Fixtures, Regel-CRUD-API, katalog-getriebenes Regelformular, Cooldowns, Varianten, Listen | rules/conditions/catalog-Tests grün |
| 2026-12-03 | **Aktionen und Editor** | `chat_reply`, `counter` + Zielleiste, danach `webhook`, `obs_scene`; **Kompositions-Editor** (Ziehen/Skalieren/Einrasten, Ebenenliste, Eigenschaften, Timeline, Abspielen) | actions/*.test.ts, goal/obs E2E, composition-editor.spec.ts grün |
| 2026-12-04 | **Einstellungen und Datenpfade** | Einstellungsseite komplett, Medien/Video, Listen-UI, Remote-Bedingungen (Rollen, `same_game`, Kategorie, ganzer `pending_eval`-Pfad) | settings.spec.ts grün |
| 2026-12-05 | **Generalprobe (T8), nur Probe** | Deploy-Zustand einfrieren, OBS-Probe (Raid, Follow, Kanalpunkte echt; Rest Test-Knopf), GCP-Budget-Alarm (Schritt von sb), R2-Abo/Budget prüfen; Topfi-Probe bleibt aus | `/admin/c/<id>/status` grün, lokale Fallback-Demo bestanden |
| 2026-12-06 | **Topfi-Integration (kommt zuletzt)** | `topfi.ts` (Status, POST, Matrix, Wiederholung), Topfi-iframe und validiertes Relay im Alert-Overlay, Besitzer-/Hibernation-Härtung; Overlay- und API-URL sowie API-Key verschlüsselt setzen | `topfi.test.ts` grün; E2E-Spezifikation aktualisiert, lokale Browserausführung bleibt dem Nutzer überlassen; lokaler Fallback bleibt startbereit |
| 2026-12-07 | Demo | kein Deploy während des Streams | |

Der Topfi-Pfad wird getrennt auf eine **echte OBS-Probe** gestützt; schlägt sie fehl, ist der lokale Fallback seit 12-01 spielbereit und es bleibt Zeit zum Zurückfallen.

### 13.2 Arbeitspakete (innerhalb der Scheiben, nach L0)

| Paket | Inhalt | Abhängigkeit | Verify |
|---|---|---|---|
| **A** Twitch + Webhook | `twitch.ts`: HMAC, Challenge, Revocation, App-Token, Helix-Wrapper (Users, Channel, Streams, Mods, VIPs, Subs, Followers, Chat), Subscribe/Reconcile aller Abos, OAuth + serialisierter Refresh; `index.ts`-Routen `/eventsub`, `/auth/*`, `/admin/*` | L0 | eventsub.test.ts, auth.test.ts |
| **B** Regel-Engine (rein) | `rules.ts`, `events.ts` (Parser, Actor, Phrasen), `fixtures.ts`, Katalog-Feinschliff, `compose.ts` | L0 | rules/conditions/catalog/compose-Tests |
| **C** DO-Kern | `channel.ts` und `channel/`: Migration, Seed, `ingest`, Scheduler/Tick, Queue, Bühne, Besitz, WS, Stats/Sessions, Trimmen | L0, B über Interface | dedupe.test.ts, queue.test.ts |
| **D** KI + TTS | `greet.ts`, `voice.ts` (Richtlinie, Google) | L0 | greet/voice-Tests, Eval |
| **E** Overlay + Goal + OBS | `src/stage.ts` (Leinwand, Szenenrenderer, Topfi-iframe), `goal/`, `obs.ts` | L0 (WS-Protokoll, `compose.ts`) | overlay/goal/obs E2E plus Topfi-Relay im Overlay |
| **F** Aktionen | `actions/*` | C, D, A, E | actions/*.test.ts, topfi.test.ts |
| **G** Medien + CRUD-API | `media.ts`, `api.ts`, Referenzintegrität, Listen | A, C | settings/upload/media-Tests |
| **H** Einstellungsseite | `settings/` komplett inkl. Kompositions-Editor | L0, G (Mock bis dahin) | settings.spec.ts, composition-editor.spec.ts |

Konflikte: `src/index.ts` (Routen) ändern nur Paket A und G, `src/channel.ts` und `src/channel/` nur Paket C (F ergänzt Aktionsmodule über den Dispatcher aus L0).

### 13.3 Kürzungsreihenfolge (nur wenn die Zeit knapp wird, ohne Schemaänderung)

1. Vollständiger Katalog (Typen und Felder der "Alle Felder"-Gruppe über die kuratierte "Häufig"-Auswahl hinaus; der Rest bleibt über Fixtures erreichbar).
2. Remote-Bedingungen (Rollen, `same_game`, Kategorie; damit der ganze `pending_eval`-Pfad).
3. Chat-Befehle (das Chat-Abo bleibt dann aus).
4. `obs_scene`.
5. `webhook`.

Nie gekürzt: Raid-Kette, Follow, Kanalpunkte, Topfi-Maschine, lokaler Fallback, die Komposition als Datenformat (der Editor kann bis zuletzt durch geseedete und per ADM-Import eingespielte Kompositionen ersetzt werden, das Schema bleibt).

---

## 14 Offene Punkte / unverifiziert

- **Twitch-Login mit leerer Scope-Liste**: Der Identitätslogin sendet eine leere Scope-Liste, die Broadcaster-Freigabe läuft getrennt über `/auth/authorize`. Dass Twitch das annimmt, belegen die Tests nicht, weil sie Twitch ersetzen.
- **EventSub-Kosten**: Das Kostenmodell je Abo ist nicht belegt.
- **Topfi im Betrieb**: Einbettung, OBS-Ton, Bot-Schutz/WAF, die echte Antwort auf `channel.cheer` und reale Latenzen sind noch gegen den echten Dienst zu prüfen (`TODOS.md` P1). Grundlage ist Topfi-Vertrag 1.0.0-entwurf.3; Änderungen an Konstanten oder Antwortmatrix erfordern eine Anpassung von 6.2.
- **R2-Überschreitungskosten**: Das R2-Abo erlaubt Kosten über die Freimenge hinaus. Ein Budget- oder Nutzungsalarm wird im Cloudflare-Konto eingerichtet, nicht im Repo.
- **Payload-Treue**: Subs, Gifts, Resubs, Bits/Power-ups und Hype Train sind bis zum ersten echten Event nur gegen Dokumentation und unabhängig gewonnene Fixtures belegt (Abschnitt 1.3). Resubs ohne Nachricht erzeugen kein `channel.subscription.message` bzw. tragen leeren Text.
- **Chat-Last**: Das Abo `channel.chat.message` per Webhook ist umgesetzt und bleibt aus, bis die erste Chat-Regel aktiv ist oder ein Widget den Chat liest. Die Nutzung wird im Cloudflare-Dashboard geprüft (11.3), und im Repo ist keine Messung der Last belegt.
- **Plattform-Gift-ID und anonyme Geschenke**: `config.platform_gift_user_id` ist nicht belegt und steht im Seed auf `null` (Filter aus); die echte ID ist noch aus einem Plattform-Geschenk zu belegen und gehört nicht ins Repo. Anonyme Plattform-Aufstockungen sind von anonymen Zuschauer-Geschenken nicht zu unterscheiden; Entscheidung mit Topfi: Duplikat hinnehmen (Vorgabe) oder `suppress_anonymous_gifts=true`. Beide Werte sind über `PUT /config` und das Dashboard einstellbar.
- **OBS und H.264 / mehrere Video-Ebenen**: Wiedergabe von MP4/H.264 in der OBS-Browserquelle (CEF) je nach OBS-Build, mehrere gleichzeitige Video-Ebenen mit Alpha; WebM (VP8/VP9, Alpha) bevorzugt. Im Repo ist keine Probe belegt.
- **Google TTS Freimenge**: 4 Mio. Zeichen gelten vermutlich nur für Standard-Stimmen (WaveNet/Neural2: 1 Mio.); Budget-Alarm Pflicht.
- **R2-Video über Worker**: Cloudflare-Blog 2023 erlaubt Video aus R2; die Einordnung der Auslieferung über einen Worker ist nicht wörtlich belegt (R6/D9).
- **Free-Plan-Zahlen** (Abschnitt 11.1) sind Richtwerte, Kosten und Latenzen Schätzwerte. Die Schreibzeilen je Eventart begrenzt `tests/worker/write-budget.test.ts`.
- **Generische Webhooks und Shoutout-Clips** kommen nach dem Demo und sind nicht gebaut; weitere TTS-Anbieter stehen in `TODOS.md` P2.
- **Gate 2026-12-21** (KILL/CONTINUE) bleibt unverändert (D6): zwei externe Streamer müssen bis dahin zusagen, sonst bleibt Alertwerk ein reines Eigenwerkzeug.
