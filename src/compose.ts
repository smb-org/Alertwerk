import type {
  AlertDocument,
  CanvasSize,
  EventRenderContext,
  RenderState,
  ResolvedLayer,
  ResolvedScene
} from "./types";

export interface CompositionIssue {
  path: string;
  code: string;
}

export interface CompositionValidation {
  valid: boolean;
  errors: CompositionIssue[];
}

export interface ResolveSceneOptions {
  canvas?: CanvasSize;
  visibleMs?: number;
  ttsAt?: number;
  ttsMs?: number;
  mediaDurations?: ReadonlyMap<number, number>;
  textOverride?: string | null;
  aiText?: string | null;
  availableMediaIds?: ReadonlySet<number>;
}

const FONT_FAMILIES = new Set(["Schibsted Grotesk", "Commit Mono"]);
const COLOR_PATTERN = /^#[\da-f]{6}(?:[\da-f]{2})?$/iu;
const ID_PATTERN = /^[a-z0-9_]{1,12}$/u;
const STATES = new Set<RenderState>(["normal", "neutral"]);
const ANIMATION_TYPES = new Set(["none", "fade", "slide", "scale"]);
const SLIDE_DIRECTIONS = new Set(["left", "right", "top", "bottom"]);

export function validateComposition(value: unknown, mediaKinds?: ReadonlyMap<number, string>): CompositionValidation {
  const errors: CompositionIssue[] = [];
  const add = (path: string, code: string): void => { errors.push({ path, code }); };
  if (!isRecord(value)) return { valid: false, errors: [{ path: "$", code: "object_required" }] };

  const json = JSON.stringify(value);
  if (new TextEncoder().encode(json).byteLength > 64 * 1024) add("$", "document_too_large");
  if (value.v !== 2) add("v", "version");
  if (!inRange(value.volume, 0, 1)) add("volume", "range");
  if (value.sound_media_id !== null && !positiveInteger(value.sound_media_id)) add("sound_media_id", "media_id");
  if (value.sound_media_id !== null && mediaKinds && mediaKinds.get(value.sound_media_id as number) !== "audio") {
    add("sound_media_id", "media_kind");
  }
  if (!isRecord(value.ai) || typeof value.ai.enabled !== "boolean" || typeof value.ai.prompt !== "string") add("ai", "shape");
  if (!isRecord(value.tts) || typeof value.tts.enabled !== "boolean" || value.tts.provider !== "google" ||
      typeof value.tts.voice !== "string" || typeof value.tts.read_user_text !== "boolean") add("tts", "shape");
  if (!isRecord(value.duration) || !["media", "fixed"].includes(String(value.duration.mode)) ||
      !positiveInteger(value.duration.min_ms) || !positiveInteger(value.duration.max_ms) ||
      (typeof value.duration.min_ms === "number" && typeof value.duration.max_ms === "number" &&
        value.duration.min_ms > value.duration.max_ms)) add("duration", "shape");
  if (isRecord(value.duration) && value.duration.mode === "fixed" && value.duration.min_ms !== value.duration.max_ms) {
    add("duration.max_ms", "fixed_duration");
  }
  if (!Array.isArray(value.layers)) {
    add("layers", "array_required");
    return { valid: false, errors };
  }
  if (value.layers.length > 24) add("layers", "too_many_layers");

  const ids = new Set<string>();
  let videoCount = 0;
  let audibleVideoCount = 0;
  let mainCount = 0;
  for (const [index, candidate] of value.layers.entries()) {
    const path = `layers[${index}]`;
    if (!isRecord(candidate)) {
      add(path, "object_required");
      continue;
    }
    if (typeof candidate.id !== "string" || !ID_PATTERN.test(candidate.id)) add(`${path}.id`, "id");
    else if (ids.has(candidate.id)) add(`${path}.id`, "duplicate_id");
    else ids.add(candidate.id);
    if (!new Set(["video", "image", "text", "avatar", "speaking"]).has(String(candidate.type))) {
      add(`${path}.type`, "type");
      continue;
    }
    if (typeof candidate.name !== "string") add(`${path}.name`, "text_required");
    for (const property of ["x", "y", "w", "h"] as const) {
      if (!inRange(candidate[property], -50, 150)) add(`${path}.${property}`, "geometry");
    }
    if (!Number.isInteger(candidate.z)) add(`${path}.z`, "integer");
    if (!inRange(candidate.opacity, 0, 1)) add(`${path}.opacity`, "range");
    validateAnimation(candidate.enter, `${path}.enter`, add);
    validateAnimation(candidate.exit, `${path}.exit`, add);
    if (!Array.isArray(candidate.states) || candidate.states.length === 0 ||
        candidate.states.some((state) => typeof state !== "string" || !STATES.has(state as RenderState))) {
      add(`${path}.states`, "states");
    }

    if (candidate.type === "video" || candidate.type === "image" || candidate.type === "avatar") {
      if (candidate.type === "video") {
        videoCount += 1;
        if (candidate.audio === true) audibleVideoCount += 1;
        if (typeof candidate.audio !== "boolean" || typeof candidate.loop !== "boolean") add(path, "video_options");
      }
      if (candidate.type === "avatar" && !["square", "circle", "rounded"].includes(String(candidate.shape))) {
        add(`${path}.shape`, "shape");
      }
      if (candidate.type !== "avatar" && !positiveInteger(candidate.media_id)) add(`${path}.media_id`, "media_id");
      else if (candidate.type !== "avatar" && mediaKinds) {
        if (mediaKinds.get(candidate.media_id as number) !== candidate.type) add(`${path}.media_id`, "media_kind");
      }
      if (!["cover", "contain"].includes(String(candidate.fit))) add(`${path}.fit`, "fit");
    }
    if (candidate.type === "text") {
      if (typeof candidate.text !== "string" || candidate.text.length > 200) add(`${path}.text`, "text_length");
      if (candidate.role !== null && candidate.role !== "main") add(`${path}.role`, "role");
      if (candidate.role === "main") {
        mainCount += 1;
        if (!Array.isArray(candidate.states) || !candidate.states.includes("normal")) add(`${path}.states`, "main_requires_normal");
      }
      if (typeof candidate.font !== "string" || !FONT_FAMILIES.has(candidate.font)) add(`${path}.font`, "font");
      if (!Number.isInteger(candidate.weight) || (candidate.weight as number) < 100 || (candidate.weight as number) > 900) {
        add(`${path}.weight`, "weight");
      }
      if (!inRange(candidate.size_pct, 1, 50)) add(`${path}.size_pct`, "range");
      if (!isColor(candidate.color)) add(`${path}.color`, "color");
      if (!validStroke(candidate.stroke)) add(`${path}.stroke`, "stroke");
      if (!validShadow(candidate.shadow)) add(`${path}.shadow`, "shadow");
      if (!["left", "center", "right"].includes(String(candidate.align))) add(`${path}.align`, "align");
      if (!["top", "middle", "bottom"].includes(String(candidate.valign))) add(`${path}.valign`, "valign");
      if (!Number.isInteger(candidate.max_lines) || (candidate.max_lines as number) < 1 || (candidate.max_lines as number) > 6) {
        add(`${path}.max_lines`, "range");
      }
      if (!validBackground(candidate.bg)) add(`${path}.bg`, "background");
    }
    if (candidate.type === "speaking") {
      if (!["bars", "pulse", "ring"].includes(String(candidate.style))) add(`${path}.style`, "style");
      if (!isColor(candidate.color)) add(`${path}.color`, "color");
    }
  }
  if (videoCount > 4) add("layers", "too_many_videos");
  if (audibleVideoCount > 1) add("layers", "multiple_audible_videos");
  if (mainCount > 1) add("layers", "multiple_main_layers");
  return { valid: errors.length === 0, errors };
}

