import { MEDIA_TRASH_RETENTION_MS, type ChangeElementKind, type RestoreElement, type RestoreIssue,
  type RestoreIssueCode, type RestoreLastChange } from "../../shared/changes";
import { isMediaVolume } from "../../shared/media-volume";
import { validateMediaTrim } from "../../shared/media-trim";
import { OVERLAY_LIMIT, OVERLAY_NAME_MAX, OVERLAY_SIZE_MAX, OVERLAY_SIZE_MIN } from "../../shared/overlays";
import { isGoogleTtsVoice } from "../../shared/voice";
import { stripInertMedia } from "../../shared/compose";
import { deriveVideoAnchors } from "../../shared/voice-parts";
import {
  validateWidgetPlace, WIDGET_LIMIT, WIDGET_NAME_MAX, WIDGET_OVERLAY_MAX, WIDGET_PLACE_LIMIT, widgetKindInfo
} from "../../shared/widgets";
import { isCounterName } from "../../actions/counter";
import { remapWidgetMedia } from "../config-transfer";
import { ALERT_LIMIT, LIST_MEMBER_LIMIT, MAIN_OVERLAY, USER_LIST_LIMIT } from "../constants";
import { isDisplayName, isListName, isLogin, isRecord, isTwitchId, numberInRange, parseJson, validateAlertName } from "../helpers";
import type { StoredAlertPlace } from "../overlays/alert-places";
import { mainOverlayName, overlayExists } from "../overlays/read";
import { hasStoredTopfiSecret } from "../topfi-credentials";
import { decodeWidgetSettings, encodeWidgetSettings } from "../widgets/store";
import { addsUp, changesSince, isCreation, isExtended, isTakenBack, isUntouchedSince, lastMediaName, lastOtherChange, latestDeletion, storedState, type HistoryContext,
  type HistoryElement } from "./history";
import { tableLookup, validateAlertDocument, type ReferenceLookup } from "./lookup";
import { restoredName } from "./merge";
import { canonicalJson } from "./print";
import { widgetMedia } from "./references";
import type { ImportedElement } from "./removal";
import { repairDocument, type RuleTargets } from "./repair";
import { CONFIG_GROUPS, readSettings } from "./settings";
import { completeState, effectivePrint, readElementState, readMembersState, statePrint, type ElementState, type StoredListMember,
  type StoredWidgetPlace } from "./state";
import { setContent, type AlertStep, type CounterValue, type ListMembersStep, type ListStep, type MemberChanges,
  type RestoreStep } from "./steps";
import { trashOperationId } from "./trash";
import type { StateRow } from "./upgrade";

/** More places than a widget can ever have had, also in scenes that are deleted: such a state is broken. */
const STORED_PLACE_LIMIT = 1_000;

/** What planning a restore needs of a channel. */
export interface RestoreContext extends HistoryContext {
  webhookTargets(): ReadonlyArray<{ id: string; name: string }>;
  /** Whether the settings route would accept these values. It looks up a background image among the media of today. */
  validateSettings(values: Record<string, unknown>): boolean;
  /** Whether a widget of this kind may be created. */
  widgetKindUsable(kind: string): boolean;
}

/** The chosen elements by kind and key, for each the oldest first, and what the user took out as `kind:key`. */
export interface RestoreSelection {
  groups: ReadonlyMap<string, ReadonlyMap<string, readonly HistoryElement[]>>;
  excluded: ReadonlySet<string>;
  /** What an import created and what goes with it, by `kind:key`: the plan treats it as if it were missing already. */
  removed: ReadonlyMap<string, ImportedElement>;
}

/** The ids of what is removed of one kind. */
export function removedIds(selection: RestoreSelection, kind: string): Set<number> {
  return new Set([...selection.removed.values()].flatMap((element) => element.kind === kind && element.id !== null ? [element.id] : []));
}

/** The elements of one kind, those changed last first. */
export function selected(selection: RestoreSelection, kind: string): Array<[string, readonly HistoryElement[]]> {
  return [...selection.groups.get(kind) ?? []].sort(([, a], [, b]) => b.at(-1)!.seq - a.at(-1)!.seq || b.at(-1)!.id - a.at(-1)!.id);
}

/** Hands out ids: a record gets its old one if that is free, otherwise the next one after all others. */
export class IdSpace {
  private readonly used: Set<number>;

  constructor(ctx: HistoryContext, table: "alert" | "user_list" | "rule" | "overlay" | "widget", removed: ReadonlySet<number>) {
    this.used = new Set(ctx.sql.exec<{ id: number }>(`SELECT id FROM ${table}`).toArray().map((row) => row.id)
      .filter((id) => !removed.has(id)));
  }

  /** Something that was to be removed stays after all. */
  keep(id: number): void { this.used.add(id); }

  has(id: number): boolean { return this.used.has(id); }

  assign(records: ReadonlyArray<{ id: number }>): void {
    const left = records.filter((record) => {
      if (this.used.has(record.id)) return true;
      this.used.add(record.id);
      return false;
    });
    let next = Math.max(0, ...this.used);
    for (const record of left) {
      next += 1;
      record.id = next;
      this.used.add(next);
    }
  }
}

/** A record that will be there with this id. It is only written if `op` is not null. */
interface PlannedRecord { key: string; element: RestoreElement; op: "insert" | "update" | null; id: number; name: string; source: number }
/** `isKept`: the states it is made of cannot get lost, so they need not be held until they are written. `places` as in `AlertStep`. */
interface PlannedAlert extends PlannedRecord { isKept: boolean; doc: () => string; places: StoredAlertPlace[] | null }
interface PlannedList extends PlannedRecord { kind: "list" | "list_members"; userIds: string[]; isKept: boolean; members: () => MemberChanges }
/** `widgetKind`, `settings` and `places` as in `WidgetStep`. */
interface PlannedWidget extends PlannedRecord { widgetKind: string; settings: string; places: StoredWidgetPlace[] }
/** `size` as in `OverlayStep`. The `id` of the first scene means nothing. */
interface PlannedOverlay extends PlannedRecord { size: { w: number; h: number } | null }
interface PlannedCounter extends Omit<PlannedRecord, "id"> { goal: number | null; value: CounterValue; taken: number[] }

