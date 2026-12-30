import { useCallback, useRef } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { QueryClient } from "@tanstack/react-query";
import { ApiError, displayError } from "./api";
import { keys, resourceKey } from "./keys";
import { discardDraft } from "../shell/drafts";
import { confirmLive } from "../shell/live-ask";
import type { LiveKind } from "../shell/live-ask";
import { clearToastIf, getToastSnapshot, toast } from "../shell/toast";
import type { ToastSnapshot } from "../shell/toast";

const dependents: Record<string, readonly string[]> = {
  alerts: ["rules", "media", "overlays"],
  rules: ["alerts"],
  media: ["alerts"],
  voices: ["alerts"],
  topfi: ["media", "overlays"],
  widgets: ["overlays"],
  // Zählung und Größe der Szenen stehen in `overlays`, deshalb auch umgekehrt.
  overlays: ["alerts", "widgets", "topfi", "links", "status"],
  config: ["config", "overlays"]
};

const draftSections: Record<string, string | null> = {
  config: "lists",
  lists: null,
  rules: "rules",
  alerts: "alerts",
  media: "media",
  voices: "voice",
  topfi: "topfi",
  widgets: "widgets",
  overlays: "scene"
};

/** Die letzte Konfliktmeldung und der Entwurf, den ihr „Neu laden“ verwirft. */
let conflict: { section: string | null | undefined; toast: ToastSnapshot | null } | null = null;

/** Wechselt der Bereich zu einem anderen Eintrag, träfe „Neu laden“ dessen Entwurf. */
export function clearConflictToast(section: string): void {
  if (conflict?.section === section) clearToastIf(conflict.toast);
}

const scopeOf = (channelId: string, resource: string): string => `${channelId}:${resource}`;

/**
 * Wartet, bis an dieser Ressource nichts mehr geschrieben wird oder ansteht, auch aus anderen Ansichten und egal, ob es
 * gelingt; `null`, wenn nichts läuft. Danach steht im Speicher, was der Server hat. Nicht aus einem `fn` aufrufen: Es
 * wartete auf sich selbst. Schreibvorgänge mit `parallel` zählen nicht.
 */
export function writesSettled(queryClient: QueryClient, channelId: string, resource: string): Promise<void> | null {
  const cache = queryClient.getMutationCache();
  const scope = scopeOf(channelId, resource);
  const isIdle = (): boolean =>
    cache.findAll({ status: "pending", predicate: ({ options }) => options.scope?.id === scope }).length === 0;
  if (isIdle()) return null;
  return new Promise((resolve) => {
    const stop = cache.subscribe(() => {
      if (!isIdle()) return;
      stop();
      resolve();
    });
  });
}

export interface UseWriteOptions<TVariables, TData> {
  channelId: string;
  resource: string;
  queue?: boolean;
  /**
   * Runs outside the resource queue, so it never waits for an upload or a delete. Only for writes that
   * touch one existing record and need no ordering against the others (rename, trim).
   */
  parallel?: boolean;
  /** Rückfrage bei laufendem Stream; `false`, wenn die Aktion nichts am Kanal ändert oder der Aufrufer selbst fragt. */
  ask?: LiveKind | false | ((variables: TVariables) => LiveKind | false);
  /** Der Entwurf, den „Neu laden“ nach einem Konflikt verwirft, falls ihn die Ressource nicht eindeutig bestimmt. */
  draftSection?: string;
  fn: (variables: TVariables) => Promise<TData>;
  onSaved?: (data: TData, variables: TVariables) => void;
  onError?: (error: unknown, variables: TVariables) => void;
  /** Eigener Satz statt des üblichen Fehlertexts; der Konfliktdialog bleibt. `null`: der übliche. */
  errorText?: (error: unknown, variables: TVariables) => string | null;
}

