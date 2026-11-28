# Topfi-API: Ergänzungsvorschlag Ereignisarten

## Zweck

Dieser Vorschlag erweitert Topfis API um neun weitere Twitch-Ereignisarten.
Die Regie entscheidet weiterhin, welches Ereignis Topfi erhält.
Topfi bedankt sich oder lehnt nach demselben Vertrag ab.

## Bezug und Grundsatz

Bezug: `Topfi-API` 1.0.0-entwurf.3, OpenAPI 3.1; Design-Notiz Rev. 3, Abschnitte „Ereignis“, „Prüfreihenfolge“, „Pflichten der Regie“, „Grenzfälle“ und „Schritt 1 und später“.

Rein additiv: `info.version` wird `1.0.0-entwurf.4`; `info.summary` enthält „Vorschlag“. Server und API-Pfad `/api/v1` bleiben gleich. Die bestehenden drei Arten, Felder, Statuscodes, `reason` als offene Aufzählung und `fallback` als geschlossene Aufzählung bleiben gültig. Es gibt keine Pflicht für neue Felder in alten Anfragen oder Antworten. Unbekannte EventSub-Felder bleiben erlaubt; `event` geht unverändert durch. `x-topfi-constants` bleibt exakt wie in Rev. 3.

Die YAML ist ein OpenAPI-3.1-Fragment. Beim Zusammenführen `info.version` und `info.summary` übernehmen, `EventRequest` ersetzen, `EventEnvelope.properties.type` auf `EventType` setzen, `Status.properties.supported_types` ergänzen und die neuen Komponenten hinzufügen. Die Abschnitte „Pastefertige Blöcke zur Übernahme“ geben den genauen Ersatztext für die Beschreibungen der Prüfreihenfolge, Regiepflichten, `422` und `Problem.properties.reason` an. `supported_types` steht **nicht** in `Status.required`; der Server muss es jedoch senden, sobald mindestens eine neue Art aktiviert ist. Bezeichner bleiben Englisch, Beschreibungen Deutsch.

## Neue Arten

`Pflichtfelder` nennt die Pflicht im neuen Schema. `event` bleibt der rohe EventSub-Nutzinhalt. Bei allen Arten muss die Regie die Kanal-ID prüfen; bei Raid steht sie unter `to_broadcaster_user_id`, sonst unter `broadcaster_user_id`.

| Art | Wer wird bedankt (Feld) | Pflichtfelder in `event` | Besonderheiten | Empfohlene Reaktion |
|---|---|---|---|---|
| `channel.raid` v1 | Raid-Kanal: `from_broadcaster_user_id`, `from_broadcaster_user_login`, `from_broadcaster_user_name` | `from_broadcaster_user_id`, `from_broadcaster_user_login`, `from_broadcaster_user_name`, `to_broadcaster_user_id`, `to_broadcaster_user_login`, `to_broadcaster_user_name`, `viewers` | Zielkanal ist `to_broadcaster_user_id`; Twitch liefert kein `broadcaster_user_id`. `viewers` kann den sendenden Kanal mitzählen. | Sender nennen und Raidgröße kurz erwähnen. |
| `channel.follow` v2 | Folgende Person: `user_id`, `user_login`, `user_name` | `user_id`, `user_login`, `user_name`, `broadcaster_user_id`, `broadcaster_user_login`, `broadcaster_user_name`, `followed_at` | Follows werden sofort geroutet. Die Regie suppressiert ab dem N-ten deduplizierten Follow einer 60-Sekunden-Welle weitere Follows und behandelt die Zusammenfassung nach Pflicht (j). Standardwert `N = 10`; je Person höchstens ein Follow in 24 Stunden. | Kurzer Dank. 40 Sekunden sind für einen Follow nicht nötig; Text knapp halten, Konstanten bleiben gleich. |
| `channel.cheer` v1 | Benannte Cheer-Person: `user_id`, `user_login`, `user_name`; anonym: keine Person | `is_anonymous`, `user_id`, `user_login`, `user_name`, `broadcaster_user_id`, `broadcaster_user_login`, `broadcaster_user_name`, `message`, `bits` | Bei `is_anonymous: true` sind die drei `user_*`-Felder `null`. Topfi nimmt das Cheer an, nennt keinen Namen und dankt aggregiert, etwa „Danke für die 500 Bits“. | Bei benannter Person Bits nennen; `message` bleibt fremde Eingabe und läuft durch Topfis Textprüfung. Wenn Topfi nicht bereit ist oder mit `fallback: allowed` ablehnt, spielt die Regie einen neutralen lokalen Alert. |
| `channel.bits.use` v1 | Nutzende Person: `user_id`, `user_login`, `user_name` | `user_id`, `user_login`, `user_name`, `broadcaster_user_id`, `broadcaster_user_login`, `broadcaster_user_name`, `bits`, `type` | `type` ist `cheer`, `power_up` oder `custom_power_up`; `power_up` bzw. `custom_power_up` ist je nach Art belegt. `message` kann fehlen und wird von Topfi toleriert. Twitch dokumentiert **kein** `combo`; der Wert ist `custom_power_up`. `type: cheer` ist redundant und wird von der Regie vor beiden Ausgabewegen verworfen; ein direkter POST wird mit `422 redundant_cheer`/`forbidden` abgelehnt. | Für `power_up`/`custom_power_up` kurz Art und Bits nennen. Cheers ausschließlich über `channel.cheer` melden. |
| `channel.channel_points_custom_reward_redemption.add` v1 | Einlösende Person: `user_id`, `user_login`, `user_name` | `id`, `broadcaster_user_id`, `broadcaster_user_login`, `broadcaster_user_name`, `user_id`, `user_login`, `user_name`, `user_input`, `status`, `redeemed_at`, `reward.id`, `reward.title`, `reward.cost`, `reward.prompt` | `user_input` ist leer, wenn keine Eingabe verlangt war. `status`: `unknown`, `unfulfilled`, `fulfilled` oder `canceled`. | Belohnungstitel und Kosten nennen; Eingabe nur nach Textprüfung übernehmen. |
| `channel.shoutout.create` v1 | Zielkanal: `to_broadcaster_user_id`, `to_broadcaster_user_login`, `to_broadcaster_user_name` | `broadcaster_user_id`, `broadcaster_user_login`, `broadcaster_user_name`, `to_broadcaster_user_id`, `to_broadcaster_user_login`, `to_broadcaster_user_name`, `moderator_user_id`, `moderator_user_login`, `moderator_user_name`, `viewer_count`, `started_at`, `cooldown_ends_at`; optional `target_cooldown_ends_at` | Alertwerk löst selbst keine Shoutouts aus; ein separater Chat-Bot übernimmt das. Die Regie leitet jedes `channel.shoutout.create` wie andere Ereignisse weiter, unabhängig davon, wer es ausgelöst hat. | Zielkanal ankündigen, nicht als Dank formulieren. |
| `channel.shoutout.receive` v1 | Sendender Kanal: `from_broadcaster_user_id`, `from_broadcaster_user_login`, `from_broadcaster_user_name` | `broadcaster_user_id`, `broadcaster_user_login`, `broadcaster_user_name`, `from_broadcaster_user_id`, `from_broadcaster_user_login`, `from_broadcaster_user_name`, `viewer_count`, `started_at` | Twitch sendet das Event nicht in jedem Fall, etwa wenn der Shoutout nicht im Aktivitätsfeed erscheint. | Absender für den Shoutout danken; Zuschauerzahl kann in einem kurzen Satz mitkommen. |
| `channel.hype_train.begin` v2 | Keine einzelne Person; Topfi spricht nur Aggregate | `id`, `broadcaster_user_id`, `broadcaster_user_login`, `broadcaster_user_name`, `total`, `progress`, `goal`, `top_contributions`, `level`, `all_time_high_level`, `all_time_high_total`, `shared_train_participants`, `started_at`, `expires_at`, `type`, `is_shared_train` | Bei einem Shared Train kann `begin` eintreffen, wenn der Kanal einem bereits laufenden Train beitritt; `started_at` bleibt der ursprüngliche Start und `total`, `progress`, `goal` und `level` sind der aktuelle Stand. `top_contributions` kann leer sein und anonyme Beiträge können Stellvertreter enthalten. | Stufe und Gesamtpunkte aggregiert ansagen; keine Beitragsnamen nennen. |
| `channel.hype_train.end` v2 | Keine einzelne Person; Topfi spricht nur Aggregate | `id`, `broadcaster_user_id`, `broadcaster_user_login`, `broadcaster_user_name`, `total`, `top_contributions`, `level`, `shared_train_participants`, `started_at`, `cooldown_ends_at`, `ended_at`, `type`, `is_shared_train` | `top_contributions` kann leer sein und enthält keine anonymen Beiträge. `progress` wird nie gemeldet. | Ende, erreichte Stufe und Gesamtpunkte nennen; keine einzelne Person erfinden. |

