// Was die Schnellsuche findet, als reine Funktion aus den geladenen Daten.
import { RULE_EVENT_TYPES, type Rule, type RuleEventType } from "../../shared/types";
import { eventLine, type GlyphName } from "../event-log/icons";
import { MAIN_SCENE } from "../scenes/scene-places";
import type { IconName } from "../shell/icons";
import type { JumpTarget } from "../shell/jump";
import { places } from "../shell/views";
import { familyOf, lineColor, lineName } from "../rules/rule-line";
import { shownListName } from "../sections/list-name";

export interface SearchData {
  rules?: Rule[];
  alerts?: Array<{ id: number; name: string }>;
  media?: Array<{ id: number; name: string; kind: string }>;
  trashed?: boolean;
  counters?: Array<{ name: string; label: string; value: number }>;
  lists?: Array<{ id: number; name: string; system?: boolean }>;
}

export interface Entry {
  key: string;
  group: string;
  label: string;
  hint?: string;
  /** Wird mit durchsucht, aber nicht gezeigt. */
  words?: string;
  /** Zeichen einer Ereignislinie oder des Rahmens. */
  glyph?: GlyphName;
  icon?: IconName;
  color?: string;
  target: JumpTarget;
}

const mediaIcons: Record<string, IconName> = { audio: "volume", image: "image", video: "video" };

function settings(trashed: boolean): Entry[] {
  const connection = "#panel-connection";
  const list: Array<[string, IconName, string, JumpTarget, string]> = [
    ["Test senden", "live", "Testpult", { kind: "view", view: "desk", anchor: "#lv-desk-title" },
      `testen Testereignis ${RULE_EVENT_TYPES.map(lineName).join(" ")}`],
    ["Geschenk-Filter", "lock", "Listen", { kind: "view", view: "lists", anchor: "[data-gifts-open]", click: true },
      "Gift anonym verschenkte Subs ignorieren"],
    ["Szenengröße und Hintergrund", "scenes", "Szenen", { kind: "scene", scene: MAIN_SCENE }, "Format Auflösung Platzierung"],
    ["Standardstimme", "mic", "Stimme", { kind: "view", view: "voice" }, "Sprachausgabe TTS vorlesen"],
    ["OBS-Browserquellen", "obs", "Verbindung", { kind: "view", view: "connection", anchor: `${connection} .ch-columns > :nth-child(1) h2` },
      "Overlay URL Adresse Goal"],
    ["Twitch-Verbindung und Abos", "plug", "Verbindung",
      { kind: "view", view: "connection", anchor: `${connection} .ch-columns > :nth-child(2) h2` }, "autorisieren EventSub abgleichen Status"],
    ["Warteschlange und Chat-Grenze", "sliders", "Verbindung", { kind: "view", view: "connection", anchor: "[data-limits-card] h2" },
      "Grenzen Limit Zeitzone Follow-Welle Schwelle Zeitfenster"],
    ["Alerts an Topfi übergeben", "topfi", "Topfi", { kind: "view", view: "topfi" }, "Delegation Untertitel"],
    ["Topfi-Zugangsdaten", "topfi", "Topfi", { kind: "view", view: "topfi", anchor: "[data-topfi-secrets] summary", click: true },
      "Token Schlüssel Secret"]
  ];
  if (trashed) list.push(["Papierkorb", "material", "Medien",
    { kind: "view", view: "media", anchor: "#media-trash-heading" }, "gelöschte Medien zurückholen wiederherstellen"]);
  return list.map(([label, icon, hint, target, words]) =>
    ({ key: `set:${label}`, group: "Einstellungen", label, icon, hint, words, target }));
}

