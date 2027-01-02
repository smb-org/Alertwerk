/** Grenzen und Typen für die Szenen eines Kanals, für Server und Dashboard. */
import { RULE_EVENT_TYPES, type AlertFrame, type RuleEventType } from "./types";

/** Szenen je Kanal, die erste mitgezählt. */
export const OVERLAY_LIMIT = 20;
export const OVERLAY_NAME_MAX = 40;
/** Breite und Höhe in ganzen Pixeln, dieselben Grenzen wie für `alert_box`. */
export const OVERLAY_SIZE_MIN = 200;
export const OVERLAY_SIZE_MAX = 4_096;

/** Die Formate, unter denen eine Größe zur Wahl steht: Breite und Höhe in Pixeln. */
export const SIZE_PRESETS: Record<string, readonly [number, number]> = {
  "16:9": [1920, 1080], "4:1": [1600, 400], "3:1": [1500, 500], "1:1": [1080, 1080], "9:16": [1080, 1920]
};
/** `preset` einer Größe, die kein Format ist. */
export const CUSTOM_PRESET = "custom";

/** Das Format zu einer Größe, wie es in `alert_box.preset` steht. */
export function presetOf(w: number, h: number): string {
  return Object.entries(SIZE_PRESETS).find(([, size]) => size[0] === w && size[1] === h)?.[0] ?? CUSTOM_PRESET;
}

/** Eine Szene, wie die Routen unter `/overlays` sie nennen. */
export interface OverlayInfo {
  /** `main` für die erste Szene, die weder `record_id` noch `revision` hat. */
  key: string;
  record_id: string | null;
  revision: number | null;
  name: string;
  w: number;
  h: number;
  /** Adresse für OBS; `null`, wenn sich keine bilden lässt, etwa weil die Szene gerade gelöscht wurde. */
  url: string | null;
  /** Zahl der hier eingeschalteten Alerts. */
  alerts: number;
  /** Zahl der Widgets, die hier liegen, eingeblendet oder nicht. */
  widgets: number;
  /** Ob Topfi hier liegt. */
  topfi: boolean;
  /** Zahl der verbundenen Seiten. */
  connected: number;
}

/** Zustand und Platz eines Alerts in einer Szene, in der er liegt. Ohne solche Angabe liegt er dort nicht und spielt dort nicht. */
export interface AlertPlaceInfo {
  overlay: string;
  on: boolean;
  /** In Prozent dieser Szene. `null`, wenn der Alert dort keinen eigenen hat: dann gilt `frame`, sonst links oben in voller Breite. */
  place: Pick<AlertFrame, "x" | "y" | "sw"> | null;
}

/**
 * Eine Zahl, die jemand geändert hat: was er dabei sah und was er will. Steht inzwischen weder das eine noch das andere
 * da, hat jemand anders sie geändert, und die ganze Anfrage scheitert.
 */
export interface FieldChange { from: number; to: number }

/** Nur die geänderten Felder eines Platzes, in Prozent der Szene. Die anderen bleiben, wie sie gespeichert sind. */
export interface PlaceChange { x?: FieldChange; y?: FieldChange; sw?: FieldChange }

/**
 * Ein Alert in `SceneContent`. `placed`: ob er hier liegen soll. Ein neu hinzugefügter ist an, soweit `on` nichts anderes
 * sagt, und liegt am Platz aus `frame`, sonst links oben in voller Breite, soweit kein Feld etwas anderes nennt. `from` zählt
 * dabei nur in der ersten Szene, denn dort ist der Platz `frame`. Neben `placed: false` stehen weder `on` noch ein Platz.
 * Liegt der Alert nicht hier, geht ohne `placed: true` beides nicht. Ohne `on` bleibt der Schalter, wie er ist.
 */
export interface AlertContentChange extends PlaceChange { id: number; record_id: string; placed?: boolean; on?: boolean }

/**
 * Ein Widget in `SceneContent`. `placed`: ob es hier liegen soll. Ein neu hinzugefügtes liegt auf `DEFAULT_WIDGET_PLACE`,
 * soweit kein Feld etwas anderes nennt; `from` zählt dann nicht. `shown`: ob es hier eingeblendet sein soll.
 * `"auto"` geht nur mit `placed: true`: Ein hinzugefügtes wird eingeblendet, wenn es am Ende des Speicherns geht; fehlt der
 * Chat oder hat es nichts zu zeigen, bleibt es aus und alles andere gilt. Lag es schon hier, bleibt sein Auge, wie es ist.
 * `content` und `address` gelten in allen Szenen und gehen nur, wenn das Widget hier liegt oder mit `placed: true` kommt.
 */
