/** Kopf des Szenen-Editors: Weg zurück, Name mit „Umbenennen“, Adresse und Löschen. */
import { useEffect, useRef, useState, type FormEvent, type RefObject } from "react";
import { flushSync } from "react-dom";
import { useQueryClient } from "@tanstack/react-query";
import { OVERLAY_NAME_MAX, type OverlayInfo } from "../../shared/overlays";
import { toastDeleted } from "../changes/restore";
import { ApiError } from "../data/api";
import { keys } from "../data/keys";
import { discardDraft } from "../shell/drafts";
import { confirmLive } from "../shell/live-ask";
import { followView } from "../shell/Rail";
import { toast } from "../shell/toast";
import { hashOf } from "../shell/views";
import { useSceneWrites } from "./scene-data";
import { MAIN_SCENE, scenesOfAlert } from "./scene-places";
import { SceneUrlField, useSceneUrlCopy } from "./SceneUrl";
import type { AlertsResponse, ScenePlacements } from "./use-scene-placements";

export interface SceneHeadProps {
  channelId: string;
  sceneKey: string;
  /** Fehlt nur bei der ersten Szene, solange die Liste nicht geladen ist. */
  info?: OverlayInfo;
  /** Owner und Admin: Nur sie dürfen eine neue Adresse geben und löschen. */
  isOwner: boolean;
  active: boolean;
  hasTopfi: boolean;
  settle: ScenePlacements["settle"];
  headingRef: RefObject<HTMLHeadingElement | null>;
  onOpenList: () => void;
  onRenamed: (before: OverlayInfo, saved: OverlayInfo) => void;
}

