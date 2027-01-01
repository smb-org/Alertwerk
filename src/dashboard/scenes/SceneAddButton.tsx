import { Icon } from "../shell/icons";
import { ignoreHeldEnter } from "./once-clicked";
import { ADD_LABEL } from "./scene-texts";

/** Öffnet das Fenster „Hinzufügen“. In einer leeren Szene ist er die Hauptaktion. */
export function SceneAddButton({ isPrimary, isOpen, onOpen }: { isPrimary: boolean; isOpen: boolean; onOpen: () => void }) {
  return <button type="button" className={`scene-add float-trigger${isPrimary ? " btn-primary" : ""}`} data-scene-add
    aria-haspopup="dialog" aria-expanded={isOpen} onClick={onOpen} onKeyDown={ignoreHeldEnter}><Icon name="plus" size={16} />{ADD_LABEL}</button>;
}