export interface WidgetContentChange extends PlaceChange {
  id: number;
  record_id: string;
  placed?: boolean;
  shown?: boolean | "auto";
  /** `from`: der `content_print`, den der Sender sah. `settings` ersetzt die Einstellungen als Ganzes. */
  content?: { from: string; name?: string; settings?: Record<string, unknown> };
  /** Nur bei einer fremden Seite. `from_revision`: die `address_revision`, die der Sender sah. */
  address?: { to: string; from_revision: number | null };
}

/**
 * Topfi in `SceneContent`. `placed: true` mit `from`, dem Schlüssel der Szene, in der der Sender Topfi sah: Er soll hier
 * liegen. Liegt er noch dort, zieht er um, und die Platzfelder gelten wie sonst; liegt er schon hier, ist nichts zu
 * verlegen. Liegt er weder hier noch dort, ist das ein Konflikt. Beide Angaben gehen nur zusammen.
 */
export interface TopfiContentChange extends PlaceChange { placed?: true; from?: string }

/** So viele Regeln nimmt ein `SceneContent`. */
export const SCENE_RULE_LIMIT = 10;

export type SceneRuleType = Exclude<RuleEventType, "channel.chat.message" | "alertwerk.test">;

/** Die Regelarten, die mit einer Szene entstehen können: keine davon braucht den Chat-Platz. */
export const SCENE_RULE_TYPES: readonly SceneRuleType[] = RULE_EVENT_TYPES.filter((type): type is SceneRuleType =>
  type !== "channel.chat.message" && type !== "alertwerk.test");

/**
 * Eine Regel, die mit der Szene entsteht: ohne Bedingung, eingeschaltet, mit genau diesem Alert, am Ende ihrer Art vor „Sonst“.
 * Der Alert muss nach dem Auftrag in der Szene liegen und dort an sein. `record_id` vergibt der Sender, eine UUID in
 * Kleinbuchstaben, und nennt sie bei jedem Versuch wieder: Gibt es die Regel mit dieser Art und diesem Alert schon, ist
 * nichts zu tun. Hat sie eine andere Art oder nicht diesen Alert, oder wurde sie gelöscht, ist das ein Konflikt.
 */
export interface SceneRule { record_id: string; event_type: SceneRuleType; name: string; alert: { id: number; record_id: string } }

/** Körper von `PUT /overlays/:key/content`: alle Änderungen an einer Szene, mindestens eine. Es gelten alle oder keine. */
export interface SceneContent {
  size?: { from: { w: number; h: number }; to: { w: number; h: number } };
  alerts?: AlertContentChange[];
  widgets?: WidgetContentChange[];
  /** Ohne `placed` nur, wenn Topfi in dieser Szene liegt. */
  topfi?: TopfiContentChange;
  /** Höchstens `SCENE_RULE_LIMIT`. */
  rules?: SceneRule[];
}

/**
 * Antwort von `PUT /overlays/:key/content` (`200`), wenn im Auftrag ein `shown: "auto"` steht; ohne ist sie `204` ohne Körper.
 * `not_shown`: was deshalb aus blieb.
 */
export interface SceneContentResult {
  not_shown: Array<{ id: number; record_id: string; reason: "chat_unavailable" | "widget_empty" }>;
}

/** Antwort von `PUT /overlays/:key/content`, wenn nichts gespeichert wurde. Mit `kind` geht es um dieses eine Element. */
export interface SceneContentFailure {
  error: string;
  kind?: "alert" | "widget" | "topfi" | "rule";
  /** Nur für Alert und Widget. */
  id?: number;
  /** Bei einer Regel die aus dem Auftrag, bei `record_identity_conflict` zu Alert und Widget die gespeicherte. */
  record_id?: string;
  /** Nur bei `revision_conflict` zum Inhalt oder zur Adresse eines Widgets; ohne `part` geht es um den Platz. */
  part?: "content" | "address";
  /** Nur bei `validation_failed`. */
  fields?: Array<{ field: string; code: string }>;
}
