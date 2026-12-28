# Widgets im Overlay und Hot Words

Entwurf für das Widget-Fundament (#265) und Hot Words als erstes Widget (#266), beide unter dem Epic #264. Er ergänzt [alertwerk-spec.md](alertwerk-spec.md) (2.3, 5.3, 7.6, 9.1, 11) und beschreibt Verhalten und Verträge, keinen Code.

Herkunft der Aussagen: **(N)** vom Nutzer entschieden, **(F)** Festlegung dieses Entwurfs, **(U)** ungeprüft. Was nichts trägt, folgt aus dem Bestand. Abschnitt 3 ist am Code belegt.

## 1 Anlass und Ziel

Alles, was Alertwerk im Overlay zeigt, hing vor den Widgets an einem Alert oder war wie Topfi ein Sonderfall. Auf lange Sicht soll Alertwerk StreamElements ersetzen und braucht dafür Inhalte, die unabhängig von einem Alert zu sehen sind **(N)**.

- **Fundament:** Alertwerk kennt „Widgets“. Jedes hat einen Namen, eine Art, Einstellungen, einen Platz in der Szene und ist ein- oder ausgeblendet. Es gibt den neuen Ort „Widgets“, das Platzieren in der vorhandenen Szene, die Anzeige im vorhandenen Alert-Overlay ohne neuen OBS-Link und das Ein- und Ausblenden im Pult **(N)**.
- **Hot Words:** Eine Rangliste zeigt live, welche Wörter der Chat gerade am häufigsten schreibt. `!hotwords` schaltet um und startet immer bei null, `!hotwords stop` blendet immer aus. Der Hauptweg ist ein Stream-Deck-Knopf, der die Chat-Nachricht vom Konto des Streamers sendet **(N)**.

## 2 Nicht-Ziele

- Weitere Arten (#268 bis #270), mehrere Overlays je Kanal (#271), Umzug von Topfi, Ziel und Zähler. Der Aufbau darf sie nur nicht verbauen **(N)**.
- Bei Hot Words: Löschungen und Timeouts, `!hotwords weg`, feste Antworten, Emotes von 7TV, BTTV und FFZ als Bild (alles #267), ein Endstand **(N)**.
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

- Die Seite `/o/<token>` hat drei Schichten: das Topfi-iframe (`z-index` 0), die Widgets `#widgets` (1) und die Alert-Leinwand `#root` (2). Ihre CSP erlaubt Bilder von `'self'`, `data:` und `https://static-cdn.jtvnw.net`, Verbindungen nur zum eigenen Ursprung.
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

- **Widget und Platz sind getrennt (N).** `overlay` ist heute immer `main`; mit #271 bekommt ein Widget je Overlay eine Zeile. `x`, `y`, `sw` sind Prozentwerte wie bei `frame`. Die eigenen Maße liefert die Art, eine Stapelfolge gibt es nicht: Widgets liegen in der Reihenfolge ihrer `id`.
- **Es gibt einen Namen.** Er steht im Dashboard und, wo die Art einen Titel zeigt, auch im Overlay.
- **Eingeblendet ist ein Widget genau dann, wenn es eine Zeile in `widget_live` hat.** `data` trägt den Laufzeitstand der Art. Ausblenden ist ein `DELETE`: Sichtbarkeit und Laufzeitstand verschwinden zusammen, ein Zwischenzustand ist nicht möglich.
- `hide_at` ist immer gesetzt: das eingestellte automatische Aus, sonst die Sicherheitsgrenze der Art (6.4).
- Höchstens 20 Widgets je Kanal. Eine Art kann sich auf ein Exemplar beschränken (`single`).
- **Identität wie bei Alerts:** Ändern und Löschen verlangen `expected_revision` und `expected_record_id`. Ein gelöschtes, importiertes oder zurückgeholtes Widget bekommt eine Revision, die es im Kanal noch nie gab. Eine offene, veraltete Seite trifft so nie ein Ersatz-Widget, auch wenn es dieselbe `id` trägt.

### 5.2 Arten (F)

`src/shared/widgets.ts` ist das Vokabular für Server, Dashboard und Overlay, so wie `catalog.ts` für Ereignisse. Je Art:

| Angabe | Bedeutung |
|---|---|
| `kind`, `label`, `single` | Bezeichner, Name in der Oberfläche, höchstens eines je Kanal |
| `v`, `defaults()`, `validate(raw)` | Version, Vorgabe und Prüfung der Einstellungen |
| `display(settings)` | der Teil der Einstellungen, den das Overlay bekommt |
| `needsChat` | die Art braucht `channel.chat.message` |
| `size` | eigene Breite und Höhe in Pixeln |
| `sample` | Beispieldaten für die Szene im Dashboard |
| `available` | ob die Art sich anlegen lässt (10). Gilt für **jeden** Weg, der anlegt: API, Import, Zurückholen; nur `TEST_MODE` hebt es auf |
| `safetyMs`, `hideAfterMs(settings)` | späteste Zeit bis zum automatischen Ausblenden, und die nach den Einstellungen |

Auf dem Server liegt die Logik unter `src/channel/widgets/` als freie Funktionen mit schmalem Kontext, nicht in der Klassenkette. Eine Art besetzt vier Stellen (`kinds.ts`): `start(settings)` liefert den Laufzeitstand beim Einblenden, `read(stored)` prüft ihn beim Laden, `view(data, settings, blockTerms)` liefert, was das Overlay bekommt, `notice(data)` einen Hinweis für das Dashboard. Chat-Nachrichten verarbeitet der Abgriff (6.2). Jede Art hat **eine** Zeichenfunktion innerhalb von `renderWidgets` (`src/shared/widget-render.ts`), in sich geschlossen und ins Overlay-Skript kopiert wie `voice-parts-run.ts`. Das Dashboard zeichnet mit ihr in der Szene die Beispieldaten. **Eine neue Art ist ein Eintrag im Vokabular, ein Modul auf dem Server und eine Zeichenfunktion**, ohne Schema- oder Protokolländerung.

### 5.3 Anzeige im Overlay (F)

- Neue Fähigkeit `widgets` in `hello.caps`. Die Seite bekommt eine dritte Schicht zwischen Topfi und Alerts: Topfi 0, Widgets 1, Alerts 2. Ein Alert liegt also immer über einem Widget.
- Server → Overlay, nur an Sockets mit `widgets`:
  - `{t:"widgets", scene:{w,h}, items:[{id, kind, v, name, place:{x,y,sw}, hide_at, settings, data}]}`: alle eingeblendeten Widgets, vollständig. Kommt nach jedem `hello`, nach Ein- und Ausblenden und wenn sich sonst ändert, was zu sehen ist: Einstellungen oder Platz eines eingeblendeten Widgets, Szenengröße, Sperrbegriffe. `settings` enthält nur, was die Anzeige braucht.
  - `{t:"widget_data", id, data}`: neuer Stand eines Widgets, ersetzt den alten ganz.
- **Alle** offenen Overlay-Seiten mit der Fähigkeit bekommen die Nachrichten, nicht nur der Besitzer. Widgets haben keinen Ton und brauchen keine Quittung, so wie Zählerstände. Das Overlay sendet zu Widgets nichts zurück.
- **Besitz der Alert-Bühne bleibt, wie er ist.** Eine zweite offene Seite desselben Links kann schon heute die Alerts übernehmen; Widgets ändern daran nichts und brauchen keinen eigenen Socket-Vertrag. Getrennte Seiten für Widgets und Alerts sind Sache von #271.
- Widgets sind kein Halter der Bühne. Regel 8 der Spec („eine Bühne, ein Halter“) gilt weiter nur für Alerts und Topfi; ein Widget bleibt sichtbar, während ein Alert spielt.
- **Reconnect und Neuladen:** `widgets` nach jedem `hello` stellt den Stand her, auch nach einem Deploy.
- **Die Seite räumt selbst auf:** Schließt der Server mit `link_rotated` oder `channel_suspended`, leert sie die Widget-Schicht sofort. Außerdem blendet sie jedes Widget bei seinem `hide_at` aus, auch ohne Verbindung. Sonst bliebe eine Rangliste im OBS-Bild stehen, die der Server längst gelöscht hat.
- **Alte Seiten** ohne `widgets` bekommen nichts und zeigen nichts. Ist ein Widget eingeblendet und der Besitzer hat die Fähigkeit nicht, sagen Pult und „Widgets“: „OBS-Quelle neu laden“, wie beim Zuschnitt (`overlayTrimOutdated`).
- Eine Art oder Version, die die Seite nicht kennt, lässt sie aus.

### 5.4 Ein- und Ausblenden (F)

- `show` legt die Zeile in `widget_live` an und beginnt immer neu, auch wenn das Widget schon zu sehen ist. `hide` löscht sie. Beides ruft `nextWake()`.
- **Das automatische Aus läuft über `nextWake()`**: `MIN(hide_at)` ist eine weitere Weckzeit. Es ist persistierte Arbeit und muss auch feuern, wenn der Chat schweigt und das Objekt schläft. Ein zweiter Weg zum Alarm entsteht nicht.
- **Ein- und Ausblenden steht nicht im Verlauf.** Es ist Betrieb, keine Konfiguration: Es gibt nichts zurückzuholen, der Auslöser ist oft ein Mod im Chat und keine angemeldete Person, und ein Stream-Deck-Knopf würde den Verlauf füllen.
- **Sperre:** Die Transaktion, die den Kanal sperrt (in `completeSuspensionCleanup`), leert `widget_live`. Sockets schließt die Sperre ohnehin.
- **Löschen eines Widgets** blendet es in derselben Transaktion aus.

### 5.5 Verlauf, Export, Import (F)

- Neue Elementart `widget`, Schlüssel `record_id`. Ihr Stand umfasst Name, Art, Einstellungen und alle Plätze. Anlegen, Ändern, Verschieben und Löschen schreiben je einen Eintrag in derselben Transaktion (`changes/element.ts`). Die Art kommt in `RESTORABLE` und in `kindInfo` des Dashboards; ein gelöschtes Widget kommt über „Änderungen“ zurück wie ein Alert, der Papierkorb bleibt den Medien vorbehalten.
- Widgets verweisen in dieser Fassung auf nichts (keine Medien, Alerts oder Listen), `references.ts` bleibt unberührt.
- **Export:** neuer Schlüssel `widgets` mit Name, Art, Einstellungen und Plätzen, nie mit Laufzeitstand. Er fehlt ganz, wenn der Kanal kein Widget hat. `EXPORT_VERSION` bleibt 1.
- **Import:** ersetzt alle Widgets des Kanals, wie Alerts und Zähler; ein fehlender Schlüssel `widgets` heißt „keine“. Eingeblendete werden dabei ausgeblendet. Zwei Widgets einer `single`-Art oder eine Art, die sich nicht anlegen lässt, sind ein Formfehler, bevor irgendetwas geändert ist.
- **Import zurücknehmen:** Ein importiertes Widget, das seither niemand geändert hat, verschwindet mit; ein geändertes bleibt und wird genannt, wie bei Alerts. Das ersetzte Widget kommt zurück. Grenze (20) und `single` gelten für den Zustand danach: Passt es nicht, ist der Schritt „nicht möglich“ (`limit_reached`).
- **Inventur** (`tests/worker/changes-coverage.test.ts`): die schreibenden Routen als `logged`, `show` und `hide` mit Grund „Betrieb, keine Konfiguration“.

### 5.6 Chat-Bedarf eines Widgets (F)

- **`eventSubTypes()` nimmt `channel.chat.message` auch auf, wenn ein Widget mit `needsChat` existiert.** Mehr braucht es nicht: `ruleNeeds`, Abgleich, Revision und Freigabe des Platzes hängen alle an dieser einen Funktion. Wer ein Widget anlegt, löscht, importiert oder zurückholt, ruft danach `followRuleNeeds` wie die Regelwege.
- **Vor Migration 18 gibt es keinen Widget-Bedarf:** Solange das gespeicherte Schema unter 18 liegt, fragt die Ergänzung die Tabelle `widget` nicht ab. Das deckt Migration 12 auf allen drei Wegen (3), ohne sie anzufassen. Sonst startete kein neuer Kanal.
- **Bedarf besteht, solange das Widget existiert (N)**, nicht nur während einer Runde. Sonst käme der Command zum Einblenden nie an.
- **Fällt die letzte Chat-Regel weg**, bleiben Abo und Platz, weil das Widget sie braucht. Fällt das letzte Widget weg und es gibt keine Chat-Regel, gibt der Abgleich beides zurück.
- Eine Chat-Regel und ein Widget teilen sich den einen Platz des Kanals. D15 bleibt bei zwei Kanälen.

**Kein Platz frei**

- Legt jemand ein Widget an, das den Chat liest, reserviert der Worker immer zuerst den Platz und lässt erst dann das Widget schreiben. Danach bestätigt er die Reservierung, bei einem Fehler gibt er sie zurück. Einen Platz, den der Kanal schon hat, kostet das nicht noch einmal, und er bleibt ihm auch, wenn das Anlegen scheitert. Ist kein Platz frei, legt er nichts an und antwortet 409 `chat_capacity`; antwortet das Verzeichnis nicht, 503 `authorization_unavailable`. Scheitert erst die Bestätigung, bleibt das Widget, und der Abgleich fragt selbst nach dem Platz. Ein nur eingeladener Kanal bekommt sein Widget ohne Platz und fragt danach, sobald er aktiv ist. Meldung bei `chat_capacity`: „Hot Words liest den Chat mit. Dafür ist gerade kein Chat-Platz frei: Höchstens zwei Kanäle nutzen den Chat.“
- Über **Import oder Zurückholen** kann ein Widget auch ohne freien Platz entstehen; dann existiert es ohne Abo. Der vorhandene Abgleich versucht es fünfmal binnen gut einer Stunde und gibt dann auf. **Einen dauerhaften Versuch gibt es nicht.** Er bräuchte einen neuen Wartezustand im Abgleich oder eine Nachricht des Verzeichnisses an wartende Kanäle; für höchstens drei Kanäle lohnt das nicht. Stattdessen sagen „Widgets“ und Pult „Kein Chat-Platz frei“ und bieten „Erneut versuchen“, das den vorhandenen Abgleich auslöst (`POST /subscriptions/reconcile`); Manager sehen stattdessen den Satz „Erneut versuchen kann nur der Besitzer.“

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
| `POST /widgets` | `{kind, name, settings?}` → 201. Fehler: `widget_kind_unknown`, `widget_kind_unavailable`, `widget_kind_taken`, `widget_limit`, `validation_failed`, `chat_capacity`, `authorization_unavailable` (5.6) |
| `PUT /widgets/:id` | `{name?, settings?, place?:{x,y,sw}, expected_revision, expected_record_id}` → 200, sonst 409 `revision_conflict` oder `record_identity_conflict` |
| `DELETE /widgets/:id` | `{expected_revision, expected_record_id}`; blendet aus und löscht |
| `POST /widgets/:id/show` | beginnt neu → 204. Fehler: `widget_not_found`, `chat_unavailable`, `channel_suspended` |
| `POST /widgets/:id/hide` | immer 204, auch wenn nichts zu sehen war |

### 5.8 Oberfläche (F)

- **Siebter Ort „Widgets“** zwischen „Alerts“ und „Material“. `DESIGN.md` nennt heute sechs Orte und wird nachgezogen.
- **Szene** (`#alerts/szene`): Widgets erscheinen in der Seitenspalte neben Alerts und Topfi, mit Ziehen und Zahlenfeldern für X, Y und Breite. Auf der Bühne stehen sie mit den Beispieldaten ihrer Art, gezeichnet von derselben Funktion wie im Overlay.
- **Pult:** Zeile „Widgets“ mit einem Schalter je Widget und seinem Zustand in Worten. Einblenden wirkt sofort in den Stream und geht deshalb durch die Live-Rückfrage, Ausblenden nicht. Ein Zustand `chat`, der das Einblenden sperrt, sperrt nie das Ausblenden. Vor dem Einblenden sieht das Dashboard nach, ob das Widget schon läuft, und startet eine laufende Runde nicht neu; die Route `show` beginnt weiter immer neu.
- **Probe im echten Overlay:** Einen eigenen Probemodus mit Beispieldaten gibt es nicht. Wer den Platz in OBS sehen will, blendet ein: Die leere Fläche mit Name und Hinweiszeile steht sofort (6.8).
- **Gespeichert** wird über die Speicherleiste, die Karte hat keinen eigenen Knopf dafür.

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

Füllwörter werden immer übersprungen, einen Schalter dafür gibt es nicht. Der Titel im Overlay ist der Name des Widgets. Die Art ist `single`: Mit zwei Hot-Words-Widgets wäre `!hotwords` mehrdeutig.

### 6.2 Einhängen in den Chat-Eingang (F)

Der Abgriff sitzt in `ingest` unmittelbar **vor** der Stelle, an der Chat ohne Regel verworfen wird. Alles davor und danach bleibt, wie es ist:

1. Form, Sperre, Abo und `seen_id` wie für jedes Ereignis.
2. Will ein Widget Chat: **Abgriff** mit dem rohen Ereignis. Er ist synchron, ohne Netzwerk, fängt eigene Fehler ab und verändert das Ereignis nicht.
3. Ohne aktivierte Chat-Regel: `silent`. Sonst `rememberChatDelivery` und alles Weitere.

- Der Abgriff ruft weder `chatSpamGuard` noch `trackChatMessage` noch `consumeChatActionCapacity`. Tabellen, Statistik und Grenzen der Regeln bleiben unberührt. Die Sekundensperre je Person wäre für das Zählen auch falsch: Sie soll Regeln schonen, hier schützt „je Person und Wort einmal“.
- Außerhalb einer Runde prüft der Abgriff nur, ob die Nachricht `!hotwords` ist. Ob eine Runde läuft, fragt er die Datenbank einmal nach dem Start des Objekts und nach jedem Ein- oder Ausblenden. Ob ein Widget Chat will, steht in einem Merker im Speicher neben dem Regel-Cache, der mit ihm verfällt (`invalidateRuleCache`).
- **Doppelt zugestellte Nachrichten** braucht der Abgriff nicht eigens zu erkennen: Gezählt wird je Person und Wort ohnehin einmal, und Commands haben einen eigenen Schlüssel (6.7).
- **Verspätete Nachrichten** zählen nicht: Liegt ihr Zeitstempel von Twitch vor `shown_at` der laufenden Runde, gehört die Nachricht nicht zu ihr. Für Commands gilt das nicht.
- **Blockierte Personen** (`isBlockedActor`) zählen nicht. Die Prüfung liest SQL und läuft deshalb erst, wenn die Nachricht sonst zählen würde.

### 6.3 Was zählt

Je Nachricht zählt das erste Wort, das kein Füllwort ist; je Person, Wort und Runde einmal **(N)**. Im Einzelnen **(F)**:

- **Ganze Nachricht zählt nicht:** vom Konto des Streamers **(N)** (es sendet auch Alertwerks eigene Chat-Antworten und die Texte des Stream Decks), von einem Login aus `ignored_logins`, von einer blockierten Person, aus einem fremden Kanal im geteilten Chat (`source_broadcaster_user_id` gesetzt und ungleich dem eigenen Kanal), oder wenn der Text mit `!`, `/` oder `.` beginnt (`startsWithChatCommand`).
- **Zerlegung:** Die Fragmente werden der Reihe nach gelesen. `mention` (auch das `@Name` am Anfang einer Antwort), `cheermote` und `gif` werden übersprungen. Ein `emote` ist ein Kandidat mit dem Schlüssel seiner `emote.id`. Ein `text` wird an Leerraum getrennt.
- **Wort säubern:** NFKC, unsichtbare Zeichen entfernen, Satzzeichen, Emojis, „^“ und „~“ am Anfang und Ende abschneiden; Bindestrich und Apostroph im Wort bleiben („geht's“, „e-sport“). Umlaute und ß bleiben, wie sie sind. **Zahlen sind Wörter**: „1“, „2“, „3“ sind der Hauptfall. Bleibt nichts übrig, aber das Token enthält ein Emoji, zählt das erste Emoji. Smileys aus `:`, `;` oder `=`, wahlweise `-`, und genau einem Buchstaben oder einer Ziffer („:D“, „:3“, „;-P“) sind kein Wort und werden übersprungen.
- **Übersprungen** wie ein Füllwort: Links (`hasUrlOrDomain`, geprüft ohne die Zeichen, die nur auf einem Buchstaben liegen), Wörter, deren Schreibweise oder Schlüssel mehr als 25 Zeichen hat, Füllwörter. Nach zehn betrachteten Kandidaten zählt die Nachricht nicht.
- **Schlüssel** ist das Wort in Kleinbuchstaben. Emotes haben einen eigenen Namensraum: ein Vorsatz mit Leerzeichen, das in keinem Wort vorkommt, dann die ID. Als Text geschriebenes „e:25“ ist deshalb weder ein Emote noch dasselbe Wort wie „e25“, und kein Füllwort trifft ein Emote. **Gezeigt** wird die zuerst gesehene Schreibweise.
- **Sperrbegriffe:** Trifft das gewählte Wort einen Sperrbegriff des Kanals, zählt die Nachricht nicht. Es rückt kein späteres Wort nach, sonst ließe sich die Sperre mit einem Vorsatz umgehen. Verglichen wird auf beiden Seiten ohne die Zeichen, die nur auf einem Buchstaben liegen und nicht mit ihm verschmelzen, etwa ein Strich darunter; „ö“ bleibt „ö“. In Schriften mit eigenen Vokalzeichen ist der Vergleich dadurch gröber und kann mehr sperren als gemeint. Eine eigene Sperrliste hat das Widget nicht.
- **Füllwörter:** feste Vorgabe für Deutsch und Englisch in `src/shared/hot-words.ts`, knapp 90 Artikel, Pronomen, Präpositionen, Konjunktionen, Formen von „sein“ und Laute („der“, „ich“, „und“, „the“, „is“, „äh“). **Nie darin:** „ja“, „nein“, „yes“, „no“, „vielleicht“, „an“, „aus“, „auf“, „zu“, Zahlen und einzelne Buchstaben, denn das sind Antworten.
- **Bots:** Weder Twitch noch der Code erkennen Bots. Für den Anfang reicht es, Fossabot auszusperren **(N)**: `ignored_logins` ist nur mit `fossabot` vorbelegt und bleibt eine einfache, änderbare Liste, damit ein Bot mit anderem Namen ohne Release dazukommt. Eine weitere Erkennung gibt es nicht. Verglichen wird `chatter_user_login`. Die Antworten von Alertwerk selbst fängt der Ausschluss des Streamer-Kontos ab.

### 6.4 Runde, Zwischenstand und Löschen (F)

**Im Speicher:** je Wort eine laufende Nummer, Anzahl, Schreibweise und Emote-ID, je Person (Twitch-ID) die Nummern ihrer Wörter, dazu die nächste freie Nummer. Eine Nummer kommt in einer Runde nie wieder, auch wenn ihr Wort herausfällt.

| Grenze | Wert | Darüber |
|---|---|---|
| Personen je Runde | 3 000 | neue Personen zählen nicht mehr |
| Wörter je Person | 10 | weitere neue Wörter dieser Person zählen nicht; ein herausgefallenes Wort behält seinen Platz unter den zehn |
| Verschiedene Wörter | 500 | ein neues Wort verdrängt das älteste, das nur eine Person geschrieben hat; haben alle mindestens zwei, zählt das neue nicht. Bekannte zählen weiter |
| Dauer | `auto_hide_min`, sonst 6 Stunden (N) | Runde endet, Widget blendet aus |

Gehen einer Runde Stimmen verloren, weil die Grenze für Personen oder für verschiedene Wörter eine Zählung verhindert oder ein Wort herausfällt, sagt das Pult „Obergrenze erreicht“. Das Erreichen einer Grenze allein und die zehn Wörter einer Person lösen den Hinweis nicht aus. Eine Stimme, die ohnehin nicht zählt, verdrängt nie ein Wort. Schreibt jemand ein herausgefallenes Wort noch einmal, beginnt es als neues bei eins.

**Zwischenstand:** Das Objekt kann mitten in der Runde aus dem Speicher fallen (Deploy, Störung, Schlaf bei stillem Chat). Deshalb steht der ganze Stand als ein JSON in `widget_live.data`, **höchstens einmal je 5 Sekunden und nur, wenn sich etwas geändert hat**. Es schreibt allein der Zeitgeber im Speicher (6.5), spätestens 5 s nach der ersten ungesicherten Zählung, auch wenn danach niemand mehr schreibt. Nach einem Ausfall fehlen höchstens 5 s; weil Personen und Zähler im selben Stand stehen, zählt niemand doppelt. Der größte Stand bleibt unter 500 KB (ein Test belegt es) und damit weit unter der Zeilengrenze von 2 MB, die Cloudflare für SQLite im Durable Object nennt **(U)**; üblich sind wenige KB.

**Regel 11 der Spec (Schreibdisziplin) wird ergänzt:** Chat ohne passende Regel schreibt weiter nichts, mit einer Ausnahme: Während einer Runde schreibt er höchstens eine Zeile je 5 s. Dazu schreibt jeder angenommene Command (6.7), auch ein `!hotwords stop` außerhalb einer Runde. Sonst bleibt es dort bei null.

**Was gespeichert wird:** Twitch-IDs, Wörter, Zähler. Keine Namen, keine Logins, kein Nachrichtentext. Ein gesalzener Hash statt der ID wurde verworfen: Der Raum der IDs ist so klein, dass er nur den Anschein von Schutz gäbe. Der Schutz ist das Löschen.

**Was „gelöscht“ heißt:** Nach dem Ausblenden steht nichts mehr im Datenbestand des Kanals, was **Hot Words** von der Runde gespeichert hat, und Alertwerk hat keinen Weg, es zurückzuholen. Hot Words schreibt nur an zwei Stellen: den Stand in `widget_live.data` und je angenommenem Command einen Schlüssel in `seen_id`, der weder Person noch Wort enthält und nach einer Stunde verfällt. Was eine Chat-Regel zur selben Nachricht im Ereignisprotokoll ablegt, gehört der Regel und bleibt nach deren Fristen. Cloudflare kann die Datenbank eines Objekts aber auf jeden Zeitpunkt der letzten 30 Tage zurücksetzen (3). Wer Zugriff auf das Cloudflare-Konto hat, käme so an einen Zwischenstand. Das lässt sich nur vermeiden, indem die Runde gar nicht gespeichert wird; dann ginge sie bei jedem Neustart des Objekts verloren. Entschieden ist: Der Stand wird gespeichert, die Grenze ist benannt. Die Zusage in #266 („nichts mehr gespeichert“) gilt in diesem Sinn.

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

- Nach einer Zählung, die die sichtbare Rangliste oder die Zahl der Teilnehmer ändert, geht `widget_data` hinaus, **höchstens einmal je Sekunde**. Verglichen wird die fertige Anzeige aus beidem; schreibt jemand, der schon mitmacht, ein weiteres Wort unterhalb der Liste, geht nichts hinaus.
- Fällt die letzte Änderung in die Sperrsekunde, sendet ein **Zeitgeber im Speicher** (`setTimeout`, höchstens 1 s) den Rest. Derselbe Zeitgeber schreibt den Zwischenstand (6.4). Er läuft nicht über den Alarm: Jede Alarmzeit kostet einen Aufruf und nach Cloudflares Abrechnung eine Schreibzeile **(U)**, und geht der Zeitgeber bei einem Ausfall verloren, heilt das nächste `hello` den Stand.
- Ein ausstehender Zeitgeber hält das Objekt im Speicher: Laut Cloudflare verhindern anstehende `setTimeout` sowohl den Ruhezustand als auch das Entfernen aus dem Speicher ([Lifecycle of a Durable Object](https://developers.cloudflare.com/durable-objects/concepts/durable-object-lifecycle/)). Der Zeitgeber steht nie länger als 5 s. Mit dem Ausblenden ist er gelöscht; endet die Runde anders und ist keine Seite offen, löst er höchstens noch einmal aus, ohne zu senden oder zu schreiben.
- `data` für das Overlay: `{persons, rows:[{label, emote_id|null, n}]}`, höchstens `entries` Zeilen, nur Wörter ab `min_persons`. Sortiert nach Anzahl, bei Gleichstand das früher gezählte Wort (kleinere Nummer) zuerst, damit Zeilen nicht flattern.

### 6.6 Emotes (F)

- Die Emote-ID stammt aus `message.fragments`, der Webhook-Pfad braucht dafür kein Netzwerk. Der Server sendet nur die ID, geprüft auf Buchstaben, Ziffern und `_`, höchstens 64 Zeichen.
- Das Overlay baut die Adresse selbst: `static-cdn.jtvnw.net/emoticons/v2/<id>/static/dark/2.0`. Die CSP des Overlays erlaubt diese Quelle schon, sie bleibt unverändert. Es ruft kein Helix auf.
- Immer `static`: Animierte Emotes machen eine Rangliste unruhig. Lädt ein Bild nicht, steht dort der Emote-Name als Text.
- Emotes von 7TV, BTTV und FFZ kommen bei Twitch als Text an und zählen als Wort (#267).

### 6.7 Bedienung im Chat

- `!hotwords` schaltet um, `!hotwords stop` blendet aus **(N)**. Groß- und Kleinschreibung ist egal. Jeder andere Zusatz wird **übergangen** **(F)**, damit `!hotwords 1 2 3` und `!hotwords weg` (#267) später keine alte Bedeutung brechen.
- **Wer darf:** der Streamer (`chatter_user_id` gleich Kanal-ID, das ist verlässlich), bei `operators: mods` auch, wer nach `getChatBadgeRoles` Mod ist **(N)**. Nachrichten aus einem fremden Kanal im geteilten Chat bedienen nie **(F)**.
- **Jeder angenommene Command wirkt genau einmal:** Die Transaktion, die ein- oder ausblendet, schreibt `w:<message_id>` in `seen_id`. Diesen Schlüssel liest und schreibt nur der Abgriff; die Regeln sehen ihn nicht und behalten ihren eigenen Eintrag unter der bloßen `message_id`. Stellt Twitch die Nachricht erneut zu, auch nach einem Neustart oder nach einem Abbruch zwischen Umschalten und Regelauswertung, schaltet sie nicht noch einmal um. Eine Regel holt einen Abbruch ihrer Auswertung dabei nur nach, wenn das Objekt dazwischen neu gestartet ist: Bis dahin gilt die Nachricht im Speicher als gesehen (`rememberChatDelivery`), wie bei jeder Chat-Regel. Auch ein `!hotwords stop`, das nichts auszublenden hat, gilt als angenommen; sonst beendete seine erneute Zustellung eine spätere Runde. Abgelehnte und gesperrte Commands schreiben nichts.
- **3-Sekunden-Sperre:** Ein zweites `!hotwords` innerhalb von 3 s nach dem letzten Umschalten zählt nicht. Nach dem Einblenden trägt `shown_at` die Sperre, auch wenn es über die API geschah, nach dem Ausblenden durch einen Command ein Wert im Speicher. Ausblenden über die API sperrt nicht. `!hotwords stop` ist nie gesperrt.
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
| Twitch stellt eine Nachricht doppelt zu | Sie zählt einmal, weil je Person und Wort einmal gilt. Beginnt dazwischen eine neue Runde, zählt sie dort nicht, sofern die erneute Zustellung den ursprünglichen Zeitstempel trägt; Twitch sagt das nicht zu **(U)**. Sonst kann sie dort einmal zählen |
| Fehler nach dem Release | Es geht nach vorn, einen Rückfallstand gibt es nicht (5.1) |
| Kanal nicht autorisiert oder inaktiv | Widgets lassen sich einstellen und platzieren; `chat` ist `unauthorized`, `show` einer Chat-Art antwortet `chat_unavailable` |

## 8 Kosten

In der Rechenweise von 11.1 und 11.3 der Spec.

| Posten | Mehrverbrauch |
|---|---|
| Worker- und DO-Requests | **Kanal mit Chat-Regel:** null, die Nachrichten kommen schon. **Kanal ohne Chat-Regel:** ab dem Anlegen des Widgets je Chat-Nachricht ein Worker- und ein DO-Request, dauerhaft und auch ohne Runde, genau wie bei der ersten Chat-Regel. Die Grenze von etwa 40 000 Chat-Nachrichten je Tag aus 11.3 gilt unverändert |
| Schreibzeilen außerhalb einer Runde | null, je angenommenem `!hotwords stop` eine |
| Schreibzeilen in einer Runde | höchstens eine je 5 s, dazu Ein- und Ausblenden, je angenommenem Command eine Zeile in `seen_id` und die Alarmzeit: eine Runde von 10 Minuten höchstens etwa 125. Zehn solche Runden am Tag sind rund 1 250 von 100 000 |
| Lesezeilen | Je Nachricht in einer Runde 2 für die Prüfung, ob die Runde noch läuft, und 1 für `channel_id`; mit einem Wort dazu 1 für `block_terms`; zählt es zum ersten Mal für die Person, dazu 2 für Blockliste und Sperrbegriffe gegen ihren Namen: also 3, 4 oder 6. Der Zeitgeber liest höchstens einmal je Sekunde 8 für die Anzeige und je Zwischenstand 3. 5 000 gezählte Nachrichten in zehn Runden von 10 Minuten sind höchstens rund 75 000 von 5 Mio. Außerhalb einer Runde nichts, außer 3 für ein `!hotwords` und einmal 3 nach dem Start oder Ausblenden |
| WebSocket | nur ausgehend, höchstens eine Nachricht je Sekunde und Seite; eingehende gibt es nicht, also keine gewichteten DO-Requests |
| Alarm | einer je Runde für `hide_at` |
| Laufzeit | In einer Runde hält der Zeitgeber das Objekt bis höchstens 5 s nach der letzten Zählung wach; ohne Runde ändert sich nichts |
| CPU | Zerlegen einer Nachricht und gelegentlich ein JSON bis 500 KB, weit unter den Grenzen; im deployten Worker gegenmessen **(U)** |
| Subrequests, R2, Twitch-Abos | keine zusätzlichen; das eine Chat-Abo zählt nicht doppelt |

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

11. Widget ohne Chat-Regel: `eventSubTypes()` enthält Chat, der Platz wird belegt. Letzte Chat-Regel weg: Abo bleibt. Widget weg: Abo und Platz gehen zurück.
12. Zwei Kanäle belegen die Plätze: Anlegen im dritten ergibt `chat_capacity`, nichts ist gespeichert, auch wenn der Kanal für eine importierte Chat-Regel schon Bedarf hat, aber keinen Platz. Import im dritten legt das Widget an, `chat` ist erst `pending`, nach dem letzten Versuch `no_slot`, `show` ergibt `chat_unavailable`. Wird **danach** ein Platz frei, bleibt es bei `no_slot`, bis „Erneut versuchen“ den Abgleich auslöst; dann `ok`. Die Zustände `unauthorized`, `local` und `error` je einmal, `error` auch für `partial` ohne geplanten Versuch.
13. Ohne Widget ist die Reihenfolge in `ingest` für Chat unverändert (bestehende Tests bleiben grün, kein neuer Zugriff).

**Hot Words**

14. Tabelle für die Zerlegung: Satzzeichen, Zahlen, Umlaute, Emoji, Emote-Fragment, Antwort mit Erwähnung, Link vorn, nur Füllwörter, Command, überlanges Wort, auch wenn erst der Schlüssel zu lang ist (25 „İ“), Sperrbegriff ohne Nachrücken, Sperrbegriff und Link mit Strichen an den Buchstaben. Gespeicherte Füllwörter bestehen die Prüfung unverändert noch einmal; was das nicht kann, etwa „=D!“, lehnt schon das erste Speichern ab.
15. Dieselbe Person, dasselbe Wort in drei Schreibweisen: Zähler 1. Zwei Personen: Wort erscheint. `min_persons` 3: erscheint nicht.
16. Ein neues Widget hat `ignored_logins` gleich `fossabot`. Streamer-Konto, `ignored_logins`, blockierte Person und fremder Kanal im geteilten Chat zählen nicht.
17. `!hotwords` vom Zuschauer: nichts. Vom Mod bei `operators: broadcaster`: nichts. Vom Streamer: an, zweites nach 1 s: nichts, nach 4 s: aus. `!hotwords stop` immer aus. `!hotwords 1 2 3`: nichts.
18. Command ohne Chat-Regel wirkt. Chat-Regeln laufen neben Hot Words wie zuvor, auch eine auf `!hotwords`: `chatSpamGuard`, `trackChatMessage` und das Minutenlimit sind vom Abgriff unberührt (Zähler vorher und nachher gleich).
19. Außerhalb einer Runde schreiben 100 Nachrichten keine Zeile. In einer Runde von 12 s mit Dauerchat höchstens drei Zwischenstände.
20. Eine Nachricht von vor dem Einblenden, die spät ankommt, zählt nicht, auch nach einem Neustart. Objekt mitten in der Runde neu erzeugen: Stand höchstens 5 s alt, niemand zählt doppelt. Mit abgelaufenem `hide_at`: Zeile weg, nichts geladen. Dieselbe `message_id` eines angenommenen `!hotwords` und eines `!hotwords stop` erneut zustellen, auch nach einem Neustart und nach einem Abbruch der Regelauswertung: Der Zustand bleibt. Eine Regel läuft höchstens einmal; nach einem Abbruch holt sie das erst nach einem Neustart nach.
21. Nach `hide` enthält `widget_live` keine Zeile, und nichts, was Hot Words geschrieben hat, enthält eine ID oder ein Wort der Runde. Der Eintrag, den eine Chat-Regel zur selben Nachricht abgelegt hat, bleibt.
22. Grenzen: Person 3 001 und das elfte Wort einer Person zählen nicht. Wort 501 verdrängt das älteste mit nur einer Person; gibt es keines, zählt es nicht. Der größte Stand bleibt unter 512 KiB.
23. Drosselung: 50 Zählungen in einer Sekunde ergeben höchstens zwei `widget_data`; ein weiteres Wort unterhalb der Liste von jemandem, der schon mitmacht, keine. Eine neue Person ändert die Zahl der Teilnehmer auch bei unveränderter Liste. Ohne weitere Nachricht sendet der Zeitgeber den Rest binnen 1 s und schreibt den Stand binnen 5 s.

**Dashboard und E2E**

24. Widget anlegen, in der Szene verschieben (dort mit Beispieldaten), im Pult einblenden: Die Overlay-Seite zeigt es; nach Neuladen der Seite wieder. Läuft mit `chat: local`.
25. Kein Chat-Platz: Die Meldung steht am Ort, „Einblenden“ ist gesperrt und sagt warum. Ein eingeblendetes Widget lässt sich in jedem Zustand ausblenden.
26. Bei 1519 × 739 px rollt „Widgets“ nur an einer Stelle, nichts klebt.
27. Overlay-Seite mit eingeblendetem Widget: Schließen mit `channel_suspended` und mit `link_rotated` leert die Schicht; ohne Verbindung verschwindet das Widget bei `hide_at`.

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
9. **Unbekannte Zusätze nach `!hotwords` tun nichts.**
10. **Ein- und Ausblenden steht nicht im Verlauf**; Einblenden im Pult fragt bei laufendem Stream nach.
11. **Widgets gehen an alle Overlay-Seiten** und liegen unter den Alerts. Wer die Alerts spielt, bleibt wie heute.
12. **Festes Aussehen**, statische Emotes, ein Name, kein Probemodus im Overlay.
13. **Angenommene Commands stehen unter eigenem Schlüssel in `seen_id`**, die Overlay-Seite räumt bei Sperre, neuem Link und `hide_at` selbst auf.
14. **Anlegbar erst ab PR 2**, auf jedem Weg. **Kein Rückfallstand (N):** Solange kein Kanal in Benutzung ist, geht es bei Fehlern nach vorn.
15. **Der Import ersetzt auch Widgets immer**, und der Zustand `chat` kommt nur aus dem Bestand des Kanals.

## 12 Ausblick

- **#267, Löschungen und Timeouts:** `channel.chat.message_delete` und `channel.chat.clear_user_messages` (je Version 1, Bedingung `broadcaster_user_id` und `user_id`) verlangen laut Twitch-Doku dieselbe Freigabe wie `channel.chat.message`: `user:read:chat`, mit App-Token dazu `user:bot`. Beide stehen in `OAUTH_REQUIRED_SCOPES`, **eine neue Autorisierung ist nicht nötig**. Offen bleibt dort: Die Runde müsste sich je Nachricht die `message_id` merken, um eine einzelne Löschung zuzuordnen; ein Timeout ließe sich schon mit dem heutigen Stand je Person zurücknehmen.
- **#267, Emotes von Drittanbietern:** bräuchten Abrufe im Alarm-Tick, einen Cache und weitere Quellen in der CSP.
- **#268 bis #270:** neue Arten nach 5.2. Bilder brauchen Verweise auf Medien; dann kommt `widget` in `references.ts`. Fremdes HTML braucht ein iframe mit `sandbox` und eigener CSP-Quelle.
- **#271:** `widget_place.overlay` nimmt den Schlüssel des Overlays auf, `widgets` geht je Socket nur mit den Plätzen seines Overlays hinaus. Die Tabellen bleiben. Dort ist auch zu klären, welche Seite die Alerts spielt, wenn mehrere offen sind; heute ist es die mit dem jüngsten `hello`.
