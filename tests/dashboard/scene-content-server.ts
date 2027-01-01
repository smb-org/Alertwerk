import { contentPrint } from "../../src/channel/changes/print";
import { ruleListProblems } from "../../src/channel/overlays/scene-rules";
import type { TopfiFrame } from "../../src/dashboard/scenes/scene-geometry";
import type { EditorAlert } from "../../src/dashboard/editor/preview";
import { type FieldChange, type OverlayInfo, type PlaceChange, type SceneContent, type SceneContentFailure,
  type SceneContentResult, type WidgetContentChange } from "../../src/shared/overlays";
import type { CanvasSize } from "../../src/shared/types";
import { chatStateText, isWidgetEmpty } from "../../src/dashboard/widgets/widget-texts";
import { checkWebPageAddress } from "../../src/shared/web-page";
import { DEFAULT_WIDGET_PLACE, WIDGET_NAME_MAX, widgetKindInfo, type WidgetPlace, type WidgetView } from "../../src/shared/widgets";

/** Der Teil des Kanals, den `PUT /overlays/:key/content` ändert. */
export interface SceneState {
  scenes: OverlayInfo[];
  alerts: EditorAlert[];
  widgets: WidgetView[];
  rules?: Array<{ record_id?: string; event_type?: string; always_actions?: Array<{ type?: string; alert_id?: number }>;
    choices?: Array<{ actions?: Array<{ type?: string; alert_id?: number }> }> }>;
  topfi: TopfiFrame;
  mainSize: CanvasSize;
}

class Refused extends Error {
  constructor(readonly status: number, readonly body: SceneContentFailure) { super(body.error); }
}
type About = Pick<SceneContentFailure, "kind" | "id">;

const next = (stored: number, change: FieldChange | undefined, about: About): number => {
  if (change && stored !== change.from && stored !== change.to) throw new Refused(409, { error: "revision_conflict", ...about });
  return change?.to ?? stored;
};
const moved = (stored: WidgetPlace, { x, y, sw }: PlaceChange, about: About): WidgetPlace =>
  ({ x: next(stored.x, x, about), y: next(stored.y, y, about), sw: next(stored.sw, sw, about) });
const isMoved = ({ x, y, sw }: PlaceChange): boolean => Boolean(x ?? y ?? sw);

function found<T extends { id: number; record_id: string }>(list: readonly T[], { id, record_id }: { id: number; record_id: string },
  kind: "alert" | "widget"): T {
  const item = list.find((entry) => entry.id === id);
  if (!item) throw new Refused(404, { error: `${kind}_not_found`, kind, id });
  if (item.record_id !== record_id) throw new Refused(409, { error: "record_identity_conflict", kind, id });
  return item;
}

/** Die gespeicherten Adressen je `record_id`: Der Server gibt nie eine heraus. */
export const storedAddresses = new Map<string, string>();

const printOf = ({ name, settings }: Pick<WidgetView, "name" | "settings">): string => contentPrint({ name, settings });

/** Name, Einstellungen und Adresse, verglichen über Fingerabdruck und Revision. `null`: Alles steht schon so da. */
function withContent(widget: WidgetView, { content, address }: WidgetContentChange, at: string, all: readonly WidgetView[]): WidgetView | null {
  const about = { kind: "widget", id: widget.id } as const;
  const invalid = (field: string, code: string) => new Refused(400, { error: "validation_failed", ...about, fields: [{ field: `${at}.${field}`, code }] });
  let next: WidgetView | null = null;
  const wanted = content && { name: content.name?.trim() ?? widget.name, settings: content.settings ?? widget.settings };
  if (content && wanted && printOf(wanted) !== printOf(widget)) {
    if (content.from !== widget.content_print) throw new Refused(409, { error: "revision_conflict", ...about, part: "content" });
    if (wanted.name === "" || wanted.name.length > WIDGET_NAME_MAX) throw invalid("name", "text");
    if (all.some((other) => other.id !== widget.id && other.name === wanted.name)) throw invalid("name", "duplicate");
    const checked = widgetKindInfo(widget.kind)!.validate(wanted.settings);
    if (!checked.ok) throw invalid(`settings.${checked.fields[0]!.field}`, checked.fields[0]!.code);
    next = { ...widget, ...wanted, content_print: printOf(wanted) };
  }
  if (address && storedAddresses.get(widget.record_id) !== address.to) {
    if (address.from_revision !== widget.address_revision) throw new Refused(409, { error: "revision_conflict", ...about, part: "address" });
    const checked = checkWebPageAddress(address.to, null);
    if (!checked.ok) throw invalid("address", checked.code);
    next = { ...next ?? widget, address_host: checked.host, address_revision: widget.revision + 1 };
  }
  return next;
}

