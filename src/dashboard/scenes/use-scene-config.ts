import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import type { CanvasSize } from "../../shared/types";
import { ApiError, displayError, request } from "../data/api";
import { keys } from "../data/keys";
import { readSceneSize } from "../data/scene-size";
import { useWrite } from "../data/writes";
import type { SceneBackground } from "../editor/SceneBackground";
import type { EditorBoxState, EditorSnapshot, EditorStore } from "../editor/store";
import { confirmLive } from "../shell/live-ask";
import { toast } from "../shell/toast";

export interface ConfigResponse {
  config?: { alert_box?: { preset?: string; w?: number; h?: number }; scene_bg?: SceneBackground; [key: string]: unknown };
  block_terms?: string[];
  revision?: number;
}

type ConfigSaveVariables = { kind: "box"; w: number; h: number; preset: string; revision: number;
  baseline: { w: number; h: number; preset: string } } |
  { kind: "background"; value: SceneBackground; baseline: unknown; revision: number };

export interface SceneConfig {
  /** Gespeicherte Größe der ersten Szene, nie der Entwurf; ohne Angabe 1920 × 1080. */
  size: CanvasSize;
  /** Ob `size` wirklich gespeichert ist. */
  hasSize: boolean;
  background: SceneBackground | undefined;
  backgroundPending: boolean;
  changeBackground: (value: SceneBackground) => Promise<void>;
  /** Lädt den gespeicherten Stand neu, etwa nach einem Konflikt bei der Größe. */
  reload: () => Promise<void>;
  reloading: boolean;
  /** Für den Entwurf `scene`: Der Entwurf der Größe selbst liegt im Editor-Store (`box`). */
  save: (confirmed?: true) => Promise<void>;
  discard: () => void;
  pending: boolean;
  valid: boolean;
}

