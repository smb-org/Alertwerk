import { EventIcon, Glyph } from "../event-log/icons";
import { Icon } from "../shell/icons";
import type { SceneIconKind } from "./scene-rows";

/** Das Zeichen eines Elements in Liste, Fenster und Schild: Topfi, die Art des Widgets oder das Ereignis des Alerts. */
export function SceneIcon({ icon, size = 18 }: { icon: SceneIconKind; size?: number }) {
  if (icon.type === "topfi") return <span className="ev-icon" data-event-kind="points"><Icon name="topfi" size={size} /></span>;
  if (icon.type === "widget") {
    return <span className="ev-icon">{icon.kind === "hot_words" ? <Glyph name="chat" size={size} />
      : <Icon name={icon.kind === "web_page" ? "globe" : "image"} size={size} />}</span>;
  }
  return icon.event ? <EventIcon type={icon.event} /> : <span className="ev-icon"><Glyph name="none" size={size} /></span>;
}
