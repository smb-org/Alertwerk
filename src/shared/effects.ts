export type EffectDirection = "forward" | "reverse";

export interface ShinyFx {
  type: "shiny";
  color: string;
  period_ms: number;
  direction: EffectDirection;
}

export interface AuroraFx {
  type: "aurora";
  color_a: string;
  color_b: string;
  period_ms: number;
  direction: EffectDirection;
}

export type TextFx = ShinyFx;
export type ShapeFx = AuroraFx;
export type LayerFx = TextFx | ShapeFx;
export type EffectTarget = "text" | "shape";

type ParameterRule =
  | { kind: "color" }
  | { kind: "integer"; min: number; max: number }
  | { kind: "enum"; values: readonly string[] };

export const EFFECT_CATALOGUE = {
  text: {
    shiny: {
      label: "Glanz",
      defaults: { type: "shiny", color: "#e9a23b", period_ms: 1800, direction: "forward" },
      surface_scale: 3,
      parameters: {
        color: { kind: "color" },
        period_ms: { kind: "integer", min: 1000, max: 10000 },
        direction: { kind: "enum", values: ["forward", "reverse"] }
      }
    }
  },
  shape: {
    aurora: {
      label: "Polarlicht",
      defaults: { type: "aurora", color_a: "#55e5b3aa", color_b: "#7869ff99", period_ms: 6000, direction: "forward" },
      surface_scale: 2,
      parameters: {
        color_a: { kind: "color" },
        color_b: { kind: "color" },
        period_ms: { kind: "integer", min: 1000, max: 10000 },
        direction: { kind: "enum", values: ["forward", "reverse"] }
      }
    }
  }
} as const satisfies Record<EffectTarget, Record<string, {
  label: string;
  defaults: LayerFx;
  surface_scale: number;
  parameters: Record<string, ParameterRule>;
}>>;

/** This is also the runtime allow-list serialized into the overlay page. */
export const EFFECT_RENDERER_CATALOGUE = EFFECT_CATALOGUE;

/** Maximum logical pixel area for a CSS-backed animated surface. */
export const MAX_CSS_EFFECT_SURFACE_PIXELS = 2_600 * 1_000;

export interface EffectValidationIssue {
  path: string;
  code: string;
}

export function defaultLayerFx(target: "text"): TextFx;
export function defaultLayerFx(target: "shape"): ShapeFx;
export function defaultLayerFx(target: EffectTarget): LayerFx {
  if (target === "text") return { ...EFFECT_CATALOGUE.text.shiny.defaults };
  return { ...EFFECT_CATALOGUE.shape.aurora.defaults };
}

/** Closed-object validation shared by composition saves and replay rendering. */
export function validateLayerFx(
  value: unknown,
  target: string,
  catalogue: typeof EFFECT_CATALOGUE
): EffectValidationIssue[] {
  const issues: EffectValidationIssue[] = [];
  const add = (path: string, code: string): void => { issues.push({ path, code }); };
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return [{ path: "fx", code: "object_required" }];
  }

  const record = value as Record<string, unknown>;
  if (typeof target !== "string" || !Object.prototype.hasOwnProperty.call(catalogue, target)) {
    return [{ path: "fx", code: "unsupported" }];
  }
  const targetCatalogue = catalogue[target as EffectTarget] as Record<string, {
    parameters: Record<string, ParameterRule>;
  }>;
  if (typeof record.type !== "string") {
    add("fx.type", "required");
    return issues;
  }
  if (!Object.prototype.hasOwnProperty.call(targetCatalogue, record.type)) {
    add("fx.type", "type");
    return issues;
  }

  const definition = targetCatalogue[record.type]!;
  const expected = new Set(["type", ...Object.keys(definition.parameters)]);
  for (const key of Object.keys(record)) {
    if (!expected.has(key)) add(`fx.${key}`, "unexpected");
  }
  for (const [key, rule] of Object.entries(definition.parameters)) {
    const path = `fx.${key}`;
    if (!Object.prototype.hasOwnProperty.call(record, key)) {
      add(path, "required");
      continue;
    }
    const parameter = record[key];
    if (rule.kind === "color") {
      if (typeof parameter !== "string" || !/^#[\da-f]{6}(?:[\da-f]{2})?$/iu.test(parameter)) add(path, "color");
    } else if (rule.kind === "integer") {
      if (typeof parameter !== "number" || !Number.isSafeInteger(parameter)) add(path, "integer");
      else if (parameter < rule.min || parameter > rule.max) add(path, "range");
    } else if (typeof parameter !== "string" || !rule.values.includes(parameter)) add(path, "direction");
  }
  return issues;
}