/** Wie der Server: alles oder nichts, verglichen je Feld. Liefert den neuen Stand samt Antwort oder die Ablehnung. */
export function applyContent(state: SceneState, key: string, content: SceneContent): { state: SceneState; answer: Response } | Response {
  const ruleProblems = content.rules === undefined ? [] : ruleListProblems(content.rules);
  if (ruleProblems.length > 0) return Response.json({ error: "validation_failed", fields: ruleProblems }, { status: 400 });
  const not_shown: SceneContentResult["not_shown"] = [];
  try {
    const scene = state.scenes.find((item) => item.key === key);
    if (!scene && key !== "main") throw new Refused(404, { error: "overlay_not_found" });
    const result = { ...state };
    if (content.size) {
      const { from, to } = content.size;
      const size = key === "main" ? state.mainSize : scene!;
      const isAt = ({ w, h }: CanvasSize) => size.w === w && size.h === h;
      if (!isAt(from) && !isAt(to)) throw new Refused(409, { error: "revision_conflict" });
      if (key === "main") result.mainSize = { ...to };
      result.scenes = state.scenes.map((item) => item === scene ? { ...item, ...to, revision: item.revision && item.revision + 1 } : item);
    }
    for (const change of content.alerts ?? []) {
      const alert = found(result.alerts, change, "alert");
      const about = { kind: "alert", id: change.id } as const;
      const places = alert.places ?? [{ overlay: "main", on: true, place: null }];
      const stored = places.find(({ overlay }) => overlay === key);
      const others = places.filter(({ overlay }) => overlay !== key);
      if (change.placed === false) {
        if (change.on !== undefined || isMoved(change)) throw new Refused(400, { error: "validation_failed", ...about });
        if (stored) result.alerts = result.alerts.map((item) => item === alert ? { ...alert, revision: alert.revision + 1, places: others } : item);
        continue;
      }
      if (!stored && !change.placed) {
        if (change.on !== undefined || isMoved(change)) throw new Refused(409, { error: "alert_not_placed", ...about });
        continue;
      }
      const frame = alert.doc.frame;
      const today = stored?.place ?? (frame ? { x: frame.x, y: frame.y, sw: frame.sw } : { x: 0, y: 0, sw: 100 });
      // In einer weiteren Szene kann niemand verschoben haben, was erst jetzt dazukommt.
      const place = stored || key === "main" ? moved(today, change, about)
        : { x: change.x?.to ?? today.x, y: change.y?.to ?? today.y, sw: change.sw?.to ?? today.sw };
      const isKept = stored !== undefined && !isMoved(change);
      const doc = key === "main" && isMoved(change) ? { ...alert.doc, frame: { ...(frame ?? result.mainSize), ...place } } : alert.doc;
      const entry = { overlay: key, on: change.on ?? stored?.on ?? true, place: isKept ? stored.place : place };
      const saved = { ...alert, doc, revision: alert.revision + 1, places: key === "main" ? [entry, ...others] : [...others, entry] };
      result.alerts = result.alerts.map((item) => item === alert ? saved : item);
    }
    for (const [index, change] of (content.widgets ?? []).entries()) {
      const before = found(result.widgets, change, "widget");
      let widget = before;
      const about = { kind: "widget", id: change.id } as const;
      const stored = widget.places.find(({ overlay }) => overlay === key)?.place;
      const others = widget.places.filter(({ overlay }) => overlay !== key);
      const hidden = widget.shown_in.filter((item) => item !== key);
      if (!stored && !change.placed) {
        if (change.placed === undefined && (change.shown || isMoved(change) || change.content || change.address)) {
          throw new Refused(409, { error: "widget_not_placed", ...about });
        }
        continue;
      }
      if (change.placed === false && (change.content || change.address)) throw new Refused(400, { error: "validation_failed", ...about });
      const renewed = withContent(before, change, `widgets[${String(index)}]`, result.widgets);
      widget = renewed ?? before;
      if (change.shown === "auto" && !change.placed) throw new Refused(400, { error: "validation_failed", ...about });
      const place = stored ? moved(stored, change, about) : { x: change.x?.to ?? DEFAULT_WIDGET_PLACE.x,
        y: change.y?.to ?? DEFAULT_WIDGET_PLACE.y, sw: change.sw?.to ?? DEFAULT_WIDGET_PLACE.sw };
      const wasShown = stored !== undefined && widget.shown_in.includes(key);
      const reason = chatStateText(widget.chat).blocksShow ? "chat_unavailable" : isWidgetEmpty(widget) ? "widget_empty" : null;
      if (change.placed !== false && change.shown === true && !wasShown && reason) throw new Refused(409, { error: reason, ...about });
      // Lag es schon hier, bleibt sein Auge, wie es ist.
      if (change.shown === "auto" && !stored && reason) not_shown.push({ id: change.id, record_id: change.record_id, reason });
      const isShown = change.placed !== false && (change.shown === "auto" ? stored ? wasShown : !reason : change.shown ?? wasShown);
      // Ein- und Ausblenden lässt die Revision stehen.
      const saved = { ...widget, revision: widget.revision + (renewed || isMoved(change) || change.placed !== undefined ? 1 : 0),
        places: change.placed === false ? others : [...others, { overlay: key, place }],
        shown_in: isShown ? [...hidden, key] : hidden };
      result.widgets = result.widgets.map((item) => item === before ? saved : item);
    }
    if (content.topfi) {
      const at = state.scenes.find((item) => item.topfi)?.key;
      if (at !== undefined && at !== key) {
        if (!content.topfi.placed || content.topfi.from !== at) throw new Refused(409, { error: "revision_conflict", kind: "topfi" });
        result.scenes = result.scenes.map((item) => ({ ...item, topfi: item.key === key }));
      }
      result.topfi = moved(state.topfi, content.topfi, { kind: "topfi" });
      // Die genannten Felder passen vielleicht nicht zu den gespeicherten.
      const foot = Math.round(result.topfi.y / 100 * 1080) + Math.round(result.topfi.sw / 100 * 1920);
      if (foot < 0 || foot > 1080) throw new Refused(409, { error: "revision_conflict", kind: "topfi" });
    }
    for (const { record_id, address } of content.widgets ?? []) if (address) storedAddresses.set(record_id, address.to);
    result.rules = [...(state.rules ?? [])];
    const seenRules = new Set<string>();
    for (const rule of content.rules ?? []) {
      if (seenRules.has(rule.record_id)) throw new Refused(400, { error: "validation_failed", kind: "rule", record_id: rule.record_id,
        fields: [{ field: "record_id", code: "duplicate" }] });
      seenRules.add(rule.record_id);
      const existing = result.rules.find(({ record_id }) => record_id === rule.record_id);
      if (existing) {
        const actions = [...(existing.always_actions ?? []), ...(existing.choices ?? []).flatMap(({ actions: chosen }) => chosen ?? [])];
        if (existing.event_type !== rule.event_type || !actions.some((action) => action.type === "alert" && action.alert_id === rule.alert.id)) {
          throw new Refused(409, { error: "record_identity_conflict", kind: "rule", record_id: rule.record_id });
        }
        continue;
      }
      const alert = result.alerts.find(({ id, record_id }) => id === rule.alert.id && record_id === rule.alert.record_id);
      if (!alert) throw new Refused(409, { error: "record_identity_conflict", kind: "rule", record_id: rule.record_id });
      if (!alert.places?.some(({ overlay, on }) => overlay === key && on)) {
        throw new Refused(409, { error: "rule_alert_off", kind: "rule", record_id: rule.record_id });
      }
      result.rules.push({ record_id: rule.record_id, event_type: rule.event_type, always_actions: [],
        choices: [{ actions: [{ type: "alert", alert_id: rule.alert.id }] }] });
    }
    const isAsked = content.widgets?.some(({ shown }) => shown === "auto");
    return { state: result, answer: isAsked ? Response.json({ not_shown } satisfies SceneContentResult) : new Response(null, { status: 204 }) };
  } catch (error) {
    if (error instanceof Refused) return Response.json(error.body, { status: error.status });
    throw error;
  }
}