/** A state to go back to, compared with today. */
interface Goal { row: StateRow; source: number; change: HistoryElement; current: ElementState | null; same: boolean; overwrites?: RestoreLastChange }

/**
 * The state of the channel as it would be after the restore, which every reference is checked against. It only reads the
 * tables. Asking for something deleted that can come back plans it too, and names it as `required`.
 */
export class TargetState implements ReferenceLookup, RuleTargets {
  readonly elements: RestoreElement[] = [];
  /** The prints of today of all elements the result depends on, null for a missing one. */
  readonly prints: Record<string, string | null> = {};
  private readonly tables: ReferenceLookup;
  private readonly alertIds: IdSpace;
  private readonly listIds: IdSpace;
  private readonly media = new Map<number, string | null>();
  private readonly alerts = new Map<string, PlannedAlert | null>();
  private readonly lists = new Map<string, PlannedList | null>();
  private readonly counters = new Map<string, PlannedCounter | null>();
  private readonly overlays = new Map<string, PlannedOverlay | null>();
  private readonly widgets = new Map<string, PlannedWidget | null>();
  private readonly direct: RestoreStep[] = [];
  /** Who asked for what, both as `kind:key`. */
  private readonly needs = new Map<string, Set<string>>();
  private requester: string | null = null;

  constructor(private readonly ctx: RestoreContext, private readonly selection: RestoreSelection) {
    this.tables = tableLookup(ctx, () => ctx.webhookTargets());
    this.alertIds = new IdSpace(ctx, "alert", removedIds(selection, "alert"));
    this.listIds = new IdSpace(ctx, "user_list", removedIds(selection, "list"));
    this.planOverlays();
    for (const [key, changes] of selected(selection, "media")) this.planMedia(key, changes);
    this.planLists();
    for (const [key, changes] of selected(selection, "counter")) this.counters.set(key, this.planCounter(key, changes));
    for (const [key, changes] of selected(selection, "alert")) this.alerts.set(key, this.planAlert(key, changes));
    this.alertIds.assign([...this.alerts.values()].filter((alert) => alert !== null && alert.op === "insert") as PlannedAlert[]);
    for (const [key, changes] of selected(selection, "widget")) this.widgets.set(key, this.planWidget(key, changes));
    new IdSpace(ctx, "widget", removedIds(selection, "widget"))
      .assign(planned(this.widgets).filter((widget) => widget.op === "insert"));
  }

  // Lookup for the validators.

  alertExists(id: number): boolean { return this.alertIds.has(id); }
  listExists(id: number): boolean { return this.listIds.has(id); }
  mediaKind(id: number): string | null { return this.media.get(id) ?? this.tables.mediaKind(id); }
  counterReserved(name: string): boolean { return !this.counters.get(name) && this.tables.counterReserved(name); }
  webhookExists(id: string): boolean { return this.tables.webhookExists(id); }

  // What rules need.

  /** Everything that `ask` asks for is for this element. If that turns out to be impossible, it does not come along. */
  askFor<T>(requester: string, ask: () => T): T {
    const outer = this.requester;
    this.requester = requester;
    const result = ask();
    this.requester = outer;
    return result;
  }

  private need(element: string, requester = this.requester): void {
    if (requester !== null) this.needs.set(element, (this.needs.get(element) ?? new Set()).add(requester));
  }

  alertId(recordId: string): number | null {
    this.need(`alert:${recordId}`);
    const known = this.alerts.get(recordId)?.id ?? this.recordId("alert", recordId);
    if (known !== null) this.alertIds.keep(known);
    if (known !== null || this.alerts.has(recordId)) return known;
    const deletion = this.deletionOf("alert", recordId);
    if (!deletion) return null;
    const alert = this.planAlert(recordId, [deletion], true);
    this.alerts.set(recordId, alert);
    if (alert) this.alertIds.assign([alert]);
    return alert?.id ?? null;
  }

  listId(recordId: string): number | null {
    this.need(`list:${recordId}`);
    const known = this.lists.get(recordId)?.id ?? this.recordId("user_list", recordId);
    if (known !== null) this.listIds.keep(known);
    if (known !== null || this.lists.has(recordId)) return known;
    const deletion = this.deletionOf("list", recordId);
    if (!deletion) return null;
    const list = this.planList(recordId, [deletion], true);
    this.lists.set(recordId, list);
    if (list) this.listIds.assign([list]);
    return list?.id ?? null;
  }

  provideCounter(name: string): boolean {
    this.need(`counter:${name}`);
    if (this.counters.get(name) || this.ctx.sql.exec("SELECT 1 FROM counter WHERE name = ?", name).toArray().length > 0) return true;
    if (!this.counters.has(name)) {
      const deletion = this.deletionOf("counter", name);
      if (deletion) this.counters.set(name, this.planCounter(name, [deletion], true));
    }
    // Without a reservation the counter comes into being with the first event that counts.
    return Boolean(this.counters.get(name)) || !this.tables.counterReserved(name);
  }

  counterName(name: string): string | undefined { return latestDeletion(this.ctx, "counter", name)?.name; }

  /** The kind of a medium that is there or can be taken out of the trash. */
  provideMedia(id: number): string | null {
    this.need(`media:${String(id)}`);
    const known = this.mediaKind(id);
    if (known !== null || this.media.has(id) || this.isExcluded("media", String(id))) return known;
    this.planMedia(String(id), null);
    return this.media.get(id) ?? null;
  }

  /** Whether `alertId` would find the alert, without planning anything. */
  canProvideAlert(recordId: string): boolean {
    if (this.alerts.has(recordId)) return this.alerts.get(recordId) !== null || this.recordId("alert", recordId) !== null;
    return this.recordId("alert", recordId) !== null || this.deletionOf("alert", recordId) !== null;
  }

  /** Selected alerts that are missing today and come back. */
  returningAlerts(): Set<string> {
    return new Set([...this.alerts].filter(([, alert]) => alert?.op === "insert" && !alert.element.required).map(([key]) => key));
  }

  alertName(recordId: string): string | undefined {
    return this.alerts.get(recordId)?.name ??
      this.ctx.sql.exec<{ name: string }>("SELECT name FROM alert WHERE record_id = ?", recordId).toArray()[0]?.name ??
      latestDeletion(this.ctx, "alert", recordId)?.name;
  }

