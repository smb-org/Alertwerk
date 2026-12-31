import { ApiError, displayError } from "../data/api";

/** Codes der Szenen; auch die Widgets nennen die, die sie betreffen. */
export const sceneMessages = {
  overlay_limit: "Ein Kanal kann höchstens 20 Szenen haben. Nichts wurde geändert.",
  overlay_not_found: "Diese Szene gibt es nicht mehr.",
  overlay_required: "Die erste Szene lässt sich nicht löschen.",
  topfi_inside: "Topfi liegt in dieser Szene. Lege Topfi zuerst in eine andere.",
  topfi_busy: "Topfi spricht gerade. Versuch es gleich noch einmal.",
  alert_not_placed: "Der Alert liegt nicht in dieser Szene.",
  widget_not_placed: "Das Widget liegt nicht in dieser Szene.",
  widget_place_limit: "Ein Widget kann höchstens in 20 Szenen liegen.",
  document_too_large: "Dieser Alert ist zu groß, um ihn zu verschieben. Entferne im Editor Ebenen."
};

// Fehlercodes der Routen für Verbindung, Topfi, Team und Verwaltung; alle übrigen kennt `displayError`.
const messages: Record<string, string> = {
  invalid_request: "Die Anfrage wurde abgelehnt. Lade die Seite neu und versuche es erneut.",
  invalid_json: "Die Anfrage war nicht lesbar.",
  body_too_large: "Die Datei ist zu groß.",
  channel_not_active: "Der Kanal ist nicht aktiv: noch nicht autorisiert oder gesperrt.",
  channel_not_found: "Der Kanal wurde nicht gefunden.",
  channel_not_activated: "Der Kanal ist noch nicht eingerichtet.",
  channel_unavailable: "Der Kanal ist gerade nicht erreichbar. Versuche es gleich noch einmal.",
  directory_unavailable: "Die Kanalliste ist gerade nicht erreichbar. Versuche es gleich noch einmal.",
  session_signing_unavailable: "Die Anmeldung ist auf dem Server nicht eingerichtet.",
  admin_auth_unavailable: "Die Verwaltung ist auf dem Server nicht eingerichtet.",
  link_signing_unavailable: "Der Server kann gerade keine Adressen ausstellen.",
  eventsub_unavailable: "Die Twitch-Ereignisse sind auf diesem Server nicht eingerichtet.",
  eventsub_reconcile_failed: "Der Abgleich mit Twitch ist gescheitert. Versuche es gleich noch einmal.",
  eventsub_reconcile_superseded: "Ein neuerer Abgleich läuft schon.",
  helix_unavailable: "Twitch ist gerade nicht erreichbar. Versuch es gleich noch einmal.",
  invalid_helix_response: "Twitch ist gerade nicht erreichbar. Versuch es gleich noch einmal.",
  invalid_login: "Ungültiger Login.",
  user_not_found: "Ein Twitch-Konto wurde nicht gefunden.",
  member_not_found: "Das Mitglied wurde nicht gefunden.",
  member_exists: "Diese Person ist schon im Team.",
  invalid_topfi_secret: "Die Zugangsdaten sind unvollständig oder ungültig.",
  topfi_origin_not_allowed: "Diese Adresse ist für Topfi nicht freigegeben.",
  token_encryption_not_configured: "Der Server kann Zugangsdaten nicht verschlüsseln.",
  topfi_configuration_changed: "Die Zugangsdaten wurden gerade anderswo geändert. Versuche es erneut.",
  topfi_secret_unavailable: "Die Zugangsdaten ließen sich nicht ändern. Versuche es erneut.",
  topfi_not_configured: "Speichere zuerst die Zugangsdaten.",
  topfi_disabled: "Die Delegation ist aus. Schalte sie ein und speichere.",
  alert_not_found: "Für den Test braucht es mindestens einen Alert.",
  invalid_topfi_test: "Die Testanfrage war ungültig.",
  invalid_topfi_check: "Die Prüfanfrage war ungültig.",
  topfi_test_unavailable: "Der Test ist gerade nicht möglich.",
  topfi_check_unavailable: "Die Prüfung ist gerade nicht möglich.",
  event_not_found: "Der Testauftrag wurde nicht gefunden.",
  rate_limited: "Zu viele Prüfungen. Bitte warte eine Minute.",
  active_channel_limit: "Es sind schon so viele Kanäle aktiv wie möglich.",
  invalid_suspension_body: "Die Anfrage zum Sperren war ungültig.",
  invalid_suspended_state: "Die Anfrage zum Sperren war ungültig.",
  channel_exists: "Der Kanal ist schon angelegt.",
  channel_busy: "Gerade laufen oder warten Alerts. Nichts wurde geändert. Versuche es, sobald die Warteschlange leer ist.",
  ...sceneMessages,
  invalid_export: "Die Datei ist kein Alertwerk-Export.",
  unsupported_format: "Die Datei ist kein Alertwerk-Export.",
  unsupported_version: "Die Datei stammt aus einer Version, die dieser Server nicht lesen kann."
};

export function channelError(error: unknown): string {
  if (error instanceof ApiError) {
    if (Object.hasOwn(messages, error.code)) return messages[error.code]!;
    const field = error.data?.fields?.[0];
    if (field?.field === "timezone") return "Diese Zeitzone kennt der Server nicht.";
    if (field?.field === "follow_wave") return "Die Werte der Follow-Welle liegen außerhalb des erlaubten Bereichs.";
  }
  return displayError(error);
}