export function buildEntries(data: SearchData, admin: boolean): Entry[] {
  // Die Testlinie sieht wie auf dem Linienplan nur ein Admin.
  const visible = (type: RuleEventType) => admin || type !== "alertwerk.test";
  const rules = (data.rules ?? []).filter((rule) => visible(rule.event_type));
  const usedBy = new Map<number, Rule>();
  for (const rule of rules) {
    for (const action of [...rule.always_actions, ...rule.choices.flatMap((choice) => choice.actions)]) {
      const id = action.type === "alert" ? action.alert_id : action.type === "topfi" ? action.fallback_alert_id : undefined;
      if (typeof id === "number" && !usedBy.has(id)) usedBy.set(id, rule);
    }
  }
  const line = (type: RuleEventType) => ({ glyph: eventLine(type), color: lineColor(type) });
  return [
    ...places.flatMap((place) => place.views.map((view): Entry => ({
      key: `view:${view.id}`, group: "Seiten", icon: place.id,
      label: view.id === "rules" ? "Linienplan" : view.label,
      ...(place.label === view.label ? {} : { hint: place.label }),
      target: view.id === "rules" ? { kind: "plan" } : { kind: "view", view: view.id }
    }))),
    ...RULE_EVENT_TYPES.filter(visible).map((type): Entry => ({
      key: `line:${type}`, group: "Linien", label: lineName(type), words: familyOf(type).label, ...line(type),
      target: { kind: "line", eventType: type }
    })),
    ...rules.map((rule): Entry => ({
      key: `rule:${String(rule.id)}`, group: "Regeln", label: rule.name, ...line(rule.event_type),
      hint: rule.enabled ? lineName(rule.event_type) : `${lineName(rule.event_type)}, aus`,
      target: { kind: "rule", ruleId: rule.id }
    })),
    ...(data.alerts ?? []).map((alert): Entry => {
      const rule = usedBy.get(alert.id);
      return { key: `alert:${String(alert.id)}`, group: "Alerts", label: alert.name,
        ...(rule ? { ...line(rule.event_type), hint: lineName(rule.event_type) } : { icon: "alerts" as const }),
        target: { kind: "alert", alertId: alert.id } };
    }),
    ...(data.media ?? []).map((item): Entry => ({
      key: `media:${String(item.id)}`, group: "Medien", label: item.name, icon: mediaIcons[item.kind] ?? "material",
      target: { kind: "media", mediaId: item.id }
    })),
    ...(data.counters ?? []).map((counter): Entry => ({
      key: `counter:${counter.name}`, group: "Zähler", label: counter.label, words: counter.name, icon: "counter",
      hint: new Intl.NumberFormat("de-DE").format(counter.value), target: { kind: "counter", name: counter.name }
    })),
    ...(data.lists ?? []).map((item): Entry => ({
      key: `list:${String(item.id)}`, group: "Listen", label: shownListName(item.name), icon: item.system ? "lock" : "list",
      ...(item.system ? { words: "Sperrbegriffe blockieren" } : {}), target: { kind: "list", listId: item.id }
    })),
    ...settings(Boolean(data.trashed))
  ];
}

/** Alle Wörter müssen vorkommen. Je Gruppe höchstens 8 Treffer, bleibt nur eine Gruppe, bis zu 60. */
export function findEntries(entries: readonly Entry[], query: string): { hits: Entry[]; total: number } {
  const needle = query.trim().toLocaleLowerCase("de-DE");
  // Ohne Eingabe nur die Wege, dafür vollständig.
  if (!needle) {
    const start = entries.filter((entry) => entry.group === "Seiten" || entry.group === "Linien");
    return { hits: start, total: start.length };
  }
  const words = needle.split(/\s+/u).filter(Boolean);
  const found = entries.filter((entry) => {
    const text = `${entry.label} ${entry.hint ?? ""} ${entry.group} ${entry.words ?? ""}`.toLocaleLowerCase("de-DE");
    return words.every((word) => text.includes(word));
  });
  const per = new Set(found.map((entry) => entry.group)).size > 1 ? 8 : 60;
  // Treffer im Namen stehen in ihrer Gruppe oben, sonst fielen sie hinter die Grenze.
  const inName = (entry: Entry) => entry.label.toLocaleLowerCase("de-DE").includes(needle) ? 0 : 1;
  const groups = new Map<string, Entry[]>();
  for (const entry of found) groups.set(entry.group, [...groups.get(entry.group) ?? [], entry]);
  const hits = [...groups.values()].flatMap((group) => group.sort((a, b) => inName(a) - inName(b)).slice(0, per));
  return { hits: hits.slice(0, 60), total: found.length };
}