  isExcluded(kind: string, key: string): boolean { return this.selection.excluded.has(`${kind}:${key}`); }

  /** Adds the answer for one element. Issues make it `limited`, unless it is impossible. */
  report(changes: readonly HistoryElement[], issues: readonly RestoreIssue[] = [],
    more: { impossible?: boolean; required?: boolean; name?: string; overwrites?: RestoreLastChange | null | undefined } = {}): RestoreElement {
    const last = changes.at(-1)!;
    const element: RestoreElement = {
      kind: last.kind as ChangeElementKind, key: last.key, name: more.name ?? last.name,
      status: more.impossible ? "impossible" : issues.length > 0 ? "limited" : "full", issues: [...issues],
      ...(more.overwrites && !more.impossible ? { overwrites: more.overwrites } : {}), ...(more.required ? { required: true as const } : {}),
      source_seqs: [...new Set(changes.map((change) => change.seq))]
    };
    this.elements.push(element);
    return element;
  }

  refuse(changes: readonly HistoryElement[], code: RestoreIssueCode, required = false): null {
    this.report(changes, [{ code }], { impossible: true, required });
    return null;
  }

  // Settings come last, but need media.

  planSettings(): void {
    for (const [key, changes] of selected(this.selection, "settings")) this.askFor(`settings:${key}`, () => this.planSettingsGroup(key, changes));
  }

  private isNeeded({ kind, key, required }: RestoreElement): boolean {
    return !required || !this.needs.has(`${kind}:${key}`) || this.isAskedFor(`${kind}:${key}`);
  }

  /** Whether something that comes back asked for this element (`kind:key`). Final only after `finish`. */
  isAskedFor(needed: string): boolean {
    const requesters = this.needs.get(needed);
    return requesters !== undefined && this.elements.some((element) => requesters.has(`${element.kind}:${element.key}`) &&
      element.status !== "impossible" && this.isNeeded(element));
  }

  /** Forgets what was only fetched for something that is impossible. */
  private dropUnneeded(): void {
    const unneeded = new Set(this.elements.filter((element) => !this.isNeeded(element)));
    if (unneeded.size === 0) return;
    this.elements.splice(0, this.elements.length, ...this.elements.filter((element) => !unneeded.has(element)));
    for (const { kind, key } of unneeded) {
      if (kind === "alert") this.alerts.delete(key);
      if (kind === "list") this.lists.delete(key);
      if (kind === "counter") this.counters.delete(key);
      if (kind === "media") this.direct.splice(0, this.direct.length,
        ...this.direct.filter((step) => step.kind !== "media" || step.key !== key));
    }
  }

  /** Limits and names over the whole selection. Call it once, after everything that can still ask for something. */
  finish(): RestoreStep[] {
    this.dropUnneeded();
    const today = (kind: string, query: string): Named[] => this.ctx.sql.exec<Named>(query).toArray()
      .filter((record) => !this.selection.removed.has(`${kind}:${record.key}`));
    const alerts = planned(this.alerts);
    const alertsToday = today("alert", "SELECT record_id AS key, name FROM alert");
    limit(alerts, ALERT_LIMIT - alertsToday.length);
    name(alerts, alertsToday, 80, (text) => text);
    const lists = planned(this.lists);
    const listsToday = today("list", "SELECT record_id AS key, name, system FROM user_list");
    limit(lists, USER_LIST_LIMIT - listsToday.filter((list) => list.system === 0).length);
    name(lists, listsToday, 40, (text) => text);
    const counters = planned(this.counters);
    name(counters, today("counter", "SELECT name AS key, label AS name FROM counter"), 50, (text) => text.trim().toLowerCase());
    const widgets = planned(this.widgets);
    const widgetsToday = today("widget", "SELECT record_id AS key, name, kind FROM widget");
    limit(widgets, WIDGET_LIMIT - widgetsToday.length);
    for (const kind of new Set(widgets.map((widget) => widget.widgetKind))) {
      const max = widgetKindInfo(kind)?.max;
      if (max !== undefined) limit(widgets.filter((widget) => widget.widgetKind === kind && isWritten(widget)),
        max - widgetsToday.filter((widget) => widget.kind === kind).length);
    }
    name(widgets, widgetsToday, WIDGET_NAME_MAX, (text) => text);
    return [...this.direct, ...planned(this.overlays).filter(isWritten).map(overlayStep), ...lists.filter(isWritten).map(listStep),
      ...counters.filter(isWritten).map((counter): RestoreStep => ({ kind: "counter", op: counter.op!, key: counter.key,
        source_seq: counter.source, label: counter.name, goal: counter.goal, value: counter.value, source_seqs: counter.taken })),
      ...widgets.filter(isWritten).map(widgetStep), ...alerts.filter(isWritten).map(alertStep)];
  }

  private recordId(table: "alert" | "user_list", recordId: string): number | null {
    return this.ctx.sql.exec<{ id: number }>(`SELECT id FROM ${table} WHERE record_id = ?`, recordId).toArray()[0]?.id ?? null;
  }

  private deletionOf(kind: ChangeElementKind, key: string): HistoryElement | null {
    return this.isExcluded(kind, key) ? null : latestDeletion(this.ctx, kind, key);
  }

  /** The state before the oldest change; the reason if there is none. */
  private goal(changes: readonly HistoryElement[], current: ElementState | null): Goal | RestoreIssueCode {
    const taken = changes.filter(isTaken);
    const oldest = taken[0];
    if (!oldest) return "not_restorable";
    this.prints[`${oldest.kind}:${oldest.key}`] = current?.print ?? null;
    const stored = storedState(this.ctx, oldest);
    if (!stored.ok) return stored.issue;
    const kind = oldest.kind as ChangeElementKind;
    const row = current === null ? stored.row : completeState(stored.row, current.row);
    // A place that is off and says nothing else is in no print, but still in the list of the scene.
    const same = current !== null && effectivePrint(kind, row) === effectivePrint(kind, current.row) &&
      (kind !== "alert" || canonicalJson(row.places) === canonicalJson(current.row.places));
    return { row, source: oldest.seq, change: oldest, current, same,
      ...(current === null || same || isUntouchedSince(this.ctx, taken, current.print) || this.isLeftByCleanup(taken, current) ? {}
        : { overwrites: lastOtherChange(this.ctx, taken, [oldest.kind]) }) };
  }