export function resolveScene(
  doc: AlertDocument,
  requestedState: RenderState,
  event: EventRenderContext,
  options: ResolveSceneOptions = {}
): ResolvedScene {
  const state: RenderState = event.blocked || (event.type === "channel.cheer" && event.isAnonymous)
    ? "neutral"
    : requestedState;
  const canvas = options.canvas ?? { w: 1920, h: 1080 };
  const placeholders: Record<string, string> = {};
  for (const [key, value] of Object.entries(event.placeholders ?? {})) {
    placeholders[key] = value == null ? "" : String(value);
  }
  placeholders.name = state === "neutral" ? "" : placeholders.name ?? "";
  const eventTemplate = event.phrase ?? placeholders.event ?? eventPhrase(event.type, placeholders);
  placeholders.event = renderTemplate(eventTemplate, placeholders);
  placeholders.channel = placeholders.channel ?? "";
  if (state === "neutral") {
    placeholders.message = "";
    placeholders.args = "";
    placeholders.command = "";
    placeholders.category = "";
  }

  const visualMs = options.visibleMs ?? resolveDuration(doc, options.mediaDurations);
  const ttsAt = options.ttsAt ?? 0;
  const durationMs = options.visibleMs ?? (doc.tts.enabled && (options.ttsMs ?? 0) > 0
    ? Math.max(visualMs, ttsAt + (options.ttsMs ?? 0) + 2_000)
    : visualMs);
  const exitWindow = Math.max(0, ...doc.layers.map((layer) => layer.exit.delay_ms + layer.exit.duration_ms));
  const hasViewerText = state === "neutral";
  const layers: ResolvedLayer[] = [];
  for (const [arrayIndex, layer] of doc.layers.entries()) {
    if (!layer.states.includes(state)) continue;
    if (state === "neutral" && layer.type === "avatar") continue;
    if (hasViewerText && layer.type === "text" && /\{(?:message|args|command)\}/u.test(layer.text)) continue;
    if (layer.type === "avatar" && (!event.avatarUrl || event.blocked || state === "neutral")) continue;
    if ((layer.type === "video" || layer.type === "image") && options.availableMediaIds &&
        !options.availableMediaIds.has(layer.media_id)) continue;

    let text: string | undefined;
    if (layer.type === "text") {
      let template = layer.text;
      if (state === "normal" && layer.role === "main" && options.textOverride != null) template = options.textOverride;
      if (state === "normal" && layer.role === "main" && doc.ai.enabled && options.aiText != null) template = options.aiText;
      text = renderTemplate(template, placeholders);
    }
    const resolved: ResolvedLayer = {
      ...layer,
      arrayIndex,
      ...(text === undefined ? {} : { text }),
      ...(layer.type === "avatar" && event.avatarUrl && state === "normal" ? { avatar_url: event.avatarUrl } : {}),
      ...(layer.type === "speaking" && doc.tts.enabled && (options.ttsMs ?? 0) > 0
        ? { tts_active: { start_ms: ttsAt, end_ms: ttsAt + (options.ttsMs ?? 0) } }
        : {})
    };
    layers.push(resolved);
  }
  layers.sort((a, b) => a.z - b.z || a.arrayIndex - b.arrayIndex);

  return {
    canvas: { ...canvas },
    state,
    layers,
    visible_ms: durationMs,
    exit_window: exitWindow,
    t_exit: durationMs - exitWindow
  };
}

