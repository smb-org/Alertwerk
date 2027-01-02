import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { saveWithLiveAsk, type SaveResult } from "./live-ask";

export interface DraftEntry {
  dirty: boolean;
  pending?: boolean;
  valid: boolean;
  /** Warum `valid` fehlt, wo ein Dialog das sagen muss. */
  invalidReason?: string;
  /** Wovon der Entwurf handelt; die Kopfleiste nennt es bei „Speichern“ und „Verwerfen“. */
  subject?: string;
  /** Weitere beiseitegelegte Entwürfe, der Weg zum nächsten und ob der eigene gerade nicht zu sehen ist. */
  others?: number;
  next?: () => void;
  /** Steht in der Rückfrage bei laufendem Stream: was das Speichern außerdem betrifft. */
  liveNote?: string;
  /** Zusatz im Verlassen-Dialog, wenn der Szenenentwurf einen neuen Alert samt Auslöser enthält. */
  leaveNote?: string;
  unseen?: boolean;
  /** `confirmed` kommt von der Rückfrage bei laufendem Stream und gehört zu genau diesem Speichern. */
  save: (confirmed?: true) => Promise<void>;
  discard: () => void;
}

/** Wie ein Entwurf im Register steht: Sein `save` fragt bei laufendem Stream und nennt den Ausgang. */
export type RegisteredDraft = Omit<DraftEntry, "save"> & { save: () => Promise<SaveResult> };

export interface DraftOptions<T> {
  validate?: (draft: T) => boolean;
  subject?: (draft: T) => string;
  onDiscard?: () => void;
  save: (draft: T, confirmed?: true) => Promise<T | void>;
}

const listeners = new Set<() => void>();
let entries = new Map<string, RegisteredDraft>();
let snapshot: ReadonlyMap<string, RegisteredDraft> = entries;

export function subscribeDrafts(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getDraftSnapshot(): ReadonlyMap<string, RegisteredDraft> {
  return snapshot;
}

export function registerDraft(sectionId: string, draft: DraftEntry): () => void {
  // Jedes „Speichern“ läuft hier durch: bei laufendem Stream genau eine Rückfrage.
  const entry = { ...draft, save: () => saveWithLiveAsk(draft.save, draft.liveNote) };
  entries = new Map(entries).set(sectionId, entry);
  publishDrafts();
  return () => {
    if (entries.get(sectionId) !== entry) return;
    entries = new Map(entries);
    entries.delete(sectionId);
    publishDrafts();
  };
}

export function discardDraft(sectionId: string): void {
  snapshot.get(sectionId)?.discard();
}

export function useDraftRegistry(): ReadonlyMap<string, RegisteredDraft> {
  return useSyncExternalStore(subscribeDrafts, getDraftSnapshot, getDraftSnapshot);
}

export function useDraft<T>(sectionId: string, serverValue: T, options: DraftOptions<T>) {
  const [draft, setDraftState] = useState<T>(() => clone(serverValue));
  const [baseline, setBaseline] = useState<T>(() => clone(serverValue));
  const draftRef = useRef(draft);
  const baselineRef = useRef(baseline);
  /** Während eines Speicherns: was gesendet ist und der Stand davor. */
  const saving = useRef<{ submitted: T; baseline: T } | null>(null);
  /** Endet zusammen mit `dirty`: Dazwischen stünde sonst kurz ein geänderter Entwurf, der schon gespeichert ist. */
  const [isSaving, setIsSaving] = useState(false);
  const updateDraft = useCallback((next: T) => {
    draftRef.current = next;
    setDraftState(next);
  }, []);
  const dirty = !equal(draft, serverValue);
  const valid = options.validate?.(draft) ?? true;
  const onDiscard = options.onDiscard;
  const subject = options.subject?.(draft);

  useLayoutEffect(() => {
    const nextServerValue = clone(serverValue);
    // Eine Eingabe während des Speicherns zählt auch dann, wenn sie zum Stand davor zurückführt.
    const takenBack = saving.current !== null && saving.current.baseline === baselineRef.current &&
      !equal(draftRef.current, saving.current.submitted);
    const wasClean = !takenBack && equal(draftRef.current, baselineRef.current);
    baselineRef.current = nextServerValue;
    // Sync query data into a clean draft before paint; dirty drafts remain untouched.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setBaseline(nextServerValue);
    if (wasClean) {
      draftRef.current = nextServerValue;
      setDraftState(nextServerValue);
    }
  }, [serverValue]);

  const discard = useCallback(() => {
    saving.current = null;
    updateDraft(clone(serverValue));
    onDiscard?.();
  }, [onDiscard, serverValue, updateDraft]);
  const save = useCallback(async (confirmed?: true) => {
    if (!valid || !dirty) return;
    const submitted = clone(draftRef.current);
    const own = saving.current = { submitted, baseline: baselineRef.current };
    setIsSaving(true);
    let response: T | void;
    try { response = await options.save(submitted, confirmed); }
    catch (error) {
      setIsSaving(false);
      throw error;
    }
    finally { if (saving.current === own) saving.current = null; }
    setIsSaving(false);
    const saved = clone(response === undefined ? submitted : response);
    baselineRef.current = saved;
    setBaseline(saved);
    if (equal(draftRef.current, submitted)) {
      updateDraft(saved);
    } else {
      const acknowledgedRevision = revisionOf(saved);
      if (acknowledgedRevision !== null && sameRecordIdentity(submitted, saved, draftRef.current)) {
        updateDraft(withRevision(draftRef.current, acknowledgedRevision));
      }
    }
  }, [dirty, options, updateDraft, valid]);

  useEffect(() => registerDraft(sectionId, { dirty, valid, save, discard, ...(subject ? { subject } : {}) }),
    [sectionId, dirty, valid, save, discard, subject]);

  return { draft, setDraft: updateDraft, dirty, isSaving, valid, save, discard };
}

export function hasDirtyDrafts(drafts: ReadonlyMap<string, Pick<DraftEntry, "dirty" | "pending">>): boolean {
  return [...drafts.values()].some((draft) => draft.dirty || draft.pending);
}

function publishDrafts(): void {
  snapshot = entries;
  for (const listener of listeners) listener();
}

function equal(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function clone<T>(value: T): T {
  return typeof structuredClone === "function" ? structuredClone(value) : JSON.parse(JSON.stringify(value)) as T;
}

function revisionOf(value: unknown): number | null {
  if (!isRecord(value) || !Number.isSafeInteger(value.revision) || (value.revision as number) < 0) return null;
  return value.revision as number;
}

function withRevision<T>(value: T, revision: number): T {
  if (!isRecord(value) || !Object.hasOwn(value, "revision")) return value;
  return { ...value, revision } as T;
}

function sameRecordIdentity(...values: unknown[]): boolean {
  const identities = values.map(recordIdentity);
  if (identities.every((identity) => identity === null)) return true;
  if (identities.some((identity) => identity === null)) return false;
  return identities.every((identity) => identity!.key === identities[0]!.key &&
    equal(identity!.value, identities[0]!.value));
}

function recordIdentity(value: unknown): { key: string; value: unknown } | null {
  if (!isRecord(value)) return null;
  for (const key of ["record_id", "recordId", "id"]) {
    if (Object.hasOwn(value, key)) return { key, value: value[key] };
  }
  return null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
