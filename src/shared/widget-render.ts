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
    // Zehn Zeilen, so viele wie `entries` höchstens erlaubt, passen unter dem Kopf gerade noch in die Fläche.
    const [rowHeight, maxRows] = [45, 10];
    const entries = typeof item.settings.entries === "number" ? Math.min(item.settings.entries, maxRows) : maxRows;
    let still = false;
    try { still = doc.defaultView?.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true; }
    catch { still = false; }
    const move = (...properties: string[]): string =>
      still ? "none" : properties.map((property) => `${property} 300ms ease-out`).join(", ");
    const add = (parent: HTMLElement, style: Partial<CSSStyleDeclaration>): HTMLElement => {
      const child = doc.createElement("div");
      Object.assign(child.style, style);
      return parent.appendChild(child);
    };
    const oneLine = { overflow: "hidden", whiteSpace: "nowrap", textOverflow: "ellipsis" };

    const area = add(element, { boxSizing: "border-box", width: "100%", maxHeight: "100%", padding: "24px 28px 28px",
      overflow: "hidden", borderRadius: "12px", background: "#182c2b", color: "#f1f5ee",
      fontFamily: '"Schibsted Grotesk", Arial, sans-serif', lineHeight: "1.25", fontVariantNumeric: "tabular-nums" });
    const head = add(area, { display: "flex", alignItems: "baseline", gap: "16px" });
    add(head, { ...oneLine, flex: "1", minWidth: "0", fontSize: "32px", fontWeight: "800" }).textContent = item.name;
    const persons = add(head, { flex: "none", color: "#a3b8b2", fontSize: "28px", fontWeight: "600" });
    const state = add(area, { marginTop: "12px", fontSize: "28px", fontWeight: "600" });
    state.dataset.widgetState = "";

    interface Row { root: HTMLElement; rank: HTMLElement; bar: HTMLElement; count: HTMLElement }
    const list = doc.createElement("div");
    Object.assign(list.style, { position: "relative", transition: move("height") });
    const shown = new Map<string, Row>();
    const addRow = (label: string, imageUrl: string | null): Row => {
      const root = add(list, { position: "absolute", left: "0", top: "0", width: "100%", height: `${String(rowHeight)}px`,
        display: "flex", alignItems: "center", gap: "12px", lineHeight: `${String(rowHeight)}px`, transition: move("transform") });
      root.dataset.widgetRow = "";
      const rank = add(root, { flex: "none", width: "36px", color: "#a3b8b2" });
      const word = add(root, { ...oneLine, flex: "none", width: "220px", height: "100%" });
      if (imageUrl === null) word.textContent = label;
      else {
        const image = doc.createElement("img");
        Object.assign(image.style, { display: "block", height: "40px", maxWidth: "100%", marginTop: "2.5px", objectFit: "contain" });
        image.alt = label;
        image.addEventListener("error", () => { word.textContent = label; });
        image.src = imageUrl;
        word.appendChild(image);
      }
      const track = add(root, { flex: "1", minWidth: "0" });
      const bar = add(track, { height: "20px", borderRadius: "4px", transition: move("width", "background-color") });
      const count = add(root, { flex: "none", width: "74px", textAlign: "right" });
      return { root, rank, bar, count };
    };

    const isId = (value: unknown): value is string => typeof value === "string" && /^[A-Za-z0-9_]{1,64}$/.test(value);
    /** Das Standbild eines Emotes, `null` für ein Wort. */
    const imageOf = (twitchId: unknown, seventv: unknown): string | null => {
      if (isId(twitchId)) return `https://static-cdn.jtvnw.net/emoticons/v2/${twitchId}/static/dark/2.0`;
      const { id, animated } = (seventv ?? {}) as { id?: unknown; animated?: unknown };
      // „_static“ gibt es nur von animierten.
      return isId(id) ? `https://cdn.7tv.app/emote/${id}/${animated === true ? "2x_static" : "2x"}.webp` : null;
    };

    element.drawWidgetData = (data) => {
      const given = (typeof data === "object" && data !== null ? data : {}) as { persons?: unknown; rows?: unknown; fixed?: unknown };
      // Vorgegebene Antworten stehen alle da, auch die ohne Stimme.
      const [least, most] = given.fixed === true ? [0, maxRows] : [1, entries];
      persons.textContent = typeof given.persons === "number" && given.persons >= 0 ? `${String(given.persons)} dabei` : "";
      // Dasselbe Wort als Emote und als Text sind zwei Zeilen.
      const ranking = new Map<string, { label: string; imageUrl: string | null; n: number }>();
      for (const raw of Array.isArray(given.rows) ? given.rows as unknown[] : []) {
        if (ranking.size >= most) break;
        if (typeof raw !== "object" || raw === null) continue;
        const { label, emote_id, seventv, n } = raw as Record<string, unknown>;
        if (typeof label !== "string" || label === "" || typeof n !== "number" || !(n >= least)) continue;
        const imageUrl = imageOf(emote_id, seventv);
        const key = imageUrl === null ? `text:${label}` : `image:${imageUrl}`;
        if (!ranking.has(key)) ranking.set(key, { label, imageUrl, n });
      }
      for (const [key, { root }] of shown) {
        if (ranking.has(key)) continue;
        root.remove();
        shown.delete(key);
      }
      if (ranking.size === 0) {
        const hint = doc.createElement("div");
        hint.textContent = "Schreib ein Wort in den Chat";
        hint.style.color = "#a3b8b2";
        state.replaceChildren(hint);
        return;
      }
      let place = 0;
      let highest = 0;
      for (const [key, { label, imageUrl, n }] of ranking) {
        // Vorhandene Zeilen bleiben im Dokument, wo sie sind: Umhängen bräche ihre Bewegung ab.
        const row = shown.get(key) ?? addRow(label, imageUrl);
        shown.set(key, row);
        if (place === 0) highest = n;
        row.root.style.transform = `translateY(${String(place * rowHeight)}px)`;
        row.rank.textContent = String(place + 1);
        row.bar.style.width = `${String(highest > 0 ? Math.min(100, n / highest * 100) : 0)}%`;
        row.bar.style.minWidth = n > 0 ? "4px" : "0";
        row.bar.style.backgroundColor = place === 0 ? "#ffc93c" : "rgba(241, 245, 238, 0.45)";
        row.count.textContent = String(n);
        place += 1;
      }
      list.style.height = `${String(place * rowHeight)}px`;
      if (list.parentNode !== state) state.replaceChildren(list);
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
