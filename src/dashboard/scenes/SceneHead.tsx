/** Kopf des Szenen-Editors: Weg zurück, Name und was für den ganzen Editor gilt. */
import { useLayoutEffect, useRef, type ReactNode, type RefObject } from "react";
import { Icon } from "../shell/icons";
import { followView } from "../shell/Rail";
import { hashOf } from "../shell/views";
import { focusSelection } from "./scene-focus";

export function SceneHead({ name, active, headingRef, isPeeking, isDirty, isBusy, onShowSaved, onOpenList, children }: {
  name: string;
  active: boolean;
  headingRef: RefObject<HTMLHeadingElement | null>;
  /** „Gespeicherten Stand zeigen“ ist gedrückt. */
  isPeeking: boolean;
  /** Nur mit Ungespeichertem gibt es einen anderen Stand zu zeigen. */
  isDirty: boolean;
  /** Gerade wird gespeichert oder neu geladen. */
  isBusy: boolean;
  onShowSaved: (isShown: boolean) => void;
  onOpenList: () => void;
  /** Rechts außen: „Testen“. */
  children?: ReactNode;
}) {
  // „Speichern“ und „Verwerfen“ im Seitenkopf werden beim Speichern gesperrt und verschwinden mit dem letzten Ungespeicherten.
  // Hat einer davon den Fokus, geht er vorher in die Szene zurück.
  const wasDirty = useRef(isDirty);
  useLayoutEffect(() => {
    const isLeaving = isBusy || (wasDirty.current && !isDirty);
    wasDirty.current = isDirty;
    if (isLeaving && document.activeElement?.closest(".savebar")) focusSelection({ preventScroll: true });
  }, [isBusy, isDirty]);

  return <div className="scene-head" data-scene-head>
    <a className="scene-back" href={hashOf("scene")} onClick={(event) => followView(event, onOpenList)}>Szenen</a>
    <Icon name="scenes" />
    <h1 className="panel-title" data-panel-heading="scene" ref={headingRef} tabIndex={-1} title={name}>{name}</h1>
    {active && <button type="button" className="scene-show-saved" data-scene-show-saved aria-pressed={isPeeking} disabled={!isDirty}
      onClick={() => onShowSaved(!isPeeking)}>Gespeicherten Stand zeigen</button>}
    {children}
  </div>;
}