/** Größe und Hintergrund der ersten Szene. Die Abfrage gehört dem Aufrufer. */
export function useSceneConfig({ channelId, store, query }: {
  channelId: string;
  store: EditorStore;
  query: UseQueryResult<ConfigResponse>;
}): SceneConfig {
  const queryClient = useQueryClient();
  const [backgroundPending, setBackgroundPending] = useState(false);
  const [sizePending, setSizePending] = useState(false);
  const [reloading, setReloading] = useState(false);
  const saveInFlight = useRef(false);
  const backgroundInFlight = useRef(false);
  const reloadInFlight = useRef(false);
  const path = `/api/c/${encodeURIComponent(channelId)}/config`;

  const configSize = readSceneSize(query.data?.config);
  const savedWidth = configSize?.w ?? 1920;
  const savedHeight = configSize?.h ?? 1080;
  const size = useMemo(() => ({ w: savedWidth, h: savedHeight }), [savedHeight, savedWidth]);

  const configWrite = useWrite<ConfigSaveVariables, ConfigResponse>({
    channelId, resource: "config", queue: true, draftSection: "scene",
    fn: (variables) => {
      const current = queryClient.getQueryData<ConfigResponse>(keys.config(channelId)) ?? query.data;
      const expectedRevision = variables.kind === "box"
        ? current?.revision !== undefined && configBoxMatches(current.config?.alert_box, variables.baseline)
          ? current.revision : variables.revision
        // Like the box: a newer revision counts only while the background that was replaced still stands.
        : current?.revision !== undefined && JSON.stringify(current.config?.scene_bg) === JSON.stringify(variables.baseline)
          ? current.revision : variables.revision;
      const update = variables.kind === "box"
        ? { alert_box: { preset: variables.preset, w: variables.w, h: variables.h } }
        : { scene_bg: variables.value };
      return request<ConfigResponse>(path, {
        method: "PUT", body: { expected_revision: expectedRevision, ...update }
      });
    },
    onSaved: (saved, variables) => {
      if (variables.kind === "box") store.actions.acknowledgeBoxSaved(variables,
        { revision: saved.revision ?? (queryClient.getQueryData<ConfigResponse>(keys.config(channelId))?.revision ?? 0),
          blockTerms: saved.block_terms ?? store.getSnapshot().box.blockTerms });
    },
    onError: () => undefined
  });

  useEffect(() => {
    const box = query.data?.config?.alert_box;
    if (!query.data || !box || !Number.isSafeInteger(box.w) || !Number.isSafeInteger(box.h)) return;
    const snapshot = store.getSnapshot();
    const current = snapshot.box;
    const preset = box.preset ?? "custom";
    if (current.w !== current.savedW || current.h !== current.savedH || current.preset !== current.savedPreset) return;
    const revision = query.data.revision ?? current.revision;
    const conflictStillAhead = configConflictStillAhead(snapshot, revision);
    store.actions.setBoxSaved({ w: box.w!, h: box.h!, preset, revision,
      blockTerms: query.data.block_terms ?? current.blockTerms }, { preserveConflict: conflictStillAhead });
  }, [query.data, store]);

  const save = useCallback(async (confirmed?: true): Promise<void> => {
    if (saveInFlight.current) return;
    const current = store.getSnapshot();
    if (!current.boxDirty) return;
    if (current.box.w < 200 || current.box.w > 4096 || current.box.h < 200 || current.box.h > 4096) {
      toast("Breite und Höhe der Alert-Box müssen zwischen 200 und 4096 Pixeln liegen.", "error");
      return;
    }
    saveInFlight.current = true;
    setSizePending(true);
    toast("Speichere …", "hint");
    try {
      await configWrite.run({ kind: "box", w: current.box.w, h: current.box.h, preset: current.box.preset,
        revision: current.box.revision, baseline: { w: current.box.savedW, h: current.box.savedH, preset: current.box.savedPreset } }, confirmed);
      toast("Szenengröße gespeichert.");
    } catch (error) {
      if (error instanceof ApiError && error.status === 409 && error.code === "revision_conflict") {
        const conflictRevision = error.data?.revision;
        store.actions.setConflict("box", true, Number.isSafeInteger(conflictRevision) ? conflictRevision as number : undefined);
      } else toast(displayError(error), "error");
      throw error;
    } finally {
      saveInFlight.current = false;
      setSizePending(false);
    }
  }, [configWrite, store]);

  const discard = useCallback((): void => {
    const current = store.getSnapshot();
    const latest = queryClient.getQueryData<ConfigResponse>(keys.config(channelId));
    const box = latest?.config?.alert_box;
    const revision = latest?.revision ?? current.box.revision;
    const hasLatestBox = box && Number.isSafeInteger(box.w) && Number.isSafeInteger(box.h);
    if (hasLatestBox && revision >= current.box.revision) {
      const conflictStillAhead = configConflictStillAhead(current, revision);
      store.actions.setBoxSaved({ w: box.w!, h: box.h!, preset: box.preset ?? "custom", revision,
        blockTerms: latest?.block_terms ?? current.box.blockTerms }, { preserveConflict: conflictStillAhead });
    } else {
      store.actions.setBox({ w: current.box.savedW, h: current.box.savedH, preset: current.box.savedPreset });
    }
  }, [channelId, queryClient, store]);

  async function reload(): Promise<void> {
    if (reloadInFlight.current) return;
    reloadInFlight.current = true;
    setReloading(true);
    const before = boxSignature(store.getSnapshot().box);
    try {
      const queryKey = keys.config(channelId);
      await queryClient.cancelQueries({ queryKey, exact: true });
      const latest = await queryClient.fetchQuery({ queryKey,
        queryFn: ({ signal }) => request<ConfigResponse>(path, { signal }), staleTime: 0 });
      const current = store.getSnapshot();
      if (boxSignature(current.box) !== before) return;
      const box = latest.config?.alert_box;
      if (!box || !Number.isSafeInteger(box.w) || !Number.isSafeInteger(box.h)) throw new Error("Ungültige Alert-Box-Einstellungen.");
      if (configConflictStillAhead(current, latest.revision ?? current.box.revision, false)) {
        toast("Die geladene Alert-Box-Konfiguration ist noch nicht aktuell.", "error");
        return;
      }
      store.actions.setBoxSaved({ w: box.w!, h: box.h!, preset: box.preset ?? "custom", revision: latest.revision ?? 1,
        blockTerms: latest.block_terms ?? [] });
      toast("Aktuelle Alert-Box-Einstellungen geladen.");
    } catch (error) { toast(error instanceof Error ? error.message : "Die aktuellen Daten konnten nicht geladen werden.", "error"); }
    finally { reloadInFlight.current = false; setReloading(false); }
  }

  async function changeBackground(value: SceneBackground): Promise<void> {
    if (backgroundInFlight.current) return;
    const seen = queryClient.getQueryData<ConfigResponse>(keys.config(channelId)) ?? query.data;
    const ok = confirmLive("save");
    if (ok !== true && !(await ok)) return;
    backgroundInFlight.current = true;
    setBackgroundPending(true);
    try {
      await configWrite.run({ kind: "background", value, baseline: seen?.config?.scene_bg, revision: seen?.revision ?? 0 }, true);
    } catch (error) {
      if (error instanceof ApiError && error.status === 409 && error.code === "revision_conflict") {
        try {
          const latest = await queryClient.fetchQuery<ConfigResponse>({ queryKey: keys.config(channelId),
            queryFn: ({ signal }) => request<ConfigResponse>(path, { signal }), staleTime: 0 });
          queryClient.setQueryData(keys.config(channelId), latest);
          toast("Der Szenenhintergrund wurde inzwischen geändert – neu geladen.", "error");
        } catch { toast("Die aktuellen Einstellungen konnten nicht geladen werden. Bitte erneut versuchen.", "error"); }
      } else toast(displayError(error), "error");
    } finally {
      backgroundInFlight.current = false;
      setBackgroundPending(false);
    }
  }

  return { size, hasSize: configSize !== null, background: query.data?.config?.scene_bg, backgroundPending, changeBackground,
    reload, reloading, save, discard, pending: backgroundPending || sizePending, valid: !configWrite.isPending && !sizePending };
}

function boxSignature(box: EditorBoxState): string {
  return JSON.stringify({ w: box.w, h: box.h, preset: box.preset });
}

function configBoxMatches(box: { preset?: string; w?: number; h?: number } | undefined,
  baseline: { w: number; h: number; preset: string }): boolean {
  return Boolean(box && box.w === baseline.w && box.h === baseline.h && (box.preset ?? "custom") === baseline.preset);
}

function configConflictStillAhead(snapshot: Pick<EditorSnapshot, "configConflict" | "configConflictRevision">,
  revision: number, unknownRevisionIsAhead = true): boolean {
  return snapshot.configConflict && (snapshot.configConflictRevision === null
    ? unknownRevisionIsAhead : revision < snapshot.configConflictRevision);
}