  /**
   * Whether `taken` led to a state that differs from today's only in a `media_id` that does nothing: a write since then
   * left it out, which is no work that could get lost.
   */
  private isLeftByCleanup(taken: readonly HistoryElement[], current: ElementState): boolean {
    const latest = taken.at(-1)!;
    if (latest.kind !== "alert") return false;
    const today = effectivePrint("alert", current.row);
    return changesSince(this.ctx, latest.kind, latest.key, latest.seq).some((change) => {
      if (change.seq <= latest.seq || change.stateVersion === null) return false;
      const stored = storedState(this.ctx, change);
      return stored.ok && statePrint("alert", stored.row) === latest.afterPrint && effectivePrint("alert", stored.row) === today;
    }) && isUntouchedSince(this.ctx, taken, latest.afterPrint);
  }

  /** `changes` is null for a medium that something needs. Media without a state can only be taken out of the trash. */
  private planMedia(key: string, changes: readonly HistoryElement[] | null): void {
    const id = Number(key);
    const row = this.ctx.sql.exec<{ id: number; name: string; kind: string; duration_ms: number | null; trim_start_ms: number | null;
      trim_end_ms: number | null; volume: number | null; pending_deletion: number; trashed_at: number | null }>(
      `SELECT id, name, kind, duration_ms, trim_start_ms, trim_end_ms, volume, pending_deletion, trashed_at FROM media WHERE id = ?`,
      Number.isSafeInteger(id) ? id : 0).toArray()[0];
    const inTrash = row !== undefined && row.trashed_at !== null && row.trashed_at > this.ctx.now - MEDIA_TRASH_RETENTION_MS;
    const current = row?.pending_deletion === 0 ? readElementState(this.ctx, "media", key) : null;
    // The time tells one stay in the trash from the next.
    this.prints[`media:${key}`] = current?.print ?? (inTrash ? `trash:${String(row.trashed_at)}` : null);
    if (changes === null) {
      if (!inTrash) return;
      const entry = this.ctx.sql.exec<{ seq: number }>("SELECT seq FROM change_entry WHERE operation_id = ?",
        trashOperationId(id, row.trashed_at!)).toArray()[0];
      this.elements.push({ kind: "media", key, name: row.name, status: "full", issues: [], required: true,
        source_seqs: entry ? [entry.seq] : [] });
      this.media.set(id, row.kind);
      this.direct.push({ kind: "media", key, id, source_seq: entry?.seq ?? null, untrash: true, values: null });
      return;
    }
    if (!row || (current === null && !inTrash)) {
      this.media.set(id, null);
      this.report(changes, [{ code: "media_missing", name: row?.name ?? changes.at(-1)!.name }], { impossible: true });
      return;
    }
    const printed = this.prints[`media:${key}`] ?? null;
    const goal = this.goal(changes, current);
    this.prints[`media:${key}`] = printed;
    const isDeletion = changes.some((change) => change.action === "delete");
    if (typeof goal === "string" && !(isDeletion && (goal === "not_restorable" || goal === "state_lost"))) {
      this.refuse(changes, goal);
      return;
    }
    const trim = typeof goal === "string" ? null
      : { trim_start_ms: (goal.row.trim_start_ms ?? null) as number | null, trim_end_ms: (goal.row.trim_end_ms ?? null) as number | null };
    if (trim && validateMediaTrim(trim, row).length > 0) {
      // Valid without a length means: it only does not fit into the file as it is now, after a replacement.
      this.refuse(changes, validateMediaTrim(trim, { kind: row.kind, duration_ms: null }).length === 0
        ? "trim_exceeds_file" : "old_format");
      return;
    }
    const wanted = typeof goal === "string" || !trim ? null
      : { name: String(goal.row.name), ...trim, volume: (goal.row.volume ?? null) as number | null };
    if (wanted && !isMediaVolume(wanted.volume)) {
      this.refuse(changes, "corrupt");
      return;
    }
    const values = wanted && (wanted.name !== row.name || wanted.trim_start_ms !== row.trim_start_ms ||
      wanted.trim_end_ms !== row.trim_end_ms || wanted.volume !== row.volume) ? wanted : null;
    this.media.set(id, row.kind);
    // A deletion alone changes nothing that could be lost, another change does.
    const isLost = goal === "state_lost" && changes.some((change) => change.action !== "delete" && change.stateVersion !== null);
    this.report(changes, isLost ? [{ code: "state_lost" }] : [], { overwrites: typeof goal === "string" ? undefined : goal.overwrites });
    if (current === null || values) this.direct.push({ kind: "media", key, id, untrash: current === null, values,
      source_seq: typeof goal === "string" ? changes[0]!.seq : goal.source });
  }

  private planAlert(key: string, changes: readonly HistoryElement[], required = false): PlannedAlert | null {
    const goal = this.goal(changes, readElementState(this.ctx, "alert", key));
    if (typeof goal === "string") return this.refuse(changes, goal, required);
    const { row, current } = goal;
    const text = String(row.name);
    const places = (row.places ?? null) as StoredAlertPlace[] | null;
    if (goal.same) return { key, places, element: this.report(changes, [], { name: text }), op: null, id: Number(current!.row.id), name: text,
      source: goal.source, isKept: true, doc: storedDocument(this.ctx, goal.change, null) };
    const kinds = new Map<number, string | null>();
    const repaired = this.askFor(`alert:${key}`, () => repairDocument(stripInertMedia(parseJson(String(row.doc))), (id) => {
      const kind = this.provideMedia(id);
      kinds.set(id, kind);
      return kind;
    }));
    const issues = repaired.missing.map((id) => this.missingMedia(id));
    if (validateAlertName(text) || !validateAlertDocument(this, deriveVideoAnchors(repaired.doc)).valid) {
      this.report(changes, issues.length > 0 ? issues : [{ code: "old_format" }], { impossible: true, required });
      return null;
    }
    return { key, places, element: this.report(changes, issues, { name: text, required, overwrites: goal.overwrites }),
      op: current ? "update" : "insert", id: Number(current ? current.row.id : row.id), name: text, source: goal.source,
      isKept: goal.change.guarded, doc: storedDocument(this.ctx, goal.change, repaired.missing.length > 0 ? kinds : null) };
  }