export function SceneHead({ channelId, sceneKey, info, isOwner, active, hasTopfi, settle, headingRef, onOpenList,
  onRenamed }: SceneHeadProps) {
  const queryClient = useQueryClient();
  const { saveScene, rotateScene, deleteScene } = useSceneWrites(channelId);
  const { copy, isCopying, manual } = useSceneUrlCopy(channelId, sceneKey, info?.url);
  const isMain = sceneKey === MAIN_SCENE;
  const name = info?.name ?? "Erste Szene";
  /** Der getippte Name, `null` ohne offenes Feld. */
  const [draft, setDraft] = useState<string | null>(null);
  const [isRefused, setIsRefused] = useState(false);
  /** Die Szene, wie sie beim Öffnen des Felds war. */
  const openedAs = useRef<OverlayInfo | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const renameRef = useRef<HTMLButtonElement>(null);
  const wasRenaming = useRef(false);
  const isRenaming = draft !== null;
  const hasTopfiInside = hasTopfi || info?.topfi === true;

  useEffect(() => {
    if (isRenaming) inputRef.current?.select();
    // Mit dem Feld verschwindet, was den Fokus hatte.
    else if (wasRenaming.current && document.activeElement === document.body) renameRef.current?.focus({ preventScroll: true });
    wasRenaming.current = isRenaming;
  }, [isRenaming]);

  function openRename(): void {
    openedAs.current = info ?? null;
    setDraft(name);
  }

  function closeRename(): void {
    setDraft(null);
    setIsRefused(false);
  }

  async function rename(event: FormEvent): Promise<void> {
    event.preventDefault();
    if (!info || draft === null || saveScene.isPending) return;
    const next = draft.trim();
    if (next === info.name) { closeRename(); return; }
    // Hat inzwischen jemand anderes umbenannt, gilt der Stand vom Öffnen: Der Server meldet den Konflikt, statt dass der
    // fremde Name verschwindet. Stieg nur die Revision, etwa durch eine neue Größe, ist es keiner.
    const opened = openedAs.current;
    const scene = opened && (opened.name !== info.name || opened.record_id !== info.record_id) ? opened : info;
    try {
      const saved = await saveScene.run({ scene, name: next });
      if (!saved) return;
      onRenamed(scene, saved);
      closeRename();
    } catch (error) {
      if (error instanceof ApiError && (error.code === "revision_conflict" || error.code === "record_identity_conflict")) {
        // Das Feld verdeckt den Namen. Geschlossen steht der neue da, und das nächste Öffnen geht von ihm aus.
        closeRename();
        void queryClient.invalidateQueries({ queryKey: keys.overlays(channelId) });
      } else setIsRefused(true);
    }
  }

  async function rotate(): Promise<void> {
    const ok = confirmLive("rotate",
      `Neue Adresse für „${name}“ erzeugen? Die alte Browserquelle in OBS zeigt dann nichts mehr.`);
    if (ok !== true && !(await ok)) return;
    try {
      if (await rotateScene.run({ key: sceneKey })) toast("Neue Adresse erzeugt. Kopiere sie in die Browserquelle.");
    } catch { /* Die Meldung steht schon. */ }
  }

  async function remove(): Promise<void> {
    if (!info) return;
    // Was hier noch geschrieben wird, träfe sonst eine gelöschte Szene: Die Fehlermeldung verdrängte „Rückgängig“.
    const writing = settle();
    if (writing) await writing;
    // Aus dem Speicher, weil sich gerade noch etwas geändert haben kann. Ohne geladene Alerts steht keine Zahl da.
    const onlyHere = queryClient.getQueryData<AlertsResponse>(keys.alerts(channelId))?.alerts?.filter((alert) => {
      const on = scenesOfAlert(alert);
      return on.length === 1 && on[0] === sceneKey;
    }).length ?? 0;
    const lost = onlyHere === 0 ? "" : onlyHere === 1 ? "\n1 Alert läuft nur hier und ist dann nirgends zu sehen."
      : `\n${String(onlyHere)} Alerts laufen nur hier und sind dann nirgends zu sehen.`;
    const ok = confirmLive("delete",
      `Szene „${name}“ löschen? Ihre Adresse gilt dann nicht mehr. Alerts und Widgets bleiben.${lost}`);
    if (ok !== true && !(await ok)) return;
    try {
      await deleteScene.run({ scene: info, onDeleted: () => {
        // Wer inzwischen woanders ist, bleibt dort und behält seinen Entwurf.
        if (window.location.hash === hashOf("scene", sceneKey)) {
          // Sofort, sonst fragte der Wechsel zur Liste nach dem Entwurf der gelöschten Szene.
          flushSync(() => discardDraft("scene"));
          onOpenList();
        }
        toastDeleted(channelId, "Szene gelöscht.", { kind: "overlay", key: sceneKey });
      } });
    } catch { /* Die Meldung steht schon. */ }
  }

  return <div className="scene-head" data-scene-head data-renaming={isRenaming ? "" : undefined}>
    <div className="scene-head-name">
      <a className="scene-back" href={hashOf("scene")} onClick={(event) => followView(event, onOpenList)}>Szenen</a>
      <h1 className={isRenaming ? "panel-title sr-only" : "panel-title"} data-panel-heading="scene" ref={headingRef} tabIndex={-1}
        title={name}>{name}</h1>
      {isRenaming && active ? <form className="scene-rename" onSubmit={(event) => { void rename(event); }}>
        <input ref={inputRef} type="text" aria-label="Name der Szene" autoComplete="off" maxLength={OVERLAY_NAME_MAX} value={draft}
          aria-invalid={isRefused} onChange={(event) => { setDraft(event.currentTarget.value); setIsRefused(false); }}
          onKeyDown={(event) => {
            if (event.key !== "Escape") return;
            event.preventDefault();
            closeRename();
          }} />
        <button type="submit" disabled={saveScene.isPending}>Speichern</button>
        <button type="button" onClick={closeRename}>Abbrechen</button>
      </form> : active && <button ref={renameRef} type="button" disabled={!info} onClick={openRename}>Umbenennen</button>}
    </div>
    {active && <div className="scene-head-actions">
      <button type="button" data-copy-overlay-url disabled={isCopying || (info !== undefined && !info.url)}
        onClick={() => { void copy(); }}>URL kopieren</button>
      {isOwner && <button type="button" disabled={rotateScene.isPending}
        onClick={() => { void rotate(); }}>Neue Adresse</button>}
      {isOwner && !isMain && <>
        <button type="button" className="scene-delete" disabled={!info || hasTopfiInside || deleteScene.isPending}
          aria-describedby={hasTopfiInside ? "scene-delete-blocked" : undefined}
          onClick={() => { void remove(); }}>Szene löschen</button>
        {hasTopfiInside && <span id="scene-delete-blocked" className="scene-head-reason">Topfi liegt hier. Lege Topfi erst in eine andere Szene.</span>}
      </>}
      {manual && <SceneUrlField className="scene-head-url" name={name} url={manual} />}
    </div>}
  </div>;
}
