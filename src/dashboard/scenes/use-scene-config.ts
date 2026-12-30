import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import type { OverlayInfo } from "../../shared/overlays";
import type { CanvasSize } from "../../shared/types";
import { ApiError, displayError, request } from "../data/api";
import { keys } from "../data/keys";
import { readSceneSize } from "../data/scene-size";
import { useWrite } from "../data/writes";
import type { SceneBackground } from "../editor/SceneBackground";
import { useEditor } from "../editor/hooks";
import type { EditorBoxState, EditorSnapshot, EditorStore } from "../editor/store";
import { confirmLive } from "../shell/live-ask";
import { toast } from "../shell/toast";
import { useSceneWrites } from "./scene-data";
import { SIZE_PRESETS } from "./scene-geometry";
import { MAIN_SCENE } from "./scene-places";
import type { ShownScene } from "./use-shown-scene";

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

export interface SceneSizeControl {
  w: number;
  h: number;
  preset: string;
  /** Was die Quelle in OBS braucht: solange die neue Größe ungespeichert oder gerade gespeichert ist. */
  obsSize: CanvasSize | null;
  /** Nur die erste Szene; bei weiteren meldet der Schreibweg den Konflikt. */
  conflict: boolean;
  change: (next: { preset: string; w?: number; h?: number }) => void;
  /** Nach einem eigenen Umbenennen gilt dessen Revision auch für den Entwurf. */
  renamed: (before: OverlayInfo, saved: OverlayInfo) => void;
  /** Für den Entwurf `scene`. */
  dirty: boolean;
  pending: boolean;
  valid: boolean;
  save: (confirmed?: true) => Promise<void>;
  discard: () => void;
}

/** Entwurf der Größe einer weiteren Szene. `from` ist der Stand, von dem er ausging. */
interface SizeDraft { from: OverlayInfo; revision: number | null; w: number; h: number; preset: string }

const isChanged = (draft: SizeDraft): boolean => draft.w !== draft.from.w || draft.h !== draft.from.h;

const presetOf = (w: number, h: number): string =>
  Object.entries(SIZE_PRESETS).find(([, size]) => size[0] === w && size[1] === h)?.[0] ?? "custom";

/**
 * Größe der gezeigten Szene: die der ersten steht in den Einstellungen und ihr Entwurf im Editor-Store, die der weiteren
 * an der Szene. Ein Entwurf gehört zu genau einer Szene und wird nur auf sie gespeichert.
 */
export function useSceneSize({ channelId, store, config, shown, info, active, onChange }: {
  channelId: string;
  store: EditorStore;
  config: SceneConfig;
  shown: ShownScene;
  info: OverlayInfo | undefined;
  /** Ob der Editor zu sehen ist. */
  active: boolean;
  onChange: () => void;
}): SceneSizeControl {
  const { saveScene } = useSceneWrites(channelId);
  const box = useEditor(store, (snapshot) => snapshot.box);
  const boxDirty = useEditor(store, (snapshot) => snapshot.boxDirty);
  const conflict = useEditor(store, (snapshot) => snapshot.configConflict);
  const [kept, setKept] = useState<SizeDraft | null>(null);
  const [saved, setSaved] = useState<{ key: string; w: number; h: number } | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const isMain = shown.key === MAIN_SCENE;
  // Eine andere oder verschwundene Szene verwirft ihn, auch nach „Zurück“ im Browser.
  if (kept && (kept.from.key !== shown.key || shown.state !== "ready")) setKept(null);
  if (saved && (saved.key !== shown.key || !active)) setSaved(null);
  const draft = kept && kept.from.key === shown.key && shown.state === "ready" && isChanged(kept) ? kept : null;

  const w = isMain ? box.w : draft?.w ?? info?.w ?? config.size.w;
  const h = isMain ? box.h : draft?.h ?? info?.h ?? config.size.h;
  const preset = isMain ? box.preset : kept?.from.key === shown.key ? kept.preset : presetOf(w, h);
  const dirty = isMain ? boxDirty : draft !== null && (draft.w !== info?.w || draft.h !== info.h);
  const isResized = isMain ? box.w !== box.savedW || box.h !== box.savedH : dirty;
  const justSaved = saved?.key === shown.key ? saved : null;
  const obsSize = useMemo(() => isResized ? { w, h } : justSaved && { w: justSaved.w, h: justSaved.h }, [h, isResized, justSaved, w]);

  const change = useCallback((next: { preset: string; w?: number; h?: number }): void => {
    onChange();
    setSaved(null);
    if (isMain) {
      store.actions.setBox(next);
      return;
    }
    if (!info) return;
    setKept((current) => ({ ...(current && current.from.key === info.key && isChanged(current) ? current
      : { from: info, revision: info.revision, w: info.w, h: info.h }), ...next }));
  }, [info, isMain, onChange, store]);

  const renamed = useCallback((before: OverlayInfo, next: OverlayInfo): void => {
    setKept((current) => current && current.from.key === before.key && current.revision === before.revision
      ? { ...current, revision: next.revision } : current);
  }, []);

  const { save: saveMain, discard: discardMain } = config;
  const save = useCallback(async (confirmed?: true): Promise<void> => {
    if (isMain) {
      const submitted = store.getSnapshot().box;
      await saveMain(confirmed);
      if (!store.getSnapshot().boxDirty && (submitted.w !== submitted.savedW || submitted.h !== submitted.savedH)) {
        setSaved({ key: MAIN_SCENE, w: submitted.w, h: submitted.h });
      }
      return;
    }
    if (!draft) return;
    setIsSaving(true);
    try {
      const scene = { key: draft.from.key, record_id: draft.from.record_id, revision: draft.revision };
      const next = await saveScene.run({ scene, w: draft.w, h: draft.h }, confirmed);
      if (!next) return;
      // Was während des Speicherns gewählt wurde, bleibt als Entwurf stehen, nun vom gespeicherten Stand aus. Der Entwurf
      // einer anderen Szene, zu der man inzwischen gewechselt ist, bleibt, wie er ist.
      setKept((current) => !current || current === draft ? null : current.from.key !== next.key ? current
        : { ...current, from: next, revision: next.revision });
      setSaved({ key: draft.from.key, w: draft.w, h: draft.h });
      toast("Szenengröße gespeichert.");
    } finally { setIsSaving(false); }
  }, [draft, isMain, saveMain, saveScene, store]);

  const discard = useCallback((): void => {
    setSaved(null);
    setKept(null);
    discardMain();
  }, [discardMain]);

  return { w, h, preset, obsSize, conflict: isMain && conflict, change, renamed, dirty,
    pending: config.pending || isSaving, valid: config.valid && !isSaving, save, discard };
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