  private missingMedia(id: number): RestoreIssue {
    const name = lastMediaName(this.ctx, id);
    return { code: "media_missing", ...(name === undefined ? {} : { name }) };
  }

  /** Nothing asks for a scene that is not selected, so this can be finished before all that is in scenes. */
  private planOverlays(): void {
    for (const [key, changes] of selected(this.selection, "overlay")) this.overlays.set(key, this.planOverlay(key, changes));
    const overlays = planned(this.overlays);
    const today = this.ctx.sql.exec<Named>("SELECT record_id AS key, name FROM overlay WHERE record_id <> ?", MAIN_OVERLAY).toArray();
    limit(overlays, OVERLAY_LIMIT - 1 - today.length);
    name(overlays, [{ key: MAIN_OVERLAY, name: mainOverlayName(this.ctx) }, ...today], OVERLAY_NAME_MAX, (text) => text);
    new IdSpace(this.ctx, "overlay", new Set()).assign(overlays.filter((overlay) => overlay.op === "insert"));
  }

  /** A scene that somebody created has no state before that, so taking something back never deletes one. */
  private planOverlay(key: string, changes: readonly HistoryElement[]): PlannedOverlay | null {
    const goal = this.goal(changes, readElementState(this.ctx, "overlay", key));
    if (typeof goal === "string") return this.refuse(changes, goal);
    const { row, current } = goal;
    const text = String(row.name);
    const size = key === MAIN_OVERLAY ? null : { w: Number(row.w), h: Number(row.h) };
    const isSize = (value: number): boolean => Number.isInteger(value) && numberInRange(value, OVERLAY_SIZE_MIN, OVERLAY_SIZE_MAX);
    if (text.trim().length < 1 || text.length > OVERLAY_NAME_MAX || key.length > WIDGET_OVERLAY_MAX ||
        (size !== null && !(isSize(size.w) && isSize(size.h)))) return this.refuse(changes, "old_format");
    return { key, element: this.report(changes, [], { name: text, overwrites: goal.overwrites }), id: Number((current?.row ?? row).id),
      op: goal.same ? null : current ? "update" : "insert", name: text, source: goal.source, size };
  }

  /** Whether there will be a scene with this key. */
  private hasOverlay(key: string): boolean {
    const overlay = this.overlays.get(key);
    return overlayExists(this.ctx, key) || (overlay ? overlay.element.status !== "impossible" : false);
  }

  /** An image that is gone for good leaves its item, as with an import. */
  private planWidget(key: string, changes: readonly HistoryElement[]): PlannedWidget | null {
    const goal = this.goal(changes, readElementState(this.ctx, "widget", key));
    if (typeof goal === "string") return this.refuse(changes, goal);
    const { row, current } = goal;
    const [widgetKind, text, settings] = [String(row.kind), String(row.name), String(row.settings)];
    const common = { key, source: goal.source, name: text, widgetKind, places: row.places as StoredWidgetPlace[] };
    // Its address is in no state, so it neither comes back nor makes a difference to one.
    // An entry without `fields` is a deletion or an import; one with none changed nothing and does not count.
    const changedFields = changes.filter(isTaken).map(({ summary }) => Array.isArray(summary.fields) ? summary.fields : null)
      .filter((fields) => fields?.length !== 0);
    const isAddressChanged = changedFields.some((fields) => fields?.includes("address"));
    // Changes of the address alone leave nothing to take back; all else that differs from their state came later.
    const isAddressOnly = changedFields.length > 0 && changedFields.every((fields) => fields?.length === 1 && fields[0] === "address");
    // A deleted widget does not come back for the address alone either.
    if (isAddressOnly && !current) return this.refuse(changes, "not_restorable");
    if (current && (goal.same ? isAddressChanged : isAddressOnly)) return this.refuse(changes, "address_kept");
    if (goal.same) return { ...common, element: this.report(changes, [], { name: text }), op: null, id: Number(current!.row.id), settings };
    const info = widgetKindInfo(widgetKind);
    const stored = decodeWidgetSettings(settings);
    // Settings of a later version could be valid by accident and mean something else.
    const checked = info && stored && stored.v <= info.v ? info.validate(stored.settings) : null;
    if (!info || !checked?.ok || text.length < 1 || text.length > WIDGET_NAME_MAX ||
        common.places.length > STORED_PLACE_LIMIT || common.places.filter(([overlay]) => this.hasOverlay(overlay)).length > WIDGET_PLACE_LIMIT ||
        !common.places.every(([overlay, x, y, sw]) => overlay.length > 0 && overlay.length <= WIDGET_OVERLAY_MAX &&
          validateWidgetPlace({ x, y, sw })) ||
        new Set(common.places.map(([overlay]) => overlay)).size < common.places.length) return this.refuse(changes, "old_format");
    if (!this.ctx.widgetKindUsable(widgetKind)) return this.refuse(changes, "not_restorable");
    const media = widgetMedia(widgetKind, checked.settings);
    const kept = this.askFor(`widget:${key}`, () => media.filter((id) => this.provideMedia(id) === "image"));
    const issues = media.filter((id) => !kept.includes(id)).map((id) => this.missingMedia(id));
    if (widgetKind === "web_page" && !current) issues.push({ code: "address_missing" });
    else if (isAddressChanged) issues.push({ code: "address_kept" });
    return { ...common, element: this.report(changes, issues, { name: text, overwrites: goal.overwrites }), op: current ? "update" : "insert",
      id: Number((current?.row ?? row).id),
      settings: encodeWidgetSettings(info, remapWidgetMedia(widgetKind, checked.settings, new Map(kept.map((id) => [id, id])))) };
  }

  /** A list and changes of its members belong together: both are taken back in the order of the entries. */
  private planLists(): void {
    const all = new Map(selected(this.selection, "list").map(([key, changes]) => [key, [...changes]]));
    for (const [key, changes] of selected(this.selection, "list_members")) all.set(key, [...all.get(key) ?? [], ...changes]);
    for (const [key, changes] of all) this.lists.set(key, this.planList(key, changes.sort((a, b) => a.seq - b.seq || a.id - b.id)));
    this.listIds.assign([...this.lists.values()].filter((list) => list !== null && list.op === "insert") as PlannedList[]);
  }

