/** The scenes of a channel and the places in them, in its export and in an import: free functions, no entry in the history. */
import { OVERLAY_LIMIT, OVERLAY_NAME_MAX } from "../../shared/overlays";
import { validateWidgetPlace, WIDGET_OVERLAY_MAX, WIDGET_PLACE_LIMIT, type WidgetPlace } from "../../shared/widgets";
import type { ChangeContext } from "../changes/context";
import { MAIN_OVERLAY } from "../constants";
import { isRecord } from "../helpers";
import { effectiveAlertPlaces, readAlertPlaces, withMainPlace, type StoredAlertPlace } from "./alert-places";
import { MAIN_NAME, MAIN_NAME_KEY, mainOverlayName, readOverlays, type OverlayContext } from "./read";
import { insertOverlay, sizeProblems } from "./store";
import { topfiOverlay } from "./topfi";

/** A scene in an export. The size of the first one is among the settings. An address is never in it. */
type ExportedOverlay = { key: typeof MAIN_OVERLAY; name: string } | { key: string; name: string; w: number; h: number };
/** Without x, y and sw an alert has no place of its own in the scene. `main` is only named to say that it is off there. */
type ExportedAlertPlace = { overlay: string; on: boolean } & Partial<WidgetPlace>;

export type Report = (field: string, code: string) => void;

/** Something of an import that is left out, because the export does not know the scene it is in. */
export interface SkippedPlace { kind: "alert" | "widget"; name: string; overlay: string }

/**
 * The scenes for an export and the places of each of these alerts, only in scenes that exist. Null while there is nothing
 * to say about scenes: then the export is one that versions before the scenes can import too. They need a place in the first
 * scene for each widget, so `widgetPlaces` counts as well.
 */
export function exportOverlays(ctx: OverlayContext, alertRecordIds: readonly string[],
  widgetPlaces: ReadonlyArray<ReadonlyArray<{ overlay: string }>>): { overlays: ExportedOverlay[]; alertPlaces: Map<string, ExportedAlertPlace[]> } | null {
  const overlays = readOverlays(ctx);
  const known = new Set(overlays.map(({ key }) => key));
  const alertPlaces = new Map(alertRecordIds.map((recordId) => [recordId, effectiveAlertPlaces(readAlertPlaces(ctx, recordId))
    .filter(([overlay]) => known.has(overlay)).map(exportedPlace)]));
  const isPlain = overlays.length === 1 && mainOverlayName(ctx) === MAIN_NAME &&
    [...alertPlaces.values()].every((places) => places.length === 0) &&
    widgetPlaces.every((places) => places.some(({ overlay }) => overlay === MAIN_OVERLAY));
  return isPlain ? null : { alertPlaces, overlays: overlays.map(({ key, name, w, h }) =>
    key === MAIN_OVERLAY ? { key, name } : { key, name, w, h }) };
}

function exportedPlace([overlay, x, y, sw, on]: StoredAlertPlace): ExportedAlertPlace {
  return { overlay, ...(x === null || y === null || sw === null ? {} : { x, y, sw }), on: on === 1 };
}

/** What an import does to the scenes. It never deletes one. */
export interface OverlayImport {
  /** Key of a scene in the export to its key in this channel. */
  keys: ReadonlyMap<string, string>;
  /** The new name of the first scene; null if it keeps its own. */
  mainName: string | null;
  created: Array<{ key: string; name: string; w: number; h: number }>;
  /** Scenes that exist and get this size. */
  resized: Array<{ key: string; w: number; h: number }>;
  isOverLimit: boolean;
}

/** An export without scenes: it only knows the first one and leaves all as they are. */
export const NO_OVERLAYS: OverlayImport =
  { keys: new Map([[MAIN_OVERLAY, MAIN_OVERLAY]]), mainName: null, created: [], resized: [], isOverLimit: false };

/**
 * Finds the scene of this channel for each one in the export, or plans a new one. `main` is always the first scene, the
 * others go by their name. The result only counts if nothing was reported.
 */
