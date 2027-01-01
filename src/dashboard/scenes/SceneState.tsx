import { Icon } from "../shell/icons";
import { connectionTexts, type SceneConnection } from "./scene-connection";

/** Ob eine Seite der Szene offen ist: Zeichen und Wort. */
export function SceneState({ connection }: { connection: SceneConnection }) {
  return <span className="scene-state" data-state={connection}>
    {connection === "connected" ? <Icon name="check" size={16} /> : <i aria-hidden="true" />}{connectionTexts[connection]}</span>;
}
