# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Alertwerk ist für einen kleinen Kreis gedacht, auf Einladung. Ein Super-Admin legt Kanäle an. Der Broadcaster autorisiert seinen Kanal bei Twitch, Besitzer und Manager richten ihn danach ein.

- **Broadcaster (Besitzer):** richtet Alerts, Regeln und Overlay ein, meist vor oder zwischen Streams, oft mit OBS im zweiten Fenster.
- **Manager:** pflegen den Kanal für den Broadcaster, auch bevor er autorisiert ist (Kanal „vorbereiten“).
- **Super-Admin:** legt Kanäle an, sperrt und gibt frei und vergibt Rollen.

Alle kennen Twitch und OBS. Begriffe wie Raid, Sub, Kanalpunkte, Browserquelle oder Overlay muss die Oberfläche nicht erklären. Regel-Logik, Gewichte und Topfi dagegen schon.

## Product Purpose

Alertwerk zeigt Twitch-Ereignisse als Alerts im Stream. Das sind Raids, Follows, Subs, Bits, Kanalpunkte und Chat. Ein Kanal legt fest, **welche** Reaktion bei **welchem** Ereignis unter **welchen** Bedingungen kommt. Mögliche Reaktionen sind ein Alert im Overlay, Stimme, Chat-Antwort, Webhook, OBS-Aktion, ein Zähler oder die Übergabe an Topfi.

Das Ziel: Im Stream kommt zuverlässig der richtige Alert zur richtigen Zeit, ohne doppelte Ausgaben und ohne Bühnenchaos. Die Einrichtung verlangt dabei keinen HTML- oder CSS-Code.

## Positioning

- **Regeln statt fester Alerts.** Pro Ereignis gibt es Regeln mit Bedingungen, Varianten und Gewichten. Sie werden von oben nach unten geprüft, am Ende greift „Sonst“. Die Regel-Logik ist der Kern, nicht eine Alert-Galerie.
- **Eigene Infrastruktur.** Alertwerk läuft auf einem eigenen Cloudflare-Konto. Es gibt keine Fremdplattform und keine Werbung, und die Daten bleiben beim Kanal.
- **Topfi-Anbindung.** Ein Alert kann an Topfi übergeben werden. Topfi ist ein externer Dienst, der den Alert selbst spricht und darstellt. Lehnt Topfi ab, springt ein lokaler Alert ein.
- **Eigener Szenen-Editor.** Alerts entstehen im Dashboard aus Ebenen mit Zeitleiste und Animation, ohne Widget-Code.

## Operating Context

- Das Dashboard läuft unter `/settings/<channel_id>`, meist am Desktop neben OBS. Mobil wird es nur für schnelle Änderungen und Kontrolle genutzt.
- Das Overlay läuft als OBS-Browserquelle, transparent und ohne Bedienelemente: die erste Szene unter `/o/<token>`, jede weitere unter `/s/<token>`. Jede Seite zeigt jeweils einen Alert, dann wird die Bühne für das nächste Ereignis frei.
- Der typische Ablauf: Regel anlegen, Alert gestalten, mit „Test senden“ im echten Overlay prüfen und dann unter Live › Ereignisse nachvollziehen, warum welche Regel gegriffen hat.
- Änderungen werden gesammelt und über den Speicherstand im Kopf gespeichert. Ausnahmen sind die Zugangsdaten von Topfi, die sofort und verschlüsselt gelten, die Mediennamen, die je Karte mit „Speichern“ oder Enter übernommen werden, und der Zuschnitt eines Videos, den sein Dialog sofort speichert, unter „Szenen“ dazu Anlegen, Umbenennen, neue Adresse, Löschen, „Hierher legen“ und der Hintergrund. Der Kopf meldet einen offenen Mediennamen als ungespeicherte Änderung. Schreiben zwei Personen gleichzeitig, meldet Alertwerk einen Revisionskonflikt mit „Neu laden“.

## Capabilities and Constraints

- Acht Orte: Live (Pult, Ereignisse), Regeln, Szenen, Alerts (Galerie, Editor), Widgets, Material (Medien, Zähler, Listen, Stimme), Kanal (Verbindung, Topfi, Team), Änderungen (Alle, Papierkorb). Dazu die Schnellsuche und eine Kanalübersicht unter `/channels`.
- Was sofort in einen laufenden Stream wirken kann, fragt vorher nach.
- „Änderungen“ mit Verlauf, Papierkorb und Zurückholen; nach dem Löschen bietet die Meldung „Rückgängig“.
- Noch nicht gebaut: gespeicherte Entwürfe (#205).
- Rollen: Besitzer, Manager, Super-Admin. Eingeladene Kanäle sind vorbereitbar, aber erst nach der Autorisierung aktiv.
- Stimme: Google Cloud TTS mit Neural2-Stimmen (Standard `de-DE-Neural2-B`). Ohne Konfiguration läuft der Alert ohne Stimme.
- Medien: bis 50 MB je Datei, 100 Dateien und 500 MB je Kanal.
- Das Repo ist öffentlich. Echte Kanalnamen, Twitch-IDs und Personendaten gehören weder in Beispiele noch in Fixtures oder Screenshots.
- Die Oberfläche ist komplett deutsch, Bezeichner im Code sind englisch.
- Fremde Widgets lassen sich als „Fremde Seite“ über ihre Adresse in eine Szene legen.
- **Offen, ausdrücklich erwünscht:** eigene HTML-/CSS-Widgets als spätere Ergänzung zum Szenen-Editor.

## Brand Commitments

- Der Name ist **Alertwerk** (ein Wort, großes A).
- Die UI-Texte sind deutsch, direkt und im Imperativ („Test senden“, „Regel hinzufügen“). Sie duzen nicht ausdrücklich, kommen aber ohne „Sie“ aus.
- Topfi ist ein Partnerdienst mit eigenem Namen. Alertwerk zeigt nur seinen Status und seine Platzierung, nicht seine Gestaltung.

## Evidence on Hand

- Screenshot-Baselines aller Bereiche in sechs Größen von 360×740 bis 1920×1080. Die E2E-Tests erzeugen sie unter `.gstack/tmp/shots-baseline` (nicht im Repo).
- Die Spec liegt in `docs/designs/alertwerk-spec.md`, die API-Doku unter `docs/api/`.
- Es gibt keine Nutzerzahlen, Testimonials oder Pressestimmen. Erfinde keine.

## Product Principles

1. **Der Stream hat Vorrang.** Was im Overlay passiert, muss vorhersehbar sein. Jede Einstellung zeigt, was sie im Stream bewirkt, über Vorschau, Test senden oder die Ereignisse.
2. **Erklären, was die Regel tut.** Regeln werden als Satz gelesen („Bei Raid: Alert ‚Standard‘. Danach ohne Pause.“), nicht als Formular voller Rohwerte.
3. **Nichts geht still verloren.** Ungespeicherte Änderungen, Konflikte und fehlende Verbindungen sind immer sichtbar.
4. **Ruhige Seiten.** Meldungen, Ladezustände und aufklappende Teile verschieben keinen Inhalt.

## Accessibility & Inclusion

- Alles ist per Tastatur erreichbar, mit sichtbarem Fokus (gelber Umriss, 2 px).
- `prefers-reduced-motion` wird im Dashboard respektiert.
- Kontrast auf dunklem Grund mindestens WCAG AA für Text.