  private planList(key: string, changes: readonly HistoryElement[], required = false): PlannedList | null {
    const { ctx } = this;
    const current = readElementState(ctx, "list", key);
    let whole = changes.filter((change) => change.kind === "list");
    const some = changes.filter((change) => change.kind === "list_members");
    let isFetched = required;
    if (!current && whole.length === 0) {
      const deletion = this.deletionOf("list", key);
      if (!deletion) return this.refuse(some, "list_missing");
      whole = [deletion];
      isFetched = true;
      this.need(`list:${key}`, `list_members:${key}`);
    }
    let goal: Goal | null = null;
    if (whole.length > 0) {
      const found = this.goal(whole, current);
      if (typeof found === "string") {
        this.refuse(whole, found, isFetched);
        if (some.length === 0) return null;
        if (!current) return this.refuse(some, "list_missing");
      } else goal = found;
    }
    let membersIssue: RestoreIssueCode | null = null;
    const stateful = some.filter((change) => change.stateVersion !== null);
    if (some.length > 0 && stateful.length === 0) membersIssue = "not_restorable";
    for (const change of stateful) {
      const state = storedState(ctx, change);
      if (!state.ok) membersIssue ??= state.issue;
    }
    if (membersIssue) this.refuse(some, membersIssue);
    if (membersIssue && !goal) return null;

    const applied = membersIssue ? [] : stateful;
    const { before, members, userIds, upsert, remove } = memberChanges(ctx, key, goal?.change ?? null, applied);
    const text = goal ? String(goal.row.name) : current!.name;
    const refuse = (issue: RestoreIssue): null => {
      if (goal) this.report(whole, [issue], { impossible: true, required: isFetched });
      if (some.length > 0 && !membersIssue) this.report(some, [issue], { impossible: true });
      return null;
    };
    if ((goal && !isListName(text)) || !upsert.every(([id, login, displayName]) =>
      isTwitchId(id) && isLogin(login) && isDisplayName(displayName))) return refuse({ code: "old_format" });
    if (members.size > LIST_MEMBER_LIMIT) {
      const added = upsert.filter(([id]) => !before.has(id)).length;
      return refuse({ code: "limit_reached", free: Math.max(0, LIST_MEMBER_LIMIT - (members.size - added)) });
    }
    const inserted = current === null;
    if (!goal) this.prints[`list_members:${key}`] = readMembersState(ctx, key, [...userIds].sort())?.print ?? null;
    const isWritten = inserted || upsert.length > 0 || remove.length > 0 || (goal !== null && !goal.same);
    const element = goal ? this.report(whole, [], { name: text, required: isFetched,
      overwrites: goal.overwrites && this.otherListChange(changes) }) : null;
    const other = some.length > 0 && !membersIssue && !goal && isWritten ? this.otherMemberChange(some, userIds) : null;
    const memberElement = some.length > 0 && !membersIssue ? this.report(some, [], { overwrites: other }) : null;
    return { key, element: (element ?? memberElement)!, kind: goal ? "list" : "list_members", id: Number((current?.row ?? goal!.row).id),
      op: !isWritten ? null : inserted ? "insert" : "update", name: text, source: goal?.source ?? some[0]!.seq,
      userIds: [...userIds].sort(), isKept: [...goal ? [goal.change] : [], ...applied].every((change) => change.guarded),
      members: storedMembers(ctx, key, goal?.change ?? null, applied) };
  }

  /** The state of a list contains its members, so changes of them count too; null if all of them are selected. */
  private otherListChange(changes: readonly HistoryElement[]): RestoreLastChange | null {
    const other = lastOtherChange(this.ctx, changes, ["list", "list_members"]);
    return other.at === null && changes.some((change) => change.kind === "list_members") ? null : other;
  }

  /** The last change of one of these members that is not selected; null if there is none. */
  private otherMemberChange(changes: readonly HistoryElement[], userIds: ReadonlySet<string>): RestoreLastChange | null {
    const known = new Set(changes.map((change) => change.id));
    const last = changesSince(this.ctx, "list_members", changes[0]!.key, changes[0]!.seq).filter((change) => {
      const stored = known.has(change.id) ? null : storedState(this.ctx, change);
      return stored?.ok && (stored.row.user_ids as string[]).some((id) => userIds.has(id));
    }).at(-1);
    return last ? { actor: last.actor, at: last.at } : null;
  }

  private planCounter(key: string, changes: readonly HistoryElement[], required = false): PlannedCounter | null {
    const goal = this.goal(changes, readElementState(this.ctx, "counter", key));
    // The print does not contain the value. Events move it all the time, but what somebody did to it has an entry.
    const { seq } = this.ctx.sql.exec<{ seq: number | null }>(
      "SELECT MAX(seq) AS seq FROM change_element WHERE element_kind = 'counter' AND element_key = ?", key).one();
    this.prints[`counter:${key}`] = `${this.prints[`counter:${key}`] ?? "missing"}@${String(seq)}`;
    if (typeof goal === "string") return this.refuse(changes, goal, required);
    const { row, current } = goal;
    const known = new Set(changes.map((change) => change.id));
    const later = changesSince(this.ctx, "counter", key, changes[0]!.seq).filter((change) => !known.has(change.id));
    // The value of a missing counter is the one of its last deletion, which its creation still is a part of.
    const back = new Set(changes.filter((change) => addsUp(change) && isTakenBack(change.seq, later) &&
      !(current === null && isCreation(change))));
    // Nobody can tell whether the value of an extended change came back already, so the counter keeps its value.
    const isUnsure = current !== null && changes.some((change) => addsUp(change) && !back.has(change) && isExtended(this.ctx, change));
    const done = isUnsure ? new Set(changes.filter((change) => addsUp(change) || change.action === "set_value")) : back;
    if (done.size > 0 && (!isUnsure || goal.same) && !changes.some((change) => isTaken(change) && !done.has(change))) {
      return this.refuse(changes, isUnsure ? "state_lost" : "not_restorable", required);
    }
    const label = String(row.label).trim();
    const limitValue = row.goal as number | null;
    if (!isCounterName(key) || label.length < 1 || label.length > 50 ||
        (limitValue !== null && !(Number.isSafeInteger(limitValue) && numberInRange(limitValue, 1, 1_000_000_000)))) {
      return this.refuse(changes, "old_format", required);
    }
    const value = this.counterValue(key, changes, done, current !== null, later.some(isCreation));
    if (value === null) return this.refuse(changes, "state_lost", required);
    const isSame = goal.same && "add" in value && value.add === 0;
    const other = isSame || current === null || ("add" in value && value.add === 0) ? undefined
      : later.filter((change) => addsUp(change) || change.action === "set_value").at(-1);
    const overwrites = goal.overwrites ?? (other && { actor: other.actor, at: other.at });
    return { key, element: this.report(changes, isUnsure ? [{ code: "state_lost" }] : [], { name: label, required, overwrites }), name: label,
      op: isSame ? null : current ? "update" : "insert", source: goal.source, goal: limitValue, value,
      taken: [...new Set(changes.filter((change) => isTaken(change) && !done.has(change)).map((change) => change.seq))] };
  }

