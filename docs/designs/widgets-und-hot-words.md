# Widgets im Overlay und Hot Words

Entwurf für das Widget-Fundament (#265) und Hot Words als erstes Widget (#266), beide unter dem Epic #264. Er ergänzt [alertwerk-spec.md](alertwerk-spec.md) (2.3, 5.3, 7.6, 9.1, 11) und beschreibt Verhalten und Verträge, keinen Code.

Herkunft der Aussagen: **(N)** vom Nutzer entschieden, **(F)** Festlegung dieses Entwurfs, **(U)** ungeprüft. Was nichts trägt, folgt aus dem Bestand. Abschnitt 3 ist am Code belegt.

## 1 Anlass und Ziel

Alles, was Alertwerk im Overlay zeigt, hing vor den Widgets an einem Alert oder war wie Topfi ein Sonderfall. Auf lange Sicht soll Alertwerk StreamElements ersetzen und braucht dafür Inhalte, die unabhängig von einem Alert zu sehen sind **(N)**.

- **Fundament:** Alertwerk kennt „Widgets“. Jedes hat einen Namen, eine Art, Einstellungen, einen Platz in der Szene und ist ein- oder ausgeblendet. Es gibt den neuen Ort „Widgets“, das Platzieren in der vorhandenen Szene, die Anzeige im vorhandenen Alert-Overlay ohne neuen OBS-Link und das Ein- und Ausblenden im Pult **(N)**.
- **Hot Words:** Eine Rangliste zeigt live, welche Wörter der Chat gerade am häufigsten schreibt. `!hotwords` schaltet um und startet immer bei null, `!hotwords stop` blendet immer aus. Der Hauptweg ist ein Stream-Deck-Knopf, der die Chat-Nachricht vom Konto des Streamers sendet **(N)**.

## 2 Nicht-Ziele

- Weitere Arten (#268 bis #270), mehrere Overlays je Kanal (#271), Umzug von Topfi, Ziel und Zähler. Der Aufbau darf sie nur nicht verbauen **(N)**.
- Bei Hot Words: ein Endstand und Emotes von BTTV und FFZ; als Emote eines Drittanbieters zählt nur 7TV **(N)**.
- Ein eigener Editor für das Aussehen. Die erste Fassung hat ein festes Aussehen im Stil von Alertwerk **(F)**.

## 3 Worauf Widgets im Code aufbauen

**Chat-Eingang (`src/channel/ingest.ts`, `src/channel/evaluation.ts`)**

- `ingest` prüft der Reihe nach: Form, Sperre des Kanals (`suspended`), Abo (`unsubscribed`), `seen_id` (dauerhaft, `message_id` und `seen_at`, nach einer Stunde aufgeräumt). Für Chat folgen der Abgriff der Widgets (6.2) und `hasEnabledChatRule()`: ohne aktivierte Chat-Regel endet der Aufruf mit `silent`, vor jeder weiteren Arbeit. Erst danach kommen `rememberChatDelivery` (Dubletten **nur im Speicher**), `parseEvent`, `isBlockedActor` und `chatSpamGuard`. Die Transaktion der Regelauswertung prüft `seen_id` erneut und trägt die `message_id` ein.
- `chatSpamGuard` verwirft Nachrichten über 500 Zeichen und fremde `message_type` und lässt je Person eine Nachricht je Sekunde durch. Seine Tabelle (`chatChatterAt`) fasst 500 Personen und gehört den Regeln.
- `isBlockedActor` liest die Liste `blocklist` (SQL) und prüft Login und Anzeigename gegen die Sperrbegriffe (`kv.block_terms`, `matchesBlockTerms` in `src/text-policy.ts`, Vergleich als Teilwort).
- Rollen aus dem Chat liefert `getChatBadgeRoles` (`src/events.ts`): `moderator` und `lead_mod` zählen als Mod. **Eine Bot-Erkennung gibt es nicht.**
- Der Worker antwortet auf jedes Ergebnis von `ingest` mit 204.

**Chat-Abo und Chat-Platz (`src/channel/eventsub.ts`, `src/channel/changes/chat-activation.ts`, `src/directory.ts`)**

- Den Bedarf eines Kanals bestimmt allein `eventSubTypes()`: `channel.chat.message` steht darin, sobald eine aktivierte Chat-Regel etwas auslösen kann oder ein Widget den Chat liest (5.6). `ruleNeeds` und `chatRuleState` leiten daraus den Bedarf am Chat-Platz ab, `followRuleNeeds` stößt nach einer Änderung Abgleich und neue Revision an.
- Das Verzeichnis vergibt höchstens zwei Plätze (`MAX_CHAT_RULE_CHANNELS`). Beim Speichern einer Chat-Regel (`src/index.ts`) und beim Anlegen eines Widgets, das den Chat liest (`src/widgets-api.ts`), reserviert der Worker den Platz vorab und lehnt sonst mit `chat_capacity` ab. Der Abgleich kennt außerdem den Fall „Bedarf ohne Platz“: Er lässt das Chat-Abo weg, meldet den Typ in `failedTypes` und versucht es fünfmal (`EVENTSUB_RECONCILE_DELAYS`, 5 s bis 1 h). Danach steht der Stand auf `failed`, und **niemand weckt den Kanal, wenn später ein Platz frei wird**. So kommen importierte Chat-Regeln und Widgets an (`config-import.ts` ruft nur `followRuleNeeds`); „Verbindung“ zeigt „Nicht eingerichtet: …“ und hat einen Knopf für den Abgleich (`POST /subscriptions/reconcile`).
- Migration 12 ruft `eventSubTypes()` auf (`src/channel.ts`), zweimal direkt und über `applySubscriptionCoverageChange` (`requiredSubscriptionCoverageTypes`) noch einmal, also bevor spätere Tabellen existieren. Jeder neue Kanal durchläuft sie.
- Ohne öffentliche Adresse (lokal, E2E) gibt es keine Abos; der Stand heißt dann `skipped_local`. Den Stand des Abgleichs liest `getEventSubSyncStatus()` (`kv.eventsub_sync_status`), ein geplanter weiterer Versuch steht in `kv.eventsub_reconcile_retry`.
- Zurückgeholte Chat-Regeln kommen ausgeschaltet und warten mit eigenem Merker auf den Platz.

**Overlay (`src/stage.ts`, `src/channel/stage.ts`, `src/channel.ts`)**

- Die Seite `/o/<token>` hat drei Schichten: das Topfi-iframe (`z-index` 0), die Widgets `#widgets` (1) und die Alert-Leinwand `#root` (2). Ihre CSP erlaubt Bilder von `'self'`, `data:`, `https://static-cdn.jtvnw.net` und `https://cdn.7tv.app` (6.6), Verbindungen nur zum eigenen Ursprung.
- `hello.caps` nennt Fähigkeiten (`trim`, `after_voice`, `voice_parts`, `widgets`), der Server hält sie im Attachment des Sockets (`src/channel/overlay-caps.ts`). Nachrichten mit unbekanntem `t` übergeht die Seite, ohne den Socket zu schließen.
- Alerts gehen nur an den Besitzer, das ist die Seite mit dem jüngsten `hello` (`src/channel/overlay-owner.ts`). Ein `mirror` für andere Seiten gibt es im Code nicht. Zählerstände (`broadcastCounter`) und Widgets gehen dagegen an alle passenden Sockets.
- Schließt der Server den Socket mit `link_rotated` oder `channel_suspended`, verbindet die Seite sich nicht neu; ihr `onClose` verwirft wartende Alerts und leert die Widget-Schicht.
- Platz in der Szene: Alerts tragen `frame = {w,h,x,y,sw}` mit Prozentwerten (`src/shared/compose.ts`), Topfi eigene Werte in `config.topfi.embed`.
- `nextWake()` ist die einzige Quelle der Alarmzeit. Im gesperrten Kanal plant es nur Aufräumarbeit.

**Verlauf, Export, Schema**

- Elementarten des Verlaufs stehen in `ChangeElementKind` (`src/shared/changes.ts`), zurückholbar sind die in `RESTORABLE` (`changes/plan.ts`, `changes/list.ts`). Was ein zurückgenommener Import wieder entfernt, steht in `IMPORTED_KINDS` (`changes/removal.ts`). Der Papierkorb gilt nur für Medien.
- Der Import ersetzt Regeln, Alerts, Listen, Zähler und Widgets vollständig und lehnt unbekannte Schlüssel ab (`unknown_key`, `config-import.ts`). Alerts, Regeln, Listen und Widgets tragen `record_id` und `revision`; Ändern und Löschen verlangen beide (`revision_conflict`, `record_identity_conflict`), und eine Revision kehrt nie wieder (`changes/revision.ts`).
- `kindInfo` im Dashboard (`src/dashboard/changes/texts.ts`) ist ein vollständiges `Record` über `ChangeElementKind`; für unbekannte Arten liefert `kindOf` „Element“.
- Schema 18. Ein älterer Stand startet auf einem neueren Schema nicht (`SCHEMA_TOLERATED_VERSION`).
- Die Orte des Dashboards stehen in `src/dashboard/shell/views.ts`, Rollen sind `owner`, `manager` und `admin`.
- SQLite im Durable Object lässt sich laut Cloudflare auf jeden Zeitpunkt der letzten 30 Tage zurücksetzen ([SQLite Storage API](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/)). Alertwerk nutzt das nirgends.

**Twitch (geprüft in der Twitch-Doku, [EventSub Reference: Chat](https://dev.twitch.tv/docs/eventsub/reference/chat) und [Chat API Reference](https://dev.twitch.tv/docs/api/reference/chat))**

- `channel.chat.message` liefert `chatter_user_id`, `message.text`, `message.fragments[]` mit `type` aus `text`, `cheermote`, `emote`, `mention`, `gif`, dazu `badges[]` (`set_id`, `id`, `info`), `message_type`, `reply` und für geteilte Chats `source_broadcaster_user_id`. Ein Emote-Fragment trägt `emote.id` und `emote.format` (`static`, `animated`). **Kein Feld kennzeichnet einen Bot.**
- `channel.chat.message_delete` nennt `target_user_id` und die `message_id` der gelöschten Nachricht, `channel.chat.clear_user_messages` (Timeout oder Bann) nur `target_user_id`. Beide haben Version 1, dieselbe Bedingung wie `channel.chat.message` (`broadcaster_user_id`, `user_id`) und verlangen dieselbe Freigabe: `user:read:chat`, mit App-Token dazu `user:bot`.
- Emote-Bilder: `https://static-cdn.jtvnw.net/emoticons/v2/{{id}}/{{format}}/{{theme_mode}}/{{scale}}` mit `static|animated`, `light|dark`, `1.0|2.0|3.0`.
- Die Doku nennt keine Liste der `set_id`-Werte. Dass ein leitender Mod `lead_mod` trägt, steht nur im Code **(U)**.

## 4 Wege

| Weg | Dafür | Dagegen |
|---|---|---|
| A: Hot Words fest als Sonderfall wie Topfi | am schnellsten | jede weitere Art bräuchte denselben Sonderweg durch Szene, Protokoll, Verlauf und Export |
| B: erst die ganze Widget-Plattform | ein Guss | zu groß, vieles wäre geraten, Hot Words käme spät |
| **C: kleines Fundament plus Hot Words** | eine Art beweist das Fundament, weitere kommen ohne Umbau dazu | etwas mehr Arbeit als A |

**Entschieden: C (N).** Das Fundament enthält nur, was Hot Words braucht und was jede Art brauchen wird: Ablage, Platz, Ein- und Ausblenden, Anzeige, Verlauf, Export. Zeitpläne, Vorlagen, eigenes HTML und ein Gestaltungseditor gehören nicht dazu.

## 5 Entwurf Fundament

### 5.1 Datenmodell (F)

Migration 18, drei neue Tabellen, nichts Bestehendes ändert sich. **Einen Rückfallstand gibt es nicht (N):** Nach dem Release mit Migration 18 startet ein älterer Stand auf diesem Schema nicht mehr, bei Fehlern geht es nach vorn. Das ist bewusst so, weil noch kein Kanal in Benutzung ist, und gilt nur, solange das so ist.

```
widget       id, record_id UNIQUE, kind, name UNIQUE, settings (JSON mit v), revision, updated_at
widget_place widget_id, overlay DEFAULT 'main', x, y, sw               PRIMARY KEY (widget_id, overlay)
widget_live  widget_id PRIMARY KEY, shown_at, hide_at, saved_at, data (JSON oder NULL)
```

- **Widget und Platz sind getrennt (N).** `overlay` nennt die Szene ([szenen.md](szenen.md)); je Szene, in der das Widget liegt, gibt es eine Zeile. Ein neues hat keine und liegt nirgends. `x`, `y`, `sw` sind Prozentwerte wie bei `frame`. Die eigenen Maße liefert die Art, eine Stapelfolge gibt es nicht: Widgets liegen in der Reihenfolge ihrer `id`.
- **Es gibt einen Namen.** Er steht im Dashboard und, wo die Art einen Titel zeigt, auch im Overlay.
- **Der Inhalt gehört dem Widget, nicht dem Platz.** Name, Einstellungen und Adresse gelten in allen Szenen, ob sie unter „Widgets“ oder im Szenen-Editor geändert werden. Aus dem Szenen-Editor geht er mit dem Speichern der Szene, verglichen über den Fingerabdruck des gesehenen Inhalts (`content_print`), eine Adresse über ihre Revision ([alertwerk-spec.md](alertwerk-spec.md), `PUT /overlays/:key/content`).
- **Eingeblendet ist ein Widget genau dann, wenn es eine Zeile in `widget_live` hat.** `data` trägt den Laufzeitstand der Art. Ausblenden ist ein `DELETE`: Sichtbarkeit und Laufzeitstand verschwinden zusammen, ein Zwischenzustand ist nicht möglich.
- `hide_at` ist immer gesetzt: das eingestellte automatische Aus, sonst die Sicherheitsgrenze der Art (6.4). Text und Bild hat keine praktische Grenze, `hide_at` liegt zehn Jahre voraus: Ein Banner soll nicht mitten im Stream verschwinden, und ein Zeitplan gilt auch am nächsten Tag. Weil `setTimeout` jenseits von 2^31−1 ms sofort feuert, wartet der Zeitgeber der Overlay-Seite höchstens eine Stunde und rechnet dann neu.
- Höchstens 20 Widgets je Kanal, je Art höchstens `max`: Hot Words 1, Text und Bild 10.
- **Identität wie bei Alerts:** Ändern und Löschen verlangen `expected_revision` und `expected_record_id`. Ein gelöschtes, importiertes oder zurückgeholtes Widget bekommt eine Revision, die es im Kanal noch nie gab. Eine offene, veraltete Seite trifft so nie ein Ersatz-Widget, auch wenn es dieselbe `id` trägt.

### 5.2 Arten (F)

`src/shared/widgets.ts` ist das Vokabular für Server, Dashboard und Overlay, so wie `catalog.ts` für Ereignisse. Je Art:

| Angabe | Bedeutung |
|---|---|
| `kind`, `label`, `max` | Bezeichner, Name in der Oberfläche, Höchstzahl je Kanal |
| `v`, `defaults()`, `validate(raw)` | Version, Vorgabe und Prüfung der Einstellungen |
| `display(settings)` | der Teil der Einstellungen, den das Overlay bekommt |
| `needsChat` | die Art braucht `channel.chat.message`, dazu die Abos zur Moderation (5.6) |
| `size(settings)` | eigene Breite und Höhe in Pixeln; bei Text und Bild folgt sie dem Format |
| `sample` | Beispieldaten für die Szene im Dashboard |
| `available` | ob die Art sich anlegen lässt (10). Gilt für **jeden** Weg, der anlegt: API, Import, Zurückholen; nur `TEST_MODE` hebt es auf |
| `safetyMs`, `hideAfterMs(settings)` | späteste Zeit bis zum automatischen Ausblenden, und die nach den Einstellungen |

Auf dem Server liegt die Logik unter `src/channel/widgets/` als freie Funktionen mit schmalem Kontext, nicht in der Klassenkette. Eine Art besetzt fünf Stellen (`kinds.ts`): `isEmpty(settings)` sagt, ob es nichts zu zeigen gibt (dann lehnt `show` ab), `start(settings)` liefert den Laufzeitstand beim Einblenden, `read(stored)` prüft ihn beim Laden, `view(data, settings, blockTerms, mediaUrl)` liefert, was das Overlay bekommt, auch die Adressen von Bildern, `notice(data)` einen Hinweis für das Dashboard. Chat-Nachrichten verarbeitet der Abgriff (6.2). Jede Art hat **eine** Zeichenfunktion innerhalb von `renderWidgets` (`src/shared/widget-render.ts`), in sich geschlossen und ins Overlay-Skript kopiert wie `voice-parts-run.ts`. Das Dashboard zeichnet mit ihr in der Szene die Beispieldaten. **Eine neue Art ist ein Eintrag im Vokabular, ein Modul auf dem Server und eine Zeichenfunktion**, ohne Schema- oder Protokolländerung.

### 5.3 Anzeige im Overlay (F)

- Neue Fähigkeit `widgets` in `hello.caps`. Die Seite bekommt eine dritte Schicht zwischen Topfi und Alerts: Topfi 0, Widgets 1, Alerts 2. Ein Alert liegt also immer über einem Widget.
- Server → Overlay, nur an Sockets mit `widgets`:
  - `{t:"widgets", now, scene:{w,h}, items:[{id, kind, v, name, place:{x,y,sw}, shown_at, hide_at, settings, data}]}`: alle eingeblendeten Widgets, vollständig. Kommt nach jedem `hello`, nach Ein- und Ausblenden und wenn sich sonst ändert, was zu sehen ist: Einstellungen oder Platz eines eingeblendeten Widgets, Szenengröße, Sperrbegriffe, die Datei eines gezeigten Bilds. `settings` enthält nur, was die Anzeige braucht, `now` ist die Serverzeit beim Senden.
  - `{t:"widget_data", id, data}`: neuer Stand eines Widgets, ersetzt den alten ganz.
- **Alle** offenen Overlay-Seiten mit der Fähigkeit bekommen die Nachrichten, nicht nur der Besitzer. Widgets haben keinen Ton und brauchen keine Quittung, so wie Zählerstände. Das Overlay sendet zu Widgets nichts zurück.
- **Besitz der Alert-Bühne bleibt, wie er ist.** Eine zweite offene Seite desselben Links kann schon heute die Alerts übernehmen; Widgets ändern daran nichts und brauchen keinen eigenen Socket-Vertrag. Getrennte Seiten für Widgets und Alerts sind Sache von #271.
- Widgets sind kein Halter der Bühne. Regel 8 der Spec („eine Bühne, ein Halter“) gilt weiter nur für Alerts und Topfi; ein Widget bleibt sichtbar, während ein Alert spielt.
- **Reconnect und Neuladen:** `widgets` nach jedem `hello` stellt den Stand her, auch nach einem Deploy.
- **Was sich mit der Zeit ändert, rechnet die Seite** aus `shown_at` und der Serverzeit: Wechsel und Zeitplan von Text und Bild brauchen keine Nachricht, und jede Seite zeigt dieselbe Phase. Ihre Uhr zählt ab dem Bau der Seite auf dem Server und wird mit jeder Nachricht `widgets` auf deren `now` vorgestellt, wenn sie dahinter liegt, etwa nach einem Ruhezustand; zurück geht sie nie.
- **Die Seite räumt selbst auf:** Schließt der Server mit `link_rotated` oder `channel_suspended`, leert sie die Widget-Schicht sofort. Außerdem blendet sie jedes Widget bei seinem `hide_at` aus, auch ohne Verbindung. Sonst bliebe eine Rangliste im OBS-Bild stehen, die der Server längst gelöscht hat.
- **Alte Seiten** ohne `widgets` bekommen nichts und zeigen nichts. Ist ein Widget eingeblendet und der Besitzer hat die Fähigkeit nicht, sagen Pult und „Widgets“: „OBS-Quelle neu laden“, wie beim Zuschnitt (`overlayTrimOutdated`). Das gilt je Widget nach seiner Art: Text und Bild braucht zusätzlich die Fähigkeit `text_image`, sonst zeigte eine Seite, die nur `widgets` kennt, still nichts.
- Eine Art oder Version, die die Seite nicht kennt, lässt sie aus.

### 5.4 Ein- und Ausblenden (F)

- `show` legt die Zeile in `widget_live` an und beginnt immer neu, auch wenn das Widget schon zu sehen ist. `hide` löscht sie. Beides ruft `nextWake()`.
- **Das automatische Aus läuft über `nextWake()`**: `MIN(hide_at)` ist eine weitere Weckzeit. Es ist persistierte Arbeit und muss auch feuern, wenn der Chat schweigt und das Objekt schläft. Ein zweiter Weg zum Alarm entsteht nicht.
- **Ein- und Ausblenden steht nicht im Verlauf.** Es ist Betrieb, keine Konfiguration: Es gibt nichts zurückzuholen, der Auslöser ist oft ein Mod im Chat und keine angemeldete Person, und ein Stream-Deck-Knopf würde den Verlauf füllen.
- **Sperre:** Die Transaktion, die den Kanal sperrt (in `completeSuspensionCleanup`), leert `widget_live`. Sockets schließt die Sperre ohnehin.
- **Löschen eines Widgets** blendet es in derselben Transaktion aus.

### 5.5 Verlauf, Export, Import (F)

- Neue Elementart `widget`, Schlüssel `record_id`. Ihr Stand umfasst Name, Art, Einstellungen und alle Plätze. Anlegen, Ändern, Verschieben und Löschen schreiben je einen Eintrag in derselben Transaktion (`changes/element.ts`). Die Art kommt in `RESTORABLE` und in `kindInfo` des Dashboards; ein gelöschtes Widget kommt über „Änderungen“ zurück wie ein Alert, der Papierkorb bleibt den Medien vorbehalten.
- **Medien:** Nur Text und Bild verweist auf etwas, auf Bilder (`widgetMedia` in `references.ts`). Die Verweise schützen vor dem Löschen und stehen unter „Benutzt von“. Beim Zurückholen kommt ein Bild aus dem Papierkorb mit; ein endgültig gelöschtes wird genannt und fällt aus dem Eintrag. Ein Eintrag ohne Bild und Text entfällt, das Widget bleibt.
- **Export:** neuer Schlüssel `widgets` mit Name, Art, Einstellungen und Plätzen, nie mit Laufzeitstand. Er fehlt ganz, wenn der Kanal kein Widget hat. Die Version der Datei beschreibt [alertwerk-spec.md](alertwerk-spec.md).
- **Import:** ersetzt alle Widgets des Kanals, wie Alerts und Zähler; ein fehlender Schlüssel `widgets` heißt „keine“. Eingeblendete werden dabei ausgeblendet. Mehr Widgets einer Art als ihr `max` oder eine Art, die sich nicht anlegen lässt, sind ein Formfehler, bevor irgendetwas geändert ist. Bilder werden wie die der Alerts zugeordnet; fehlende nennt die Rückfrage, mit Zustimmung behält der Eintrag nur seinen Text und entfällt ohne.
- **Import zurücknehmen:** Ein importiertes Widget, das seither niemand geändert hat, verschwindet mit; ein geändertes bleibt und wird genannt, wie bei Alerts. Das ersetzte Widget kommt zurück. Grenze (20) und `max` gelten für den Zustand danach: Passt es nicht, ist der Schritt „nicht möglich“ (`limit_reached`).
- **Inventur** (`tests/worker/changes-coverage.test.ts`): die schreibenden Routen als `logged`, `show` und `hide` mit Grund „Betrieb, keine Konfiguration“.

### 5.6 Chat-Bedarf eines Widgets (F)

- **`eventSubTypes()` nimmt `channel.chat.message`, `channel.chat.message_delete` und `channel.chat.clear_user_messages` auf, wenn ein Widget mit `needsChat` existiert** (`CHAT_SLOT_TYPES` in `src/twitch.ts`). Eine Chat-Regel allein braucht nur das erste. Mehr braucht es nicht: `ruleNeeds`, Abgleich, Revision und Freigabe des Platzes hängen alle an dieser einen Funktion. Wer ein Widget anlegt, löscht, importiert oder zurückholt, ruft danach `followRuleNeeds` wie die Regelwege.
- **Vor Migration 18 gibt es keinen Widget-Bedarf:** Solange das gespeicherte Schema unter 18 liegt, fragt die Ergänzung die Tabelle `widget` nicht ab. Das deckt Migration 12 auf allen drei Wegen (3), ohne sie anzufassen. Sonst startete kein neuer Kanal.
- **Bedarf besteht, solange das Widget existiert (N)**, nicht nur während einer Runde. Sonst käme der Command zum Einblenden nie an.
- **Fällt die letzte Chat-Regel weg**, bleiben Abo und Platz, weil das Widget sie braucht. Fällt das letzte Widget weg und es gibt keine Chat-Regel, gibt der Abgleich beides zurück.
- Eine Chat-Regel und ein Widget teilen sich den einen Platz des Kanals. D15 bleibt bei zwei Kanälen.
- **Ohne Chat-Platz** entfallen alle drei Abos, beim Abgleich im Worker wie beim weiteren Versuch im Kanal. Platz, `chatRuleState` und der Zustand `chat` hängen allein an `channel.chat.message`: Schlägt nur eines der beiden anderen fehl, bleibt `chat` auf `ok`, und „Verbindung“ nennt den Typ.
- **Ein Widget, dessen Kanal die Abos zur Moderation noch fehlen,** bekommt sie durch einen einmaligen Abgleich beim Start des Objekts; sonst gleicht nur eine Änderung des Bedarfs ab. Den Merker dafür hält `kv.eventsub_widget_moderation_planned`.

**Kein Platz frei**

- Legt jemand ein Widget an, das den Chat liest, reserviert der Worker immer zuerst den Platz und lässt erst dann das Widget schreiben. Danach bestätigt er die Reservierung, bei einem Fehler gibt er sie zurück. Einen Platz, den der Kanal schon hat, kostet das nicht noch einmal, und er bleibt ihm auch, wenn das Anlegen scheitert. Ist kein Platz frei, legt er nichts an und antwortet 409 `chat_capacity`; antwortet das Verzeichnis nicht, 503 `authorization_unavailable`. Scheitert erst die Bestätigung, bleibt das Widget, und der Abgleich fragt selbst nach dem Platz. Ein nur eingeladener Kanal bekommt sein Widget ohne Platz und fragt danach, sobald er aktiv ist. Meldung bei `chat_capacity`: „Hot Words liest den Chat mit. Dafür ist gerade kein Chat-Platz frei: Höchstens zwei Kanäle nutzen den Chat.“
- Über **Import oder Zurückholen** kann ein Widget auch ohne freien Platz entstehen; dann existiert es ohne Abo. Der vorhandene Abgleich versucht es fünfmal binnen gut einer Stunde und gibt dann auf. **Einen dauerhaften Versuch gibt es nicht.** Er bräuchte einen neuen Wartezustand im Abgleich oder eine Nachricht des Verzeichnisses an wartende Kanäle; für höchstens drei Kanäle lohnt das nicht. Stattdessen sagen „Widgets“ und Pult „Kein Chat-Platz frei“ und bieten „Erneut versuchen“, das den vorhandenen Abgleich auslöst (`POST /subscriptions/reconcile`); das dürfen Besitzer, Manager und Super-Admins.

**Zustand `chat` eines Widgets.** Er folgt allein aus dem, was der Kanal gespeichert hat, nie aus einer Frage ans Verzeichnis im Moment der Anzeige: Sonst spränge „kein Platz“ auf „Fehler“, sobald ein anderer Kanal seinen Platz freigibt. Dafür hält der Abgleich fest, wenn ihm der Platz fehlte (`chatSlotMissing` im Stand des Abgleichs). Der erste zutreffende Fall gilt:

| `chat` | Wann | Anzeige | `show` |
|---|---|---|---|
| `not_needed` | die Art braucht keinen Chat | nichts | ja |
| `unauthorized` | Kanal nicht autorisiert oder inaktiv | „Kanal ist nicht autorisiert“ | nein |
| `local` | Abgleich steht auf `skipped_local` | „Ohne Twitch-Abo (lokal)“ | ja |
| `ok` | das Chat-Abo ist bei Twitch aktiv (`enabledTypesById`) | „Chat verbunden“ | ja |
| `pending` | ein Versuch ist geplant (`eventsub_reconcile_retry`) | „Chat wird eingerichtet …“ | nein |
| `no_slot` | kein Versuch geplant, und dem letzten Abgleich fehlte der Platz | „Kein Chat-Platz frei“, „Erneut versuchen“ | nein |
| `error` | alles Übrige: aufgegeben aus anderem Grund, etwa Widerruf, oder Twitch hat das Abo nach allen Versuchen nicht bestätigt (`partial`) | „Chat-Abo fehlgeschlagen“, „Erneut versuchen“, Verweis auf „Verbindung“ | nein |

`show` in der Tabelle meint das **Einblenden**. Ausblenden geht in jedem Zustand. `local` macht E2E und lokale Entwicklung möglich: Einblenden geht, Nachrichten gibt dort `POST /__test/chat` in den Abgriff. Die Route gibt es nur mit `TEST_MODE` auf localhost, sonst antwortet sie wie jeder unbekannte Pfad.

### 5.7 API und Rollen (F)

Unter `/api/c/:id`, alle für `owner`, `manager` und `admin` wie Alerts. Wer im **Chat** bedienen darf, ist eine Einstellung der Art (6.1) und hat mit Dashboard-Rollen nichts zu tun.

| Route | Vertrag |
|---|---|
| `GET /widgets` | Liste mit `id`, `record_id`, `revision`, `kind`, `name`, `settings`, `place`, `live:{shown_at, hide_at, notice}\|null`, `chat` (5.6), `overlay_outdated` |
| `POST /widgets` | `{kind, name, settings?}` → 201. Fehler: `widget_kind_unknown`, `widget_kind_unavailable`, `widget_kind_taken`, `widget_kind_limit`, `widget_limit`, `validation_failed`, `chat_capacity`, `authorization_unavailable` (5.6) |
| `PUT /widgets/:id` | `{name?, settings?, place?:{x,y,sw}, expected_revision, expected_record_id}` → 200, sonst 409 `revision_conflict` oder `record_identity_conflict` |
| `DELETE /widgets/:id` | `{expected_revision, expected_record_id}`; blendet aus und löscht |
| `POST /widgets/:id/show` | beginnt neu → 204. Fehler: `widget_not_found`, `chat_unavailable`, `channel_suspended`, `widget_empty` |
| `POST /widgets/:id/hide` | immer 204, auch wenn nichts zu sehen war |

### 5.8 Oberfläche (F)

- **Siebter Ort „Widgets“** zwischen „Alerts“ und „Material“. `DESIGN.md` nennt heute sechs Orte und wird nachgezogen.
- **Szenen-Editor** (`#szenen/<key>`): Widgets stehen in der Liste neben Topfi und Alerts, mit Ziehen und Zahlenfeldern für X, Y und Breite. Auf der Bühne stehen sie mit den Beispieldaten ihrer Art, gezeichnet von derselben Funktion wie im Overlay. Rechts stellt man den Inhalt des gewählten Widgets ein, mit denselben Feldern wie unter „Widgets“; „Hinzufügen“ legt dort auch neue an ([DESIGN.md](../../DESIGN.md)).
- **Pult:** Zeile „Widgets“ mit einem Schalter je Widget und seinem Zustand in Worten. Einblenden wirkt sofort in den Stream und geht deshalb durch die Live-Rückfrage, Ausblenden nicht. Ein Zustand `chat`, der das Einblenden sperrt, sperrt nie das Ausblenden. Vor dem Einblenden sieht das Dashboard nach, ob das Widget schon läuft, und startet eine laufende Runde nicht neu; die Route `show` beginnt weiter immer neu.
- **Probe im echten Overlay:** Einen eigenen Probemodus mit Beispieldaten gibt es nicht. Wer den Platz in OBS sehen will, blendet ein: Die leere Fläche mit Name und Hinweiszeile steht sofort (6.8).
- **Gespeichert** wird über die Speicherleiste, die Karte hat keinen eigenen Knopf dafür. Im Szenen-Editor gehört geänderter Inhalt zum Entwurf der Szene.
- **Mehrere Widgets** stehen als Liste neben dem gewählten; die Skizze zeigt das Formular von Hot Words ([DESIGN.md](../../DESIGN.md)).

```
Widgets                                                  Widget hinzufügen
──────────────────────────────────────────────────────────────────────────
Hot Words    ausgeblendet · Chat verbunden
  Name, auch im Overlay   [Hot Words          ]
  Einträge                [5]     Wort erscheint ab [2] Personen
  Im Chat bedienen        (•) Streamer und Mods   ( ) nur Streamer
  Selbst ausblenden nach  [  ] Minuten            leer: nach 6 Stunden
  Eigene Füllwörter       [äh] [halt] [+]
  Bots, die nicht zählen  [fossabot] [+]
  Gesperrt ist, was unter „Listen“ als Sperrbegriff steht.
  Im Chat: !hotwords schaltet um, !hotwords stop blendet aus.
  In der Szene platzieren                         Einblenden
```

## 6 Entwurf Hot Words

### 6.1 Einstellungen

| Feld | Vorgabe | Bereich | Herkunft |
|---|---|---|---|
| `entries` | 5 | 3 bis 10 | N (Vorgabe), F (Bereich) |
| `min_persons` | 2 | 1 bis 10 | N |
| `operators` | `mods` | `mods`, `broadcaster` | N |
| `auto_hide_min` | `null` (aus) | 1 bis 120 | N (einstellbar), Vorgabe aus unwidersprochen |
| `extra_fillers` | leer | höchstens 100 Wörter | N |
| `ignored_logins` | `fossabot` | höchstens 50 Logins | N |

Füllwörter werden immer übersprungen, einen Schalter dafür gibt es nicht. Der Titel im Overlay ist der Name des Widgets. Die Art geht nur einmal (`max` 1): Mit zwei Hot-Words-Widgets wäre `!hotwords` mehrdeutig.

### 6.2 Einhängen in den Chat-Eingang (F)

Der Abgriff sitzt in `ingest` unmittelbar **vor** der Stelle, an der Chat ohne Regel verworfen wird. Alles davor und danach bleibt, wie es ist:

1. Form, Sperre, Abo und `seen_id` wie für jedes Ereignis.
2. Will ein Widget Chat: **Abgriff** mit dem rohen Ereignis. Er ist synchron, ohne Netzwerk, fängt eigene Fehler ab und verändert das Ereignis nicht.
3. Ohne aktivierte Chat-Regel: `silent`. Sonst `rememberChatDelivery` und alles Weitere.

**Moderation.** `channel.chat.message_delete` und `channel.chat.clear_user_messages` sind keine Regelereignisse; sie stehen weder in `catalog.ts` noch in `EventType`. `ingest` zweigt oben ab, wie bei `channel.subscription.end`, mit denselben Prüfungen (Form, Sperre, Abo), und ruft `moderateChat` (`src/channel/widgets/moderation.ts`): synchron, ohne Netzwerk, ohne `seen_id` und ohne Ereignisprotokoll, mit dem Ergebnis `silent`. Was sich in der Runde ändert, beschreibt 6.4.

- Der Abgriff ruft weder `chatSpamGuard` noch `trackChatMessage` noch `consumeChatActionCapacity`. Tabellen, Statistik und Grenzen der Regeln bleiben unberührt. Die Sekundensperre je Person wäre für das Zählen auch falsch: Sie soll Regeln schonen, hier schützt „je Person und Wort einmal“.
- Außerhalb einer Runde prüft der Abgriff nur, ob die Nachricht ein `!hotwords`-Command ist. Ob eine Runde läuft, fragt er die Datenbank einmal nach dem Start des Objekts und nach jedem Ein- oder Ausblenden. Ob ein Widget Chat will, steht in einem Merker im Speicher neben dem Regel-Cache, der mit ihm verfällt (`invalidateRuleCache`).
- **Doppelt zugestellte Nachrichten** braucht der Abgriff nicht eigens zu erkennen: Gezählt wird je Person und Wort ohnehin einmal und je Nachricht höchstens ein Wort, und Commands haben einen eigenen Schlüssel (6.7).
- **Gelöschte Nachrichten**, die erst danach ankommen, zählen nicht (6.4).
- **Verspätete Nachrichten** zählen nicht: Liegt ihr Zeitstempel von Twitch vor `shown_at` der laufenden Runde, gehört die Nachricht nicht zu ihr. Das gilt auch für `!hotwords weg`, nicht für die Commands, die ein- oder ausblenden.
- **Blockierte Personen** (`isBlockedActor`) zählen nicht. Die Prüfung liest SQL und läuft deshalb erst, wenn die Nachricht sonst zählen würde.

### 6.3 Was zählt

Je Nachricht zählt das erste Wort, das kein Füllwort ist; je Person, Wort und Runde einmal **(N)**. In einer Runde mit festen Antworten (6.7) zählt stattdessen die erste passende Antwort, die nicht mit `weg` entfernt ist, wo immer sie steht; auch dort je Person und Antwort einmal. Im Einzelnen **(F)**:

- **Ganze Nachricht zählt nicht:** vom Konto des Streamers **(N)** (es sendet auch Alertwerks eigene Chat-Antworten und die Texte des Stream Decks), von einem Login aus `ignored_logins`, von einer blockierten Person, aus einem fremden Kanal im geteilten Chat (`source_broadcaster_user_id` gesetzt und ungleich dem eigenen Kanal), oder wenn der Text mit `!`, `/` oder `.` beginnt (`startsWithChatCommand`).
- **Zerlegung:** Die Fragmente werden der Reihe nach gelesen. `mention` (auch das `@Name` am Anfang einer Antwort), `cheermote` und `gif` werden übersprungen. Ein `emote` ist ein Kandidat mit dem Schlüssel seiner `emote.id`. Ein `text` wird an Leerraum getrennt.
- **7TV:** Jedes Stück wird zuerst so, wie es getippt ist, mit den Namen der Emotes verglichen (6.6), mit Groß- und Kleinschreibung und vor dem Säubern: Auch „D:“ kann ein Emote sein. Ein Treffer ist ein Kandidat mit dem Schlüssel seiner 7TV-ID und weder Füllwort noch Link oder Smiley. Ohne Groß- und Kleinschreibung gilt der Name nur bei `weg` und festen Antworten (6.7). In einer Runde mit festen Antworten gelten beim Zählen nur die Emotes unter den Antworten.
- **Wort säubern:** NFKC, unsichtbare Zeichen entfernen, Satzzeichen, Emojis, „^“ und „~“ am Anfang und Ende abschneiden; Bindestrich und Apostroph im Wort bleiben („geht's“, „e-sport“). Umlaute und ß bleiben, wie sie sind. **Zahlen sind Wörter**: „1“, „2“, „3“ sind der Hauptfall. Bleibt nichts übrig, aber das Token enthält ein Emoji, zählt das erste Emoji. Smileys aus `:`, `;` oder `=`, wahlweise `-`, und genau einem Buchstaben oder einer Ziffer („:D“, „:3“, „;-P“) sind kein Wort und werden übersprungen.
- **Übersprungen** wie ein Füllwort: Links (`hasUrlOrDomain`, geprüft ohne die Zeichen, die nur auf einem Buchstaben liegen), Wörter, deren Schreibweise oder Schlüssel mehr als 25 Zeichen hat, Füllwörter. Nach zehn betrachteten Kandidaten zählt die Nachricht nicht.
- **Schlüssel** ist das Wort in Kleinbuchstaben. Emotes haben je Quelle (Twitch, 7TV) einen eigenen Namensraum: ein Vorsatz mit Leerzeichen, das in keinem Wort vorkommt, dann die ID. Ein Emote und das gleich lautende Wort, das nicht als Emote erkannt wird, sind damit zwei Zeilen; nur als feste Antwort zählen beide für dieselbe. Als Text geschriebenes „e:25“ ist deshalb weder ein Emote noch dasselbe Wort wie „e25“, und kein Füllwort trifft ein Emote. **Gezeigt** wird die zuerst gesehene Schreibweise.
- **Sperrbegriffe:** Trifft das gewählte Wort einen Sperrbegriff des Kanals, zählt die Nachricht nicht. Es rückt kein späteres Wort nach, sonst ließe sich die Sperre mit einem Vorsatz umgehen. Verglichen wird auf beiden Seiten ohne die Zeichen, die nur auf einem Buchstaben liegen und nicht mit ihm verschmelzen, etwa ein Strich darunter; „ö“ bleibt „ö“. In Schriften mit eigenen Vokalzeichen ist der Vergleich dadurch gröber und kann mehr sperren als gemeint. Eine eigene Sperrliste hat das Widget nicht.
- **Füllwörter:** feste Vorgabe für Deutsch und Englisch in `src/shared/hot-words.ts`, knapp 90 Artikel, Pronomen, Präpositionen, Konjunktionen, Formen von „sein“ und Laute („der“, „ich“, „und“, „the“, „is“, „äh“). **Nie darin:** „ja“, „nein“, „yes“, „no“, „vielleicht“, „an“, „aus“, „auf“, „zu“, Zahlen und einzelne Buchstaben, denn das sind Antworten.
- **Bots:** Weder Twitch noch der Code erkennen Bots. Für den Anfang reicht es, Fossabot auszusperren **(N)**: `ignored_logins` ist nur mit `fossabot` vorbelegt und bleibt eine einfache, änderbare Liste, damit ein Bot mit anderem Namen ohne Release dazukommt. Eine weitere Erkennung gibt es nicht. Verglichen wird `chatter_user_login`. Die Antworten von Alertwerk selbst fängt der Ausschluss des Streamer-Kontos ab.

### 6.4 Runde, Zwischenstand und Löschen (F)

**Im Speicher** (Stand `v: 2`): je Wort eine laufende Nummer, Anzahl, Schreibweise, Emote-ID und bei 7TV ID und ob es animiert ist, je Person (Twitch-ID) je Stimme die Nummer des Worts und eine 32-Bit-Kennung der `message_id`, die sie gezählt hat, dazu die nächste freie Nummer, die gesperrten Schlüssel und die festen Antworten oder `null`. Ein gespeicherter Stand in anderer Form gilt als leere Runde. Eine Nummer kommt in einer Runde nie wieder, auch wenn ihr Wort herausfällt.

| Grenze | Wert | Darüber |
|---|---|---|
| Personen je Runde | 3 000 | neue Personen zählen nicht mehr |
| Wörter je Person | 10 | weitere neue Wörter dieser Person zählen nicht; ein herausgefallenes Wort behält seinen Platz unter den zehn |
| Verschiedene Wörter | 500 | ein neues Wort verdrängt das älteste, das nur eine Person geschrieben hat; haben alle mindestens zwei, zählt das neue nicht. Bekannte zählen weiter |
| Feste Antworten | 2 bis 10 | mehr sind kein Command |
| Gesperrte Schlüssel (`weg`) | 50; ein Wort belegt einen, mit Satzzeichen getippt zwei (dazu die getippte Form), ein Emote zwei (Schlüssel und Name) | die ältesten fallen heraus, ihr Wort kann wiederkommen |
| Dauer | `auto_hide_min`, sonst 6 Stunden (N) | Runde endet, Widget blendet aus |

Gehen einer Runde Stimmen verloren, weil die Grenze für Personen oder für verschiedene Wörter eine Zählung verhindert oder ein Wort herausfällt, sagt das Pult „Obergrenze erreicht“. Das Erreichen einer Grenze allein und die zehn Wörter einer Person lösen den Hinweis nicht aus. Eine Stimme, die ohnehin nicht zählt, verdrängt nie ein Wort. Schreibt jemand ein herausgefallenes Wort noch einmal, beginnt es als neues bei eins.

**Was wieder herausfällt:**

| Anlass | Wirkung |
|---|---|
| Nachricht gelöscht | Die Stimme, die genau diese Nachricht gezählt hat, fällt weg. Wird nur eine spätere Nachricht mit demselben Wort gelöscht, bleibt die Stimme |
| Timeout oder Bann | Alle Stimmen der Person fallen weg. Schreibt sie danach wieder, zählt sie neu |
| `!hotwords weg <wort>` | Das Wort fällt mit allen Stimmen weg und bleibt bis zum Ende der Runde gesperrt, auch wenn es noch niemand geschrieben hat. Getroffen wird gleicher Schlüssel oder gleiche Beschriftung ohne Groß-/Kleinschreibung, ein Emote also auch über seinen Namen |
| `/clear` im Chat | nichts; `channel.chat.clear` ist nicht abonniert |

Ein Wort ohne Stimme verschwindet (eine feste Antwort steht mit 0 weiter da, außer nach `weg`), ebenso eine Person ohne Stimme; sie zählt nicht mehr zu „dabei“. Die Nummer eines Worts, das an einer Obergrenze herausgefallen ist, bleibt bei der Person, bis deren Stimme zurückgenommen wird. Ohne Runde und für Meldungen mit einem Zeitstempel vor `shown_at` geschieht nichts.

**Reihenfolge:** Twitch sagt keine zu. Die Runde merkt sich deshalb nur im Speicher je höchstens 200 gelöschte `message_id` und Personen mit dem Zeitpunkt ihres letzten Timeouts. Eine verspätete Nachricht, die schon gelöscht ist oder vor dem Timeout lag, zählt nicht, und ein erneut zugestellter Timeout nimmt keine neueren Stimmen weg. Stimmen tragen keine Zeit: Kommt die erste Meldung eines Timeouts erst, wenn die Person schon wieder schreibt, fallen auch die neueren Stimmen weg. Nach einem Neustart des Objekts fehlt das Gedächtnis; dann gilt eine erneute Zustellung wie eine erste.

**Zwischenstand:** Das Objekt kann mitten in der Runde aus dem Speicher fallen (Deploy, Störung, Schlaf bei stillem Chat). Deshalb steht der ganze Stand als ein JSON in `widget_live.data`, **höchstens einmal je 5 Sekunden und nur, wenn sich etwas geändert hat**. Ihn schreibt der Zeitgeber im Speicher (6.5), spätestens 5 s nach der ersten ungesicherten Änderung, auch wenn danach niemand mehr schreibt. Eine Ausnahme ist `!hotwords weg`: Es speichert sofort, in derselben Transaktion wie sein Schlüssel in `seen_id`, damit ein Absturz das Wort nicht zurückbringt. Rücknahmen nach Löschung oder Timeout laufen über den Zeitgeber. Nach einem Ausfall fehlen höchstens 5 s an Änderungen; weil Personen und Zähler im selben Stand stehen, zählt niemand doppelt. Der größte Stand bleibt unter 1 MiB (ein Test belegt es) und damit weit unter der Zeilengrenze von 2 MB, die Cloudflare für SQLite im Durable Object nennt **(U)**; üblich sind wenige KB.

**Regel 11 der Spec (Schreibdisziplin) wird ergänzt:** Chat ohne passende Regel schreibt weiter nichts, mit einer Ausnahme: Während einer Runde schreibt er höchstens eine Zeile je 5 s. Dazu schreibt jeder angenommene Command (6.7), auch ein `!hotwords stop` außerhalb einer Runde; `!hotwords weg` schreibt Stand und Schlüssel sofort. Sonst bleibt es dort bei null.

**Was gespeichert wird:** Twitch-IDs, Wörter (auch gesperrte und feste Antworten), Emote-IDs, Zähler und je Stimme die Kennung der Nachricht. Keine Namen, keine Logins, kein Nachrichtentext. Ein gesalzener Hash statt der ID wurde verworfen: Der Raum der IDs ist so klein, dass er nur den Anschein von Schutz gäbe. Der Schutz ist das Löschen.

**Was „gelöscht“ heißt:** Nach dem Ausblenden steht nichts mehr im Datenbestand des Kanals, was **Hot Words** von der Runde gespeichert hat, und Alertwerk hat keinen Weg, es zurückzuholen. Von einer Runde schreibt Hot Words nur an zwei Stellen: den Stand in `widget_live.data` und je angenommenem Command einen Schlüssel in `seen_id`, der weder Person noch Wort enthält und nach einer Stunde verfällt. Was eine Chat-Regel zur selben Nachricht im Ereignisprotokoll ablegt, gehört der Regel und bleibt nach deren Fristen. Cloudflare kann die Datenbank eines Objekts aber auf jeden Zeitpunkt der letzten 30 Tage zurücksetzen (3). Wer Zugriff auf das Cloudflare-Konto hat, käme so an einen Zwischenstand. Das lässt sich nur vermeiden, indem die Runde gar nicht gespeichert wird; dann ginge sie bei jedem Neustart des Objekts verloren. Entschieden ist: Der Stand wird gespeichert, die Grenze ist benannt. Die Zusage in #266 („nichts mehr gespeichert“) gilt in diesem Sinn.

**Löschen:**

| Anlass | Was geschieht |
|---|---|
| Ausblenden (Command, Pult, API), Neustart der Runde | `DELETE` bzw. Ersetzen der Zeile in einer Transaktion, Speicher leeren |
| `hide_at` erreicht | Alarm aus `nextWake()` blendet aus; auch wenn er spät kommt, zählt, sendet und speichert ab `hide_at` niemand mehr |
| Objekt wacht auf (Nachricht, `hello`, Alarm, API) | Zeilen mit abgelaufenem `hide_at` zuerst löschen, erst dann den Rest laden |
| Kanal wird gesperrt | die Sperr-Transaktion leert `widget_live` |
| Widget wird gelöscht | in derselben Transaktion |

Weil `hide_at` immer gesetzt und Teil der Zeile ist, bleibt auch nach einem Absturz ohne weiteren Chat nichts länger liegen als bis zur Sicherheitsgrenze.

### 6.5 Live-Aktualisierung (F)

- Nach einer Zählung oder Rücknahme, die die sichtbare Rangliste oder die Zahl der Teilnehmer ändert, geht `widget_data` hinaus, **höchstens einmal je Sekunde**. Verglichen wird die fertige Anzeige aus beidem; schreibt jemand, der schon mitmacht, ein weiteres Wort unterhalb der Liste, geht nichts hinaus.
- Fällt die letzte Änderung in die Sperrsekunde, sendet ein **Zeitgeber im Speicher** (`setTimeout`, höchstens 1 s) den Rest. Derselbe Zeitgeber schreibt den Zwischenstand (6.4). Er läuft nicht über den Alarm: Jede Alarmzeit kostet einen Aufruf und nach Cloudflares Abrechnung eine Schreibzeile **(U)**, und geht der Zeitgeber bei einem Ausfall verloren, heilt das nächste `hello` den Stand.
- Ein ausstehender Zeitgeber hält das Objekt im Speicher: Laut Cloudflare verhindern anstehende `setTimeout` sowohl den Ruhezustand als auch das Entfernen aus dem Speicher ([Lifecycle of a Durable Object](https://developers.cloudflare.com/durable-objects/concepts/durable-object-lifecycle/)). Der Zeitgeber steht nie länger als 5 s. Mit dem Ausblenden ist er gelöscht; endet die Runde anders und ist keine Seite offen, löst er höchstens noch einmal aus, ohne zu senden oder zu schreiben.
- `data` für das Overlay: `{persons, rows:[{label, emote_id|null, seventv?:{id, animated}, n}], fixed?}`, höchstens `entries` Zeilen, nur Wörter ab `min_persons`. Sortiert nach Anzahl, bei Gleichstand das früher gezählte Wort (kleinere Nummer) zuerst, damit Zeilen nicht flattern. `seventv` steht nur bei einem Emote von 7TV; eine Seite, die das Feld nicht kennt, zeigt den Namen als Text.
- **Feste Antworten** (`fixed: true`): Alle stehen sofort da, auch mit 0 und bis zu zehn; `entries` und `min_persons` gelten nicht. Bei Gleichstand bleibt die getippte Reihenfolge. Eine Zeile mit 0 hat keinen Balken.

### 6.6 Emotes (F)

**Twitch**

- Die Emote-ID stammt aus `message.fragments`, der Webhook-Pfad braucht dafür kein Netzwerk. Der Server sendet nur die ID, geprüft auf Buchstaben, Ziffern und `_`, höchstens 64 Zeichen.
- Das Overlay baut die Adresse selbst: `static-cdn.jtvnw.net/emoticons/v2/<id>/static/dark/2.0`. Es ruft kein Helix auf.

**7TV** (`src/channel/widgets/seventv.ts`, **nur 7TV (N)**)

- Es gelten die Emotes des Kanals und die globalen, bei gleichem Namen die des Kanals; ein Twitch-Emote (Fragment) geht beiden vor. Persönliche Emotes einzelner Zuschauer bleiben Text.
- Quellen, ohne Schlüssel: `https://7tv.io/v3/users/twitch/<kanal-id>` und `https://7tv.io/v3/emote-sets/global`. 7TV erfährt damit die Twitch-ID des Kanals, keine Zuschauerdaten. Es zählt der Name des Eintrags im Satz (Kanäle benennen um), dazu `id` und `data.animated`.
- **Abruf nur im Alarm-Tick**, nach den Alerts, als eigene Hintergrundaufgabe, auf die nichts wartet; beide Listen nacheinander, je mit 10 s Frist. Fällig, solange eine Liste fehlt oder das Widget eingeblendet ist, frühestens 10 Minuten nach Beginn des letzten Versuchs; die Zeit kommt aus `nextWake()`. Nur für autorisierte, nicht gesperrte Kanäle mit Hot-Words-Widget.
- Grenzen: 8 MB je Antwort (gestreamt gezählt), 3 000 Emotes je Liste, ungültige Einträge werden ausgelassen, auch Namen über 25 Zeichen: Beschriftung und Prüfung der Sperrbegriffe sähen nur ihren Anfang. Geschrieben sind sie zu lange Wörter (6.3).
- **Cache** in `kv` (`seventv_channel`, `seventv_global`, `seventv_tried_at`), je Emote nur Name, ID und ob es animiert ist. Nach dem letzten Hot-Words-Widget entfernt ihn der nächste Alarm-Tick. Er steht weder im Export noch im Verlauf. Der Webhook-Pfad liest ihn einmal in den Speicher.
- Ein 404 für den Kanal heißt „keine Kanal-Emotes“. Jeder andere Fehler lässt die alte Liste stehen und steht nur im Log; die Emotes, die fehlen, zählen als Text. Das Dashboard zeigt keinen Hinweis.
- Ändert sich der Satz in der Runde, bleibt Gezähltes; neue Nachrichten nutzen den neuen Satz.

**Im Overlay**

- Immer ein Standbild: Animierte Emotes machen eine Rangliste unruhig. Lädt ein Bild nicht, steht dort der Emote-Name als Text.
- 7TV: `https://cdn.7tv.app/emote/<id>/2x_static.webp` für animierte, sonst `2x.webp` (eine `_static`-Datei gibt es nur für animierte). Die ID wird wie bei Twitch geprüft, auch in der Seite.
- Die CSP des Overlays nennt dafür `https://cdn.7tv.app` in `img-src`; die des Dashboards nicht, dessen Beispieldaten nutzen Twitch.

### 6.7 Bedienung im Chat

- Groß- und Kleinschreibung des Commands, von `stop` und `weg` ist egal.

| Command | Wirkung |
|---|---|
| `!hotwords` | schaltet um **(N)** |
| `!hotwords stop` | blendet aus **(N)** |
| `!hotwords weg <wort>` | nimmt genau ein Wort oder Emote bis zum Ende der Runde heraus (6.4) |
| `!hotwords <antwort> <antwort> …` | startet eine neue Runde nur mit diesen Antworten, auch wenn schon eine läuft |

- **Feste Antworten:** 2 bis 10 verschiedene; Dubletten fallen weg, „1,2,3“ ohne Leerzeichen ist ein Wort. Füllwörter dürfen Antworten sein. Ist eine unlesbar (Link, Erwähnung, Cheer, über 25 Zeichen, Smiley) oder ein Sperrbegriff, tut der ganze Command nichts. Ein einzelner unbekannter Zusatz tut ebenfalls nichts, ein Tippfehler startet also nie eine Runde. `!hotwords` danach blendet aus, die nächste Runde ist wieder frei. Pult und API geben keine Antworten vor.
- **Reserviert:** Beginnt der Zusatz mit `stop` oder `weg`, sind es nie Antworten: `stop` wirkt nur allein, `weg` nur mit genau einem Wort. Weiter hinten sind beide gewöhnliche Antworten.
- `weg` wirkt nur in einer laufenden Runde.
- **Emotes von 7TV mit Satzzeichen:** `weg` und feste Antworten vergleichen das getippte Wort vor dem Säubern und ohne Groß-/Kleinschreibung mit den 7TV-Emotes der Runde: „d:“ meint `D:` und nicht das Wort „d“, auch wenn der Satz das Emote nicht mehr hat. Erst danach gilt das gesäuberte Wort; `weg` sperrt dann auch die getippte Form, falls ein Emote so heißt.
- **Wer darf:** der Streamer (`chatter_user_id` gleich Kanal-ID, das ist verlässlich), bei `operators: mods` auch, wer nach `getChatBadgeRoles` Mod ist **(N)**. Nachrichten aus einem fremden Kanal im geteilten Chat bedienen nie **(F)**.
- **Jeder angenommene Command wirkt genau einmal:** Die Transaktion, die ein- oder ausblendet oder bei `weg` den Stand speichert, schreibt `w:<message_id>` in `seen_id`. Diesen Schlüssel liest und schreibt nur der Abgriff; die Regeln sehen ihn nicht und behalten ihren eigenen Eintrag unter der bloßen `message_id`. Stellt Twitch die Nachricht erneut zu, auch nach einem Neustart oder nach einem Abbruch zwischen Umschalten und Regelauswertung, schaltet sie nicht noch einmal um. Eine Regel holt einen Abbruch ihrer Auswertung dabei nur nach, wenn das Objekt dazwischen neu gestartet ist: Bis dahin gilt die Nachricht im Speicher als gesehen (`rememberChatDelivery`), wie bei jeder Chat-Regel. Auch ein `!hotwords stop`, das nichts auszublenden hat, gilt als angenommen; sonst beendete seine erneute Zustellung eine spätere Runde. Abgelehnte und gesperrte Commands schreiben nichts.
- **3-Sekunden-Sperre:** Ein zweites `!hotwords` oder feste Antworten innerhalb von 3 s nach dem letzten Umschalten zählen nicht. Nach dem Einblenden trägt `shown_at` die Sperre, auch wenn es über die API geschah, nach dem Ausblenden durch einen Command ein Wert im Speicher. Ausblenden über die API sperrt nicht. `!hotwords stop` und `!hotwords weg` sind nie gesperrt.
- **Neben Chat-Regeln (F):** Der Abgriff verbraucht keine Nachricht. Chat-Regeln laufen neben Hot Words unverändert und mit ihren eigenen Grenzen, auch eine Regel, die auf `!hotwords` passt.

### 6.8 Aussehen (F)

Fläche in `deck` mit 12 px Radius, Schrift des Overlays. Der Balken des ersten Rangs in `signal`, die übrigen in `ink` mit geringerer Deckkraft; Balkenlänge im Verhältnis zum ersten Rang. Zeilen wechseln den Platz in 300 ms. Oben steht der Name des Widgets. Direkt nach dem Einblenden steht statt der Zeilen „Schreib ein Wort in den Chat“, damit der Streamer sieht, dass es läuft.

```
┌────────────────────────────────────────┐
│ HOT WORDS                      42 dabei │
│ 1  ja          ██████████████████   23 │
│ 2  [Emote]     ███████████          14 │
│ 3  nein        ██████                8 │
│ 4  2           ███                   4 │
│ 5  vielleicht  ██                    2 │
└────────────────────────────────────────┘
```

## 7 Grenzfälle

| Fall | Verhalten |
|---|---|
| Kein Overlay verbunden | Die Runde zählt trotzdem; das nächste `hello` bekommt den Stand |
| Mehrere Overlay-Seiten offen | alle zeigen die Widgets; Alerts spielt wie heute die Seite mit dem jüngsten `hello` |
| Kanal wird gesperrt oder der Overlay-Link erneuert, OBS bleibt offen | Die Seite leert die Widget-Schicht beim Schließen des Sockets |
| Overlay verliert die Verbindung für lange Zeit | Die Anzeige bleibt stehen, höchstens bis `hide_at` |
| Twitch stellt einen Command erneut zu, auch nach einem Neustart des Objekts | kein zweites Umschalten (eigener Schlüssel in `seen_id`) |
| Alert oder Topfi spielt | läuft unverändert, das Widget bleibt darunter sichtbar |
| Deploy in der Runde | Sockets trennen, Stand höchstens 5 s alt, Anzeige nach dem Reconnect wieder da |
| Chat-Abo fällt in der Runde weg (Widerruf, Platz verloren) | Die Runde bleibt stehen und zählt nicht weiter; das Pult zeigt den Zustand `chat` |
| Einstellungen in der Runde geändert | Anzeige (`entries`, `min_persons`, Name) gilt sofort; Füllwörter und Logins gelten für neue Nachrichten, Gezähltes bleibt |
| `auto_hide_min` in der Runde geändert | gilt ab dem nächsten Einblenden |
| Sperrbegriff in der Runde ergänzt | gilt für neue Nachrichten und beim Erzeugen der Anzeige: Das Wort verschwindet sofort |
| Dieselbe Person schreibt „Ja“, „ja!“ und „JA“ | ein Zähler, einmal |
| Nachricht nur aus Füllwörtern, Links oder Erwähnungen | zählt nicht |
| Twitch stellt eine Nachricht doppelt zu | Sie zählt einmal, weil je Person und Wort sowie je Nachricht nur eine Stimme gilt. Beginnt dazwischen eine neue Runde, zählt sie dort nicht, sofern die erneute Zustellung den ursprünglichen Zeitstempel trägt; Twitch sagt das nicht zu **(U)**. Sonst kann sie dort einmal zählen |
| Fehler nach dem Release | Es geht nach vorn, einen Rückfallstand gibt es nicht (5.1) |
| Kanal nicht autorisiert oder inaktiv | Widgets lassen sich einstellen und platzieren; `chat` ist `unauthorized`, `show` einer Chat-Art antwortet `chat_unavailable` |

## 8 Kosten

In der Rechenweise von 11.1 und 11.3 der Spec.

| Posten | Mehrverbrauch |
|---|---|
| Worker- und DO-Requests | **Kanal mit Chat-Regel:** null, die Nachrichten kommen schon. **Kanal ohne Chat-Regel:** ab dem Anlegen des Widgets je Chat-Nachricht ein Worker- und ein DO-Request, dauerhaft und auch ohne Runde, genau wie bei der ersten Chat-Regel. Die Grenze von etwa 40 000 Chat-Nachrichten je Tag aus 11.3 gilt unverändert |
| Schreibzeilen außerhalb einer Runde | null, je angenommenem `!hotwords stop` eine |
| Schreibzeilen in einer Runde | höchstens eine je 5 s, dazu Ein- und Ausblenden, je angenommenem Command eine Zeile in `seen_id` (bei `weg` auch sofort der Stand) und die Alarmzeit: eine Runde von 10 Minuten höchstens etwa 125. Zehn solche Runden am Tag sind rund 1 250 von 100 000 |
| Lesezeilen | Je Nachricht in einer Runde 2 für die Prüfung, ob die Runde noch läuft, und 1 für `channel_id`; mit einem Wort dazu 1 für `block_terms`; zählt es zum ersten Mal für die Person, dazu 2 für Blockliste und Sperrbegriffe gegen ihren Namen: also 3, 4 oder 6. Der Zeitgeber liest höchstens einmal je Sekunde 8 für die Anzeige und je Zwischenstand 3. 5 000 gezählte Nachrichten in zehn Runden von 10 Minuten sind höchstens rund 75 000 von 5 Mio. Außerhalb einer Runde nichts, außer 3 für ein `!hotwords` und einmal 3 nach dem Start oder Ausblenden. Die 7TV-Listen kosten 2 beim ersten Bedarf nach einem Start oder Abruf; solange das Widget existiert, liest jede Planung der Weckzeit einige Zeilen mehr |
| WebSocket | nur ausgehend, höchstens eine Nachricht je Sekunde und Seite; eingehende gibt es nicht, also keine gewichteten DO-Requests |
| Alarm | einer je Runde für `hide_at`; bei eingeblendetem Widget oder fehlender 7TV-Liste einer je 10 Minuten |
| 7TV | je Abruf 2 Subrequests und 3 geschriebene Schlüssel in `kv`, höchstens alle 10 Minuten. Die Antwort eines großen Kanals hat einige MB; die CPU zum Lesen im deployten Worker gegenmessen **(U)** |
| Laufzeit | In einer Runde hält der Zeitgeber das Objekt bis höchstens 5 s nach der letzten Zählung wach; ohne Runde ändert sich nichts |
| CPU | Zerlegen einer Nachricht und gelegentlich ein JSON bis 1 MiB, weit unter den Grenzen; im deployten Worker gegenmessen **(U)** |
| Moderation | je Löschung und Timeout ein Worker- und ein DO-Request, auch ohne Runde; keine eigene Schreibzeile |
| R2, Twitch-Abos | kein R2; das Chat-Abo zählt nicht doppelt, dazu die zwei Abos zur Moderation |

Der Betreiber sollte wissen: Ein Hot-Words-Widget auf einem Kanal ohne Chat-Regel schaltet dessen Chat-Last ein und belegt einen der zwei Chat-Plätze.

## 9 Prüfung

**Fundament (Worker)**

1. Anlegen, Ändern, Verschieben und Löschen schreiben je einen Eintrag; Zurückholen stellt Einstellungen und Platz wieder her.
2. `show` und `hide` schreiben keinen Eintrag; die Inventur kennt alle neuen Routen.
3. Nach `hello` mit `widgets` kommt der volle Stand, ohne die Fähigkeit nichts; `overlay_outdated` stimmt. Ein Kanal mit leerer Datenbank startet und durchläuft alle Migrationen.
4. Zwei Overlay-Sockets bekommen beide `widgets` und `widget_data`.
5. Ein laufender Alert und ein Topfi-Auftrag ändern Zustand und Fristen nicht, wenn ein Widget ein- oder ausgeblendet wird.
6. `hide_at` weckt das Objekt und blendet aus; die Sperre des Kanals leert `widget_live`.
7. Export ohne Widgets hat keinen Schlüssel `widgets`; Export und Import mit Widget ergeben denselben Stand, ohne Laufzeitdaten. Jeder Import ersetzt alle Widgets und blendet aus. Eine Art, die sich nicht anlegen lässt, lehnt er ab, bevor etwas geändert ist.
8. Rollen: `owner`, `manager`, `admin` dürfen, Fremde bekommen 403 oder 404 wie bei Alerts.
9. Import zurücknehmen: Das importierte Widget geht, das ersetzte kommt zurück; ein seither geändertes bleibt, dann ist das alte „nicht möglich“.
10. Eine veraltete Seite ändert und löscht nach Löschen, Import und Zurückholen nichts: `PUT` und `DELETE` mit alter Revision oder alter `record_id` ergeben 409.

**Chat-Bedarf**

11. Widget ohne Chat-Regel: `eventSubTypes()` enthält Chat und die beiden Typen zur Moderation, der Platz wird belegt; eine Chat-Regel allein enthält sie nicht. Letzte Chat-Regel weg: Abo bleibt. Widget weg: Abos und Platz gehen zurück. Ohne Platz entfällt jeder der drei Typen, auf beiden Wegen des Abgleichs; schlägt nur ein Typ zur Moderation fehl, bleibt `chat` auf `ok`. Ein Widget ohne diese Abos löst beim Start einmal einen Abgleich aus.
12. Zwei Kanäle belegen die Plätze: Anlegen im dritten ergibt `chat_capacity`, nichts ist gespeichert, auch wenn der Kanal für eine importierte Chat-Regel schon Bedarf hat, aber keinen Platz. Import im dritten legt das Widget an, `chat` ist erst `pending`, nach dem letzten Versuch `no_slot`, `show` ergibt `chat_unavailable`. Wird **danach** ein Platz frei, bleibt es bei `no_slot`, bis „Erneut versuchen“ den Abgleich auslöst; dann `ok`. Die Zustände `unauthorized`, `local` und `error` je einmal, `error` auch für `partial` ohne geplanten Versuch.
13. Ohne Widget ist die Reihenfolge in `ingest` für Chat unverändert (bestehende Tests bleiben grün, kein neuer Zugriff).

**Hot Words**

14. Tabelle für die Zerlegung: Satzzeichen, Zahlen, Umlaute, Emoji, Emote-Fragment, Antwort mit Erwähnung, Link vorn, nur Füllwörter, Command, überlanges Wort, auch wenn erst der Schlüssel zu lang ist (25 „İ“), Sperrbegriff ohne Nachrücken, Sperrbegriff und Link mit Strichen an den Buchstaben. Gespeicherte Füllwörter bestehen die Prüfung unverändert noch einmal; was das nicht kann, etwa „=D!“, lehnt schon das erste Speichern ab.
15. Dieselbe Person, dasselbe Wort in drei Schreibweisen: Zähler 1. Zwei Personen: Wort erscheint. `min_persons` 3: erscheint nicht.
16. Ein neues Widget hat `ignored_logins` gleich `fossabot`. Streamer-Konto, `ignored_logins`, blockierte Person und fremder Kanal im geteilten Chat zählen nicht.
17. `!hotwords` vom Zuschauer: nichts. Vom Mod bei `operators: broadcaster`: nichts. Vom Streamer: an, zweites nach 1 s: nichts, nach 4 s: aus. `!hotwords stop` immer aus. Tabelle für `stop`, `weg`, einen Tippfehler und 1, 2, 10 und 11 Antworten, Dubletten, Emote und Sperrbegriff. Feste Antworten ersetzen eine laufende Runde, stehen mit 0 in getippter Reihenfolge da und zählen auch Füllwörter.
18. Command ohne Chat-Regel wirkt. Chat-Regeln laufen neben Hot Words wie zuvor, auch eine auf `!hotwords`: `chatSpamGuard`, `trackChatMessage` und das Minutenlimit sind vom Abgriff unberührt (Zähler vorher und nachher gleich).
19. Außerhalb einer Runde schreiben 100 Nachrichten keine Zeile. In einer Runde von 12 s mit Dauerchat höchstens drei Zwischenstände.
20. Eine Nachricht von vor dem Einblenden, die spät ankommt, zählt nicht, auch nach einem Neustart. Objekt mitten in der Runde neu erzeugen: Stand höchstens 5 s alt, niemand zählt doppelt. Mit abgelaufenem `hide_at`: Zeile weg, nichts geladen. Dieselbe `message_id` eines angenommenen `!hotwords` und eines `!hotwords stop` erneut zustellen, auch nach einem Neustart und nach einem Abbruch der Regelauswertung: Der Zustand bleibt. Eine Regel läuft höchstens einmal; nach einem Abbruch holt sie das erst nach einem Neustart nach.
21. Nach `hide` enthält `widget_live` keine Zeile, und nichts, was Hot Words geschrieben hat, enthält eine ID oder ein Wort der Runde. Der Eintrag, den eine Chat-Regel zur selben Nachricht abgelegt hat, bleibt.
22. Grenzen: Person 3 001 und das elfte Wort einer Person zählen nicht. Wort 501 verdrängt das älteste mit nur einer Person; gibt es keines, zählt es nicht. Der größte Stand bleibt unter 1 MiB.
23. Drosselung: 50 Zählungen in einer Sekunde ergeben höchstens zwei `widget_data`; ein weiteres Wort unterhalb der Liste von jemandem, der schon mitmacht, keine. Eine neue Person ändert die Zahl der Teilnehmer auch bei unveränderter Liste. Ohne weitere Nachricht sendet der Zeitgeber den Rest binnen 1 s und schreibt den Stand binnen 5 s.

**Moderation und 7TV**

24. Löschung der ersten und einer späteren Nachricht, der letzten Stimme, vor der Nachricht selbst; eine zweite Person bleibt. Timeout: alle Wörter und „dabei“, danach neu zählen, erneute Zustellung, Meldung von vor der Runde. Ohne Runde entsteht keine Schreibzeile.
25. `weg` für Text, Twitch-Emote, 7TV-Name (auch „d:“ für „D:“ neben dem Wort „d“) und ein ungezähltes Wort: Es bleibt gesperrt, eine neue Runde ist frei; erneute Zustellung und Absturz direkt danach bringen nichts zurück.
26. 7TV: beide Antworten, 404, 500, Zeitüberschreitung, zu groß, kaputtes JSON, Vorrang, Groß-/Kleinschreibung, „D:“. Kein Abruf im Webhook-Pfad, ein hängender Abruf verzögert keinen Alert, die Weckzeit läuft nicht im Kreis.
27. Overlay: animiertes und statisches 7TV-Emote, Ladefehler, Zeile mit 0, CSP.

**Dashboard und E2E**

28. Widget anlegen, in der Szene verschieben (dort mit Beispieldaten), im Pult einblenden: Die Overlay-Seite zeigt es; nach Neuladen der Seite wieder. Läuft mit `chat: local`.
29. Kein Chat-Platz: Die Meldung steht am Ort, „Einblenden“ ist gesperrt und sagt warum. Ein eingeblendetes Widget lässt sich in jedem Zustand ausblenden.
30. Bei 1519 × 739 px rollt „Widgets“ nur an einer Stelle, nichts klebt.
31. Overlay-Seite mit eingeblendetem Widget: Schließen mit `channel_suspended` und mit `link_rotated` leert die Schicht; ohne Verbindung verschwindet das Widget bei `hide_at`.

Neue E2E-Specs kommen in genau eine Gruppe in `scripts/e2e-groups.json`.

## 10 Lieferschritte

| PR | Inhalt | Wirkung ohne Bedienung |
|---|---|---|
| 1 | Fundament auf dem Server und im Overlay: Migration 18 (Version und Duldung 18), Vokabular, API, Verlauf mit Zurückholen (mit `kindInfo` im Dashboard), Export, Import und dessen Rücknahme, `widgets` im Protokoll, Schicht und Aufräumen im Overlay, `hide_at` in `nextWake()`, Sperre, Inventur. Die Art `hot_words` ist bekannt, aber `available: false`: Außerhalb von `TEST_MODE` entsteht auf keinem Weg ein Widget | keine |
| 2 | Hot Words auf dem Server und im Overlay: Chat-Bedarf, Zustand `chat`, Abgriff, Zerlegung, Runde mit Zwischenstand, Command mit eigenem Schlüssel in `seen_id`, Zeichenfunktion mit Emotes. Die Art wird `available` | über die API nutzbar |
| 3 | Dashboard: Ort „Widgets“ mit den Einstellungen, Szene mit Beispieldaten, Pult, Hinweise | macht alles zugänglich |

- **Ein Widget lässt sich erst anlegen, wenn der Chat-Weg steht (PR 2).** So gibt es nie ein Widget, das seinen Bedarf nicht gemeldet hat, und ein Versionsübergang für Bestandsdaten entfällt.
- Die PRs dürfen gestapelt vorbereitet werden. **Merge, Release und Test in OBS macht ein Mensch, der Reihe nach.** Das Repo mergt per Squash: Nach jedem Merge wird der nächste Branch neu auf `main` aufgesetzt, die Basis umzustellen reicht nicht. PR 1 bringt diesen Entwurf und die Pläne mit nach `main`.
- Nach PR 2 folgt ein echter Test in OBS, bevor PR 3 gemergt wird: Widget über die API in der Browser-Konsole des angemeldeten Dashboards anlegen und einblenden, OBS-Quelle neu laden, im Chat `!hotwords` und ein paar Wörter schreiben.
- Jeder PR ist für sich lauffähig und besteht die vier Prüfbefehle. Unter `src/dashboard` ändert PR 1 nur `changes/texts.ts`, PR 2 nichts.
- Jeder PR zieht die Spec nach: 2.3 Nr. 11, 3.1, 5.3, 7.6, 9, 9.1, 11.3; PR 3 dazu `DESIGN.md`, PR 1 die Landkarte in `AGENTS.md`.

## 11 Entscheidungen des Autors

Alles mit **(F)** ist eine Festlegung dieses Entwurfs. Die mit der größten Wirkung:

1. **Eingeblendet heißt: Zeile in `widget_live`.** Ausblenden und Löschen des Rundenstands sind derselbe Schritt.
2. **Chat-Bedarf über `eventSubTypes()`**, kein eigener Abgleich und kein dauerhafter Versuch. Anlegen reserviert den Platz wie bei einer Regel. Ohne Platz existiert ein importiertes oder zurückgeholtes Widget, zählt aber nicht, sagt das und bietet „Erneut versuchen“.
3. **Ein Hot-Words-Widget belegt den Chat-Platz, solange es existiert**, nicht nur in der Runde. Vom Nutzer bestätigt (N).
4. **Zwischenstand alle 5 s in einer Zeile**, mit Ergänzung von Regel 11. Gespeichert werden Twitch-IDs ohne Namen. „Gelöscht“ meint den Datenbestand des Kanals, nicht Cloudflares 30-Tage-Fenster.
5. **Sicherheitsgrenze von 6 Stunden**, auch wenn das automatische Aus abgeschaltet ist. Wer Hot Words länger stehen lassen will, muss neu einblenden. Vom Nutzer bestätigt (N).
6. **Nachrichten vom Konto des Streamers zählen nicht.** Vom Nutzer bestätigt (N).
7. **Bots über eine Login-Liste**, vorbelegt nur mit `fossabot` (N); verglichen wird der Login, weil es keine Erkennung gibt.
8. **Sperrliste sind die vorhandenen Sperrbegriffe des Kanals**, als Teilwort verglichen wie überall. Ein kurzer Sperrbegriff trifft damit auch längere Wörter, die ihn enthalten.
9. **Ein einzelner unbekannter Zusatz nach `!hotwords` tut nichts**; Antworten gibt es erst ab zwei.
10. **Ein- und Ausblenden steht nicht im Verlauf**; Einblenden im Pult fragt bei laufendem Stream nach.
11. **Widgets gehen an alle Overlay-Seiten** und liegen unter den Alerts. Wer die Alerts spielt, bleibt wie heute.
12. **Festes Aussehen**, statische Emotes, ein Name, kein Probemodus im Overlay.
13. **Angenommene Commands stehen unter eigenem Schlüssel in `seen_id`**, die Overlay-Seite räumt bei Sperre, neuem Link und `hide_at` selbst auf.
14. **Anlegbar erst ab PR 2**, auf jedem Weg. **Kein Rückfallstand (N):** Solange kein Kanal in Benutzung ist, geht es bei Fehlern nach vorn.
15. **Der Import ersetzt auch Widgets immer**, und der Zustand `chat` kommt nur aus dem Bestand des Kanals.

## 12 Ausblick

- **Weitere Arten** nach 5.2. Text und Bild ist eine davon ([Spec](alertwerk-spec.md)). Fremdes HTML (#270) braucht ein iframe mit `sandbox` und eigener CSP-Quelle.
- **#271:** `widget_place.overlay` nimmt den Schlüssel des Overlays auf, `widgets` geht je Socket nur mit den Plätzen seines Overlays hinaus. Die Tabellen bleiben. Dort ist auch zu klären, welche Seite die Alerts spielt, wenn mehrere offen sind; heute ist es die mit dem jüngsten `hello`.
