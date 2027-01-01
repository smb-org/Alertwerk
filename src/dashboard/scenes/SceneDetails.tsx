/** Rechts unter dem, was nur hier gilt: was das Gewählte ist, wo es noch liegt und der Weg zu seinem Inhalt. */
import { Fragment, useMemo } from "react";
import type { OverlayInfo } from "../../shared/overlays";
import type { CanvasSize } from "../../shared/types";
import type { WidgetView } from "../../shared/widgets";
import { resolveEditorScene, tilePreviewType, type EditorAlert, type EditorMedia } from "../editor/preview";
import { ScenePreview } from "../editor/ScenePreview";
import { followView } from "../shell/Rail";
import { hashOf } from "../shell/views";
import { ruleNamesText } from "./scene-chosen";
import { widgetTarget } from "./scene-geometry";
import { NO_RULE_TEXT, ONLY_HERE_TEXT, OPEN_ALERT_LABEL, OPEN_TOPFI_LABEL, OPEN_WIDGET_LABEL } from "./scene-texts";

type Scenes = readonly OverlayInfo[] | undefined;

/** „Gaming, IRL“, jeder Name hervorgehoben. */
function SceneNames({ keys, scenes }: { keys: readonly string[]; scenes: Scenes }) {
  return <>{keys.map((key, index) => <Fragment key={key}>{index > 0 && ", "}
    <b>{scenes?.find((scene) => scene.key === key)?.name ?? "weitere Szene"}</b></Fragment>)}</>;
}

export function AlertDetails({ alert, sceneKey, scenes, media, mainSize, active, isLocked, onOpen }: {
  alert: EditorAlert; sceneKey: string; scenes: Scenes; media: readonly EditorMedia[]; mainSize: CanvasSize; active: boolean;
  isLocked: boolean; onOpen: (alert: EditorAlert) => void;
}) {
  const scene = useMemo(() => resolveEditorScene(alert.doc, media, mainSize, tilePreviewType(alert), "normal"),
    [alert, mainSize, media]);
  const rules = ruleNamesText(alert.used_by ?? []);
  const elsewhere = (alert.places ?? []).map(({ overlay }) => overlay).filter((key) => key !== sceneKey);
  return <div className="scene-chosen-group">
    <h3>Alert</h3>
    {/* Nur Bild: Name und Regel stehen daneben in Worten. */}
    <div className="scene-chosen-card" aria-hidden="true">
      <ScenePreview scene={scene} canvasSize={scene.canvas} className="scene-chosen-drawing" canvasClassName="alert-preview-canvas"
        ttsActive={alert.doc.tts.enabled} active={active} style={{ aspectRatio: `${String(scene.canvas.w)} / ${String(scene.canvas.h)}` }} />
    </div>
    <p className="scene-settings-note">
      {rules === "" ? NO_RULE_TEXT : <>Ausgelöst durch <b>{rules}</b>.</>}
      {elsewhere.length > 0 && <>{" "}Liegt auch in <SceneNames keys={elsewhere} scenes={scenes} />.</>}
    </p>
    <button type="button" className="scene-link" data-scene-open={alert.id} aria-disabled={isLocked || undefined}
      onClick={() => { if (!isLocked) onOpen(alert); }}>{OPEN_ALERT_LABEL}</button>
  </div>;
}

export function WidgetDetails({ widget, sceneKey, scenes, isLocked, onOpen }: {
  widget: WidgetView; sceneKey: string; scenes: Scenes; isLocked: boolean; onOpen: (id: number) => void;
}) {
  const elsewhere = widget.places.map(({ overlay }) => overlay).filter((key) => key !== sceneKey);
  return <div className="scene-chosen-group">
    <h3>Inhalt</h3>
    <p className="scene-settings-note">{elsewhere.length === 0 ? ONLY_HERE_TEXT
      : <>Gilt überall, auch in <SceneNames keys={elsewhere} scenes={scenes} />.</>}</p>
    <button type="button" className="scene-link" data-scene-open={widgetTarget(widget)} aria-disabled={isLocked || undefined}
      onClick={() => { if (!isLocked) onOpen(widget.id); }}>{OPEN_WIDGET_LABEL}</button>
  </div>;
}

export function TopfiDetails({ onOpen }: { onOpen: () => void }) {
  return <div className="scene-chosen-group">
    <h3>Einstellung</h3>
    <a className="scene-link" href={hashOf("topfi")} onClick={(event) => followView(event, onOpen)}>{OPEN_TOPFI_LABEL}</a>
  </div>;
}
