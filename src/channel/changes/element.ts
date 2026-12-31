import type { ChangeAction, ChangeActor, ChangeElementKind } from "../../shared/changes";
import type { ChangeContext } from "./context";
import { recordChange, recording, type ElementChange } from "./record";
import type { SettingsGroup } from "./settings";
import { changedFields, readElementState, readMembersState, type ElementState, type StoredListMember } from "./state";

export interface SingleChange {
  kind: ChangeElementKind;
  /** The key that `readElementState` takes. A new record needs its `record_id` before it is written. */
  key: string;
  actor: ChangeActor;
  now: number;
  /** Default: `create`, `update` or `delete`, whatever `apply` did. */
  action?: ChangeAction;
  /** Code, for `system`. */
  reason?: string;
  /** The Worker takes back a write it refused. */
  rollback?: boolean;
  /** A change that no state tells of, because its value is a secret: its name for `fields`, and what `summary` may say of it. */
  secret?: { field: string; summary: Record<string, unknown> } | null;
}

/** An element that is only named, for example because its content is a secret. */
export type NamedElement = Pick<ElementChange, "kind" | "key"> & Partial<Pick<ElementChange, "name" | "summary">>;

/**
 * Changes one element with `apply` and writes one entry with its state before, also if nothing is different. Call it
 * inside the transaction that makes the change: if it throws, nothing of the change may stay. Errors of `apply` pass
 * through unchanged, everything else is a `ChangeLogError`.
 */
export function changeElement<T>(ctx: ChangeContext, change: SingleChange, apply: () => T): T {
  const { kind, key, actor, now } = change;
  const read = (): ElementState | null => recording(() => readElementState(ctx, kind, key));
  const before = read();
  const result = apply();
  const after = read();
  const element = withSecret(recording(() => elementChange(kind, key, before, after)), change.secret);
  recordChange(ctx, {
    actor, now, action: change.action ?? (before === null ? "create" : after === null ? "delete" : "update"),
    ...(change.reason === undefined ? {} : { reason: change.reason }),
    ...(change.rollback ? { origin: "rollback" as const } : {}), elements: [element]
  });
  return result;
}

/**
 * Changes several elements with `apply` and writes one entry with the state of each before, so they belong together.
 * Otherwise like `changeElement`.
 */
export function changeElements(ctx: ChangeContext, change: { elements: ReadonlyArray<Pick<SingleChange, "kind" | "key" | "secret">>;
  action: ChangeAction; actor: ChangeActor; now: number }, apply: () => void): void {
  const read = (): Array<ElementState | null> =>
    recording(() => change.elements.map(({ kind, key }) => readElementState(ctx, kind, key)));
  const before = read();
  apply();
  const after = read();
  const elements = recording(() => change.elements.map(({ kind, key, secret }, index) =>
    withSecret(elementChange(kind, key, before[index]!, after[index]!), secret)));
  recordChange(ctx, { actor: change.actor, now: change.now, action: change.action, elements });
}

/**
 * Changes settings with `apply` and writes one entry that names only the `groups` with another content, so none if
 * nothing is different. `also` names further elements of the same change. Otherwise like `changeElement`.
 */
export function changeSettings(ctx: ChangeContext, change: { groups: readonly SettingsGroup[]; actor: ChangeActor;
  now: number; action?: ChangeAction; also?: readonly NamedElement[] }, apply: () => void): void {
  const read = (): Array<ElementState | null> =>
    recording(() => change.groups.map((group) => readElementState(ctx, "settings", group)));
  const before = read();
  apply();
  const after = read();
  const elements = recording(() => change.groups.flatMap((group, index) => before[index]?.print === after[index]?.print
    ? [] : [elementChange("settings", group, before[index]!, after[index]!)]));
  recordChange(ctx, { actor: change.actor, now: change.now, action: change.action ?? "update",
    elements: [...(change.also ?? []).map(namedElement), ...elements] });
}

/**
 * Adds or removes members of a list with `apply` and writes one entry with only these members, each with its old values.
 * A removed member is protected like any deletion, although the list itself is still there.
 */
export function changeListMembers(ctx: ChangeContext, change: { listRecordId: string; userIds: readonly string[];
  actor: ChangeActor; now: number }, apply: () => void): void {
  const read = (): ElementState | null => recording(() => readMembersState(ctx, change.listRecordId, change.userIds));
  const before = read();
  apply();
  const after = read();
  const element = membersChange(change.listRecordId, before, after);
  recordChange(ctx, { actor: change.actor, now: change.now, action: element.guarded ? "delete" : "update", elements: [element] });
}

/** Both states cover the same people. Protected as soon as somebody was removed. */
export function membersChange(listRecordId: string, before: ElementState | null, after: ElementState | null): ElementChange {
  const [old, now] = [memberLogins(before), memberLogins(after)];
  const removed = [...old].filter(([id]) => !now.has(id)).map(([, login]) => login);
  const summary = Object.fromEntries(Object.entries({
    added: [...now].filter(([id]) => !old.has(id)).map(([, login]) => login),
    updated: [...now].filter(([id]) => old.has(id)).map(([, login]) => login), removed
  }).filter(([, logins]) => logins.length > 0));
  return { kind: "list_members", key: listRecordId, name: (before ?? after)?.name ?? listRecordId, before, after, summary,
    guarded: removed.length > 0 };
}

/** Writes one entry for a change of which only the fact is kept. Call it inside the transaction that makes the change. */
export function recordNamed(ctx: ChangeContext, change: NamedElement & { action: ChangeAction; actor: ChangeActor;
  now: number; reason?: string; operationId?: string }): void {
  const { action, actor, now, reason, operationId, ...element } = change;
  recordChange(ctx, { action, actor, now, ...(reason === undefined ? {} : { reason }),
    ...(operationId === undefined ? {} : { operationId }), elements: [namedElement(element)] });
}

function namedElement({ kind, key, name = key, summary = {} }: NamedElement): ElementChange {
  return { kind, key, name, summary, before: null, after: null, guarded: false };
}

export function elementChange(kind: ChangeElementKind, key: string, before: ElementState | null,
  after: ElementState | null): ElementChange {
  return { kind, key, name: (before ?? after)?.name ?? key, before, after, guarded: false, summary: summarize(kind, before, after) };
}

function withSecret(element: ElementChange, secret: SingleChange["secret"]): ElementChange {
  if (!secret) return element;
  const { fields } = element.summary;
  return { ...element, summary: { ...element.summary, ...secret.summary,
    ...(Array.isArray(fields) ? { fields: [...fields as string[], secret.field].sort() } : {}) } };
}

function memberLogins(state: ElementState | null): Map<string, string> {
  return new Map((state?.row.members as StoredListMember[] | undefined ?? []).map(([id, login]) => [id, login]));
}

/** `fields` only for a change, `name` only for a new name, `event_type` for every rule. */
function summarize(kind: ChangeElementKind, before: ElementState | null, after: ElementState | null): Record<string, unknown> {
  return {
    ...(kind === "rule" ? { event_type: (after ?? before)?.row.event_type } : {}),
    ...(before && after ? { fields: changedFields(kind, before, after) } : {}),
    ...(before && after && before.name !== after.name ? { name: after.name } : {})
  };
}
