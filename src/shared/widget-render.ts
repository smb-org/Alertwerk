/**
 * Zeichnet Widgets in eine Schicht, die so groß ist wie die Szene: im Overlay und in der Szene des Dashboards.
 *
 * Die drei Funktionen sind mit Absicht in sich geschlossen, damit sie per `toString()` ins Overlay-Skript passen: keine
 * Modulkonstanten, keine Aufrufe anderer Modulfunktionen. Texte kommen von Nutzern, also nur `textContent`; Stile nur
 * über `style`, weil die CSP der Overlay-Seite ein `style`-Attribut im HTML verbietet.
 */
import type { WidgetItem } from "./widgets";

/** Element eines Widgets. `renderWidgets` legt daran ab, wie es einen neuen Stand zeichnet. */
interface WidgetElement extends HTMLElement {
  drawWidgetData?: (data: unknown) => void;
}

/**
 * Ersetzt den ganzen Inhalt der Schicht. Der Platz ist der, den ein Alert mit denselben Werten bekäme (`overlayPlacement`).
 * Es fehlt, was bei `now` abgelaufen ist und was diese Fassung nicht zeichnen kann. `data-hide-at` nennt je Element, wann
 * es verschwinden muss; darum kümmert sich die Seite.
 */
export function renderWidgets(layer: HTMLElement, scene: { w: number; h: number }, items: WidgetItem[], now: number): void {
  const doc = layer.ownerDocument;
  const drawHotWords = (element: WidgetElement, item: WidgetItem): { w: number; h: number } => {
    const area = doc.createElement("div");
    Object.assign(area.style, { boxSizing: "border-box", width: "100%", maxHeight: "100%", padding: "24px 28px 28px",
      overflow: "hidden", borderRadius: "12px", background: "#182c2b", color: "#f1f5ee",
      fontFamily: '"Schibsted Grotesk", Arial, sans-serif', lineHeight: "1.25" });
    const name = doc.createElement("div");
    name.textContent = item.name;
    Object.assign(name.style, { overflow: "hidden", whiteSpace: "nowrap", textOverflow: "ellipsis", fontSize: "32px",
      fontWeight: "800" });
    const state = doc.createElement("div");
    state.dataset.widgetState = "";
    Object.assign(state.style, { marginTop: "12px", fontSize: "28px", fontWeight: "600" });
    area.appendChild(name);
    area.appendChild(state);
    element.appendChild(area);
    element.drawWidgetData = () => {
      const hint = doc.createElement("div");
      hint.textContent = "Schreib ein Wort in den Chat";
      hint.style.color = "#a3b8b2";
      state.replaceChildren(hint);
    };
    return { w: 560, h: 560 };
  };
  const elements: HTMLElement[] = [];
  for (const item of items) {
    if (item.hide_at <= now || item.kind !== "hot_words" || item.v > 1) continue;
    const element: WidgetElement = doc.createElement("div");
    const size = drawHotWords(element, item);
    element.dataset.widgetId = String(item.id);
    element.dataset.hideAt = String(item.hide_at);
    const left = item.place.x / 100 * scene.w;
    const top = item.place.y / 100 * scene.h;
    const scale = item.place.sw / 100 * scene.w / size.w;
    Object.assign(element.style, { position: "absolute", left: "0", top: "0", width: `${String(size.w)}px`,
      height: `${String(size.h)}px`, transformOrigin: "0 0",
      transform: `translate(${String(left)}px,${String(top)}px) scale(${String(scale)})` });
    element.drawWidgetData?.(item.data);
    elements.push(element);
  }
  layer.replaceChildren(...elements);
}

/** Ersetzt den Stand eines Widgets; ohne Wirkung, wenn es nicht in der Schicht steht. */
export function renderWidgetData(layer: HTMLElement, id: number, data: unknown): void {
  for (const element of layer.children as Iterable<WidgetElement>) {
    if (element.dataset.widgetId === String(id)) element.drawWidgetData?.(data);
  }
}

export function clearWidgets(layer: HTMLElement): void {
  layer.replaceChildren();
}
