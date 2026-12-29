import { useEffect, useRef, type ReactNode } from "react";
import { sceneMessages } from "../sections/channel-errors";
import { followView } from "../shell/Rail";
import { hashOf } from "../shell/views";
import "../styles/scene.css";
import { MAIN_SCENE } from "./scene-places";
import { SceneEditor, type SceneEditorProps } from "./SceneEditor";
import type { ShownScene } from "./use-shown-scene";

interface ScenesSectionProps extends Omit<SceneEditorProps, "sceneKey" | "sceneSize" | "title"> {
  scene: ShownScene;
  /** Warum die Liste nicht geladen ist. */
  listError: string | null;
  onReloadList: () => void;
  onOpenList: () => void;
  onOpenMain: () => void;
}

/** Der Ort „Szenen“: die Szene aus der Adresse oder, warum sie nicht zu sehen ist. */
export function ScenesSection({ scene, listError, onReloadList, onOpenList, onOpenMain, ...editor }: ScenesSectionProps) {
  const { active, mainSize } = editor;
  return <section className="panel scene-route-panel" id="panel-scene" aria-label="Szenen" data-panel="scene" hidden={!active}>
    {scene.state === "ready" ? <SceneEditor {...editor} sceneKey={scene.key} sceneSize={scene.size ?? mainSize}
      title={scene.key === MAIN_SCENE ? "Szenen" : scene.name ?? "Szene"} />
      : scene.state === "gone" ? <NoScene key="gone" focused={active} message={sceneMessages.overlay_not_found}>
        <a className="scene-missing-link" href={hashOf("scene")} onClick={(event) => followView(event, onOpenList)}>Zu den Szenen</a>
      </NoScene>
      : scene.state === "error" ? <NoScene key="error" message="Die Szene konnte nicht geladen werden." reason={listError}>
        <button type="button" className="btn-small" onClick={onReloadList}>Neu laden</button>
        <a className="scene-missing-link" href={hashOf("scene", MAIN_SCENE)}
          onClick={(event) => followView(event, onOpenMain)}>Erste Szene bearbeiten</a>
      </NoScene>
      : <NoScene key="loading" message="Szene wird geladen …" />}
  </section>;
}

/** Steht an der Stelle des Editors. Mit `focused` geht der Fokus auf die Überschrift, die den Text mit vorliest. */
function NoScene({ message, reason, focused = false, children }: {
  message: string; reason?: string | null; focused?: boolean; children?: ReactNode;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { if (focused) heading.current?.focus(); }, [focused]);
  return <div className="scene-missing">
    <h1 className="panel-title" data-panel-heading="scene" ref={heading} tabIndex={-1} aria-describedby="scene-missing-text">Szenen</h1>
    <p id="scene-missing-text" role={focused ? undefined : "status"}>{message}</p>
    {reason && <p className="muted">{reason}</p>}
    {children && <div className="scene-missing-actions">{children}</div>}
  </div>;
}
