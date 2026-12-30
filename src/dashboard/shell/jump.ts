// Ein Sprung an eine bestimmte Stelle, aus der Schnellsuche oder aus einem Ereignis.
import { useEffect, useRef } from "react";
import type { RuleEventType } from "../../shared/types";
import type { SceneTarget } from "../scenes/scene-geometry";
import type { ViewId } from "./views";

export type JumpTarget =
  /** `anchor` ist eine Stelle auf der Seite; mit `click` wird sie dort gedrückt statt fokussiert. */
  { kind: "view"; view: ViewId; anchor?: string; click?: boolean } |
  { kind: "plan" } |
  { kind: "line" | "newRule"; eventType: RuleEventType } |
  { kind: "rule"; ruleId: number } |
  { kind: "alert"; alertId: number } |
  { kind: "media"; mediaId: number } |
  { kind: "counter"; name: string } |
  { kind: "list"; listId: number } |
  { kind: "widget"; widgetId: number } |
  /** Der Editor einer Szene, vielleicht mit gewähltem Ziel. Ohne `scene` die, in der das Ziel liegt, sonst die erste. */
  { kind: "scene"; scene?: string; target?: SceneTarget };

/** Jede Kennung gilt einmal. */
export type Jump = JumpTarget & { id: number };

export function viewOfTarget(target: JumpTarget): ViewId {
  switch (target.kind) {
    case "view": return target.view;
    case "alert": return "alerts";
    case "media": return "media";
    case "counter": return "counters";
    case "list": return "lists";
    case "widget": return "widgets";
    case "scene": return "scene";
    default: return "rules";
  }
}

/** `run` liefert false, solange die Daten fehlen. Wer vorher die Seite verlässt, verwirft den Sprung. */
export function useJump(jump: Jump | undefined, active: boolean, run: (jump: Jump) => boolean): void {
  const done = useRef(0);
  useEffect(() => {
    if (!jump || done.current === jump.id) return;
    if (active && !run(jump)) return;
    done.current = jump.id;
  });
}

/** Die Seite lädt ihre Teile selbst, deshalb wird kurz auf die Stelle gewartet. */
export function revealAnchor(selector: string, click = false, tries = 40): void {
  window.setTimeout(() => {
    const element = document.querySelector<HTMLElement>(selector);
    if (!element) {
      if (tries > 0) revealAnchor(selector, click, tries - 1);
      return;
    }
    element.scrollIntoView?.({ block: "nearest" });
    if (click) {
      // Ein schon offenes `details` würde der Klick wieder schließen.
      if (!element.closest("details")?.open) element.click();
    } else if (!element.hasAttribute("tabindex")) element.setAttribute("tabindex", "-1");
    element.focus({ preventScroll: true });
  }, 50);
}