function renderTemplate(template: string, values: Record<string, string>): string {
  return template.replace(/\{([a-z_]+)\}/giu, (_match, name: string) => values[name] ?? "")
    .replace(/\s+/gu, " ").trim();
}

function resolveDuration(doc: AlertDocument, mediaDurations?: ReadonlyMap<number, number>): number {
  if (doc.duration.mode === "fixed") return doc.duration.min_ms;
  const longestVideo = doc.layers
    .filter((layer) => layer.type === "video")
    .map((layer) => mediaDurations?.get(layer.media_id) ?? doc.duration.min_ms)
    .reduce((longest, duration) => Math.max(longest, duration), doc.duration.min_ms);
  return Math.min(doc.duration.max_ms, Math.max(doc.duration.min_ms, longestVideo));
}

function eventPhrase(type: string, values: Record<string, string>): string {
  const amount = Number(values.amount ?? values.viewers ?? 0);
  const months = Number(values.months ?? 0);
  const level = values.level ?? "";
  const eventType = values.type ?? "";
  switch (type) {
    case "channel.raid": return `raidet mit {viewers} Zuschauer${amount === 1 ? "" : "n"}`;
    case "channel.follow": return "folgt jetzt";
    case "channel.subscribe": return `hat abonniert (Stufe ${values.tier ?? ""})`;
    case "channel.subscription.gift": return amount === 1 ? "verschenkt einen Sub" : "verschenkt {amount} Subs";
    case "channel.subscription.message": return months === 1 ? "ist seit einem Monat dabei" : "ist seit {months} Monaten dabei";
    case "channel.cheer": return "schenkt {amount} Bits";
    case "channel.bits.use":
      return eventType === "power_up" || eventType === "custom_power_up" ? "nutzt Bits für ein Power-up" : "nutzt {amount} Bits";
    case "channel.channel_points_custom_reward_redemption.add": return "löst {reward} ein";
    case "channel.shoutout.create": return "bekommt einen Shoutout";
    case "channel.shoutout.receive": return "gibt dir einen Shoutout";
    case "channel.hype_train.begin": return "Hype Train gestartet";
    case "channel.hype_train.progress": return `Hype Train Level ${level}`;
    case "channel.hype_train.end": return `Hype Train beendet bei Level ${level}`;
    case "channel.chat.message": return "schreibt {command}";
    case "alertwerk.test": return "testet Alertwerk";
    case "alertwerk.follow_wave": return "{count} neue Follower";
    default: return "";
  }
}

function validateAnimation(value: unknown, path: string, add: (path: string, code: string) => void): void {
  if (!isRecord(value) || typeof value.type !== "string" || !ANIMATION_TYPES.has(value.type) ||
      !nonNegativeInteger(value.delay_ms) || !nonNegativeInteger(value.duration_ms) ||
      (value.delay_ms as number) + (value.duration_ms as number) > 5_000 ||
      (value.type === "slide" && (typeof value.from !== "string" || !SLIDE_DIRECTIONS.has(value.from)))) {
    add(path, "animation");
  }
}

function validStroke(value: unknown): boolean {
  return value === null || (isRecord(value) && isColor(value.color) && inRange(value.width_pct, 0, 10));
}

function validShadow(value: unknown): boolean {
  return value === null || (isRecord(value) && isColor(value.color) && inRange(value.blur_pct, 0, 20) &&
    inRange(value.dx_pct, -20, 20) && inRange(value.dy_pct, -20, 20));
}

function validBackground(value: unknown): boolean {
  return value === null || (isRecord(value) && isColor(value.color) && inRange(value.radius_pct, 0, 50) &&
    inRange(value.pad_pct, 0, 50));
}

function isColor(value: unknown): boolean {
  return typeof value === "string" && COLOR_PATTERN.test(value);
}

function inRange(value: unknown, min: number, max: number): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= min && value <= max;
}

function positiveInteger(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) > 0;
}

function nonNegativeInteger(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
