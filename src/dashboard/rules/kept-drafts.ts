import { useCallback, useEffect, useRef, useState } from "react";
import type { Rule } from "../../shared/types";
import { registerDraft } from "../shell/drafts";
import type { RuleDraft } from "./rule-types";

/** Ein offener Entwurf, den gerade kein Editor zeigt. `at`: seit wann er beiseite liegt. */
export interface KeptDraft { draft: Rule; at: number }

/** Je Regel ein Entwurf, für neue Regeln einer je Ereignisart. */
export const draftKey = (rule: Pick<Rule, "id" | "record_id" | "event_type">): string =>
  rule.id > 0 ? String(rule.id) + ":" + (rule.record_id ?? "") : "new:" + rule.event_type;

/**
 * Schalten und Verschieben ändern den gespeicherten Stand. Ein Entwurf, der auf genau dem Stand davor beruht,
 * zieht mit; ein älterer behält seine Revision und meldet beim Speichern den Konflikt. `before` darf mehrere Stände
 * einer Regel nennen.
 */
export function rebaseDraft(draft: Rule, before: readonly Rule[], after: readonly Rule[]): Rule {
  const same = (rule: Rule) => draft.id > 0 && draftKey(rule) === draftKey(draft);
  const next = after.find(same);
  if (!next || !before.some((rule) => same(rule) && rule.revision === draft.revision)) return draft;
  return { ...draft, revision: next.revision, position: next.position, enabled: next.enabled, updated_at: next.updated_at };
}

/** Weitergetipptes auf einer eben angelegten Regel: Ab jetzt gehört es zu ihr und ist keine Kopie mehr. */
export function adoptSaved(draft: RuleDraft, saved: Rule): RuleDraft {
  const next = { ...draft, id: saved.id, record_id: saved.record_id, revision: saved.revision };
  delete next.copy_of;
  return next;
}

/**
 * Entwürfe überleben den Regelwechsel, nur im Speicher dieser Seite. Solange welche liegen, fragt der Browser
 * beim Verlassen und Neuladen nach.
 */
export function useKeptDrafts(unseen: boolean, next: () => void) {
  const [kept, setKept] = useState<ReadonlyMap<string, KeptDraft>>(() => new Map());
  const ref = useRef(kept);
  /** Sofort lesbar, auch nach einem `await` im selben Takt. */
  const update = useCallback((change: (next: Map<string, KeptDraft>) => void) => {
    const next = new Map(ref.current);
    change(next);
    ref.current = next;
    setKept(next);
  }, []);
  const keep = useCallback((draft: Rule) => update((next) => next.set(draftKey(draft), { draft, at: Date.now() })), [update]);
  const drop = useCallback((key: string) => update((next) => { next.delete(key); }), [update]);
  const rebase = useCallback((before: readonly Rule[], after: readonly Rule[]) => update((next) => {
    for (const [key, entry] of next) next.set(key, { ...entry, draft: rebaseDraft(entry.draft, before, after) });
  }), [update]);
  /** Gespeichert, während eine andere Regel offen war: Gleiches fällt weg, Weitergetipptes zieht auf den neuen Stand. */
  const saved = useCallback((submitted: Rule, result: Rule) => update((next) => {
    const key = draftKey(submitted);
    const entry = next.get(key);
    if (!entry) return;
    next.delete(key);
    if (JSON.stringify(entry.draft) !== JSON.stringify(submitted)) next.set(draftKey(result),
      { ...entry, draft: adoptSaved(entry.draft, result) });
  }), [update]);

  const any = kept.size > 0;
  // Die Speicherleiste liest hier, wie viele Regeln noch offen sind und ob gerade keine davon zu sehen ist.
  const others = kept.size;
  useEffect(() => registerDraft("rules-kept", { dirty: any, valid: true, others, unseen, next, save: async () => undefined,
    discard: () => update((map) => map.clear()) }), [any, others, unseen, next, update]);

  return { kept, keptRef: ref, keep, drop, rebase, saved };
}