export function useWrite<TVariables, TData>({ channelId, resource, queue = false, parallel = false, ask = "save", draftSection, fn, onSaved, onError, errorText }: UseWriteOptions<TVariables, TData>) {
  const queryClient = useQueryClient();
  const key = resourceKey(channelId, resource);
  const inFlight = useRef(false);
  const mutation = useMutation<TData, unknown, TVariables, { cancelled: readonly string[] }>({
    scope: parallel ? undefined : { id: scopeOf(channelId, resource) },
    mutationFn: fn,
    onMutate: async () => {
      const cancelled = queryClient.getQueryCache().findAll({ queryKey: key, fetchStatus: "fetching" })
        .map((query) => query.queryHash);
      await queryClient.cancelQueries({ queryKey: key });
      return { cancelled };
    },
    onSuccess: async (data, variables) => {
      // A reload that started while this write waited in the queue (after an earlier write failed) may have read the
      // state from before it; invalidating would adopt that fetch instead of starting a new one.
      await queryClient.cancelQueries({ queryKey: key });
      if (resource === "config" && data !== undefined) {
        // GET and PUT /config share the same {config, block_terms, revision} shape.
        queryClient.setQueryData(key, data);
      } else {
        await invalidateResource(queryClient, channelId, resource, variables);
      }
      onSaved?.(data, variables);
      await invalidateWriteDependents(queryClient, channelId, resource);
    },
    onError: (error, variables, context) => {
      // A failed write cannot replace the reloads it cancelled, so those queries would stay stale.
      if (context && context.cancelled.length > 0) {
        void queryClient.invalidateQueries({ queryKey: key, predicate: (query) => context.cancelled.includes(query.queryHash) });
      }
      if (onError) {
        onError(error, variables);
        return;
      }
      if (error instanceof ApiError && error.status === 409 &&
          (error.code === "revision_conflict" || error.code === "record_identity_conflict")) {
        const section = draftSection ?? draftSections[resource];
        toast.sticky(<span>
          Konflikt: {resourceLabel(resource)} wurde zwischenzeitlich geändert. {" "}
          <button type="button" className="toast-action" onClick={() => {
            void whileLocked(section, () => reloadAndDiscardDraft(queryClient, key, section)).catch(() => {
              toast("Die aktuellen Daten konnten nicht geladen werden. Bitte erneut versuchen.", "error");
            });
          }}>Neu laden</button>
        </span>);
        conflict = { section, toast: getToastSnapshot() };
        return;
      }
      toast(errorText?.(error, variables) ?? displayError(error), "error");
    }
  });

  const run = useCallback(async (variables: TVariables, confirmed?: true): Promise<TData | undefined> => {
    if (!queue && (inFlight.current || mutation.isPending)) return undefined;
    inFlight.current = true;
    try {
      const kind = typeof ask === "function" ? ask(variables) : ask;
      const ok = kind === false || confirmed === true || confirmLive(kind);
      // Ohne Frage kein zusätzlicher Takt: der Schreibvorgang beginnt wie bisher sofort.
      if (ok !== true && !(await ok)) return undefined;
      return await mutation.mutateAsync(variables);
    }
    finally { inFlight.current = false; }
  }, [mutation, queue, ask]);

  return { run, isPending: mutation.isPending, error: mutation.error };
}

export async function invalidateWriteDependents(queryClient: QueryClient, channelId: string, resource: string): Promise<void> {
  await Promise.all((dependents[resource] ?? []).map((dependent) =>
    queryClient.invalidateQueries({ queryKey: resourceKey(channelId, dependent) })));
}

async function invalidateResource<TVariables>(
  queryClient: ReturnType<typeof useQueryClient>,
  channelId: string,
  resource: string,
  variables: TVariables
): Promise<void> {
  if (resource === "rules") {
    const eventType = isRecord(variables) && typeof variables.event_type === "string"
      ? variables.event_type : null;
    if (eventType) {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: keys.rules(channelId), exact: true }),
        queryClient.invalidateQueries({ queryKey: keys.rules(channelId, eventType) }),
        queryClient.invalidateQueries({ queryKey: keys.ruleCounts(channelId) })
      ]);
      return;
    }
  }
  await queryClient.invalidateQueries({ queryKey: resourceKey(channelId, resource) });
}

/**
 * Während des Konfliktabrufs ist der betroffene Bereich gesperrt: Eine Eingabe in dieser Zeit ginge verloren oder hielte
 * den Entwurf auf der alten Revision, und das nächste Speichern liefe wieder in den Konflikt. Alerts und Szene haben
 * keine eigene Tafel, dort gilt die Sperre für alle Bereiche.
 */
async function whileLocked(section: string | null | undefined, reload: () => Promise<void>): Promise<void> {
  const area = section ? document.querySelector(`[data-panel="${section}"]`) ?? document.querySelector(".sections") : null;
  // Ein zweiter Klick während des Abrufs gäbe die Sperre zu früh frei.
  if (area?.hasAttribute("inert")) return;
  const focused = document.activeElement;
  area?.setAttribute("inert", "");
  try { await reload(); }
  finally {
    area?.removeAttribute("inert");
    // `inert` nimmt den Fokus weg.
    if (focused instanceof HTMLElement && area?.contains(focused)) focused.focus({ preventScroll: true });
  }
}

async function reloadAndDiscardDraft(
  queryClient: ReturnType<typeof useQueryClient>,
  queryKey: readonly unknown[],
  section: string | null | undefined
): Promise<void> {
  const queries = queryClient.getQueryCache().findAll({ queryKey })
    .filter((query) => !query.isDisabled() && !query.isStatic());
  if (queries.length === 0) throw new Error("No current query to reload");

  await queryClient.refetchQueries({ queryKey, type: "all" }, { throwOnError: true });
  if (queries.some((query) => query.state.status !== "success" || query.state.fetchStatus === "paused")) {
    throw new Error("The current query did not finish loading");
  }
  if (section) discardDraft(section);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function resourceLabel(resource: string): string {
  return ({ config: "Die Einstellungen", rules: "Die Regeln", alerts: "Die Alert-Vorlage", media: "Das Medium",
    lists: "Die Liste", voices: "Die Stimme", topfi: "Die Topfi-Einstellungen",
    widgets: "Das Widget", overlays: "Szene" } as Record<string, string>)[resource] ?? "Der Eintrag";
}
