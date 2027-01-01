import type { TextRange } from "./inserted-text";
import type { LayerFx, ShapeFx, TextFx } from "./effects";
import type { MediaTrim } from "./media-trim";

export const EVENT_TYPES = [
  "channel.raid",
  "channel.follow",
  "stream.online",
  "stream.offline",
  "channel.subscribe",
  "channel.subscription.gift",
  "channel.subscription.message",
  "channel.cheer",
  "channel.bits.use",
  "channel.channel_points_custom_reward_redemption.add",
  "channel.shoutout.create",
  "channel.shoutout.receive",
  "channel.hype_train.begin",
  "channel.hype_train.progress",
  "channel.hype_train.end",
  "channel.chat.message",
  "alertwerk.test",
  "alertwerk.follow_wave"
] as const;

export type EventType = typeof EVENT_TYPES[number];

export const RULE_EVENT_TYPES = [
  "channel.raid", "channel.follow", "alertwerk.sub", "channel.subscription.gift", "channel.cheer",
  "channel.bits.use", "channel.channel_points_custom_reward_redemption.add", "channel.shoutout.create",
  "channel.shoutout.receive", "channel.hype_train.begin", "channel.hype_train.progress", "channel.hype_train.end",
  "channel.chat.message", "alertwerk.test", "alertwerk.follow_wave"
] as const;

export type RuleEventType = typeof RULE_EVENT_TYPES[number];

/** Zeichen im Namen einer Regel. */
export const RULE_NAME_MAX = 80;

export function ruleEventTypeFor(type: EventType): RuleEventType | null {
  if (type === "channel.subscribe" || type === "channel.subscription.message") return "alertwerk.sub";
  if (type === "stream.online" || type === "stream.offline") return null;
  return type as RuleEventType;
}

export type EventStatus =
  | "pending_eval"
  | "queued"
  | "playing"
  | "done"
  | "failed"
  | "expired"
  | "ignored"
  | "cooldown"
  | "delegating"
  | "delegated";

export type CooldownScope = "rule" | "user";
export type FieldType = "id" | "text" | "int" | "enum" | "bool" | "time";
export type ConditionOperator =
  | "eq" | "neq" | "gte" | "lte" | "between" | "in" | "nin" | "contains"
  | "in_list" | "not_in_list"
  /** Tabelle „Video je Person“ (src/shared/personal-media.ts). */
  | "personal_media";

export interface RuleCondition {
  field: string;
  op: ConditionOperator;
  value: unknown;
}

export interface RuleConditions {
  v: 1;
  all: RuleCondition[];
}

export type RuleAction =
  | { type: "alert"; alert_id: number }
  | { type: "topfi"; fallback_alert_id: number; after_busy?: "fallback" | "retopfi" }
  | { type: "chat_reply"; mode: "fixed"; text: string; reply_to_trigger?: boolean }
  | { type: "chat_reply"; mode: "claude"; prompt: string; fallback_text?: string; max_chars?: number; reply_to_trigger?: boolean }
  | { type: "webhook"; target_id: string; template: string }
  | { type: "obs_scene"; scene: string; return_scene?: string; return_after_ms?: number }
  | { type: "counter"; counter: string; delta: number | "{amount}" }
  | { type: "ignore"; count_as: string | null };

export interface RuleChoice {
  weight_pct: number;
  actions: RuleAction[];
}

export interface Rule {
  id: number;
  record_id?: string;
  event_type: RuleEventType;
  position: number;
  enabled: boolean;
  name: string;
  conditions: RuleConditions;
  text_override: string | null;
  cooldown_s: number;
  cooldown_scope: CooldownScope;
  priority: 0 | 1;
  is_fallback: boolean;
  is_legacy_fallback?: boolean;
  include_gifts: boolean;
  always_actions: RuleAction[];
  choices: RuleChoice[];
  needs_remote: boolean;
  tts_user_text: boolean | null;
  updated_at: number;
  revision: number;
  /** A restored rule for chat that is off: `pending` until the channel has its slot, `failed` if it got none. Only the server sets it. */
  activation?: "pending" | "failed" | null;
}

export interface CtxSnapshot {
  blocked?: boolean;
  chat_echo_guarded?: boolean;
  local_time?: { time: string; day: number };
  is_live?: boolean;
  first_sub?: boolean;
  account_age_days?: number | null;
  event_rate?: number;
  combo?: { any: number; same_user: number; by_minutes?: Record<string, { any: number; same_user: number }> };
  raid_count?: number;
  role?: Array<"vip" | "mod" | "sub" | "follower">;
  category_id?: string | null;
  category_name?: string | null;
  same_game?: boolean;
  session_count?: number;
  session_amount?: number;
}

export interface TestEventOptions {
  run_fx?: boolean;
  force_choice?: number;
  force_rule_id?: number;
}

/** Videos der Person eines Ereignisses, deren Regel eine Personentabelle hat (docs/designs/persoenliche-videos.md). */
export interface PersonalMediaPlan {
  user_id: string;
  media_ids: number[];
  preload?: number;
  choice?: { alert_id: number; layer_id: string; media_id: number };
}

