/** Rechts unter dem, was nur hier gilt: was ein Alert oder Topfi ist, wo es noch liegt und der Weg zu seinem Inhalt. */
import { Fragment, useMemo } from "react";
import type { OverlayInfo } from "../../shared/overlays";
import type { CanvasSize } from "../../shared/types";
import { resolveEditorScene, tilePreviewType, type EditorAlert, type EditorMedia } from "../editor/preview";
import { eventLabels } from "../labels";
import { ScenePreview } from "../editor/ScenePreview";
import { followView } from "../shell/Rail";
import { hashOf } from "../shell/views";
import { ruleNamesText } from "./scene-chosen";
import { NO_RULE_TEXT, OPEN_ALERT_LABEL, OPEN_TOPFI_LABEL, RULE_RESTING_TEXT } from "./scene-texts";
import type { SceneConnection } from "./scene-connection";
import type { PendingSceneRule } from "./scene-new-alert";

type Scenes = readonly OverlayInfo[] | undefined;

/** „Gaming, IRL“, jeder Name hervorgehoben. */
export function SceneNames({ keys, scenes }: { keys: readonly string[]; scenes: Scenes }) {
  return <>{keys.map((key, index) => <Fragment key={key}>{index > 0 && ", "}
    <b>{scenes?.find((scene) => scene.key === key)?.name ?? "weitere Szene"}</b></Fragment>)}</>;
}

export function AlertDetails({ alert, sceneKey, sceneName, connection, pendingRule, scenes, media, mainSize, active, isLocked, onOpen,
  onRemovePendingRule }: {
  alert: EditorAlert; sceneKey: string; sceneName: string; connection?: SceneConnection; pendingRule?: PendingSceneRule;
  scenes: Scenes; media: readonly EditorMedia[]; mainSize: CanvasSize; active: boolean;
  isLocked: boolean; onOpen: (alert: EditorAlert) => void; onRemovePendingRule: (alertRecordId: string) => void;
}) {
  const scene = useMemo(() => resolveEditorScene(alert.doc, media, mainSize, tilePreviewType(alert), "normal"),
    [alert, mainSize, media]);
  const rules = ruleNamesText(alert.used_by ?? []);
  const elsewhere = (alert.places ?? []).map(({ overlay }) => overlay).filter((key) => key !== sceneKey);
  const pendingText = pendingRule?.isResting ? RULE_RESTING_TEXT : pendingRule
    ? <>Ausgelöst durch <b>{eventLabels[pendingRule.event_type] ?? pendingRule.event_type}</b>, sobald gespeichert ist.</>
    : rules === "" ? NO_RULE_TEXT : <>Ausgelöst durch <b>{rules}</b>.</>;
  const closedText = pendingRule && !pendingRule.isResting && connection === "closed"
    ? `${sceneName} ist gerade nicht in OBS geöffnet. Solange das so ist, ist der Alert nicht zu sehen.` : undefined;
  return <div className="scene-chosen-group">
    <h3>Alert</h3>
    {/* Nur Bild: Name und Regel stehen daneben in Worten. */}
    <div className="scene-chosen-card" aria-hidden="true">
      <ScenePreview scene={scene} canvasSize={scene.canvas} className="scene-chosen-drawing" canvasClassName="alert-preview-canvas"
        ttsActive={alert.doc.tts.enabled} active={active} style={{ aspectRatio: `${String(scene.canvas.w)} / ${String(scene.canvas.h)}` }} />
    </div>
    <p className="scene-settings-note">
      {pendingText}{closedText && <> {closedText}</>}
      {elsewhere.length > 0 && <>{" "}Liegt auch in <SceneNames keys={elsewhere} scenes={scenes} />.</>}
    </p>
    {pendingRule && <button type="button" className="scene-link" data-scene-rule-remove aria-disabled={isLocked || undefined}
      onClick={() => { if (!isLocked) onRemovePendingRule(alert.record_id); }}>Auslöser zurücknehmen</button>}
    <button type="button" className="scene-link" data-scene-open={alert.id} aria-disabled={isLocked || undefined}
      onClick={() => { if (!isLocked) onOpen(alert); }}>{OPEN_ALERT_LABEL}</button>
  </div>;
}

export function TopfiDetails({ onOpen }: { onOpen: () => void }) {
  return <div className="scene-chosen-group">
    <h3>Einstellung</h3>
    <a className="scene-link" href={hashOf("topfi")} onClick={(event) => followView(event, onOpen)}>{OPEN_TOPFI_LABEL}</a>
  </div>;
}
