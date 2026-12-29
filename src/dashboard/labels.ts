import { EVENT_TYPES, RULE_EVENT_TYPES, type EventType, type RuleEventType } from "../shared/types";
import { fieldsForEvent, fieldsForRuleEvent, type FieldDescriptor } from "../shared/catalog";

export const eventLabels: Record<string, string> = {
  "channel.raid": "Raid", "channel.follow": "Neuer Follower", "stream.online": "Stream gestartet",
  "stream.offline": "Stream beendet", "channel.subscribe": "Neuer Sub", "alertwerk.sub": "Sub",
  "channel.subscription.gift": "Verschenkte Subs", "channel.subscription.message": "Resub",
  "channel.cheer": "Cheer", "channel.bits.use": "Bits",
  "channel.channel_points_custom_reward_redemption.add": "Kanalpunkte",
  "channel.shoutout.create": "Shoutout gestartet", "channel.shoutout.receive": "Shoutout erhalten",
  "channel.hype_train.begin": "Hype Train gestartet", "channel.hype_train.progress": "Hype Train läuft",
  "channel.hype_train.end": "Hype Train beendet", "channel.chat.message": "Chatnachricht",
  "channel.chat.message_delete": "Gelöschte Chatnachrichten", "channel.chat.clear_user_messages": "Timeouts und Banns im Chat",
  "alertwerk.test": "Test", "alertwerk.follow_wave": "Follow-Welle"
};

export const actionLabels: Record<string, string> = {
  alert: "Alert abspielen", topfi: "Topfi-Delegation", chat_reply: "Chat-Antwort", ignore: "Ignorieren",
  webhook: "Webhook senden", obs_scene: "OBS-Szene wechseln", counter: "Zähler anpassen", tts: "Sprachausgabe"
};

export const statusLabels: Record<string, string> = {
  queued: "In Warteschlange", playing: "Wird abgespielt", pending_eval: "Wird geprüft", done: "Abgeschlossen",
  expired: "Abgelaufen", failed: "Fehlgeschlagen", ignored: "Ignoriert", cooldown: "Cooldown aktiv",
  delegating: "Wird übergeben", delegated: "Übergeben", active: "Aktiv", enabled: "Aktiv", unknown: "Unbekannt"
};

export const roleLabels: Record<string, string> = { owner: "Besitzer", manager: "Manager", admin: "Super-Admin" };

export const actionStateLabels: Record<string, string> = {
  pending: "Ausstehend", running: "Läuft", done: "Erledigt", failed: "Fehlgeschlagen", unknown: "Unbekannt",
  skipped: "Übersprungen"
};

export const phaseLabels: Record<string, string> = { prep: "Vorbereitung", sent: "Gestartet", stopping: "Wird beendet" };

export const reasonLabels: Record<string, string> = {
  no_rule: "Keine passende Regel", no_fallback: "Kein Rückfall-Alert verfügbar", blocked: "Durch Sperrliste blockiert",
  cooldown: "Cooldown aktiv", pending_eval: "Prüfung ausstehend", remote_eval_expired: "Prüfung abgelaufen",
  policy: "Durch Richtlinie blockiert", unavailable: "Nicht verfügbar", unconfigured: "Nicht konfiguriert",
  announcement_unavailable: "Ansage nicht verfügbar", message_unavailable: "Nachricht nicht verfügbar",
  malformed_event: "Ereignisdaten ungültig", gift_recipient: "Geschenk-Empfänger", platform_gift: "Twitch-Geschenk", anonymous_gift: "Anonymes Geschenk",
  alert_test: "Alert-Test", merged_user: "Mitgliedschaftsereignisse zusammengeführt", replay: "Wiedergabe",
  not_authorized: "Twitch muss neu autorisiert werden.", replay_scene_unavailable: "Keine gespeicherte Szene vorhanden",
  replay_blocked: "Durch Sperrliste oder Sperrbegriffe blockiert", replay_rate_limited: "Zu viele Wiedergaben. Bitte warte eine Minute.",
  replay_queue_full: "Die Wiedergabe-Warteschlange ist voll.", replay_event_not_found: "Ereignis nicht mehr verfügbar"
};

export const outcomeLabels: Record<string, string> = {
  miss: "Trifft nicht zu", matched: "Passt", cooldown: "Cooldown aktiv", pending: "Prüfung ausstehend",
  not_checked: "Nicht geprüft"
};

export const operatorLabels: Record<string, string> = {
  eq: "ist", neq: "ist nicht", gte: "mindestens", lte: "höchstens", between: "zwischen", in: "ist einer von",
  nin: "ist keiner von", contains: "enthält", in_list: "ist in Liste", not_in_list: "ist nicht in Liste",
  personal_media: "Video je Person"
};

export const enumValueLabels: Record<string, string> = {
  tier: "Höhere Stufe", prime: "Prime zu bezahlt", gift: "Geschenk zu bezahlt",
  new: "neu", renewal: "verlängert",
  "1000": "Stufe 1", "2000": "Stufe 2", "3000": "Stufe 3",
  vip: "VIP", mod: "Moderator", sub: "Abonnent", follower: "Follower",
  live: "Live", cheer: "Cheer", power_up: "Power-up", custom_power_up: "Eigenes Power-up",
  message_effect: "Nachrichteneffekt", celebration: "Feier", gigantify_an_emote: "Riesen-Emote",
  text: "Text", cheermote: "Cheermote", emote: "Emote",
  unfulfilled: "Offen", fulfilled: "Erfüllt", canceled: "Abgebrochen", unknown: "Unbekannt",
  treasure: "Schatz", golden_kappa: "Golden Kappa", mythic: "Mythisch", regular: "Normal",
  bits: "Bits", subscription: "Abo", other: "Sonstiges",
  static: "Standbild", animated: "Animiert", channel_points_highlighted: "Hervorgehoben (Kanalpunkte)",
  channel_points_sub_only: "Sub-Modus (Kanalpunkte)", power_ups_message_effect: "Nachrichteneffekt (Power-up)",
  power_ups_gigantified_emote: "Riesen-Emote (Power-up)"
};

export const catalog: Record<EventType | RuleEventType, FieldDescriptor[]> = Object.fromEntries([
  ...EVENT_TYPES.map((type) => [type, fieldsForEvent(type)] as const),
  ...RULE_EVENT_TYPES.map((type) => [type, fieldsForRuleEvent(type)] as const)
].map(([type, fields]) => [
  type, fields.filter((field) => field.source !== "remote" ||
    type === "alertwerk.sub" && ["ctx.upgrade", "ctx.upgrade_kind", "ctx.previous_tier", "ctx.duration_months"]
      .includes(field.field))
])) as Record<EventType | RuleEventType, FieldDescriptor[]>;