export interface EventPlanSnapshot {
  rule_id: number | null;
  choice_index: number | null;
  draw?: number;
  ctx: CtxSnapshot;
  actions: Array<RuleAction & { i?: number; source?: "always" | "choice"; state?: "pending" | "running" | "done" | "failed" | "unknown" | "skipped" }>;
  text_override: string | null;
  force_choice?: number;
  personal_media?: PersonalMediaPlan;
  topfi?: { job_id: string | null; latest_end_at: number | null; last_reason?: string | null };
}

export interface IngestOptions {
  isTest?: boolean;
  forceChoice?: number;
  forceRuleId?: number;
  forceRuleRecordId?: string;
  forceRuleRevision?: number;
  forcePersonId?: string;
  forceAlertId?: number;
  forceAlertRecordId?: string;
  forceMediaId?: number;
  runFx?: boolean;
  fields?: Record<string, unknown>;
}

export type RenderState = "normal" | "neutral";
export type LayerFit = "cover" | "contain";
export type AnimationType = "none" | "fade" | "slide" | "scale";
export type SlideFrom = "left" | "right" | "top" | "bottom";

export interface LayerAnimation {
  type: AnimationType;
  from?: SlideFrom;
  delay_ms: number;
  duration_ms: number;
}

export interface LayerBase {
  id: string;
  type: "video" | "image" | "text" | "avatar" | "speaking" | "shape";
  name: string;
  x: number;
  y: number;
  w: number;
  h: number;
  z: number;
  opacity: number;
  enter: LayerAnimation;
  exit: LayerAnimation;
  states: RenderState[];
  /** Absent: the layer starts with the scene. Never on the speaking layer. */
  start?: "after_voice";
  /** Absent: the layer stays to the end of the scene. Never on the speaking layer, never together with `start`. */
  end?: "with_voice";
  /** Editor only: layers with the same name belong together. Never part of the scene. */
  group?: string;
}

export interface VideoLayer extends LayerBase {
  type: "video";
  media_id: number;
  audio: boolean;
  loop: boolean;
  fit: LayerFit;
  media_list?: { ids: number[] };
}

export interface ImageLayer extends LayerBase {
  type: "image";
  media_id: number;
  fit: LayerFit;
  media_list?: { ids: number[] };
}

export interface TextLayer extends LayerBase {
  type: "text";
  fx?: TextFx;
  text: string;
  role: "main" | null;
  font: string;
  weight: number;
  size_pct: number;
  color: string;
  /** Farbe für das, was Platzhalter einsetzen, außer Nachricht und KI-Text. Ohne das Feld gilt überall `color`. */
  value_color?: string;
  stroke: { color: string; width_pct: number } | null;
  shadow: { color: string; blur_pct: number; dx_pct: number; dy_pct: number } | null;
  align: "left" | "center" | "right";
  valign: "top" | "middle" | "bottom";
  max_lines: number;
  bg: { color: string; radius_pct: number; pad_pct: number } | null;
}

export interface AvatarLayer extends LayerBase {
  type: "avatar";
  shape: "square" | "circle" | "rounded";
  fit: LayerFit;
  ring?: { color: string; width_pct: number } | null;
}

export interface ShapeLayer extends LayerBase {
  type: "shape";
  fx?: ShapeFx;
  shape: "rect" | "rounded" | "pill" | "circle";
  radius_pct?: number;
  fill: { color: string } | { gradient: { from: string; to: string; angle: number } } | null;
  border: { color: string; width_pct: number } | null;
  glow: { color: string; blur_pct: number; spread_pct: number } | null;
}

export interface SpeakingLayer extends LayerBase {
  type: "speaking";
  /** It only shows during the voice, so it has no order. */
  start?: never;
  end?: never;
  style: "bars" | "pulse" | "ring";
  color: string;
}

export type CompositionLayer = VideoLayer | ImageLayer | TextLayer | AvatarLayer | SpeakingLayer | ShapeLayer;

/** Stelle eines gesprochenen Teils zum Video: davor, dazu, danach. */
export type VoicePosition = "before" | "with" | "after";

/** Ohne das Feld starten Stimme und Video wie bisher. */
export interface VoiceOrder {
  announcement: VoicePosition;
  message: VoicePosition;
}

export interface AlertDocument {
  v: 2;
  volume: number;
  sound_media_id: number | null;
  ai: { enabled: boolean; prompt: string };
  tts: { enabled: boolean; provider: "google"; voice: string; read_user_text: boolean; text?: string | null; order?: VoiceOrder };
  frame?: AlertFrame;
  duration: { mode: "media" | "fixed"; min_ms: number; max_ms: number; exact?: true };
  layers: CompositionLayer[];
}

export interface AlertFrame {
  w: number;
  h: number;
  x: number;
  y: number;
  sw: number;
}