  /**
   * Takes the changes back from the newest on. A reset and an import had a value to go on from, so what was counted since
   * is kept. A value that somebody set (`set_value`) was wrong before or after, so the old one replaces it. Every other
   * change left the value alone, and so do those in `done`, whose value came back already or is to stay. A missing counter starts with
   * the value of its deletion, unless an import that is not selected created it again in between (`isRecreated`). If a
   * selected import created it after a deletion, what was counted since is added to the value of that. Null if a state is
   * lost.
   */
  private counterValue(key: string, changes: readonly HistoryElement[], done: ReadonlySet<HistoryElement>, exists: boolean,
    isRecreated: boolean): CounterValue | null {
    let value: CounterValue | null = exists ? { add: 0 } : null;
    const valueOf = (change: HistoryElement | null): number | null => {
      const stored = change ? storedState(this.ctx, change) : null;
      return stored?.ok ? stored.row.value as number : null;
    };
    const taken = changes.filter(isTaken);
    if (!exists) {
      const last = (isRecreated ? null : valueOf(latestDeletion(this.ctx, "counter", key))) ?? valueOf(taken.at(-1)!);
      if (last === null) return null;
      value = { set: last };
    }
    for (const [index, change] of [...taken.entries()].reverse()) {
      if (isCreation(change)) {
        const deletion = taken[index - 1];
        if (done.has(change) || !deletion || deletion.afterPrint !== null || typeof change.summary.value !== "number") continue;
        const old = valueOf(deletion);
        if (old === null) return null;
        value = plus(value!, old - change.summary.value);
        continue;
      }
      const isReset = change.action === "reset";
      if (done.has(change) || (change.action !== "set_value" && !addsUp(change))) continue;
      const before = valueOf(change);
      if (before === null) return null;
      if (change.action === "set_value") {
        value = { set: before };
        continue;
      }
      const more: number = before - (isReset ? 0 : change.summary.value as number);
      value = plus(value!, more);
    }
    return value;
  }

  private planSettingsGroup(key: string, changes: readonly HistoryElement[]): void {
    if (readSettings(this.ctx, key) === null) {
      this.refuse(changes, "old_format");
      return;
    }
    const goal = this.goal(changes, readElementState(this.ctx, "settings", key));
    if (typeof goal === "string") {
      this.refuse(changes, goal);
      return;
    }
    const issues: RestoreIssue[] = [];
    const content = { ...goal.row };
    let values = content;
    if (key === "topfi") {
      delete content.overlay;
      const today = goal.current?.row.overlay ?? MAIN_OVERLAY;
      let overlay = goal.row.overlay ?? today;
      // Topfi always is in exactly one scene, so it stays where it is.
      if (overlay !== today && !this.hasOverlay(String(overlay))) {
        const lost = latestDeletion(this.ctx, "overlay", String(overlay))?.name;
        issues.push({ code: "overlay_missing", ...(lost === undefined ? {} : { name: lost }) });
        overlay = today;
      }
      values = { ...content, overlay };
    }
    if (!goal.same) {
      if (key === "topfi" && Object.keys(content).length > 0) {
        const { preview_media_id: preview = null, embed } = values;
        if (embed !== undefined && !isTopfiEmbed(embed) || (preview !== null && !Number.isSafeInteger(preview))) {
          this.refuse(changes, "old_format");
          return;
        }
        if (preview !== null && this.provideMedia(preview as number) !== "image") {
          issues.push(this.missingMedia(preview as number));
          values = { ...values, preview_media_id: null };
        }
        if (values.enabled === true && !hasStoredTopfiSecret(this.ctx.readKv("topfi_secret"))) {
          issues.push({ code: "topfi_not_configured" });
          values = { ...values, enabled: false };
        }
      } else if (key === "voice") {
        if (Object.keys(values).length > 0 && !isGoogleTtsVoice(values.voice)) {
          this.refuse(changes, "old_format");
          return;
        }
      } else if (key === "block_terms" || Object.hasOwn(CONFIG_GROUPS, key)) {
        const { scene_bg: background, ...others } = values;
        const image = isRecord(background) && background.kind === "image" && Number.isSafeInteger(background.media_id) &&
          Object.keys(background).length === 2 ? background.media_id as number : null;
        // Without its image nothing of a background is left, so the one of today stays.
        if (image !== null && this.provideMedia(image) !== "image") {
          this.report(changes, [this.missingMedia(image)], { impossible: true });
          return;
        }
        if (!this.ctx.validateSettings(image === null ? values : others)) {
          this.refuse(changes, "old_format");
          return;
        }
      }
    }
    const isChanged = statePrint("settings", values) !== goal.current?.print;
    this.report(changes, issues, { overwrites: isChanged ? goal.overwrites : undefined });
    if (isChanged) this.direct.push({ kind: "settings", key, source_seq: goal.source, values });
  }
}

/** Rebuilds the state there would be after the restore from the selection; rules are planned on top of it. */
export function buildTargetState(ctx: RestoreContext, selection: RestoreSelection): TargetState {
  return new TargetState(ctx, selection);
}

/**
 * Whether a change can be taken back: it has a state before, or there was nothing before an import. Not for a scene that was
 * copied, the only creation with states: it stays, and so do the places it gave to alerts and widgets.
 */