export function readOverlaySection(ctx: OverlayContext, input: readonly unknown[], report: Report): OverlayImport {
  const keys = new Map<string, string>();
  const names = new Set<string>();
  const further: Array<{ path: string; exportKey: string; name: string; w: number; h: number }> = [];
  let main: { path: string; name: string } | null = null;
  input.forEach((item, index) => {
    const path = `overlays[${String(index)}]`;
    if (!isRecord(item)) {
      report(path, "shape");
      return;
    }
    const { key, w, h } = item;
    const isMain = key === MAIN_OVERLAY;
    const unknown = Object.keys(item).find((field) => !["key", "name", ...isMain ? [] : ["w", "h"]].includes(field));
    if (unknown !== undefined) report(`${path}.${unknown}`, "unknown_key");
    if (!isOverlayKey(key)) report(`${path}.key`, "text");
    else if (keys.has(key)) {
      report(`${path}.key`, "duplicate");
      return;
    } else keys.set(key, key);
    const name = typeof item.name === "string" ? item.name.trim() : "";
    if (name.length === 0 || name.length > OVERLAY_NAME_MAX) report(`${path}.name`, "text");
    if (isMain) {
      main = { path, name };
      return;
    }
    if (names.has(name)) report(`${path}.name`, "duplicate");
    names.add(name);
    for (const { field, code } of sizeProblems({ w, h })) report(`${path}.${field}`, code);
    // Only what passed the checks: a value out of JSON need not turn into a string or a number without throwing.
    further.push({ path, exportKey: isOverlayKey(key) ? key : "", name,
      w: typeof w === "number" ? w : 0, h: typeof h === "number" ? h : 0 });
  });
  const { path: mainPath, name: mainName } = main ?? { path: "overlays", name: null };
  if (mainName === null) report("overlays", "main_required");

  const today = readOverlays(ctx).filter(({ key }) => key !== MAIN_OVERLAY);
  // Also the name of a scene nobody can reach is taken.
  const taken = new Set(ctx.sql.exec<{ name: string }>("SELECT name FROM overlay").toArray().map((row) => row.name));
  if (mainName !== null && taken.has(mainName) && !names.has(mainName)) report(`${mainPath}.name`, "duplicate");
  const plan = { ...NO_OVERLAYS, keys, mainName, created: [] as OverlayImport["created"], resized: [] as OverlayImport["resized"] };
  for (const { path, exportKey, name, w, h } of further) {
    const existing = today.find((overlay) => overlay.name === name);
    if (name === mainName || !existing && taken.has(name)) report(`${path}.name`, "duplicate");
    const key = existing?.key ?? crypto.randomUUID();
    keys.set(exportKey, key);
    if (!existing) plan.created.push({ key, name, w, h });
    else if (existing.w !== w || existing.h !== h) plan.resized.push({ key, w, h });
  }
  return { ...plan, isOverLimit: 1 + today.length + plan.created.length > OVERLAY_LIMIT };
}

/**
 * Writes the scenes, for the transaction of an import. Returns whether the scene of Topfi has another size; then the version
 * of its config has to be raised, and the pages have to be told once this is saved.
 */
export function applyOverlayImport(ctx: OverlayContext & Pick<ChangeContext, "writeKv">, { mainName, created, resized }: OverlayImport,
  now: number): boolean {
  if (mainName !== null && mainName !== mainOverlayName(ctx)) ctx.writeKv(MAIN_NAME_KEY, mainName);
  for (const overlay of created) insertOverlay(ctx, overlay, now);
  for (const { key, w, h } of resized) {
    ctx.sql.exec("UPDATE overlay SET w = ?, h = ?, updated_at = ?, revision = revision + 1 WHERE record_id = ?", w, h, now, key);
  }
  return resized.some(({ key }) => key === topfiOverlay(ctx));
}

/** The places of a widget in the scenes of this channel. `skip` gets the scenes the export does not know. */
export function readWidgetPlaces(input: unknown, path: string, keys: OverlayImport["keys"], report: Report,
  skip: (overlay: string) => void): Array<WidgetPlace & { overlay: string }> {
  return readPlaces(input, path, report, (_overlay, place) => validateWidgetPlace(place)).flatMap(({ overlay, place }) => {
    const key = keys.get(overlay);
    if (key !== undefined) return [{ overlay: key, ...place }];
    skip(overlay);
    return [];
  });
}

/** Like `readWidgetPlaces` for an alert, as all rows of its `record_id`. Unless the export says otherwise it is on in the first scene. */
export function readAlertPlaceSection(input: unknown, path: string, keys: OverlayImport["keys"], report: Report,
  skip: (overlay: string) => void): StoredAlertPlace[] {
  if (input === undefined) return withMainPlace([]);
  const places = readPlaces(input, path, report, (overlay, { on, ...rest }) => {
    if (typeof on !== "boolean") return null;
    if (Object.keys(rest).length === 0) return { on, own: null };
    // In the first scene the place is part of the alert itself.
    const own = overlay === MAIN_OVERLAY ? null : validateWidgetPlace(rest);
    return own && { on, own };
  });
  return withMainPlace(places.flatMap(({ overlay, place: { on, own } }): StoredAlertPlace[] => {
    const key = keys.get(overlay);
    if (key !== undefined) return [[key, own?.x ?? null, own?.y ?? null, own?.sw ?? null, on ? 1 : 0]];
    skip(overlay);
    return [];
  }));
}

/** One place for each scene, not more than there can be scenes. `read` gets all but the scene, and null is a mistake. */
function readPlaces<T>(input: unknown, path: string, report: Report,
  read: (overlay: string, place: Record<string, unknown>) => T | null): Array<{ overlay: string; place: T }> {
  if (!Array.isArray(input)) {
    report(path, "array_required");
    return [];
  }
  if (input.length > WIDGET_PLACE_LIMIT) {
    report(path, "place_limit");
    return [];
  }
  const overlays = new Set<string>();
  return input.flatMap((item: unknown, index) => {
    const { overlay, ...rest } = isRecord(item) ? item : {};
    if (!isOverlayKey(overlay)) {
      report(`${path}[${String(index)}].overlay`, "text");
      return [];
    }
    if (overlays.has(overlay)) report(`${path}[${String(index)}].overlay`, "duplicate");
    overlays.add(overlay);
    const place = read(overlay, rest);
    if (place === null) report(`${path}[${String(index)}]`, "range");
    return place === null ? [] : [{ overlay, place }];
  });
}

function isOverlayKey(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= WIDGET_OVERLAY_MAX;
}
