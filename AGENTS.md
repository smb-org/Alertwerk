# Hinweise für KI-Agenten

Alertwerk ist ein Cloudflare Worker (TypeScript) mit einem SQLite-Durable-Object je Kanal, einem Verzeichnis-Durable-Object und einem R2-Bucket für Medien. Das Dashboard ist React mit Vite. Ablauf, Commit-Stil und Merge-Regeln: [CONTRIBUTING.md](CONTRIBUTING.md). Einrichtung und Betrieb: [README.md](README.md).

## Landkarte

Den Weg eines Events und die Ablage des Zustands beschreibt das [README](README.md#architektur-im-überblick).

- `src/index.ts`: Worker, Routing, OAuth, EventSub-Eingang.
- `src/channel.ts`: `ChannelObject`, nur Einstiegspunkte und Scheduler: Konstruktor, `fetch`, `alarm`, `alarmTick`, `nextWake`, WebSocket-Handler, Lebenszyklus (`prepare`, `activate`), Migration und Seed.
- `src/channel-request.ts`: einziger Weg, einen Request an das `ChannelObject` zu bauen; Header mit `x-alertwerk-` sind intern, die vom Client werden verworfen.
- `src/channel/`: Teile von `channel.ts`. Die Klassen bilden eine Vererbungskette: `ChannelBase` → `ChannelTopfi` → `ChannelStage` → `ChannelEventSub` → `ChannelEvaluation` → `ChannelSubscriptions` → `ChannelIngest` → `ChannelAdmin` → `ChannelTestHooks` → `ChannelObject` (in `channel.ts`). `channel.ts` exportiert weiter, was andere Dateien importieren.
  - `base.ts`: `ChannelBase`, abstrakte Basisklasse: `kv`, Zustand aktiv/gesperrt, Regeln lesen, Tokens, Netzwerk mit Tick-Budget.
  - `topfi.ts`: `ChannelTopfi`: Topfi-Zugang, Versand, Relay, Ersatz-Alert, Abgleich der Topfi-Seiten; Seite je Szene und Seite der Topfi-Szene.
  - `stage.ts`: `ChannelStage`: Bühne, Sockets, Queue, Ziele und Quittungen, Szene, Aktionen.
  - `eventsub.ts`: `ChannelEventSub`: EventSub-Abos, Abgleich, Lease, Sperre.
  - `evaluation.ts`: `ChannelEvaluation`: Auswertungskontext, Cooldown, Chat-Schutz, Follow-Welle, Caches.
  - `subscriptions.ts`: `ChannelSubscriptions`: Sub-Bestand und Sub-Snapshot, Sub-Übergänge, Zusammenführen von Sub-Ereignis und Chat-Hinweis.
  - `ingest.ts`: `ChannelIngest`: Eingang `ingest`, Ablage der Ereignisse, ausstehende Auswertungen.
  - `admin.ts`: `ChannelAdmin`: Verwaltungs-API (Regeln, Alerts, Medien, Listen, Event-Log, Webhooks, Zähler).
  - `test-hooks.ts`: `ChannelTestHooks`: alle `…ForTest`-Methoden, nur mit `TEST_MODE` nutzbar.
  - `schema.ts`, `types.ts`, `constants.ts`, `helpers.ts`: zustandslos, Schema und Migrationen, Typen, Konstanten, Helfer.
  - `store-failure.ts`: freie Funktionen für Ablehnungen beim Speichern von Widgets und Szenen: Fehlerform, Prüfung von Revision und `record_id`.
  - `delivery.ts`: freie Funktionen ohne Datenbank zur Alert-Zustellung: was aus dem vordersten wartenden Ereignis wird (spielen, warten, Verfall), eine Seite je Zielszene, ihr Stand (`render.overlays`), Ergebnis nach Quittung oder Frist.
  - `alert-usage.ts`: freie Funktionen dazu, welche Regeln und Ereignisse einen Alert verwenden, und wie die Regeln beim Löschen umgestellt werden.
  - `placeholder-usage.ts`: freie Funktion dazu, ob eine Regel samt Varianten und Alerts einen Platzhalter benutzt.
  - `gift-recipient.ts`: freie Funktionen dazu, wer ein einzelnes verschenktes Sub bekommen hat: Chat-Hinweis lesen, Merker für Hinweise vor dem Geschenk (`kv`), Zuordnung in beide Richtungen, Stempel `alertwerk_gift`.
  - `media-choice.ts`, `prefetch.ts`, `alert-test.ts`: freie Funktionen mit schmalem Kontext. Wahl und Ablage des Eintrags aus der Medienliste eines Alerts, Medien des nächsten Alerts zum Vorladen (gesendet wird in `stage.ts`), Alert-Test (`force_alert_id`).
  - `alert-speech.ts`: freie Funktion, die die Sprache einer Zustellung vorbereitet: ein Audio am Anfang oder Ansage und Nachricht nach `tts.order`.
  - `rule-test.ts`: freie Funktionen dazu, ob ein Regeltest noch die Regel meint, die das Dashboard zeigt (Datensatz und Revision).
  - `overlay-owner.ts`: freie Funktionen zur Wahl unter Sockets (offen, `hello`, frisches Lebenszeichen): Seite einer Szene (Aufrufer filtert nach Szene), Goal-Besitzer und die eine Seite für den OBS-Szenenwechsel.
  - `overlays/`: Szenen eines Kanals, freie Funktionen mit schmalem Kontext.
    - `read.ts`: Szenen lesen: `main` und die weiteren mit Schlüssel, Name, Größe und Link-Kennung; Szene zu einer Link-Kennung.
    - `routes.ts`: Routen innerhalb des `ChannelObject` für Szenen, ihren Inhalt und die Szene von Topfi, samt dem, was nach einer Änderung für Token, offene Seiten und Topfi zu tun ist; antwortet ohne Adresse und Link-Kennung.
    - `store.ts`: Szenen anlegen (auch als Kopie), umbenennen, löschen und ihnen eine neue Adresse geben, je mit Eintrag im Verlauf; Größe und Einstellungen der ersten Szene schreiben für `save-content.ts`; was danach noch zu tun ist, steht an jeder Funktion.
    - `save-content.ts`: alles Geänderte einer Szene mit einer Anfrage speichern (Vergleich je Feld, eine Transaktion, ein Eintrag im Verlauf, je Seite eine Nachricht).
    - `widget-content.ts`: Name, Einstellungen und Adresse eines Widgets für `save-content.ts`: Form und Größe prüfen, über `content_print` und `address_revision` vergleichen; geprüft und geschrieben wird mit den Funktionen aus `widgets/store.ts`.
    - `scene-rules.ts`: Regeln, die mit einer Szene entstehen (für `save-content.ts`): Form prüfen; anlegen nur, wenn der Alert danach dort liegt und an ist, und nie zweimal (`record_id` vom Sender).
    - `tokens.ts`: Medien-Token der weiteren Szenen, nur im Speicher und passend zur gespeicherten Link-Kennung.
    - `alert-places.ts`: in welchen Szenen ein Ereignis spielt und an welchem Platz, auch beim Replay; Zeilen aus `overlay_alert` (Zeile heißt: liegt dort) lesen und als Ganzes schreiben (Zurückholen, Duplikat); welche Alerts in einer Szene eingeschaltet sind; was die API je Alert darüber sagt (`places`).
    - `place-alerts.ts`: einen Alert in eine Szene legen oder herausnehmen, seinen Schalter und Platz dort lesen, vergleichen und schreiben (für `save-content.ts`; in `main` schreibt der Platz `doc.frame`); Zeilen für ein Duplikat (`copy_of`).
    - `transfer.ts`: Szenen und Plätze in Export und Import: ausgeben, prüfen, den Szenen des Kanals zuordnen, schreiben.
    - `move-topfi.ts`: Topfi in eine andere Szene legen (`moveTopfi`): gesehene Szene und Beschäftigt-Prüfung (`planTopfiMove`), Text der Einstellungen (`topfiSettingsIn`), beides auch für `save-content.ts`; Eintrag im Verlauf und neue Version in einer Transaktion.
    - `status.ts`: was `GET /status`, Ereignisliste und Ereignisdetail über Szenen sagen.
    - `topfi.ts`: in welcher Szene Topfi liegt und wie groß sie ist, ob Topfi ein Ereignis noch übernehmen kann, welche Ereignisse Topfi nutzen; `storedTopfi`: Ablageform der Topfi-Einstellungen samt `scene_place`, in der ersten Szene ohne `overlay`.
  - `changes/`: Änderungsverlauf und Schutz vor endgültigem Löschen, freie Funktionen mit schmalem Kontext (`context.ts`).
    - Aufzeichnen: `element.ts` (Einstieg: eine Änderung samt Eintrag, für Alerts, Regeln, Listen, Zähler, Widgets, Szenen, Einstellungen und benannte Vorgänge), `record.ts` (Eintrag schreiben, Platz für Stände, Fehlercodes), `state.ts` (Stand eines Elements lesen und vergleichen), `print.ts` (Fingerabdruck eines Inhalts), `members.ts` (Eintrag zu einer Rollenänderung), `settings.ts` (Gruppen der Einstellungen), `import.ts` (Elemente eines Imports), `suspension.ts` (Sperren und Freigeben).
    - Person: `actor.ts` (wer ändert, Weitergabe in internen Headern), `authorize.ts` (Session und Rolle ein zweites Mal prüfen).
    - Medien: `media.ts` (hochladen, ändern, löschen, zurückholen, leeren, je mit Eintrag), `trash.ts` (Papierkorb, Auslieferbarkeit, Nacherfassen nach einem Rückfall), `cleanup.ts` (Fristen: abgelaufene Einträge, ruhende Plätze gelöschter Szenen und Medien endgültig entfernen).
    - Chat-Platz: `chat-activation.ts` (zurückgeholte Chat-Regeln vormerken, nach bestätigtem Platz einschalten, sonst aufgeben; Bedarf eines Kanals an EventSub-Typen und Chat-Platz).
    - Verweise und Revision: `references.ts` (Verweise von Regeln, Alerts und Widgets), `revision.ts` (Höchststand der Revision).
    - Abrufen: `list.ts` (Liste und Detail), `list-filter.ts` (Filter nach Person, Zeit und Name).
    - Zurückholen, prüfen: `plan.ts` (Einstieg, rein lesend), `history.ts` (Verlauf lesen), `target.ts` (Zielzustand ohne Regeln), `plan-rules.ts` und `plan-variants.ts` (Regeln, Varianten, Reihenfolge), `repair.ts` (Verweise neu verbinden), `lookup.ts` (Verweisprüfung, auch beim Speichern und Importieren), `upgrade.ts` (alte Stände umwandeln), `merge.ts` (Varianten einfügen, Gewichte, neue Namen), `removal.ts` (Importiertes entfernen), `usage.ts` (wartende Ereignisse), `steps.ts` (Vertrag der Schritte).
    - Zurückholen, anwenden: `apply.ts` (Plan neu rechnen und in einer Transaktion schreiben).
  - `widgets/`: Widgets, die im Overlay eingeblendet werden, freie Funktionen mit schmalem Kontext (`context.ts`).
    - `store.ts`: lesen, anlegen, kopieren (`copy_of`, samt Adresse), ändern, löschen, je mit Eintrag im Verlauf (`changeElement`); ob eine Art angelegt werden darf.
    - `live.ts`: ein- und ausblenden, je Szene oder in allen, in denen das Widget liegt (`widget_live` samt `widget_live_overlay`, ohne Eintrag im Verlauf), Fälliges ausblenden, die Nachrichten `widgets` und `widget_data` je Szene senden; laufende Runde im Speicher mit der Datenbank abgleichen, laden und verwerfen.
    - `scenes.ts`: in welchen Szenen ein Widget liegt und in welchen sein Lauf zu sehen ist (`widget_live_overlay`); blendet dort aus, wo es nicht mehr liegt.
    - `kinds.ts`: was eine Art auf dem Server tut: ob es etwas zu zeigen gibt, ihr Stand und was das Overlay bekommt (auch Bildadressen und die Adresse einer fremden Seite).
    - `addresses.ts`: Adressen fremder Seiten in `kv`, prüfen, Host für API und Verlauf, Waisen wegräumen; einzige Stelle, die den Schlüssel liest oder schreibt.
    - `hot-words-round.ts`: Runde von Hot Words: zählen, Stimmen zurücknehmen, Wörter sperren, feste Antworten, Grenzen, Rangliste, gespeicherten Stand prüfen.
    - `chat-tap.ts`: Chat vor den Regeln mithören: `!hotwords`, Zählen, Zeitgeber für Senden und Zwischenstand; einzige Stelle für Schlüssel mit `w:` in `seen_id`.
    - `moderation.ts`: gelöschte Nachrichten, Timeouts und Banns aus der Runde nehmen, auch für verspätete Nachrichten.
    - `seventv.ts`: Emotes von 7TV im Alarm-Tick abrufen, in `kv` halten und nach Namen nachschlagen.
    - `chat-state.ts`: ob ein Widget den Chat hört und warum nicht (`chat`), aus dem gespeicherten Stand des Abgleichs.
    - `routes.ts`: Routen innerhalb des `ChannelObject`.
  - `store-failure.ts`: gemeinsame Fehlerform, wenn Widget, Szene oder Alert-Plätze nicht gespeichert werden (samt Revisionskonflikt).
  - `event-log.ts`: lesende Teile des Event-Logs: Filter der Liste, Zählung für die Zeitleiste, Regelkennung am Ereignis.
  - `rule-check.ts`: eine Regel prüfen, ohne zu speichern, und gegen gespeicherte Ereignisse zählen.
  - `config-transfer.ts`: reine Helfer für Export und Import (Format, Medienverweise, Aktionen einer Regel).
  - `config-import.ts`: freie Funktionen für Export und Import der Kanal-Konfiguration mit schmalem Kontext.
  - `lists.ts`: freie Funktionen für Listen und ihre Mitglieder (anlegen, umbenennen, löschen, Mitglieder lesen, hinzufügen, entfernen) mit schmalem Kontext.
  - `media-usage.ts`: freie Funktion, die eigene Medien gegen das Kontingent zählt, für Upload-Prüfung und Anzeige.
  - `media-upload.ts`: freie Funktionen für Reservierungen von Uploads (reservieren, abschließen, freigeben, Abbruch vormerken), gemeinsamer Ablauf von Hochladen und Ersetzen sowie Löschen der Reste im Alarm; einzige Stelle, die `media_upload_reservation` liest oder schreibt.
  - `prior-sub.ts`: freie Funktionen dazu, ob Alertwerk einen früheren Sub eines Zuschauers kennt, samt kurzem Merker für Resub-Hinweise aus dem Chat, Resub-Meldungen und abgeglichene Endmeldungen (`kv`).
  - `latest-alert.ts`: freie Funktion für den letzten Alert in `GET /status`, liest zeilenweise bis zum ersten Treffer.
  - `counter-value.ts`: freie Funktionen zum Setzen und relativen Ändern eines Zählerwerts.
  - `live-report.ts`: freie Funktionen, die den Live-Stand aus dem Alarm-Tick ans Verzeichnis melden.
  - `topfi-credentials.ts`: freie Funktionen zu Topfi-Zugangsdaten und Delegationsschalter, vor allem das Entfernen in einer Transaktion.
  - `last-delegation.ts`: freie Funktion für die letzte Delegation an Topfi in `GET /topfi/status`, liest zeilenweise bis zum ersten Treffer.
  - `media-update.ts`: freie Funktion für `PATCH /media/:id`, Name, Zuschnitt und Lautstärke.
  - `media-loudness.ts`: gemessene Lautheit eines Videos: `PUT /media/:id/loudness`, wann ein gespeicherter Wert noch gilt und wie die API ihn zeigt; abgeleitet, ohne Verlauf.
  - `overlay-caps.ts`: Fähigkeiten der Overlay-Seite aus `hello.caps` (auch ob sie fremde Seiten zeigt, darf oder nicht kennt) und die Fassung der Szene je Ziel.
  - `rule-preview.ts`: Prüfung der Eingaben der Regelvorschau.
  - `rule-position.ts`: Stelle einer neuen Regel, am Ende oder direkt unter einer anderen.
  - `rule-create.ts`: freie Funktionen, die eine neue Regel prüfen und samt Eintrag im Verlauf schreiben, für `POST /rules` und das Speichern einer Szene.
  - `voice-preview.ts`: freie Funktion für `POST /voices/preview`: Textlänge wie im Stream, Grenze für neu erzeugte Hörproben.
  - `scene-media.ts`: Medien eines Alerts, wie die Szene sie braucht, die Adresse einer Datei für die Seiten einer Szene (mit deren Token) und der Austausch der Medien-Token einer gebauten Szene.
  - `media-file.ts`: freie Funktionen dazu, die Datei eines Mediums zu ersetzen.
  - `personal-media.ts`: freie Funktionen für das Video der Person beim Abspielen: vorhandene Videos lesen, wählen, fürs Vorladen vorschlagen, als zuletzt gespielt merken (`kv`).
  - `media-references.ts`: freie Funktion dazu, wo ein Medium benutzt wird (Alerts, Regeln, Widgets, Szene, Topfi), für „Benutzt von“ und den Löschschutz.
  - `user-lookup.ts`: freie Funktion für `GET /users/lookup`: Twitch-Konten zu einem Namen oder zu IDs, für die Videos je Person. Liest nur.
- Regeln für `src/channel*`:
  - `src/channel/*.ts` ist eine Klasse in mehreren Dateien. Die Reihenfolge der Kette hat keine Bedeutung, sie trennt nur Dateien und kapselt nichts.
  - Neue Logik kommt als eigenes Modul mit freien Funktionen und schmalem Kontext (Vorbild `src/actions/`), nicht als weitere Methoden der Kette.
  - Keine Datei unter `src/channel*` hat mehr als 2.000 Zeilen.
  - Wer Konfiguration eines Kanals ändert, schreibt den Eintrag im Verlauf in derselben Transaktion (`src/channel/changes/element.ts`). Jede neue Route und jede neue öffentliche Methode des `ChannelObject` gehört in die Inventur in `tests/worker/changes-coverage.test.ts`, sonst scheitert der Test.
  - Neue `…ForTest`-Methoden stehen nur in `src/channel/test-hooks.ts`.
  - `channel.ts` enthält nur Einstiegspunkte und Scheduler.
- `src/changes-api.ts`: Routen des Kanals für Verlauf, Zurückholen (Prüfen, Anwenden mit Chat-Platz), Papierkorb und Vorschau gelöschter Medien.
- `src/widgets-api.ts`: Routen des Kanals für Widgets (anlegen, ändern, löschen, ein- und ausblenden).
- `src/overlays-api.ts`: Routen des Kanals für Szenen (lesen, anlegen, ändern, neue Adresse, löschen), für ihren Inhalt (`PUT /overlays/:key/content`) und die Szene von Topfi (`PUT /topfi/overlay`); nur hier bekommt eine Szene ihre Adresse, die Link-Kennung holt eine eigene Methode des `ChannelObject`.
- `src/directory.ts`: `DirectoryObject`, Kanalverzeichnis, Rollen, Freigabe.
- `src/auth-error-page.ts`: Fehlerseite der Anmelde-Routen, die der Browser direkt öffnet.
- `src/rules.ts`, `src/events.ts`: Regelauswertung und Event-Parsing.
- `src/fixtures.ts`: einzige Quelle der Beispielwerte und Beispielereignisse für Test, Regelvorschau und Dashboard.
- `src/shared/`: Code für Server und Dashboard gemeinsam, vor allem `catalog.ts` (Ereignistypen, Felder, Operatoren, Platzhalter) und `compose.ts` (Kompositions-Schema), `media-list.ts` (Medienliste anwenden, genaue Länge und Frist), `media-limits.ts` (Kanalgrenzen für Medien), `loudness.ts` (Form der gemessenen Lautheit, Vergleich der Videos und Vorschlag für den Regler), `media-volume.ts` (Lautstärke je Video: Prüfung, Ablageform, Kennzeichnung), `changes.ts` (Typen, Kürzel und Fristen des Verlaufs), `voice-order.ts` (Ablauf nach der Stimme: Längen, Übergang, Fenster je Ebene; teils ins Overlay-Skript kopiert, deshalb in sich geschlossen), `voice-parts.ts` (Zeitpunkte von Ansage und Nachricht: `tts.order` prüfen, Anker am Video ableiten), `voice-parts-run.ts` (Schrittregeln für Plan und Overlay, ins Overlay-Skript kopiert, deshalb in sich geschlossen), `voice-parts-plan.ts` (Zeitplan der Szene), `speech-parts.ts` (Sprechtext in Ansage und Nachricht trennen), `speech.ts` (Wahl und Prüfung des Sprechtexts für Server und Beispielstimme), `rule-test.ts` (ob ein Regeltest sicher, vielleicht oder nie bei Topfi landet), `gift-rules.ts` (Prüfreihenfolge der Regeln bei verschenkten Subs), `gift-recipient.ts` (Stempel des Beschenkten und was `{recipient}` daraus zeigt), `widgets.ts` (Vokabular der Widget-Arten, Typen, Grenzen, Platz), `overlays.ts` (Grenzen für Szenen und wie die API eine Szene und den Platz eines Alerts darin nennt), `hot-words.ts` (Einstellungen von Hot Words, Wortwahl, Füllwörter, Command, Grenzen), `text-image.ts` (Text und Bild: Einstellungen und Prüfung, Fläche je Format, Wechsel und Zeitplan aus `shown_at`; Zeit- und Flächenfunktion werden ins Overlay-Skript kopiert, deshalb in sich geschlossen), `widget-render.ts` (Widgets zeichnen, auch den Rahmen einer fremden Seite, der stehen bleibt; wird ins Overlay-Skript kopiert, deshalb in sich geschlossen), `web-page.ts` (Art „Fremde Seite“: Größe und Prüfung der Adresse), `inserted-text.ts` (Platzhalter in Anzeigetexte einsetzen und die Stellen der Werte merken), `personal-media.ts` (Videos je Person: Tabelle der Regel lesen und prüfen, Ziel-Ebene im Alert bestimmen und ihr Video ersetzen).
- `src/twitch.ts`: EventSub und Helix. `src/topfi.ts`: Delegation an Topfi. `src/voice.ts`, `src/greet.ts`: TTS und Begrüßung. `src/voice-parts.ts`: mehrere Audios unter einer Frist. `src/ordinals.ts`: deutsche Ordnungszahlen für die Stimme ausschreiben. `src/media.ts`: Medien und Kontingente.
- `src/stage.ts`: Overlay-Szene im Browser. `src/actions/`: Aktionen (Chat, Webhook, OBS, Zähler).
- `src/dashboard/`: React-Oberfläche unter `/settings/<channel_id>`.
  - `shell/`: Rahmen mit Leiste, Kopf, Ansichten (`views.ts`), Speicherstand, Meldungen, Live-Rückfrage und Logo (`Logo.tsx`); Dialog beim Verlassen einer ungespeicherten Szene (`LeaveDialog.tsx`, der ausstehende Wechsel ohne React in `leave-ask.ts`); `back-stop.ts` (wer offen ist, nimmt ein „Zurück“ des Browsers an und schließt nur sich); was schwebende Fenster mit Suche und rollender Liste teilen (`float-window.ts`).
  - `live/`: Pult (Bühne, Testpult, Zähler, Ereignisstrom, Widgets); Fenster „Testwerte“, auch für Regel und Alert-Editor, und Regler-Knopf, auch für den Alert-Editor; Alerts, die ein Test abspielt und niemand sieht (`unseen-alerts.ts`). `event-log/`: Ansicht „Ereignisse“.
  - `rules/`: Linienplan und Regel-Editor; Testzeile (`RuleTestPanel.tsx`) mit der Antwort, ob die Regel greift (`rule-check.ts` für Anfrage und Wortlaut, `use-rule-check.ts` für den Ablauf). `editor/`: Galerie und Alert-Editor, dazu die Bausteine der Vorschau, die auch die Szenen nutzen: `use-preview-clock.ts` (Start und Uhr), `use-preview-playback.ts` (was spielt, Ton, Stimme und Videos dazu), `show-time.ts` (Ebenen zu einem Zeitpunkt), `use-alert-test.ts` (Test eines Alerts in OBS).
  - `scenes/`: Ort „Szenen“, die Liste und der Editor je Szene. Rechnungen ohne React stehen in eigenen Modulen.
    - Ort: `ScenesSection.tsx` (Liste, Editor oder der Grund, warum keiner zu sehen ist), `SceneForm.tsx` (Dialog „Szene hinzufügen“), `use-delete-scene.ts` („Löschen“ für Editor und Liste), `ObsHint.tsx` (Weg nach OBS), `use-shown-scene.ts` (welche Szene die Adresse meint und ob es sie gibt).
    - Editor: `SceneEditor.tsx` (Auswahl, Sprünge, Zusammenbau), `SceneHead.tsx` (Weg zurück, Name, „Gespeicherten Stand zeigen“), `SceneWorkspace.tsx` (drei Spalten, Pfeiltasten, Escape), `SceneBars.tsx` (Zeilen über und unter der Bühne, Knöpfe zum Einklappen), `SceneStage.tsx` (Bühne), `use-scene-drag.ts` (Ziehen und Skalieren darauf), `SceneList.tsx` (was in der Szene liegt, mit Auge und ✕, und was gerade entfernt wird; für die Tabulatortaste ein Ziel), `SceneIcon.tsx` (Zeichen eines Elements in Liste, Fenster und Schild), `use-scene-outline.ts` (wann die Bühne den Umriss von etwas Ausgeschaltetem zeigt), `SceneAddButton.tsx` und `SceneAddDialog.tsx` (Fenster „Hinzufügen“: vorhandene Elemente holen, Widget als Kopie anlegen und neue Arten wählen), `SceneNewAlertForm.tsx` (neuen Alert mit Vorlage und optionalem Auslöser anlegen), `SceneConflicts.tsx` (Hinweis über der Bühne, wenn hier und nebenan dasselbe geändert ist).
    - Rechte Spalte: `SceneSettings.tsx` (ohne Auswahl: Name, Adresse, Löschen), darin `SceneSize.tsx` (Format und Größe) und `SceneUrl.tsx` (Adresse kopieren); mit Auswahl `SceneValues.tsx` (ein Ziel: Schalter, „Entfernen“, Zahlenfelder) mit `SceneContent.tsx` (Inhalt eines Widgets: die Felder von „Widgets“ in Gruppen, Hinweise „nebenan geändert“ und gesperrt) und `use-content-panel.ts` (offene Gruppen, gewählter Eintrag und was die Bühne davon zeichnet) oder `SceneDetails.tsx` (Alert oder Topfi samt Weg zum Inhalt) oder `SceneGroup.tsx` (mehrere gewählte Alerts) oder `SceneGone.tsx` (Entferntes: was daraus wird, „Zurückholen“); den Kopf haben alle von `SettingsHead.tsx`. `SceneState.tsx` zeigt die Verbindung, auch über der Bühne.
    - „Testen“: `SceneTestWindow.tsx` (Knopf im Kopf und Fenster „Alert testen“), `ScenePlayer.tsx` (der Alert, der im Szenenbild spielt), `use-scene-test.tsx` (Ablauf: Wahl, Haken, Abspielen, Anhalten, Test in OBS), `use-covered.ts` (nimmt Verdecktes in den Einstellungen aus der Tab-Reihenfolge), `scene-test.ts` (was sich testen lässt, wann ein Test endet; rein).
    - Aufbau: `scene-columns.ts` (wie viele Spalten passen, welche offen sind, im Browser gemerkt; rein), `use-scene-columns.ts` (dasselbe am Fenster), `scene-focus.ts` (Fokus auf Zeile, Einstellungen, Inhalt und Bühne).
    - Schreiben: `scene-data.ts` (Abfrage und Schreibwege der Szenen samt „Speichern“), `use-scene-draft.ts` (Entwurf der gezeigten Szene zwischen Abfragen und Server: Speichern, Verwerfen, Abgleich), `use-scene-config.ts` (Hintergrund), `use-create-alert.ts` (neuen Alert mit unsicherer Antwort in der Bibliothek anlegen), `use-create-widget.ts` („Neu anlegen“ und Kopieren von Widgets, mit Frist für die Antwort), `scene-library-toast.tsx` (Meldung mit dem Weg zu „Widgets“ oder „Alerts“), `once-clicked.ts` (Doppelklick und gehaltene Eingabetaste zählen einmal).
    - Rein: `scene-draft.ts` (Entwurf ändern, auch Topfi hierher legen; was entfernt ist und dabei ruht; über den gespeicherten Stand legen, Körper der Anfrage), `scene-content.ts` (geänderter Inhalt eines Widgets im Entwurf: Eingaben und Grundlage, Abgleich je Feld mit fremden Änderungen, was ihn aufhält, sein Teil des Auftrags; die getippte Adresse bleibt darin), `scene-content-groups.ts` (Gruppen des Inhalts rechts, ihr Stand in einer Zeile, der fremde Wert eines Felds), `scene-conflicts.ts` (Konflikte um Platz, Größe, Inhalt und die Szene von Topfi erkennen und entscheiden, Abgleich nach einer Ablehnung), `scene-auto-shown.ts` (welche hinzugefügten Widgets mit dem Entwurf von selbst an sind und welche nach dem Speichern aus geblieben sind), `scene-rows.ts` (Zeilen der Liste: Zustand, Marken, was danach nirgends spielt), `scene-places.ts` (was in welcher Szene liegt), `scene-chosen.ts` (Sperrgrund eines Widget-Schalters, Art und Regeln eines Alerts), `scene-add.ts` (Bestand, Arten zum Neuanlegen, Filter, Suche und Sperrgründe des Fensters „Hinzufügen“, Ausgang einer Neuanlage), `scene-new-alert.ts` (Vorlagen, Auslöser und ausstehende Regeln neuer Alerts), `scene-add-place.ts` (Lage und Größe dieses Fensters), `scene-geometry.ts` (Plätze, Grenzen, Formate), `scene-selection.ts` (Mehrfachauswahl und Gruppenzug), `scene-connection.ts` (ob für eine Szene eine Seite offen ist, samt Wortlaut), `scene-texts.ts` (Texte).
  - `widgets/`: Ansicht „Widgets“ (`WidgetsSection.tsx`), Liste plus Formular je Art: der Rahmen verbindet mit dem Entwurf und speichert (`HotWordsForm.tsx`, `TextImageForm.tsx`, `WebPageForm.tsx`, gemeinsamer Entwurf in `widget-draft.ts`), die Felder in benannten Gruppen speichern nichts (`HotWordsInputs.tsx`, `TextImageInputs.tsx`, `WebPageInputs.tsx`), Eingaben je Art lesen, prüfen, mit dem Anfang vergleichen und Adresse ohne React (`widget-values.ts`, auch für die Szene), wer gerade Eingaben zu einem Widget hält, „Widgets“ oder die Szene (`widget-holds.ts`), Feld mit Fehlerzeile und Vertrag der Felder (`WidgetField.tsx`), Bildauswahl mit Vorschau (`ImagePicker.tsx`; welche Bilder sie zeigt und wo ihr Fenster steht ohne React in `image-picker.ts`), Schalter zum Ein- und Ausblenden (`WidgetSwitch.tsx`, auch im Pult), Abfrage und Schreibwege (`widget-data.ts`, auch für die Szene), was Seite und Pult über die Szenen eines Widgets sagen (`widget-scenes.ts`), Texte zu Zuständen und Fehlern (`widget-texts.ts`).
  - `sections/`: Medien, Zähler, Listen, Stimme, Verbindung, Topfi, Team.
  - `color/`: Farbfeld mit Farbwähler, für jede Farbe der Oberfläche; `editor/layer-colors.ts` bindet es an die Farben einer Ebene.
  - `channels/`: Kanalübersicht `/channels`. `search/`: Schnellsuche.
  - `loudness/`: Lautheit von Videos (`docs/designs/videolautheit.md`): Rechenweg (`measure.ts`) und Prüfung auf eine Tonspur (`audio-track.ts`), beide ohne React; eine Datei im Browser messen (`measure-video.ts`), eine Warteschlange je Tab (`queue.ts`), Leiste der Mediathek, Zeile im Dialog.
  - `data/`: API-Zugriff, Query-Schlüssel, Schreibwege. `styles/`: CSS, eine Datei je Bereich.
- `tests/worker`, `tests/settings`, `tests/dashboard`: Vitest. `tests/e2e`: Playwright.
- `docs/designs/alertwerk-spec.md`: Spec; weicht sie vom Code ab, gilt der Code.
- `PRODUCT.md`, `DESIGN.md`: Zielgruppe, Grundsätze und Design-System (Farben, Schrift, Komponenten). Neue UI hält sich daran; offene UI-Vorschläge stehen in `docs/designs/ui-optimierungen.md`.

## Harte Regeln

- Nie auf `main` pushen und nie mergen; mergen dürfen nur smb und sensitron. Auch keine Releases veröffentlichen und keinen Deploy starten: Ein veröffentlichtes Release deployt auf die Produktion ([CONTRIBUTING.md](CONTRIBUTING.md#merge-und-deploy)).
- Vor der Arbeit das Issue dem Menschen zuweisen, für den du arbeitest (`gh issue edit <n> --add-assignee @me`). Ist es schon jemand anderem zugewiesen, erst nachfragen.
- Arbeit auf einem Branch (`feat/`, `fix/`, `docs/` …), PR mit `Closes #<n>`.
- Das Repo ist öffentlich: keine Secrets, echten Twitch-IDs oder Personendaten in Code, Fixtures, Issues, PRs oder Commit-Texten. `.dev.vars` nicht committen. Lange Ziffernfolgen in `src`, `tests`, `wrangler.jsonc` und `.dev.vars.example` sind verboten, außer Farbwerten wie `#000000` (der `grep` unten findet sie).
- Issues, PRs, Commits und Doku auf Deutsch, Bezeichner auf Englisch.
- Commits: Gitmoji plus Conventional Commits mit Scope, etwa `🐛 fix(subs): …`.
- Architekturregeln der Spec (Abschnitt 2.3) einhalten, insbesondere: Auswertung im Webhook-Pfad synchron und ohne Netzwerk (Netzwerk nur im Alarm-Tick), ein Scheduler (`nextWake()`), Regelreihenfolge über `rule.position`, `src/shared/catalog.ts` als einziges Vokabular.

## Prüfbefehle

Vor jedem PR müssen die ersten vier grün sein:

```sh
pnpm typecheck
pnpm lint
pnpm test
pnpm e2e
grep -rnE '[0-9]{6,}' src tests wrangler.jsonc .dev.vars.example
```

- `pnpm` muss im `PATH` liegen (`corepack enable`), weil `scripts/*.mjs` es selbst aufrufen.
- `pnpm e2e` belegt Port 22175 und bricht ab, wenn er belegt ist; Chromium einmalig mit `pnpm exec playwright install chromium`.
- Eine neue E2E-Spec gehört in genau eine Gruppe in `scripts/e2e-groups.json`, sonst wird die CI rot (`node scripts/check-e2e-groups.mjs`).
