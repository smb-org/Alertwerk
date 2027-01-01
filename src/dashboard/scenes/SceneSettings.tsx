/** Rechte Spalte ohne Auswahl: Name, Größe, Adresse und Löschen der Szene. Nur die Größe gehört zum Entwurf. */
import { useEffect, useRef, useState, type FormEvent } from "react";
import { flushSync } from "react-dom";
import { useQueryClient } from "@tanstack/react-query";
import { OVERLAY_NAME_MAX, type OverlayInfo } from "../../shared/overlays";
import { ApiError } from "../data/api";
import { keys } from "../data/keys";
import { discardDraft } from "../shell/drafts";
import { Icon } from "../shell/icons";
import { confirmLive } from "../shell/live-ask";
import { toast } from "../shell/toast";
import { hashOf } from "../shell/views";
import type { SceneConnection } from "./scene-connection";
import { useSceneWrites } from "./scene-data";
import { MAIN_SCENE, sceneOfTopfi } from "./scene-places";
import { MAIN_KEEPS_TEXT, TOPFI_BLOCKS_DELETE_TEXT } from "./scene-texts";
import { SceneSize } from "./SceneSize";
import { SceneState } from "./SceneState";
import { SceneUrlField, useSceneUrlCopy } from "./SceneUrl";
import { useDeleteScene } from "./use-delete-scene";
import type { SceneEdits } from "./use-scene-draft";

interface SceneSettingsProps {
  channelId: string;
  sceneKey: string;
  name: string;
  /** „Szene · 3 Widgets, 5 Alerts, Topfi“ */
  content: string;
  /** Fehlt nur bei der ersten Szene, solange die Liste nicht geladen ist. */
  info?: OverlayInfo;
  connection?: SceneConnection;
  /** Owner und Admin: Nur sie dürfen eine neue Adresse geben. */
  isOwner: boolean;
  /** Etwas ist gewählt. Verborgen statt weg: Ein halb getippter Name übersteht das. */
  isHidden: boolean;
  edits: SceneEdits;
  onOpenList: () => void;
}

export function SceneSettings({ channelId, sceneKey, name, content, info, connection, isOwner, isHidden, edits,
  onOpenList }: SceneSettingsProps) {
  const queryClient = useQueryClient();
  const { renameScene, rotateScene } = useSceneWrites(channelId);
  const { remove, isDeleting } = useDeleteScene(channelId);
  const { copy, isCopying, manual } = useSceneUrlCopy(channelId, sceneKey, info?.url);
  const isMain = sceneKey === MAIN_SCENE;
  /** Gesperrt, solange die Szene gespeichert oder neu geladen wird: Ihre Revision hier ist dann vielleicht schon überholt. */
  const { isBusy, sceneSize } = edits;
  /** Der getippte Name, `null` ohne offenes Feld. */
  const [draft, setDraft] = useState<string | null>(null);
  const [isRefused, setIsRefused] = useState(false);
  /** Die Szene, wie sie beim Öffnen des Felds war. */
  const openedAs = useRef<OverlayInfo | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const renameRef = useRef<HTMLButtonElement>(null);
  const wasRenaming = useRef(false);
  const isRenaming = draft !== null;
  const hasTopfiInside = sceneOfTopfi(edits.saved.scenes) === sceneKey || info?.topfi === true;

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
    if (!info || draft === null || isBusy || renameScene.isPending) return;
    const next = draft.trim();
    if (next === info.name) { closeRename(); return; }
    // Hat inzwischen jemand anderes umbenannt, gilt der Stand vom Öffnen: Der Server meldet den Konflikt, statt dass der
    // fremde Name verschwindet. Stieg nur die Revision, etwa durch eine neue Größe, ist es keiner.
    const opened = openedAs.current;
    const scene = opened && (opened.name !== info.name || opened.record_id !== info.record_id) ? opened : info;
    try {
      if (await renameScene.run({ scene, name: next })) closeRename();
    } catch (error) {
      if (error instanceof ApiError && (error.code === "revision_conflict" || error.code === "record_identity_conflict")) {
        // Geschlossen steht der neue Name da, und das nächste Öffnen geht von ihm aus.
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

  async function deleteShown(): Promise<void> {
    if (!info) return;
    await remove(info, () => {
      // Wer inzwischen woanders ist, bleibt dort und behält seinen Entwurf.
      if (window.location.hash !== hashOf("scene", sceneKey)) return;
      // Sofort, sonst fragte der Wechsel zur Liste nach dem Entwurf der gelöschten Szene.
      flushSync(() => discardDraft("scene"));
      onOpenList();
    });
  }

  return <div className="scene-settings" data-scene-own-settings hidden={isHidden}>
    <div className="scene-settings-head">
      <Icon name="scenes" />
      <div><h2 title={name} tabIndex={-1} data-settings-heading>{name}</h2><p>{content}</p></div>
    </div>
    <div className="scene-settings-name">
      {isRenaming ? <form className="scene-rename" onSubmit={(event) => { void rename(event); }}>
        <input ref={inputRef} type="text" aria-label="Name der Szene" autoComplete="off" maxLength={OVERLAY_NAME_MAX} value={draft}
          aria-invalid={isRefused} onChange={(event) => { setDraft(event.currentTarget.value); setIsRefused(false); }}
          onKeyDown={(event) => {
            if (event.key !== "Escape") return;
            event.preventDefault();
            closeRename();
          }} />
        <button type="submit" disabled={isBusy || renameScene.isPending}>Speichern</button>
        <button type="button" onClick={closeRename}>Abbrechen</button>
      </form> : <>
        <h3>Name</h3>
        <div className="scene-settings-row"><strong title={name}>{name}</strong>
          <button ref={renameRef} type="button" className="scene-link" disabled={!info || isBusy} onClick={openRename}>Umbenennen</button></div>
      </>}
    </div>
    <div>
      <SceneSize key={edits.discards} size={sceneSize} isDisabled={edits.isLocked || !edits.hasSize} onChange={edits.resize} />
    </div>
    <div>
      <h3>Adresse</h3>
      {connection && <SceneState connection={connection} />}
      <div className="scene-settings-row">
        <button type="button" className="scene-link" data-copy-overlay-url disabled={isCopying || (info !== undefined && !info.url)}
          onClick={() => { void copy(); }}>URL kopieren</button>
        {isOwner && <button type="button" className="scene-link" disabled={isBusy || rotateScene.isPending}
          onClick={() => { void rotate(); }}>Neue Adresse</button>}
      </div>
      {/* Lehnt der Browser das Kopieren ab, steht die Adresse an der Stelle des Satzes: So springt nichts. */}
      {manual ? <SceneUrlField className="scene-settings-url" name={name} url={manual} />
        : <p className="scene-settings-note">In OBS als Browserquelle mit {sceneSize.w} × {sceneSize.h}.</p>}
    </div>
    {(!isMain || (edits.scenes?.length ?? 0) > 1) && <div>
      {isMain ? <p className="scene-settings-note">{MAIN_KEEPS_TEXT}</p> : <>
        <button type="button" className="scene-link scene-delete" disabled={!info || isBusy || hasTopfiInside || isDeleting}
          aria-describedby={hasTopfiInside ? "scene-delete-blocked" : undefined}
          onClick={() => { void deleteShown(); }}>Szene löschen</button>
        {hasTopfiInside && <p id="scene-delete-blocked" className="scene-settings-note">{TOPFI_BLOCKS_DELETE_TEXT}</p>}
      </>}
    </div>}
  </div>;
}
