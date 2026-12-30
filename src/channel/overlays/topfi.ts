/** In which scene Topfi is, always exactly one, and what keeps it there: free functions that only read. */
import type { EventUse } from "../../shared/changes";
import { topfiScenePlacement, type TopfiEmbed } from "../../stage";
import { MAIN_OVERLAY } from "../constants";
import { isRecord, numberInRange, parseJson } from "../helpers";
import type { OverlayPlace } from "./alert-places";
import { overlayExists, readOverlay, type OverlayContext } from "./read";

/** `overlay` of the Topfi settings; without it, and for a scene that is unknown, the first one. */
export function topfiOverlay(ctx: Pick<OverlayContext, "sql" | "readKv">): string {
  const settings = parseJson(ctx.readKv("topfi"));
  const key = isRecord(settings) ? settings.overlay : null;
  return typeof key === "string" && overlayExists(ctx, key) ? key : MAIN_OVERLAY;
}

export function topfiSceneSize(ctx: OverlayContext): { w: number; h: number } {
  const { w, h } = readOverlay(ctx, topfiOverlay(ctx)) ?? ctx.sceneSize();
  return { w, h };
}

/**
 * How the settings of Topfi are stored: its placement in the pixels of the scene it is in, and that scene only if it is not
 * the first one. Without a saved embed there is no placement to work out. `content` is all but `overlay`.
 */
export function storedTopfi(content: Record<string, unknown>, overlay: unknown, { w, h }: { w: number; h: number }): string {
  const next = {
    ...content,
    ...(content.embed === undefined ? {} : { scene_place: topfiScenePlacement(content.embed as TopfiEmbed, { w, h }) }),
    ...(overlay === MAIN_OVERLAY ? {} : { overlay })
  };
  return Object.keys(next).length === 0 ? "null" : JSON.stringify(next);
}

/** Topfi is placed in the pixels of a scene of this size, whatever size its own has. */
const GRID = { w: 1_920, h: 1_080 };
const SIZE_MIN = 100;
/** What each field may be on its own; together they also have to fit into the picture, see `topfiEmbedAt`. */
const PLACE_LIMITS: Record<keyof OverlayPlace, readonly [number, number]> = {
  x: [0, 100], y: [(0 - GRID.w) / GRID.h * 100, (GRID.h - SIZE_MIN) / GRID.h * 100], sw: [SIZE_MIN / GRID.w * 100, 100]
};

export function isTopfiPlaceValue(field: keyof OverlayPlace, value: unknown): value is number {
  return numberInRange(value, ...PLACE_LIMITS[field]);
}

/** The placement in the settings of Topfi, with the default for whatever is missing or cannot be. */
export function topfiEmbed(settings: unknown): TopfiEmbed {
  const stored = isRecord(settings) && isRecord(settings.embed) ? settings.embed : {};
  const pixels = (value: unknown, min: number, max: number, otherwise: number): number =>
    Number.isSafeInteger(value) && numberInRange(value, min, max) ? value : otherwise;
  return {
    x: pixels(stored.x, 0, GRID.w, 1_245), foot: pixels(stored.foot, 0, GRID.h, 818), size: pixels(stored.size, SIZE_MIN, GRID.w, 510),
    subtitles: typeof stored.subtitles === "boolean" ? stored.subtitles : true
  };
}

/** One field of a place in percent as whole pixels, the only thing that is stored of it. */
export function topfiPixels(field: keyof OverlayPlace, value: number): number {
  return Math.round(value / 100 * (field === "y" ? GRID.h : GRID.w));
}

/** A placement by its left, its top and its size in pixels; null if that does not fit into the picture. */
export function topfiEmbedAt({ x, y, sw }: OverlayPlace, subtitles: boolean): TopfiEmbed | null {
  const foot = y + sw;
  return numberInRange(x, 0, GRID.w) && numberInRange(foot, 0, GRID.h) && numberInRange(sw, SIZE_MIN, GRID.w)
    ? { x, foot, size: sw, subtitles } : null;
}

/** Whether Topfi may still take the event; afterwards its alert is only a fallback. */
export function isForTopfi(plan: unknown): boolean {
  return isRecord(plan) && Array.isArray(plan.actions) &&
    plan.actions.some((action) => isRecord(action) && action.type === "topfi") &&
    !(isRecord(plan.topfi) && typeof plan.topfi.local === "string");
}

/**
 * The events that Topfi speaks, may speak or is going to get. While there are any it must stay in its scene: the page
 * there reports their end. Of the finished ones only a job of Topfi keeps its deadline as `delegated` or `failed`.
 */
export function eventsUsingTopfi({ sql }: Pick<OverlayContext, "sql">): EventUse[] {
  return sql.exec<{ seq: number; status: string; plan: string | null }>(
    `SELECT seq, status, plan FROM event WHERE status IN ('queued', 'pending_eval', 'delegating')
       OR status IN ('delegated', 'failed') AND deadline_at IS NOT NULL ORDER BY seq`).toArray()
    .filter(({ status, plan }) => status !== "queued" && status !== "pending_eval" || isForTopfi(parseJson(plan)))
    .map(({ seq, status }) => ({ kind: "event", id: seq, name: status }));
}
