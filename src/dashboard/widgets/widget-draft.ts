import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { WidgetView } from "../../shared/widgets";
import { ApiError } from "../data/api";
import { useDraft } from "../shell/drafts";
import { toast } from "../shell/toast";
import { useWidgetWrites } from "./widget-data";
import { addressSavedText } from "./widget-texts";
import { changesOf, problemsOf, withoutProblemsAt, type Problems, type WidgetFields } from "./widget-values";

/** `id`, `record_id` und `revision` sind der Stand, mit dem die Eingabe begann: Gegen ihn wird gespeichert. */
export type WidgetDraft<Fields> = Fields & Pick<WidgetView, "id" | "record_id" | "revision" | "name" | "address_revision">;

/** Ob etwas verloren ginge, wenn das Formular jetzt verschwindet, und ob es gerade gespeichert wird. */
export interface WidgetInput { isDirty: boolean; isSaving: boolean }
export const noInput: WidgetInput = { isDirty: false, isSaving: false };

/** Was das Formular jeder Art bekommt. Ohne `widget` hat es jemand gelöscht. */
export interface WidgetFormProps {
  channelId: string;
  widget: WidgetView | undefined;
  onInput: (input: WidgetInput) => void;
}

/**
 * Der Entwurf „widgets“ für ein Widget; für ein anderes braucht es ein neues Formular (`key`). Ohne Widget ist er `null`,
 * außer jemand löscht es während der Eingabe: Dann bleibt sie. `hasRest`: Es steht noch Text da, der nicht zum Entwurf
 * gehört; er hält ein gelöschtes Widget nicht fest.
 */
export function useWidgetDraft<Fields extends object>({ channelId, widget, onInput }: WidgetFormProps, fields: WidgetFields<Fields>,
  hasRest = false) {
  const { saveWidget } = useWidgetWrites(channelId);
  const [refused, setRefused] = useState<Problems>({});
  /** Jeder gesehene Stand: Was geändert ist, misst sich an dem, mit dem die Eingabe begann, nicht am neuesten. */
  const seen = useRef(new Map<string, WidgetDraft<Fields>>());
  /** Eine gerade gespeicherte Adresse, die noch im Feld stehen kann, und ihre Revision. */
  const sent = useRef<{ address: string; address_revision: number | null } | null>(null);
  const server = useMemo(() => widget ? draftOf(widget, fields) : null, [widget, fields]);

  const { draft, setDraft, dirty, isSaving } = useDraft<WidgetDraft<Fields> | null>("widgets", server, {
    validate: (current) => current !== null && !saveWidget.isPending && Object.keys(problemsOf(current, fields)).length === 0,
    onDiscard: () => setRefused({}),
    save: async (current, confirmed) => {
      if (!current) return;
      const changes = changesOf(current, seen.current.get(standOf(current)), fields);
      if (!changes.name && !changes.settings && !changes.address) return server;
      let saved: WidgetView | undefined;
      try {
        saved = await saveWidget.run({ id: current.id, ...changes, expected_revision: current.revision,
          expected_record_id: current.record_id }, confirmed);
      } catch (error) {
        setRefused(refusedFields(error));
        throw error;
      }
      if (!saved) throw new Error("Die Änderungen konnten nicht gespeichert werden.");
      setRefused({});
      const next = draftOf(saved, fields);
      if (changes.address) {
        sent.current = { address: changes.address, address_revision: next.address_revision };
        // Länger zu lesen als eine Bestätigung.
        toast(addressSavedText, "hint");
      } else toast("Änderungen gespeichert.");
      seen.current.set(standOf(next), next);
      return next;
    }
  });

  // Hat sich nur der Platz geändert, gilt die Eingabe für den neuen Stand. Alles andere soll der Server ablehnen.
  useLayoutEffect(() => {
    if (!server) return;
    seen.current.set(standOf(server), server);
    const began = draft && seen.current.get(standOf(draft));
    if (began && server.revision > began.revision && isEqual({ ...began, revision: server.revision }, server)) {
      setDraft({ ...draft, revision: server.revision });
    }
  }, [server, draft, setDraft]);

  // Kam während des Speicherns eine andere Eingabe dazu, behält der Entwurf seine Felder: Er gilt trotzdem für die neue
  // Adresse, und die gesendete geht aus dem Feld.
  useLayoutEffect(() => {
    if (isSaving || sent.current === null) return;
    const { address, address_revision } = sent.current;
    sent.current = null;
    if (!draft || !fields.address) return;
    // Eine Art mit `address` führt sie auch als Feld.
    setDraft({ ...draft, address_revision, ...(fields.address(draft) === address ? { address: "" } : {}) });
  }, [isSaving, draft, fields, setDraft]);

  const isDirty = dirty || (hasRest && widget !== undefined);
  useEffect(() => {
    onInput({ isDirty, isSaving });
    return () => onInput(noInput);
  }, [isDirty, isSaving, onInput]);

  const edit = (patch: Partial<WidgetDraft<Fields>>) => {
    if (!draft) return;
    setDraft({ ...draft, ...patch });
    setRefused((current) => withoutProblemsAt(current, patch));
  };
  return { draft, edit, problems: draft ? { ...refused, ...problemsOf(draft, fields) } : {} as Problems };
}

function draftOf<Fields>({ id, record_id, revision, name, settings, address_revision }: WidgetView,
  fields: WidgetFields<Fields>): WidgetDraft<Fields> {
  return { id, record_id, revision, name, address_revision, ...fields.read(settings) };
}

function refusedFields(error: unknown): Problems {
  if (!(error instanceof ApiError) || error.code !== "validation_failed") return {};
  return Object.fromEntries((error.data?.fields ?? []).map(({ field = "", code = "" }) => [field, code]));
}

/** Eine Revision kehrt zu einer `record_id` nie wieder. */
function standOf({ record_id, revision }: Pick<WidgetView, "record_id" | "revision">): string {
  return `${record_id}:${String(revision)}`;
}

function isEqual(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}
