import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { WIDGET_NAME_MAX, type WidgetKindInfo, type WidgetView } from "../../shared/widgets";
import { ApiError } from "../data/api";
import { useDraft } from "../shell/drafts";
import { toast } from "../shell/toast";
import { useWidgetWrites } from "./widget-data";

/** Feld und Code eines Fehlers, von der eigenen Prüfung oder vom Server. */
export type Problems = Partial<Record<string, string>>;

/** `id`, `record_id` und `revision` sind der Stand, mit dem die Eingabe begann: Gegen ihn wird gespeichert. */
export type WidgetDraft<Fields> = Fields & Pick<WidgetView, "id" | "record_id" | "revision" | "name">;

/** Womit sich die Formulare der Arten unterscheiden. */
export interface WidgetFields<Fields> {
  /** Die Eingaben zu gespeicherten Einstellungen. Kann der Server sie nicht lesen, liefert er `{}`. */
  read(settings: Record<string, unknown>): Fields;
  /** Die Einstellungen zu den Eingaben, geprüft wie auf dem Server. */
  check(fields: Fields): ReturnType<WidgetKindInfo["validate"]>;
}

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
  const server = useMemo(() => widget ? draftOf(widget, fields) : null, [widget, fields]);

  const { draft, setDraft, dirty, isSaving } = useDraft<WidgetDraft<Fields> | null>("widgets", server, {
    validate: (current) => current !== null && !saveWidget.isPending && Object.keys(problemsOf(current, fields)).length === 0,
    onDiscard: () => setRefused({}),
    save: async (current, confirmed) => {
      if (!current) return;
      const changes = changesOf(current, seen.current.get(standOf(current)), fields);
      if (!changes.name && !changes.settings) return server;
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
      toast("Änderungen gespeichert.");
      const next = draftOf(saved, fields);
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

  const isDirty = dirty || (hasRest && widget !== undefined);
  useEffect(() => {
    onInput({ isDirty, isSaving });
    return () => onInput(noInput);
  }, [isDirty, isSaving, onInput]);

  const edit = (patch: Partial<WidgetDraft<Fields>>) => {
    if (!draft) return;
    setDraft({ ...draft, ...patch });
    // Ein abgelehntes `items[2].text` ist mit jeder Änderung an `items` erledigt.
    setRefused((current) => Object.fromEntries(Object.entries(current)
      .filter(([field]) => !field.split(/[.[]/u).some((part) => Object.hasOwn(patch, part)))));
  };
  return { draft, edit, problems: draft ? { ...refused, ...problemsOf(draft, fields) } : {} as Problems };
}

/** `Number` läse auch „0x5“ und „1e1“. */
export function wholeNumber(text: string): number {
  return /^[0-9]{1,4}$/u.test(text.trim()) ? Number(text) : Number.NaN;
}

function draftOf<Fields>({ id, record_id, revision, name, settings }: WidgetView, fields: WidgetFields<Fields>): WidgetDraft<Fields> {
  return { id, record_id, revision, name, ...fields.read(settings) };
}

function problemsOf<Fields>(draft: WidgetDraft<Fields>, fields: WidgetFields<Fields>): Problems {
  const name = draft.name.trim();
  const checked = fields.check(draft);
  return {
    ...(name.length === 0 || name.length > WIDGET_NAME_MAX ? { name: "text" } : {}),
    ...(checked.ok ? {} : Object.fromEntries(checked.fields.map(({ field, code }) => [field, code])))
  };
}

/** Nur Geändertes; die Einstellungen ersetzt der Server als Ganzes, sie gehen deshalb vollständig mit. */
function changesOf<Fields>(draft: WidgetDraft<Fields>, began: WidgetDraft<Fields> | undefined, fields: WidgetFields<Fields>):
  { name?: string; settings?: Record<string, unknown> } {
  const name = draft.name.trim();
  const now = fields.check(draft);
  const before = began && fields.check(began);
  return {
    ...(name === began?.name ? {} : { name }),
    ...(!now.ok || (before?.ok && isEqual(now.settings, before.settings)) ? {} : { settings: now.settings })
  };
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