export interface CanvasSize {
  w: number;
  h: number;
}

export interface ScenePlace {
  scene: CanvasSize;
  x: number;
  y: number;
  sw: number;
}

export interface EventRenderContext {
  type: EventType | string;
  placeholders?: Record<string, string | number | null | undefined>;
  avatarUrl?: string | null;
  blocked?: boolean;
  isAnonymous?: boolean;
}

export interface ResolvedLayer {
  id: string;
  type: CompositionLayer["type"];
  x: number;
  y: number;
  w: number;
  h: number;
  z: number;
  opacity: number;
  enter: LayerAnimation;
  exit: LayerAnimation;
  start?: LayerBase["start"];
  end?: LayerBase["end"];
  fx?: LayerFx;
  fit?: LayerFit;
  /** `trim` only on a video layer, and only in the scene for an overlay page that can trim. */
  /** `volume` only for a video that was set quieter than its file; missing means 1. */
  media?: { url: string; kind: "image" | "video"; trim?: MediaTrim; volume?: number } | null;
  text?: string;
  /** Eingesetzte Werte in `text` mit eigener Farbe. Ältere Overlay-Seiten lesen das Feld nicht und zeigen `text` einfarbig. */
  inserted?: { color: string; ranges: TextRange[] };
  style?: Pick<TextLayer, "font" | "weight" | "size_pct" | "color" | "stroke" | "shadow" | "align" | "valign" | "max_lines" | "bg">;
  avatar_url?: string;
  shape?: AvatarLayer["shape"] | ShapeLayer["shape"];
  radius_pct?: number;
  fill?: ShapeLayer["fill"];
  border?: ShapeLayer["border"];
  glow?: ShapeLayer["glow"];
  ring?: AvatarLayer["ring"];
  audio?: boolean;
  loop?: boolean;
  speaking?: { style: SpeakingLayer["style"]; color: string };
}

export interface ResolvedScene {
  canvas: CanvasSize;
  place?: ScenePlace;
  state: RenderState;
  visual_ms: number;
  visible_ms: number;
  volume: number;
  sound: { url: string; ms?: number } | null;
  tts: { url: string; start_ms: number; ms: number } | null;
  layers: ResolvedLayer[];
  start_wait_ms?: number;
  /** Scene time at which sound and speech end at the latest; only for a start reserve outside the exact duration. */
  audio_end_ms?: number;
  /** Exact duration whose deciding clip may end before `visual_ms`, because the end of the file is not known. */
  end_uncertain?: true;
  /**
   * Only with `end_uncertain`: the layers by which the visible phase may end early, and how long it lasts at least.
   * Without it the overlay never ends early.
   */
  early_end?: SceneEarlyEnd;
  /** Only for a scene with layers that start after the voice or end with it. */
  after_voice?: SceneAfterVoice;
  /**
   * Nur mit gesprochenen Teilen nach `tts.order`, `parts` in Abspielreihenfolge. Dann fehlen `after_voice`,
   * `end_uncertain` und `early_end`, die Ebenen „des Videos“ haben keinen Anker, und `tts` trägt den ersten Teil.
   */
  voice_order?: { parts: SceneVoicePart[]; plan: SceneVoicePlan };
}

export interface SceneVoicePart {
  url: string;
  ms: number;
  at: VoicePosition;
}

/** Geplanter Ablauf der Sprachteile, Zeiten ab Start der Uhr. */
export interface SceneVoicePlan {
  /** Start des ersten Teils. */
  first_ms: number;
  /** So lange wartet der erste Teil auf den festen Sound. */
  sound_wait_ms: number;
  /** Wartezeit bei Störungen. */
  wait_ms: number;
  /** Letzte Stelle, die für diese Zustellung möglich ist, auch wenn dort nichts gesprochen wird. */
  last_at: VoicePosition;
  min_visible_ms: number;
  /** Länge der Ebenen, die nach der Sprachausgabe starten, sonst 0. */
  late_ms: number;
  /** `null`, wenn die Szene kein Video zeigt. */
  video: SceneVoiceVideo | null;
}

export interface SceneVoiceVideo {
  /** Alle Ebenen „des Videos“; sie starten gemeinsam. */
  layers: string[];
  /** Die Ebenen, die das Ende bestimmen: `clip` am echten Ende (`null`: Länge unbekannt), `time` nach `ms`. */
  ends: Array<{ id: string; ms: number | null; by: "clip" | "time" }>;
  /** Geplante Länge. */
  ms: number;
  /** Nach dieser Spielzeit ist es spätestens zu Ende. */
  cap_ms: number;
}

export interface SceneAfterVoice {
  voice_end_ms: number;
  wait_ms: number;
  min_visible_ms: number;
  rest_ms: number;
}

/**
 * Deciding video layers of an exact duration whose file may end before the visible length (not repeated, `at_most`),
 * and `min_ms`, the length the other deciding videos need in any case.
 */
export interface SceneEarlyEnd {
  layers: string[];
  min_ms: number;
}