function isTaken(change: HistoryElement): boolean {
  return change.stateVersion !== null && change.action !== "create" || isCreation(change);
}

function plus(value: CounterValue, more: number): CounterValue {
  return "set" in value ? { set: value.set + more } : { add: value.add + more };
}

/** A state that was there while planning. */
export function requireState(ctx: HistoryContext, change: HistoryElement): StateRow {
  const stored = storedState(ctx, change);
  if (!stored.ok) throw new Error("restore_state_missing");
  return stored.row;
}

// `storedDocument` and `storedMembers` stand here so that what they return holds on to its arguments only, and to no state.

/**
 * The document of a stored alert, without a `media_id` that does nothing, without its missing media if `kinds` are given
 * and with the anchors that `tts.order` asks for. The stored text itself if none of this changes anything.
 */
function storedDocument(ctx: HistoryContext, change: HistoryElement, kinds: ReadonlyMap<number, string | null> | null): () => string {
  return () => {
    const text = String(requireState(ctx, change).doc);
    const stored = parseJson(text);
    const clean = stripInertMedia(stored);
    const doc = deriveVideoAnchors(kinds ? repairDocument(clean, (id) => kinds.get(id) ?? null).doc : clean);
    return doc === stored ? text : JSON.stringify(doc);
  };
}

function storedMembers(ctx: RestoreContext, key: string, goal: HistoryElement | null, changes: readonly HistoryElement[]): () => MemberChanges {
  return () => {
    const { upsert, remove } = memberChanges(ctx, key, goal, changes);
    return { upsert, remove };
  };
}

/**
 * The members of a list today (`before`) and afterwards: those before `goal`, a change of the whole list, or those of today,
 * without the `changes` of single members, the oldest first. `userIds` are all people the latter are about.
 */
function memberChanges(ctx: RestoreContext, key: string, goal: HistoryElement | null, changes: readonly HistoryElement[]):
MemberChanges & { before: Map<string, StoredListMember>; members: Map<string, StoredListMember>; userIds: Set<string> } {
  const byId = (members: unknown): Map<string, StoredListMember> =>
    new Map((members as StoredListMember[] | undefined ?? []).map((member) => [member[0], member]));
  const before = byId(readElementState(ctx, "list", key)?.row.members);
  const members = goal ? byId(requireState(ctx, goal).members) : new Map(before);
  const userIds = new Set<string>();
  for (const change of [...changes].reverse()) {
    // An older state of the whole list already is without this change.
    if (goal && change.seq >= goal.seq) continue;
    const row = requireState(ctx, change);
    const kept = byId(row.members);
    for (const id of row.user_ids as string[]) {
      userIds.add(id);
      const member = kept.get(id);
      if (member) members.set(id, member); else members.delete(id);
    }
  }
  const upsert = [...members.values()].filter((member) => {
    const old = before.get(member[0]);
    return !old || old[1] !== member[1] || old[2] !== member[2];
  }).sort((a, b) => a[0] < b[0] ? -1 : 1);
  return { before, members, userIds, upsert, remove: [...before.keys()].filter((id) => !members.has(id)).sort() };
}

function listStep({ kind, op, key, source, id, name: text, userIds, isKept, members }: PlannedList): RestoreStep {
  const common = { key, source_seq: source, id, upsert: [], remove: [] };
  const step: ListStep | ListMembersStep = kind === "list" ? { kind, op: op!, name: text, ...common } : { kind, user_ids: userIds, ...common };
  setContent(step, "upsert", isKept, () => members().upsert);
  setContent(step, "remove", isKept, () => members().remove);
  return step;
}

function alertStep({ op, key, source, id, name: text, isKept, doc, places }: PlannedAlert): RestoreStep {
  const step: AlertStep = { kind: "alert", op: op!, key, source_seq: source, id, name: text, doc: "", places };
  setContent(step, "doc", isKept, doc);
  return step;
}

function widgetStep({ op, key, source, id, name: text, widgetKind, settings, places }: PlannedWidget): RestoreStep {
  return { kind: "widget", op: op!, key, source_seq: source, id, name: text, widget_kind: widgetKind, settings, places };
}

function overlayStep({ op, key, source, id, name: text, size }: PlannedOverlay): RestoreStep {
  return { kind: "overlay", op: op!, key, source_seq: source, id: size === null ? null : id, name: text, size };
}

interface Named extends Record<string, SqlStorageValue> { key: string; name: string }

function planned<T>(records: ReadonlyMap<string, T | null>): T[] {
  return [...records.values()].filter((record): record is T => record !== null);
}

function isWritten(record: { op: string | null; element: RestoreElement }): boolean {
  return record.op !== null && record.element.status !== "impossible";
}

/** What does not fit is impossible, so that the user decides what to leave out. */
export function limit(records: ReadonlyArray<{ op: string | null; element: RestoreElement }>, room: number): void {
  const free = Math.max(0, room);
  for (const { element } of records.filter((record) => record.op === "insert").slice(free)) {
    element.status = "impossible";
    element.issues.push({ code: "limit_reached", free });
    delete element.overwrites;
  }
}

/** Gives a record that would take the name of another one a new name. Who has its name already today keeps it. */
function name(records: ReadonlyArray<{ key: string; name: string; op: string | null; element: RestoreElement }>,
  today: readonly Named[], length: number, compared: (name: string) => string): void {
  const written = records.filter(isWritten);
  const own = new Map(today.map((record) => [record.key, compared(record.name)]));
  const moving = written.filter((record) => own.get(record.key) !== compared(record.name));
  const free = new Set(moving.map((record) => record.key));
  const taken = new Set([...own].filter(([key]) => !free.has(key)).map(([, text]) => text));
  for (const record of moving) {
    const next = restoredName(record.name, (candidate) => taken.has(compared(candidate)), length);
    taken.add(compared(next));
    if (next === record.name) continue;
    record.name = next;
    record.element.new_name = next;
    record.element.issues.push({ code: "name_taken" });
    record.element.status = "limited";
  }
}

/** As the settings of Topfi accept it. */
function isTopfiEmbed(value: unknown): boolean {
  return isRecord(value) && numberInRange(value.x, 0, 1920) && numberInRange(value.foot, 0, 1080) &&
    numberInRange(value.size, 100, 1920) && typeof value.subtitles === "boolean";
}
