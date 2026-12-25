// Codes, die der Server in Spur, Verlauf und Aktionen eines Ereignisses ablegt, als Klartext.
// tests/dashboard/event-log.test.tsx gleicht die Liste mit den Serverdateien ab.
import { eventLabels, phaseLabels, reasonLabels } from "../labels";

export const reasonTexts: Record<string, string> = {
  ...eventLabels, // Stream gestartet/beendet tragen die Ereignisart als Grund
  ...reasonLabels,
  // Spur
  follow_wave: "Teil einer Follow-Welle",
  pending_eval_expired: "Prüfung nicht rechtzeitig fertig",
  remote_eval_failed: "Prüfung bei Twitch fehlgeschlagen",
  remote_eval_invalid: "Antwort der Prüfung war ungültig",
  rule_changed_during_evaluation: "Regel wurde während der Prüfung geändert",
  // Aktionen
  ack_deadline_expired: "Keine Bestätigung vom Overlay",
  outcome_unknown: "Ausgang unbekannt",
  overlay_unavailable: "Kein Overlay verbunden",
  fx_exception: "Interner Fehler bei der Aktion",
  chat_unconfigured: "Chat ist nicht eingerichtet",
  chat_auth_unavailable: "Berechtigung für den Chat fehlt",
  reply_unavailable: "Antwort nicht möglich",
  event_payload_invalid: "Ereignisdaten ungültig",
  deadline_exceeded: "Zeit abgelaufen",
  invalid_action: "Aktion ungültig",
  webhook_target_unavailable: "Webhook-Ziel fehlt",
  webhook_policy: "Webhook-Adresse nicht erlaubt",
  counter_name_invalid: "Zählername ungültig",
  counter_deleted: "Zähler wurde gelöscht",
  counter_overflow: "Zähler wäre zu groß",
  amount_unavailable: "Menge fehlt im Ereignis",
  send_unknown: "Versand unklar",
  not_sent: "Nicht gesendet",
  invalid_helix_response: "Antwort von Twitch ungültig",
  obs_failed: "OBS meldet einen Fehler",
  obs_not_configured: "OBS ist nicht eingerichtet",
  obs_unavailable: "OBS nicht erreichbar",
  obs_disconnected: "Verbindung zu OBS getrennt",
  obs_timeout: "OBS hat nicht rechtzeitig geantwortet",
  obs_protocol: "Antwort von OBS unverständlich",
  // Topfi (TOPFI_KNOWN_REASONS)
  disabled: "Topfi ist abgeschaltet",
  not_configured: "Topfi ist nicht eingerichtet",
  unsupported_type: "Topfi kennt diese Ereignisart nicht",
  unsupported_event_type: "Topfi kennt diese Ereignisart nicht",
  too_large: "Für Topfi zu groß",
  simulated: "Nur simuliert",
  stale: "Zu spät für Topfi",
  busy: "Topfi ist beschäftigt",
  after_busy: "Topfi war beschäftigt",
  busy_unknown: "Unklar, ob Topfi frei ist",
  no_widget: "Kein Topfi-Widget offen",
  budget_exhausted: "Topfi-Budget aufgebraucht",
  unclear: "Ausgang bei Topfi unklar",
  unclear_deadline: "Frist abgelaufen, Ausgang unklar",
  status_unclear: "Status bei Topfi unklar",
  origin_changed: "Topfi-Adresse hat sich geändert",
  forbidden: "Von Topfi abgelehnt",
  duplicate: "Schon an Topfi übergeben",
  duplicate_user: "Person war schon dran",
  not_eligible: "Nicht berechtigt",
  invalid: "Topfi hält die Anfrage für ungültig",
  unknown: "Unbekannter Grund",
  topfi_test: "Topfi-Test",
  wrong_channel: "Falscher Kanal",
  channel_mismatch: "Kanal passt nicht",
  widget_mismatch: "Widget passt nicht",
  token_invalid: "Zugang zu Topfi ungültig",
  timeout: "Zeitüberschreitung",
  network_error: "Netzwerkfehler",
  start_timeout: "Topfi hat nicht rechtzeitig begonnen",
  content_check: "Inhaltsprüfung hat abgelehnt",
  generation_failed: "Topfi konnte keinen Text erzeugen",
  voice_failed: "Topfi konnte nicht sprechen",
  widget_lost: "Topfi-Widget getrennt",
  canceled: "Abgebrochen",
  shutdown: "Topfi wurde beendet"
};

export const phaseTexts: Record<string, string> = {
  ...phaseLabels,
  posting: "Wird an Topfi gesendet", status: "Topfi wird gefragt", wait_job: "Wartet auf Topfi", retry: "Neuer Versuch"
};

/** Nur wirklich unbekannte Codes zeigen den Rohwert. */
export function reasonText(value: unknown): string {
  if (typeof value !== "string") return "–";
  if (reasonTexts[value]) return reasonTexts[value];
  const http = /^http_(\d{3})$/u.exec(value);
  if (http) return `Twitch hat abgelehnt (HTTP ${http[1]})`;
  return /^[a-z][a-z0-9_]{0,63}$/u.test(value) ? `Weitere Information (${value})` : "Weitere Information";
}
