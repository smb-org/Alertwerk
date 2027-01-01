import { widgetKindInfo } from "../../shared/widgets";
import { Icon } from "../shell/icons";
import { onceClicked } from "./once-clicked";
import { alertKindText } from "./scene-chosen";
import { hasRestingContent, type SceneDraft } from "./scene-draft";
import type { SceneTarget } from "./scene-geometry";
import type { SceneRow } from "./scene-rows";
import { ADD_BACK_LABEL, CONTENT_RESTS_TEXT, DROP_CHANGE_LABEL, goneElsewhereText, NO_SCENE_LEFT_TEXT, removedHereText, RESTORE_LABEL } from "./scene-texts";
import { SceneIcon } from "./SceneIcon";
import { SettingsHead } from "./SettingsHead";

/** Rechts zu etwas, das mit dem Entwurf nicht mehr hier liegt: was daraus wird und der Weg zurück. */
export function SceneGone({ row, draft, sceneName, isLocked, onPutBack, onDropChange }: {
  row: SceneRow; draft: SceneDraft; sceneName: string; isLocked: boolean;
  onPutBack: (target: SceneTarget) => void;
  onDropChange: (target: SceneTarget) => void;
}) {
  const { target, name, icon, status, marks, alert, widget, isNewlyNowhere } = row;
  const isRemoved = status === "removed";
  const way = (label: string, run: (target: SceneTarget) => void, isRestore = false) =>
    <button type="button" className="scene-link" data-scene-restore={isRestore ? "" : undefined} aria-label={`${label}: ${name}`}
      aria-disabled={isLocked || undefined} {...onceClicked(() => { if (!isLocked) run(target); })}>{label}</button>;
  return <div className="scene-chosen" data-scene-values={target}>
    <SettingsHead icon={<SceneIcon icon={icon} size={20} />} name={name}
      detail={alert ? alertKindText(alert.used_by ?? []) : widgetKindInfo(widget?.kind ?? "")?.label ?? "Widget"} />
    <div className="scene-chosen-group">
      <h3 className="sr-only">In dieser Szene</h3>
      <span className="draft-mark">{marks[0]}</span>
      <p className="scene-settings-note">{isRemoved ? removedHereText(alert ? "alert" : "widget", sceneName) : goneElsewhereText(sceneName)}</p>
      {isRemoved && isNewlyNowhere && <p className="scene-settings-note scene-gone-nowhere"><Icon name="warning" size={16} />{NO_SCENE_LEFT_TEXT}</p>}
      {isRemoved && widget && hasRestingContent(draft, widget.record_id) && <p className="scene-settings-note">{CONTENT_RESTS_TEXT}</p>}
      {way(isRemoved ? RESTORE_LABEL : ADD_BACK_LABEL, onPutBack, true)}
      {!isRemoved && way(DROP_CHANGE_LABEL, onDropChange)}
    </div>
  </div>;
}
