import { act, fireEvent, screen } from "@testing-library/react";
import { hashOf, type ViewId } from "../../src/dashboard/shell/views";

const ids: Record<string, ViewId> = {
  "Regeln": "rules", "Widgets": "widgets", "Alerts": "alerts", "Szenen": "scene", "Listen": "lists", "Zähler": "counters", "Medien": "media",
  "Stimme": "voice", "Topfi": "topfi", "Verbindung und Status": "connection", "Team": "team", "Ereignisse": "event-log", "Pult": "desk"
};

/** Der Verweis auf eine Ansicht im Umschalter oder, bei Orten mit nur einer Ansicht, in der Leiste. */
export function viewLink(name: string): HTMLElement {
  const link = document.querySelector<HTMLElement>(`[data-section="${ids[name]!}"]`);
  if (!link) throw new Error(`Kein Verweis für die Ansicht ${name}`);
  return link;
}

/** Wechselt wie ein Nutzer: über den Umschalter des Orts oder über das Menü der Leiste. */
export function openView(name: string): void {
  const id = ids[name]!;
  const direct = document.querySelector<HTMLElement>(`[data-section="${id}"]`);
  if (direct) { fireEvent.click(direct); return; }
  const rail = screen.getByRole("navigation", { name: "Einstellungsbereiche" });
  for (const link of rail.querySelectorAll<HTMLElement>("[data-place][aria-expanded]")) {
    fireEvent.keyDown(link, { key: "ArrowRight" });
    const item = rail.querySelector<HTMLElement>(`.rail-menu a[href="${hashOf(id)}"]`);
    if (item) { fireEvent.click(item); return; }
  }
  throw new Error(`Keine Ansicht ${name}`);
}

export async function openViewWhenReady(name: string): Promise<void> {
  await screen.findByRole("navigation", { name: "Einstellungsbereiche" });
  openView(name);
}

/** Der Editor einer Szene, wie über die Adresszeile: „Szenen“ selbst zeigt nur die Liste. */
export function openScene(key = "main"): void {
  act(() => {
    window.history.pushState(null, "", hashOf("scene", key));
    window.dispatchEvent(new PopStateEvent("popstate"));
  });
}

export async function openSceneWhenReady(): Promise<void> {
  await screen.findByRole("navigation", { name: "Einstellungsbereiche" });
  openScene();
}

/** Kanalübersicht und Abmelden liegen im Kanalmenü. */
export function channelMenuLink(): HTMLElement {
  const trigger = document.querySelector<HTMLElement>("[data-channel-identity]")!;
  if (trigger.getAttribute("aria-expanded") !== "true") fireEvent.click(trigger);
  return screen.getByRole("link", { name: "Alle Kanäle" });
}