Die Typ- und Feldnamen sowie die dokumentierten Werttypen stammen aus Twitchs [Channel EventSub-Referenz](https://dev.twitch.tv/docs/eventsub/reference/channel/), [Channel Points EventSub-Referenz](https://dev.twitch.tv/docs/eventsub/reference/channel-points) und [Hype Train EventSub-Referenz](https://dev.twitch.tv/docs/eventsub/reference/hype-train/). `channel.bits.use` kennt aktuell `custom_power_up`, nicht `combo`. Die Beispiele in der YAML ergänzen nur Testwerte; kein Feldname stammt hier aus dem Gedächtnis.

## Status, Fehler und Prüfreihenfolge

`GET /status` darf `supported_types` zusätzlich liefern. Die Liste enthält die aktivierten EventSub-Arten unabhängig von Bühnenbelegung, Widget-Verbindung und Budget. Sobald mindestens eine neue Art aktiviert ist, muss der Server das Feld senden; es enthält immer auch `channel.subscribe`, `channel.subscription.message` und `channel.subscription.gift`. Die Elemente sind offene Strings, damit die Regie unbekannte künftige Namen ignorieren kann. Fehlt das Feld, gelten ausschließlich diese drei Rev.-3-Arten. `ready` bleibt eine Momentaufnahme; verbindlich ist `POST /events`.

`reason` bleibt eine offene Aufzählung, `fallback` bleibt geschlossen: `allowed | after_job | forbidden | retry`. `409` heißt weiterhin „jetzt nicht“, `422` „nie“. Es gibt keine `422 anonymous`: anonyme Cheers sind gültige Anfragen und Topfi dankt ohne Namen. `channel.bits.use` mit `event.type: cheer` wird mit `422 redundant_cheer`/`fallback: forbidden` abgelehnt. `budget_exhausted` bleibt `409`/`allowed` wie bisher.

Die Prüfreihenfolge bleibt eindeutig nummeriert. Bei belegter Bühne setzen clipfähige Ablehnungen `fallback: after_job` und nennen `current_job_id` sowie `latest_end_at`; `401` bleibt ausgenommen, weil ohne gültigen Schlüssel kein Bühnenzustand offengelegt wird.

1. Schlüssel (`401`), Inhaltstyp (`415`), Größe (`413`), lesbares JSON (`400`).
2. Lesbare `id` schon angenommen → `200`, ohne Schreibquote.
3. Schreibquote → `429`/`retry`.
4. Unbekannter oder nicht aktivierter `type`-String → `422 unsupported_type`; fehlender oder nicht als String lesbarer `type` sowie sonstige Schemafehler → `422 invalid`.
5. Kanal-ID prüfen: `event.to_broadcaster_user_id` bei `channel.raid`, sonst `event.broadcaster_user_id`; falscher Kanal → `422 wrong_channel`/`forbidden`.
6. Bisherige Gift-Prüfungen unverändert: Gift-Empfänger und Plattformgeschenke aussortieren.
7. `channel.bits.use` mit `event.type: cheer` → `422 redundant_cheer`/`forbidden`.
8. `duplicate_user` ausschließlich für das Rev.-3-Sub-Familienfenster aus `channel.subscribe` und `channel.subscription.message` prüfen; erste Meldung zählt ab ihrem ersten Eingang bei Topfi, Wiederholungen derselben `id` verlängern das Fenster nicht.
9. Frist wie bisher prüfen → `422 stale`.
10. Eigene Sperr- oder Bot-Liste von Topfi prüfen → `422 not_eligible`.
11. Bühne zuerst, danach sichtbares Widget, dann Tagesbudget prüfen → `409 busy`, `no_widget` oder `budget_exhausted`.
12. Annahme dauerhaft vermerken → `202`; bei Schreibfehler `503`/`retry`.

## Pflichten der Regie

Der folgende Regelungsinhalt ersetzt in `info.description` und im Abschnitt „Pflichten der Regie“ der Design-Notiz die bisherige Liste. Die Basisaufgaben (a)–(g) bleiben bestehen; die alte Shoutout-Pflicht (k) entfällt, und die bisherige Pflicht (l) wird zu (k). Der entsprechende pastefertige Wortlaut steht weiter unten.

- **(a) Echtheit und Zielkanal vor jeder Entscheidung.** Jede Twitch-Zustellung wird zuerst über die EventSub-HMAC-Signatur geprüft (HMAC-SHA256 über `Twitch-Eventsub-Message-Id`, `Twitch-Eventsub-Message-Timestamp` und den **rohen** Körper, Vergleich mit `Twitch-Eventsub-Message-Signature` in konstanter Zeit). Danach prüft die Regie erwartete Subscription-ID, -Typ und -Version. Bei `channel.raid` müssen sowohl `subscription.condition.to_broadcaster_user_id` als auch `event.to_broadcaster_user_id` Brudis Kanal-ID sein. Bei allen anderen Arten müssen `subscription.condition.broadcaster_user_id` und `event.broadcaster_user_id` Brudis Kanal-ID sein. Weitergeleitet werden nur frische Notifications; Twitch empfiehlt, Zeitstempel älter als 10 Minuten zu verwerfen. Quelle: <https://dev.twitch.tv/docs/eventsub/handling-webhook-events/>.
- **(b) Eine atomare Bühnenreservierung.** Clip, lokaler Alert und Topfi laufen nie gleichzeitig. Die Regie hält eine Reservierung, die vor `POST /events` bzw. vor dem Start eines lokalen Alerts atomar genommen wird. Bei `fallback: after_job` startet sie keinen lokalen Alert, solange der genannte Auftrag (`current_job_id`) die Bühne hält. Nach `202`/`200` gehört die Bühne Topfi nach der Regel unter „Bühnenbelegung“: bis `done`, bis `discarded` mit `sent_to_widget: false` oder bis `latest_end_at` – nie früher.
- **(c) Unklarer Ausgang heißt erneut senden und die Bühne bis `stage_deadline` halten.** Bei Timeout, Netzfehler, `5xx`, HTML-Fehlerseite, `fallback: retry` (`429`, Topfis `503`) oder verlorener Antwort wird dasselbe Ereignis mit derselben `id` und demselben `occurred_at` erneut gesendet. `occurred_at` wird beim ersten dauerhaften Eingang festgehalten und für alle Versuche wiederverwendet. Ein lokaler Alert startet nur nach eindeutiger Ablehnung mit `fallback: allowed` bzw. nach `after_job` und Freigabe der Bühne; nie bei unklarem Ausgang.
- **(d) Gift-Empfänger aussortieren.** `channel.subscribe` mit `is_gift: true` wird vor beiden Ausgabewegen herausgefiltert: Solche Meldungen lösen weder Dank noch Alert aus. Der Dank gilt der Geschenk-Aktion. Dasselbe gilt für Geschenke, deren Absender Twitch selbst ist (s. Grenzfälle „Geschenke“).
- **(e) Twitch-Wiederzustellungen selbst entdoppeln.** Die Twitch-Message-ID ist der Idempotenzschlüssel aller EventSub-Zustellungen. Hat die Regie zu einer `Twitch-Eventsub-Message-Id` schon entschieden, löst eine erneute Zustellung nichts aus. Topfi dedupliziert angenommene IDs ebenfalls; das schützt beide Ausgabewege.
- **(f) postMessage streng annehmen.** Das Overlay wertet eine Nachricht nur aus, wenn `event.origin` genau `https://<topfi-host>` ist und `event.source === iframe.contentWindow` gilt. Es prüft `source: "topfi"`, `version` und `type`. Auftragsbezogene Meldungen (`accepted`, `speaking`, `done`, `discarded`) zählen nur für die gerade aktive `job_id`/`event_id`; alles andere wird verworfen.
- **(g) Sub-Meldungen je Person vor der Routenwahl zusammenführen.** `channel.subscribe` und `channel.subscription.message` mit gleichem Kanal und gleicher `user_id` binnen 60 Sekunden ab der ersten Meldung gelten als ein Ereignis. Nur die erste wird geroutet; jede weitere löst weder Topfi noch einen lokalen Alert aus – auch dann nicht, wenn die erste direkt einen lokalen Alert bekam. Das ist die Rev.-3-Regel und bleibt auf diese beiden Sub-Arten beschränkt.
- **(h) Cheers nur einmal melden.** `channel.cheer` und `channel.bits.use` mit `event.type: cheer` beschreiben dasselbe Cheer. Die Regie meldet nur `channel.cheer`; `channel.bits.use` mit `type: cheer` wird vor beiden Ausgabewegen verworfen. Topfi lehnt einen direkten POST dieser Unterart defensiv mit `422 redundant_cheer`/`fallback: forbidden` ab.
- **(i) Hype-Train-Fortschritt nie melden und Phasen deduplizieren.** `channel.hype_train.progress` geht nicht an Topfi. `begin` und `end` werden je `(Kanal-ID, Train-ID, Phase)` höchstens einmal verarbeitet; `occurred_at` jeder Meldung ist der Zeitpunkt ihres ersten Webhook-Eingangs. Ein `begin` eines Shared Trains kündigt an, dass der Kanal jetzt einem bereits laufenden Train beitritt, mit ursprünglichem `started_at` und aktuellem `total`, `progress`, `goal` und `level`. Kommt `end` vor `begin`, meldet die Regie nur das Ende; ein später eintreffendes `begin` derselben Train-ID wird verworfen. Topfi spricht ausschließlich Aggregate wie Stufe und Gesamtpunkte, auch wenn `top_contributions` anonyme Stellvertreter enthält; einzelne Mitwirkende werden nicht genannt.
- **(j) Follow-Dedupe und Wellen mit rollendem Zähler.** Je `user_id` wird höchstens ein Follow innerhalb von 24 Stunden verarbeitet; das Fenster beginnt mit dem ersten dauerhaften Eingang dieser Person. Danach zählen nur Follows, die sowohl die Twitch-Message-ID-Entdoppelung als auch diese User-Deduplizierung bestanden haben. Die Regie routet Follows sofort, bis innerhalb eines rollenden 60-Sekunden-Fensters `N` solcher Follows vorliegen (`N` standardmäßig 10). Das Erreichen von `N` löst die Unterdrückung bereits für den N-ten Follow aus: Der N-te und alle folgenden Follows werden vor beiden Ausgabewegen zurückgehalten und gezählt. Das bleibt so, bis die Zahl im rollenden 60-Sekunden-Fenster 60 Sekunden ununterbrochen unter `N` bleibt. Dann spielt die Regie genau einen lokalen Alert „{count} neue Follower“ für die während der Welle unterdrückten Follows; eine Zusammenfassung geht nie an Topfi. Dedupe-, Zähler- und Wellenzustand sowie das ursprüngliche `occurred_at` werden dauerhaft im Durable Object gespeichert. Twitch wird nach der dauerhaften Entscheidung prompt bestätigt; kein Webhook wartet auf Topfis Sprechdauer oder die spätere Zusammenfassung. Noch gehaltene Einzelereignisse verfallen spätestens an der bestehenden `max_age`-Frist und werden danach nicht mehr geroutet. Danach beginnt ein neues Fenster.
- **(k) Anonyme Cheers ohne erfundene Identität behandeln.** Ein anonymes `channel.cheer` geht mit `is_anonymous: true` und den drei `user_*`-Feldern `null` an Topfi. Topfi dankt aggregiert ohne Namen, etwa „Danke für die 500 Bits“; dafür gibt es kein `422 anonymous`. Ist Topfi nicht bereit oder antwortet er mit `fallback: allowed`, spielt die Regie einen neutralen lokalen Alert ohne Namen. Bei `after_job` wartet sie auf die Bühnenfreigabe und wiederholt dieselbe `id` mit demselben `occurred_at`; die Bühnenreservierung gilt auch für den lokalen Alert. Anonyme `channel.subscription.gift`-Meldungen bleiben unverändert wie heute und Topfi dankt anonym. `channel.bits.use` hat in Twitchs aktueller Referenz keine Anonymitätsfelder; die Regie erfindet keine.

## `duplicate_user`, Zeit und Moderation

`duplicate_user_window_s` bleibt 60 und wird exakt wie in Rev. 3 angewendet: nur `channel.subscribe` und `channel.subscription.message` teilen je Kanal und `user_id` dieselbe Familie. Die erste bei Topfi eingegangene Meldung startet das Fenster, unabhängig davon, wie sie entschieden wird; Wiederholungen derselben `id` verlängern es nicht. Eine zweite `id` der jeweils anderen Sub-Art im Fenster erhält `422 duplicate_user`/`fallback: forbidden`.

Raid, Cheer, `channel.bits.use`, Kanalpunkte-Einlösung, beide Shoutout-Richtungen und Hype-Train-Phasen haben bei Topfi kein `duplicate_user`-Fenster; Topfis Idempotenzschlüssel bleibt ihre Twitch-Message-ID. Die Regie verfolgt bei Hype Trains zusätzlich den in Pflicht (i) beschriebenen Phasenzustand `(Kanal-ID, Train-ID, Phase)` für Reihenfolge und einmalige Phasenansage. Ein gewünschter Cooldown für einen Ereignistyp liegt in der Regie und greift vor Topfi **und** vor dem lokalen Alert. Follows haben zusätzlich die ausdrücklich in Pflicht (j) beschriebene 24-Stunden-Deduplizierung und Wellenunterdrückung.

Moderationsfilter verwenden die Person, der Topfi inhaltlich zuordnet: bei Raid den sendenden Kanal (`from_broadcaster_user_id`), bei `channel.shoutout.create` den Zielkanal (`to_broadcaster_user_id`) und bei `channel.shoutout.receive` den sendenden Kanal (`from_broadcaster_user_id`). Der Moderator eines Shoutouts ist nicht der Moderationsgegenstand.

Alle Werte aus `x-topfi-constants` bleiben unverändert. `max_speech_s: 40` wird nicht für einzelne Arten angepasst; Topfi hält Follow-Texte kurz. Tagesbudgets und Schreibquote gelten unverändert. Mehr Arten bedeuten mehr `POST /events`-Aufrufe. Bei erschöpftem Tagesbudget gilt weiter `409 budget_exhausted`/`allowed`.

## Nicht Teil dieses Vorschlags

- `channel.chat.message`: Die Regie liest den Chat selbst über IRC.
- `channel.subscription.end`: kein Dankereignis.
- `channel.hype_train.progress`: Zwischenstand wird nicht gemeldet (Pflicht i).
- Werbeunterbrechungen, Umfragen und Vorhersagen: keine Topfi-Dankreaktion.

## Offene Fragen an sensitron

1. Welche neuen Arten sollen zuerst freigeschaltet werden, und welche Priorität erhalten sie unter der bestehenden Bühnen- und Budgetgrenze?
2. Soll die Regie für die Follow-Welle den Standardwert `N = 10` verwenden oder einen anderen Wert?

## Pastefertige Blöcke zur Übernahme

Die folgenden Blöcke sind für Rev. 3 bestimmt. Die Duties-Liste wird sowohl in `info.description` als auch in `design.md` unter „Pflichten der Regie“ eingesetzt. Die bisherige Shoutout-Pflicht (k) entfällt; die bisherige Anonymitätspflicht (l) wird (k). Die Nummern sind durchgehend (a)–(k). Der Text ersetzt die Rev.-3-Liste vollständig.

### `info.description`: Pflichten der Regie

```text
**Pflichten der Regie** (verbindlich; ohne sie lassen sich doppelter Dank und lokale Alerts über Topfi nicht ausschließen)

- **(a) Echtheit und Zielkanal vor jeder Entscheidung.** Jede Twitch-Zustellung zuerst über die EventSub-HMAC-Signatur prüfen (HMAC-SHA256 über `Twitch-Eventsub-Message-Id`, `Twitch-Eventsub-Message-Timestamp` und den rohen Körper, Vergleich mit `Twitch-Eventsub-Message-Signature` in konstanter Zeit). Danach erwartete Subscription-ID, -Typ und -Version prüfen. Bei `channel.raid` müssen `subscription.condition.to_broadcaster_user_id` und `event.to_broadcaster_user_id` Brudis Kanal-ID sein; bei allen anderen Arten müssen `subscription.condition.broadcaster_user_id` und `event.broadcaster_user_id` Brudis Kanal-ID sein. Nur frische Notifications weiterleiten (Twitch empfiehlt, Zeitstempel älter als 10 Minuten zu verwerfen). Quelle: https://dev.twitch.tv/docs/eventsub/handling-webhook-events/.
- **(b) Atomare Bühnenreservierung.** Clip, lokaler Alert und Topfi laufen nie gleichzeitig. Die Reservierung vor `POST /events` bzw. vor einem lokalen Alert atomar nehmen. Bei `fallback: after_job` keinen lokalen Alert starten, solange der genannte Auftrag (`current_job_id`) die Bühne hält. Nach `202`/`200` gehört die Bühne Topfi nach der Belegungsregel: bis `done`, bis `discarded` mit `sent_to_widget: false` oder bis `latest_end_at` – nie früher.
- **(c) Unklarer Ausgang heißt erneut senden und Bühne bis `stage_deadline` halten.** Bei Timeout, Netzfehler, `5xx`, HTML-Fehlerseite, `fallback: retry` (`429`, Topfis `503`) oder verlorener Antwort dasselbe Ereignis mit derselben `id` und demselben `occurred_at` erneut senden. `occurred_at` beim ersten dauerhaften Eingang festhalten. Bei unklarem Ausgang nie einen lokalen Alert als Ersatz starten.
- **(d) Gift-Empfänger aussortieren.** `channel.subscribe` mit `is_gift: true` vor beiden Ausgabewegen herausfiltern; weder Dank noch lokaler Alert. Dasselbe gilt für Geschenke, deren Absender Twitch selbst ist.
- **(e) Twitch-Wiederzustellungen selbst entdoppeln.** Die Twitch-Message-ID ist der Idempotenzschlüssel aller EventSub-Zustellungen. Eine bereits entschiedene Message-ID löst nichts erneut aus; Topfi dedupliziert angenommene IDs ebenfalls.
- **(f) postMessage streng annehmen.** Nur Nachrichten mit `event.origin` genau `https://<topfi-host>` und `event.source === iframe.contentWindow` auswerten; `source: "topfi"`, `version` und `type` prüfen. Auftragsmeldungen nur für die aktive `job_id`/`event_id` zählen.
- **(g) Sub-Meldungen je Person zusammenführen.** `channel.subscribe` und `channel.subscription.message` mit gleichem Kanal und gleicher `user_id` binnen 60 Sekunden ab der ersten Meldung als ein Ereignis behandeln. Nur die erste routen, unabhängig davon, ob sie zu Topfi oder lokal ging. Diese Rev.-3-Regel gilt nur für die beiden Sub-Arten.
- **(h) Cheers nur einmal melden.** Nur `channel.cheer` routen. `channel.bits.use` mit `event.type: cheer` vor beiden Ausgabewegen verwerfen; ein direkter POST dieser Unterart endet mit `422 redundant_cheer`/`fallback: forbidden`.
- **(i) Hype-Train-Fortschritt nie melden und Phasen deduplizieren.** `progress` nie melden. `begin` und `end` je `(Kanal-ID, Train-ID, Phase)` höchstens einmal verarbeiten; `occurred_at` ist der erste Webhook-Eingang. Ein Shared-Train-`begin` kündigt den Beitritt zu einem laufenden Train mit ursprünglichem `started_at` und aktuellem `total`, `progress`, `goal` und `level` an. Bei `end` vor `begin` nur das Ende melden und ein späteres `begin` derselben Train-ID verwerfen. Ausschließlich Aggregate sprechen; einzelne Mitwirkende und anonyme Stellvertreter nie nennen.
- **(j) Follow-Dedupe und Wellen mit rollendem Zähler.** Je `user_id` höchstens ein Follow in 24 Stunden, ab dem ersten dauerhaften Eingang. Nur Follows, die Message-ID- und User-Deduplizierung bestanden haben, zählen. Sofort routen, bis `N` Follows innerhalb eines rollenden 60-Sekunden-Fensters vorliegen (`N` standardmäßig 10). Der N-te Follow und alle weiteren werden vor beiden Ausgabewegen unterdrückt und gezählt. Unterdrückung beenden, wenn die Zahl 60 Sekunden ununterbrochen unter `N` bleibt; dann genau einen lokalen Alert „{count} neue Follower“ für die unterdrückten Follows spielen. Die Zusammenfassung nie an Topfi senden. Dedupe-, Zähler- und Wellenzustand sowie ursprüngliches `occurred_at` dauerhaft im Durable Object speichern, Twitch nach der dauerhaften Entscheidung prompt bestätigen und gehaltene Einzelereignisse spätestens an `max_age` verwerfen.
- **(k) Anonyme Cheers ohne erfundene Identität behandeln.** Anonyme `channel.cheer` mit `is_anonymous: true` und `user_*: null` an Topfi senden. Topfi dankt ohne Namen und nennt nur die Bits-Zahl; kein `422 anonymous`. Ist Topfi nicht bereit oder antwortet er mit `fallback: allowed`, einen neutralen lokalen Alert ohne Namen spielen. Bei `after_job` Bühnenfreigabe abwarten und dieselbe `id`/`occurred_at` wiederholen. Anonyme `channel.subscription.gift` bleiben unverändert. Für `channel.bits.use` keine Anonymitätsfelder erfinden.
```

### `POST /events`: Beschreibung samt Prüfreihenfolge

Den vorhandenen Wert `paths./events.post.description` vollständig durch diesen Block ersetzen. Die Bühnenprüfung ist Schritt **11**; `current_job_id` und `latest_end_at` sind bei `after_job` beide anzugeben.

```yaml
description: |
  Meldet ein Twitch-Ereignis. Topfi entscheidet sofort und antwortet mit einem Auftrag oder einer Ablehnung. Es gelten
  die Pflichten der Regie (a)–(k) aus der Beschreibung unter `info`.

  **Idempotenz:** `id` ist der Schlüssel. Eine Annahme vermerkt Topfi dauerhaft, bevor `202` rausgeht, und bewahrt sie
  mindestens 48 Stunden auf. Dieselbe angenommene `id` liefert `200` mit demselben Auftrag und `duplicate: true`, auch
  nach der Altersgrenze und ohne Schreibquote. Gespeicherte Werte (`stage_deadline`, `latest_end_at`) gewinnen. Eine
  Ablehnung merkt Topfi sich nicht als Entscheidung; nach `409` darf dieselbe `id` erneut kommen. Wiederholungen
  derselben ID werden nacheinander entschieden.

  **Prüfreihenfolge** (die erste zutreffende Antwort gilt):
  1. Schlüssel (`401`), Inhaltstyp (`415`), Größe (`413`), lesbares JSON (`400`).
  2. Lesbare `id` schon angenommen → `200`, ohne Schreibquote.
  3. Schreibquote → `429` mit `fallback: retry`.
  4. Unbekannter oder nicht aktivierter `type`-String → `422 unsupported_type`; fehlender oder nicht als String
     lesbarer `type` sowie sonstige Schemafehler → `422 invalid`.
  5. Kanal-ID: `event.to_broadcaster_user_id` bei `channel.raid`, sonst `event.broadcaster_user_id`; falscher Kanal →
     `422 wrong_channel`/`forbidden`.
  6. Bisherige Gift-Prüfungen unverändert: `is_gift: true` → `422 gift_recipient`; Geschenk mit Twitch als Absender →
     `422 platform_gift`.
  7. `channel.bits.use` mit `event.type: cheer` → `422 redundant_cheer`/`forbidden`.
  8. `duplicate_user` ausschließlich für eine zweite `id` aus `channel.subscribe` oder
     `channel.subscription.message` derselben `user_id` im gemeinsamen Rev.-3-Fenster (`duplicate_user_window_s` = 60).
     Erste Meldung zählt ab dem ersten Eingang; dieselbe `id` verlängert das Fenster nicht.
  9. `occurred_at` liegt außerhalb der Alters- oder Bühnenfrist → `422 stale`.
  10. Login auf Topfis Sperr- oder Bot-Liste → `422 not_eligible`.
  11. Bühne belegt → `409 busy`; wenn frei, kein sichtbares Widget → `409 no_widget`; danach Tagesbudget erschöpft →
      `409 budget_exhausted`.
  12. Annahme dauerhaft vermerken → `202` mit festem `latest_end_at`; bei Schreibfehler `503`/`retry`.

  **Belegung vor clipfähigen Ablehnungen:** Hält ein Auftrag die Bühne, wird jede sonst clipfähige Ablehnung zu
  `fallback: after_job` mit `current_job_id` und `latest_end_at`. `forbidden` bleibt `forbidden`. Ausnahme `401`:
  ohne gültigen Schlüssel wird kein Bühnenzustand offengelegt.

  **Geschenke:** Rev.-3-Verhalten bleibt bestehen. Topfi meldet eine Zuschauer-Geschenk-Aktion, nennt `total`
  unverändert und erzeugt keinen Alert für Gift-Empfänger oder Geschenke mit Twitch als Absender. Anonyme
  Geschenk-Meldungen bleiben unverändert.

  **Anonyme Cheers:** `channel.cheer` mit `is_anonymous: true` ist gültig. Topfi dankt ohne Namen und nennt nur `bits`.
  Die Regie sendet `user_id`, `user_login` und `user_name` unverändert als `null`; es gibt keine Ablehnung
  `422 anonymous`.
```

### `POST /events`-Antwort `422`: Gründe und Fallback

Den Text unter `responses.'422'.description` ersetzen. Die vorhandenen Beispiele bleiben; zusätzlich kann das unten stehende Beispiel `redundantCheer` in `responses.'422'.content.application/problem+json.examples` eingefügt werden. Es gibt ausdrücklich kein Problembeispiel mit `reason: anonymous`.

```yaml
description: |
  Topfi dankt für dieses Ereignis nie; erneutes Melden ändert nichts. `fallback` sagt, ob ein lokaler Alert als Ersatz
  erlaubt ist. `allowed` gilt bei `invalid`, `unsupported_type`, `stale` und `not_eligible`; bei belegter Bühne wird
  daraus `after_job` mit `current_job_id` und `latest_end_at`. `forbidden` gilt bei `gift_recipient`, `platform_gift`,
  `duplicate_user`, `wrong_channel` und `redundant_cheer`; für diese Ereignisse wird kein Ersatz-Alert gespielt.
```

```yaml
redundantCheer:
  summary: Redundante Cheer-Quelle – kein Ersatz-Alert
  value:
    type: urn:topfi:problem:redundant_cheer
    title: Cheer-Quelle nicht unterstützt
    status: 422
    detail: Cheers werden ausschließlich als channel.cheer gemeldet.
    reason: redundant_cheer
    fallback: forbidden
```

### `Problem.properties.reason`

Den Wert des vorhandenen `reason`-Schemas ersetzen; `type: string` bleibt offen und erhält keine `enum`.

```yaml
reason:
  type: string
  description: |
    Maschinenlesbarer Grund, offene Aufzählung. `409`: `busy`, `no_widget`, `budget_exhausted`. `422`:
    `invalid`, `unsupported_type`, `gift_recipient`, `platform_gift`, `duplicate_user`, `wrong_channel`,
    `redundant_cheer`, `stale`, `not_eligible`. Sonst: `malformed`, `unauthorized`, `not_found`, `too_large`,
    `unsupported_media_type`, `rate_limited`, `unavailable`. Bei unbekanntem Wert nach `fallback` handeln.
  examples: [busy]
```

### Design-Notiz: Ersatztexte für weitere Abschnitte

Die Duties-Liste oben ersetzt wortgleich die Liste in `design.md` unter „Pflichten der Regie“. Für `design.md` sind außerdem die folgenden Ersatztexte vorgesehen.

#### `Idempotenz und Gedächtnis`: Deduplizierung

Den Absatz ersetzen, der die 60-Sekunden-Sperre je `user_id` beschreibt:

```text
- **`duplicate_user` bleibt Rev. 3.** Topfi führt das 60-Sekunden-Fenster ausschließlich gemeinsam für `channel.subscribe` und `channel.subscription.message`. Die erste Meldung zählt ab ihrem ersten Eingang bei Topfi, unabhängig von der späteren Entscheidung; Wiederholungen derselben `id` verlängern das Fenster nicht. Andere Ereignisfamilien verwenden `duplicate_user` nicht.
- **Unabhängige Aktionen nach Message-ID entdoppeln.** Für Redemptions, Cheers, Bits, Follows, Raids, Shoutouts und Hype-Train-Phasen gilt die Twitch-EventSub-Message-ID. Ein zusätzlicher Cooldown wird in der Regie vor beiden Ausgabewegen angewendet.
- **Follow-Fenster.** Die Regie speichert je Kanal und `user_id` den ersten dauerhaften Eingang und lässt innerhalb der folgenden 24 Stunden höchstens ein Follow passieren. Erst danach zählt ein Follow für die rollende Welle; die Schwelle ist `N = 10` innerhalb von 60 Sekunden, der N-te und alle folgenden werden unterdrückt. Die lokale Zusammenfassung geht nie an Topfi. Dedupe-, Zähler- und Wellenzustand sowie ursprüngliches `occurred_at` liegen dauerhaft im Durable Object; Twitch erhält nach der dauerhaften Entscheidung prompt eine Bestätigung. Noch gehaltene Einzelereignisse laufen spätestens mit `max_age` ab.
```

#### `Grenzfälle`: Follow-Wellen, anonyme Cheers und unabhängige Ereignisse

Diese Stichpunkte in „Grenzfälle“ ergänzen; den bisherigen Abschnitt zu `duplicate_user` auf die Rev.-3-Regel oben beschränken:

```text
- **Follow-Welle.** Follows, die Twitch-Message-ID- und 24-Stunden-User-Deduplizierung bestanden haben, werden sofort geroutet, bis `N` in einem rollenden 60-Sekunden-Fenster erreicht sind (`N = 10` als Standard). Der N-te und alle weiteren werden vor Topfi und lokalem Alert unterdrückt und gezählt. Erst wenn die Rate 60 Sekunden ununterbrochen unter `N` liegt, spielt die Regie genau einen lokalen Alert „{count} neue Follower“ für die unterdrückten Follows. Sie sendet keine Wellenmeldung an Topfi.
- **Anonymes Cheer.** Die Regie sendet `channel.cheer` mit `is_anonymous: true` und drei `null`-Feldern für `user_*`. Topfi dankt aggregiert ohne Namen, zum Beispiel „Danke für die 500 Bits“. Wenn Topfi nicht bereit ist oder mit `fallback: allowed` ablehnt, spielt die Regie einen neutralen lokalen Alert unter Beachtung der Bühnenreservierung. Es gibt kein `422 anonymous`.
- **Bits-Quelle für Cheers.** Die Regie verwirft `channel.bits.use` mit `event.type: cheer` vor beiden Ausgabewegen. Topfi lehnt einen direkten POST mit `422 redundant_cheer`/`fallback: forbidden` ab. Power-ups bleiben eigenständige Ereignisse; fehlendes `message` wird akzeptiert.
- **Shoutouts.** Alertwerk löst keine automatischen Shoutouts aus; das macht ein separater Chat-Bot. Jedes empfangene `channel.shoutout.create` wird unabhängig vom auslösenden Moderator weitergeleitet. Topfi kündigt das Ziel an. Moderationsfilter verwenden bei `create` das Ziel (`to_broadcaster_user_id`) und bei `receive` den sendenden Kanal (`from_broadcaster_user_id`); bei Raid gilt der sendende Kanal (`from_broadcaster_user_id`).
- **Hype Train.** `begin` eines Shared Trains kann den Beitritt des Kanals zu einem bereits laufenden Train bezeichnen; `started_at` bleibt der ursprüngliche Start und `total`, `progress`, `goal` und `level` sind aktuell. Phasen werden je `(Kanal-ID, Train-ID, Phase)` nachverfolgt. Ist `end` zuerst da, wird nur das Ende gemeldet und ein späteres `begin` verworfen. `occurred_at` ist je Phase der erste Webhook-Eingang. Topfi nennt nur aggregierte Stufe und Gesamtpunkte, niemals Personen aus `top_contributions`, auch keine anonymen Stellvertreter.
- **Kanalprüfung.** Für Raid müssen `subscription.condition.to_broadcaster_user_id` und `event.to_broadcaster_user_id` zum Zielkanal gehören. Für alle anderen Arten müssen Condition und `event.broadcaster_user_id` zum Kanal gehören. Topfi prüft bei Raid `event.to_broadcaster_user_id`, sonst `event.broadcaster_user_id`; falscher Kanal ergibt `422 wrong_channel`/`forbidden`.
```

#### `Schritt 1 und später`: Scope

Den bisherigen Absatz „Später“ zur Ereignisarten-Roadmap ersetzen:

```text
**Ereignisarten dieses Vorschlags:** `channel.raid`, `channel.follow`, `channel.cheer`, `channel.bits.use`, `channel.channel_points_custom_reward_redemption.add`, `channel.shoutout.create`, `channel.shoutout.receive`, `channel.hype_train.begin` und `channel.hype_train.end`. Die Regie liest `channel.hype_train.progress` nicht. Die aktivierten Arten werden über `GET /status.supported_types` angekündigt; Bühnenbelegung und Budget bleiben gemeinsame Grenzen.

**Später:** `DELETE /jobs/{id}` · `streak_months` und Beschenkte im Dank · Panel bzw. Anzeige für die API-Wache · Umstellung bei Brudi, danach Budget der API-Wache anheben und SE-Widget, IRC-Wache, Schwellen-Regel und Widget-Erzeuger für die Wache abschalten.
```

## Abnahmefälle

Der folgende Ablauf verwendet `jq`, `uuidgen` und `curl`. Vor dem Lauf `BROADCASTER_ID`, `WRONG_BROADCASTER_ID`, `USER_ID`, `API` und `KEY` mit Testwerten setzen. Die beiden Kanal-IDs müssen gültige, unterschiedliche Test-IDs sein. Jede neue Anfrage erhält beim Aufruf eine eigene UUID und einen frischen UTC-Zeitstempel. Nach jeder positiven Annahme wartet das Skript auf die Bühnenfreigabe; derselbe akzeptierte Umschlag wird für den Replay-Test unverändert wiederverwendet.

```bash
set -euo pipefail

API='https://<topfi-host>/api/v1'
KEY='<api-key>'
BROADCASTER_ID="${BROADCASTER_ID:?set a test broadcaster ID}"
WRONG_BROADCASTER_ID="${WRONG_BROADCASTER_ID:?set a distinct test broadcaster ID}"
USER_ID="${USER_ID:?set a test user ID}"

post_raw() {
  local response
  jq -e 'type == "object" and has("id") and has("type") and has("occurred_at") and has("event")' <<<"$1" >/dev/null
  response="$(curl -sS -w $'\n%{http_code}' -X POST "$API/events" \
    -H "X-API-Key: $KEY" -H 'Content-Type: application/json' --data-binary "$1")"
  HTTP="${response##*$'\n'}"
  BODY="${response%$'\n'*}"
}

new_case() {
  local event_type="$1" event_json="$2" id occurred_at
  id="$(uuidgen | tr '[:upper:]' '[:lower:]')"
  occurred_at="$(date -u '+%Y-%m-%dT%H:%M:%SZ')"
  LAST_BODY="$(jq -cn --arg id "$id" --arg type "$event_type" --arg occurred_at "$occurred_at" \
    --argjson event "$event_json" '{id:$id,type:$type,occurred_at:$occurred_at,event:$event}')"
  post_raw "$LAST_BODY"
}

expect_http() {
  local expected="$1"
  [[ "$HTTP" == "$expected" ]] || { echo "expected HTTP $expected, got $HTTP: $BODY" >&2; return 1; }
}

expect_problem() {
  local expected_status="$1" expected_reason="$2" expected_fallback="$3"
  expect_http "$expected_status"
  jq -e --arg reason "$expected_reason" --arg fallback "$expected_fallback" \
    '.reason == $reason and .fallback == $fallback' <<<"$BODY" >/dev/null
}

wait_for_stage_release() {
  local status
  for _ in $(seq 1 70); do
    status="$(curl -fsS "$API/status" -H "X-API-Key: $KEY")"
    jq -e '.busy == false' <<<"$status" >/dev/null && return 0
    sleep 1
  done
  echo 'stage did not release within 70 seconds' >&2
  return 1
}

accepted_case() {
  new_case "$1" "$2"
  expect_http 202
  ACCEPTED_BODY="$LAST_BODY"
  post_raw "$ACCEPTED_BODY"
  expect_http 200
  jq -e '.duplicate == true' <<<"$BODY" >/dev/null
  wait_for_stage_release
}

raid="$(jq -cn --arg to "$BROADCASTER_ID" --arg user "$USER_ID" \
  '{from_broadcaster_user_id:$user,from_broadcaster_user_login:"beispiel_login",from_broadcaster_user_name:"Beispiel",to_broadcaster_user_id:$to,to_broadcaster_user_login:"kanal_login",to_broadcaster_user_name:"Kanal",viewers:34}')"
accepted_case channel.raid "$raid"

wrong_raid="$(jq -cn --arg to "$WRONG_BROADCASTER_ID" --arg user "$USER_ID" \
  '{from_broadcaster_user_id:$user,from_broadcaster_user_login:"beispiel_login",from_broadcaster_user_name:"Beispiel",to_broadcaster_user_id:$to,to_broadcaster_user_login:"anderer_login",to_broadcaster_user_name:"Anderer Kanal",viewers:1}')"
new_case channel.raid "$wrong_raid"
expect_problem 422 wrong_channel forbidden

follow="$(jq -cn --arg broadcaster "$BROADCASTER_ID" --arg user "$USER_ID" \
  '{user_id:$user,user_login:"beispiel_login",user_name:"Beispiel",broadcaster_user_id:$broadcaster,broadcaster_user_login:"kanal_login",broadcaster_user_name:"Kanal",followed_at:(now|todate)}')"
accepted_case channel.follow "$follow"

cheer="$(jq -cn --arg broadcaster "$BROADCASTER_ID" --arg user "$USER_ID" \
  '{is_anonymous:false,user_id:$user,user_login:"beispiel_login",user_name:"Beispiel",broadcaster_user_id:$broadcaster,broadcaster_user_login:"kanal_login",broadcaster_user_name:"Kanal",message:"Cheer100",bits:100}')"
accepted_case channel.cheer "$cheer"

anonymous_cheer="$(jq -cn --arg broadcaster "$BROADCASTER_ID" \
  '{is_anonymous:true,user_id:null,user_login:null,user_name:null,broadcaster_user_id:$broadcaster,broadcaster_user_login:"kanal_login",broadcaster_user_name:"Kanal",message:"Cheer500",bits:500}')"
accepted_case channel.cheer "$anonymous_cheer"

power_up="$(jq -cn --arg broadcaster "$BROADCASTER_ID" --arg user "$USER_ID" \
  '{user_id:$user,user_login:"beispiel_login",user_name:"Beispiel",broadcaster_user_id:$broadcaster,broadcaster_user_login:"kanal_login",broadcaster_user_name:"Kanal",bits:100,type:"power_up",power_up:{type:"celebration",emote:null,message_effect_id:null},custom_power_up:null}')"
accepted_case channel.bits.use "$power_up"

custom_power_up="$(jq -cn --arg broadcaster "$BROADCASTER_ID" --arg user "$USER_ID" \
  '{user_id:$user,user_login:"beispiel_login",user_name:"Beispiel",broadcaster_user_id:$broadcaster,broadcaster_user_login:"kanal_login",broadcaster_user_name:"Kanal",bits:100,type:"custom_power_up",power_up:null,custom_power_up:{title:"Nachricht hervorheben",reward_id:"test-reward"}}')"
accepted_case channel.bits.use "$custom_power_up"

redundant_cheer="$(jq -cn --arg broadcaster "$BROADCASTER_ID" --arg user "$USER_ID" \
  '{user_id:$user,user_login:"beispiel_login",user_name:"Beispiel",broadcaster_user_id:$broadcaster,broadcaster_user_login:"kanal_login",broadcaster_user_name:"Kanal",bits:100,type:"cheer",power_up:null,custom_power_up:null}')"
new_case channel.bits.use "$redundant_cheer"
expect_problem 422 redundant_cheer forbidden

points="$(jq -cn --arg broadcaster "$BROADCASTER_ID" --arg user "$USER_ID" \
  '{id:"test-redemption",broadcaster_user_id:$broadcaster,broadcaster_user_login:"kanal_login",broadcaster_user_name:"Kanal",user_id:$user,user_login:"beispiel_login",user_name:"Beispiel",user_input:"",status:"fulfilled",redeemed_at:(now|todate),reward:{id:"test-reward",title:"Beispielbelohnung",cost:500,prompt:"Beispielprompt"}}')"
accepted_case channel.channel_points_custom_reward_redemption.add "$points"

shoutout_create="$(jq -cn --arg broadcaster "$BROADCASTER_ID" --arg target "$USER_ID" \
  '{broadcaster_user_id:$broadcaster,broadcaster_user_login:"kanal_login",broadcaster_user_name:"Kanal",to_broadcaster_user_id:$target,to_broadcaster_user_login:"ziel_login",to_broadcaster_user_name:"Zielkanal",moderator_user_id:$broadcaster,moderator_user_login:"kanal_login",moderator_user_name:"Kanal",viewer_count:42,started_at:(now|todate),cooldown_ends_at:(now+900|todate),target_cooldown_ends_at:(now+900|todate)}')"
accepted_case channel.shoutout.create "$shoutout_create"

shoutout_receive="$(jq -cn --arg broadcaster "$BROADCASTER_ID" --arg from "$USER_ID" \
  '{broadcaster_user_id:$broadcaster,broadcaster_user_login:"kanal_login",broadcaster_user_name:"Kanal",from_broadcaster_user_id:$from,from_broadcaster_user_login:"absender_login",from_broadcaster_user_name:"Absender",viewer_count:27,started_at:(now|todate)}')"
accepted_case channel.shoutout.receive "$shoutout_receive"

hype_begin="$(jq -cn --arg broadcaster "$BROADCASTER_ID" \
  '{id:"test-train",broadcaster_user_id:$broadcaster,broadcaster_user_login:"kanal_login",broadcaster_user_name:"Kanal",total:1000,progress:1000,goal:2000,top_contributions:[],level:2,all_time_high_level:5,all_time_high_total:9000,shared_train_participants:null,started_at:(now|todate),expires_at:(now+300|todate),type:"regular",is_shared_train:false}')"
accepted_case channel.hype_train.begin "$hype_begin"

hype_end="$(jq -cn --arg broadcaster "$BROADCASTER_ID" \
  '{id:"test-train",broadcaster_user_id:$broadcaster,broadcaster_user_login:"kanal_login",broadcaster_user_name:"Kanal",total:6000,top_contributions:[],level:5,shared_train_participants:null,started_at:(now-300|todate),cooldown_ends_at:(now+300|todate),ended_at:(now|todate),type:"regular",is_shared_train:false}')"
accepted_case channel.hype_train.end "$hype_end"

# Anonymous Cheer während eines aktiven Jobs: zuerst einen Job starten und nicht auf die Freigabe warten.
seed="$(jq -cn --arg broadcaster "$BROADCASTER_ID" --arg user "$USER_ID" \
  '{from_broadcaster_user_id:$user,from_broadcaster_user_login:"beispiel_login",from_broadcaster_user_name:"Beispiel",to_broadcaster_user_id:$broadcaster,to_broadcaster_user_login:"kanal_login",to_broadcaster_user_name:"Kanal",viewers:1}')"
new_case channel.raid "$seed"
expect_http 202
new_case channel.cheer "$anonymous_cheer"
expect_problem 409 busy after_job
jq -e '.current_job_id != null and .latest_end_at != null' <<<"$BODY" >/dev/null
DEFERRED_CHEER="$LAST_BODY"
wait_for_stage_release
post_raw "$DEFERRED_CHEER"
expect_http 202
wait_for_stage_release

# Capability discovery: Rev.-3-Arten bleiben enthalten und alle hier geprüften neuen Arten sind aktiviert.
status="$(curl -fsS "$API/status" -H "X-API-Key: $KEY")"
expected_types='["channel.subscribe","channel.subscription.message","channel.subscription.gift","channel.raid","channel.follow","channel.cheer","channel.bits.use","channel.channel_points_custom_reward_redemption.add","channel.shoutout.create","channel.shoutout.receive","channel.hype_train.begin","channel.hype_train.end"]'
jq -e --argjson expected "$expected_types" \
  '. as $status | ($status.supported_types | type == "array") and all($expected[]; . as $type | ($status.supported_types | index($type)) != null) and all($status.supported_types[]; type == "string")' \
  <<<"$status" >/dev/null

# Mit Test-Fixture: aktive Bühne UND erschöpftes Budget. busy muss vor budget_exhausted gewinnen.
if [[ "${RUN_BUSY_BUDGET_FIXTURE:-0}" == "1" ]]; then
  new_case channel.follow "$follow"
  expect_problem 409 busy after_job
  jq -e '.current_job_id != null and .latest_end_at != null' <<<"$BODY" >/dev/null
fi
```

Die letzten drei auskommentierten Zeilen laufen in einer Test-Fixture, die gleichzeitig `busy: true` und `budget.available: false` bereitstellt; erwartet ist `409 busy`/`after_job`, nicht `budget_exhausted`. Der anonyme Busy-Test muss `409 busy` statt `422 anonymous` ergeben; nach Bühnenfreigabe nimmt derselbe Umschlag an. Die Capability-Prüfung erwartet die hier getesteten zwölf EventSub-Arten, erlaubt aber weitere unbekannte String-Namen.

Die Pflichten der Regie selbst werden getrennt mit EventSub-Webhook-Fixtures geprüft. Für jede Fixture die Anzahl der `POST /events`-Aufrufe und lokalen Alerts festhalten:

- HMAC ungültig, falsche Subscription-ID/-Typ/-Version, alte Notification oder falsche Condition-Kanal-ID → `POST = 0`, lokaler Alert `= 0`.
- Gültiger Raid mit `condition.to_broadcaster_user_id` und `event.to_broadcaster_user_id` gleich konfigurierter Kanal-ID → genau ein gerouteter Ausgang. Ändere jeweils nur eine der beiden IDs → `POST = 0`, lokaler Alert `= 0`.
- Wiederholte Twitch-Message-ID → höchstens ein `POST` bzw. ein lokaler Alert.
- Zwei Sub-Arten derselben Person binnen 60 Sekunden in beiden Reihenfolgen → genau ein gerouteter Ausgang. Zwei unabhängige Redemptions oder Cheers derselben Person mit verschiedenen Message-IDs → beide werden geroutet, sofern kein ausdrücklich in der Regie gesetzter Cooldown greift.
- Follow-Test mit `N = 10`: die ersten neun deduplizierten Follows werden sofort geroutet; der zehnte und alle weiteren während der Welle werden nicht an Topfi oder den normalen lokalen Alert geroutet. Nach 60 Sekunden ununterbrochen unter `N` genau ein lokaler Summary-Alert mit der Zahl der unterdrückten Follows; keine `POST /events`-Zusammenfassung. Ein Wiederholungs-Follow derselben Person binnen 24 Stunden zählt nicht zum Zähler.
- Follow-Durable-Object-Test: nach Neustart/erneuter Zustellung bleiben die 24-Stunden-Deduplizierung, der rollende Zähler, der Wellenzustand und das ursprüngliche `occurred_at` erhalten. Ein noch gehaltenes Einzelereignis nach `max_age` wird verworfen und nicht nachträglich geroutet; Twitch-Webhooks werden ohne Warten auf Topfis Stimme bestätigt.
- Anonymes Cheer bei `ready: true` → genau ein `POST /events`, kein Name in der Topfi-Ausgabe. `ready: false` oder `fallback: allowed` → ein neutraler lokaler Alert ohne Namen; keine doppelte Ausgabe. Cheer-`channel.bits.use` → `POST = 0`, lokaler Alert `= 0`.
- `channel.shoutout.create` mit Moderator-ID der Regie und mit einer anderen Moderator-ID → beide werden jeweils gleich behandelt und weitergeleitet; Alertwerk löst selbst keinen Shoutout aus.
- Hype-Train-`begin`/`end` in beiden Reihenfolgen, doppelter Phase und Shared-Train-Beitritt → je Phase höchstens ein `POST`; bei `end` vor `begin` wird ein verspätetes `begin` verworfen. Gesprochene Ausgabe enthält keine `top_contributions`-Namen oder anonymen Stellvertreter.

