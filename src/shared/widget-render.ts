/**
 * Zeichnet Widgets in eine Schicht, die so groß ist wie die Szene: im Overlay und in der Szene des Dashboards.
 *
 * Die drei Funktionen sind mit Absicht in sich geschlossen, damit sie per `toString()` ins Overlay-Skript passen: keine
 * Modulkonstanten, keine Aufrufe anderer Modulfunktionen; was sie davon brauchen, kommt als Parameter. Texte kommen von
 * Nutzern, also nur `textContent`; Stile nur über `style`, weil die CSP der Overlay-Seite ein `style`-Attribut im HTML
 * verbietet.
 */
import type { textImageAt, TextImageItem, TextImageSettings, textImageSize } from "./text-image";
import type { WidgetItem } from "./widgets";

/** Was `text_image` rechnet, übergibt die Seite: Im Overlay-Skript heißen Modulfunktionen vielleicht anders. */
export interface TextImageFunctions { at: typeof textImageAt; size: typeof textImageSize }

/** Was das Overlay für fremde Seiten vorgibt: Die Herkunft von Topfi darf nie in einen solchen Rahmen. */
export interface WebPageRules { blockedOrigin: string | null }

/** Element eines Widgets. `renderWidgets` legt daran ab, wie es einen neuen Stand zeichnet und seinen Inhalt wechselt. */
interface WidgetElement extends HTMLElement {
  drawWidgetData?: (data: unknown) => void;
  /** Zeigt, was zu dieser Zeit dran ist, und nennt die Zeit des nächsten Wechsels. */
  showWidgetAt?: (now: number) => number | null;
  /** Woran eine fremde Seite wiedererkannt wird. */
  webPage?: { address: string; since: number };
}

/**
 * Bringt die Schicht auf den Stand der Liste. Alles wird neu gebaut, nur eine fremde Seite mit gleicher `id`, Adresse und
 * Einblendzeit bleibt, wo sie ist: Jedes Umhängen lüde sie neu. Die Reihenfolge kommt deshalb aus `z-index`. Der Platz
 * ist der, den ein Alert mit denselben Werten bekäme (`overlayPlacement`). Es fehlt, was bei `now` abgelaufen ist und was
 * diese Fassung nicht zeichnen kann. `data-hide-at` nennt je Element, wann es verschwinden muss, `showWidgetAt` wechselt
 * den Inhalt; um beides kümmert sich die Seite. Ohne `webPage` entsteht kein Rahmen für fremde Seiten: im Dashboard nie,
 * im Overlay nicht bei zu hohen Seitenberechtigungen in OBS.
 */
export function renderWidgets(layer: HTMLElement, scene: { w: number; h: number }, items: WidgetItem[], now: number,
  textImage: TextImageFunctions, webPage: WebPageRules | null): void {
  const doc = layer.ownerDocument;
  let still = false;
  try { still = doc.defaultView?.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true; }
  catch { still = false; }
  const add = (parent: HTMLElement, style: Partial<CSSStyleDeclaration>): HTMLElement => {
    const child = doc.createElement("div");
    Object.assign(child.style, style);
    return parent.appendChild(child);
  };

  const drawHotWords = (element: WidgetElement, item: WidgetItem): { w: number; h: number } => {
    // Zehn Zeilen, so viele wie `entries` höchstens erlaubt, passen unter dem Kopf gerade noch in die Fläche.
    const [rowHeight, maxRows] = [45, 10];
    const entries = typeof item.settings.entries === "number" ? Math.min(item.settings.entries, maxRows) : maxRows;
    const move = (...properties: string[]): string =>
      still ? "none" : properties.map((property) => `${property} 300ms ease-out`).join(", ");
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

  // „Text und Bild“ wird bei jeder Nachricht neu gebaut. Schon geladene Bilder ziehen um, sonst blitzte ein Widget dabei auf.
  const loaded = [...layer.querySelectorAll<HTMLImageElement>("img[data-widget-image]")];
  const imageFrom = (url: string): HTMLImageElement => {
    const index = loaded.findIndex((image) => image.getAttribute("src") === url);
    const known = loaded.splice(index, index < 0 ? 0 : 1)[0];
    if (known) return known;
    const image = doc.createElement("img");
    image.dataset.widgetImage = "";
    image.alt = "";
    image.src = url;
    return image;
  };
  const drawTextImage = (element: WidgetElement, item: WidgetItem): { w: number; h: number } => {
    const settings = item.settings as unknown as TextImageSettings;
    const media = ((item.data ?? {}) as { media?: Record<string, unknown> }).media ?? {};
    const { w, h } = textImage.size(settings.format);
    const padding = Math.min(32, h * 0.08);
    const gap = Math.max(16, padding);
    const drawEntry = (entry: TextImageItem): HTMLElement => {
      // Alle Einträge liegen übereinander, so sind ihre Bilder vor dem Wechsel geladen. `plus-lighter` hält die Fläche beim
      // Überblenden deckend, wo beide Einträge es sind.
      const root = add(element, { position: "absolute", left: "0", top: "0", width: "100%", height: "100%",
        boxSizing: "border-box", display: "flex", alignItems: "center", justifyContent: "center", gap: `${String(gap)}px`,
        overflow: "hidden", mixBlendMode: "plus-lighter", transition: still ? "none" : "opacity 400ms ease, visibility 400ms" });
      root.dataset.widgetEntry = "";
      const words = entry.text.trim();
      const url = entry.media_id === null ? undefined : media[String(entry.media_id)];
      const image = typeof url === "string" ? imageFrom(url) : null;
      if (words === "" && !image) return root;
      const fill = entry.background;
      if (fill !== null) Object.assign(root.style, { background: fill, borderRadius: "12px" });
      if (image) {
        // Neben Text höchstens 40 % der Breite, sonst bliebe in den hohen Formaten zu wenig für den Text.
        const side = `${String(Math.min(h - 2 * padding, w * 0.4))}px`;
        Object.assign(image.style, { display: "block", flex: "none", objectFit: "contain",
          width: words === "" ? "100%" : side, height: words === "" ? "100%" : side });
        root.appendChild(image);
      }
      if (words === "") {
        if (image) image.onerror = () => { root.replaceChildren(); root.style.background = ""; };
        return root;
      }
      // Wächst mit der Höhe, aber langsamer: In den hohen Formaten begrenzt die Breite, wie viel in eine Zeile passt.
      const fontSize = Math.floor((entry.size === "s" ? 2.25 : entry.size === "l" ? 4.6 : 3.15) * Math.sqrt(image ? Math.min(h, 450) : h));
      const lines = Math.max(1, Math.floor((h - 2 * padding) / (fontSize * 1.25)));
      // Ohne Fläche dahinter hebt ein Schatten in der Gegenrichtung den Text vom Spielbild ab. Als Filter, denn einen
      // `textShadow` schnitte der Rand des Texts ab.
      const [red = 0, green = 0, blue = 0] = [1, 3, 5].map((at) => Number.parseInt(entry.color.slice(at, at + 2), 16));
      const shade = red * 0.3 + green * 0.6 + blue * 0.1 > 110 ? "rgba(0, 0, 0, 0.8)" : "rgba(255, 255, 255, 0.8)";
      root.style.padding = `${String(padding)}px ${String(gap)}px`;
      // Die Auslassungspunkte zentrierter Zeilen ragen über die Breite hinaus, dafür ist der Innenabstand.
      const text = add(root, { flex: image ? "1" : "0 1 auto", minWidth: "0", maxWidth: "100%", boxSizing: "content-box",
        padding: "0 0.5em", margin: "0 -0.5em", overflow: "hidden", display: "-webkit-box", webkitBoxOrient: "vertical",
        webkitLineClamp: String(lines), whiteSpace: "pre-line", overflowWrap: "anywhere", textAlign: image ? "left" : "center",
        color: entry.color, fontSize: `${String(fontSize)}px`, fontFamily: `"${entry.font}", "Schibsted Grotesk", Arial, sans-serif`,
        fontWeight: "700", lineHeight: "1.25",
        filter: fill === null ? `drop-shadow(0 0 0.05em ${shade}) drop-shadow(0 0 0.15em ${shade})` : "none" });
      text.textContent = words;
      if (image) image.onerror = () => { image.remove(); Object.assign(text.style, { flex: "0 1 auto", textAlign: "center" }); };
      return root;
    };
    const entries = settings.items.map(drawEntry);
    element.showWidgetAt = (time) => {
      const { visible, index, nextAt } = textImage.at(settings, item.shown_at, time);
      for (const [place, { style }] of entries.entries()) {
        const isShown = visible && place === index;
        Object.assign(style, { opacity: isShown ? "1" : "0", visibility: isShown ? "visible" : "hidden" });
      }
      return nextAt;
    };
    return { w, h };
  };

  const isAllowedAddress = (address: string): boolean => {
    // Ohne den Fehler weiterzureichen: Er enthielte die Adresse.
    try {
      const { protocol, origin } = new URL(address);
      return protocol === "https:" && origin !== webPage?.blockedOrigin;
    } catch { return false; }
  };
  const drawWebPage = (element: WidgetElement, item: WidgetItem): { w: number; h: number } | null => {
    const { address, since } = (item.data ?? {}) as { address?: unknown; since?: unknown };
    const { w, h } = item.settings;
    if (!webPage || typeof address !== "string" || typeof since !== "number" || !isAllowedAddress(address)) return null;
    if (typeof w !== "number" || typeof h !== "number" || !(w > 0) || !(h > 0)) return null;
    if (element.webPage) return { w, h };
    element.webPage = { address, since };
    const frame = doc.createElement("iframe");
    // Vor der Adresse und vor dem Einhängen, sonst gälten sie für die erste Seite nicht. Ohne `name` und `title`: Den
    // Namen läse die fremde Seite mit.
    frame.setAttribute("sandbox", "allow-scripts allow-same-origin");
    frame.setAttribute("allow", "autoplay");
    frame.setAttribute("referrerpolicy", "no-referrer");
    Object.assign(frame.style, { display: "block", width: "100%", height: "100%", border: "0" });
    frame.src = address;
    element.appendChild(frame);
    return { w, h };
  };

  const elements: WidgetElement[] = [];
  /** Die fremde Seite, die für dieses Widget schon in der Schicht steht. */
  const standingPage = (item: WidgetItem): WidgetElement | undefined => {
    if (item.kind !== "web_page") return undefined;
    const { address, since } = (item.data ?? {}) as { address?: unknown; since?: unknown };
    return ([...layer.children] as WidgetElement[]).find((element) => element.webPage?.address === address &&
      element.webPage?.since === since && element.dataset.widgetId === String(item.id) && !elements.includes(element));
  };
  for (const item of items) {
    const draw = item.kind === "hot_words" ? drawHotWords : item.kind === "text_image" ? drawTextImage
      : item.kind === "web_page" ? drawWebPage : null;
    if (item.hide_at <= now || !draw || item.v > 1) continue;
    const element: WidgetElement = standingPage(item) ?? doc.createElement("div");
    const size = draw(element, item);
    if (!size) continue;
    element.dataset.widgetId = String(item.id);
    element.dataset.hideAt = String(item.hide_at);
    const left = item.place.x / 100 * scene.w;
    const top = item.place.y / 100 * scene.h;
    const scale = item.place.sw / 100 * scene.w / size.w;
    Object.assign(element.style, { position: "absolute", left: "0", top: "0", width: `${String(size.w)}px`,
      height: `${String(size.h)}px`, transformOrigin: "0 0", zIndex: String(elements.length),
      transform: `translate(${String(left)}px,${String(top)}px) scale(${String(scale)})` });
    element.drawWidgetData?.(item.data);
    element.showWidgetAt?.(now);
    elements.push(element);
  }
  // Kein `replaceChildren`: Es hängte auch die Seite um, die bleiben soll.
  for (const child of [...layer.children] as WidgetElement[]) if (!elements.includes(child)) child.remove();
  for (const element of elements) if (element.parentNode !== layer) layer.appendChild(element);
}

/** Ersetzt den Stand eines Widgets; ohne Wirkung, wenn es nicht in der Schicht steht oder seine Art keinen hat. */
export function renderWidgetData(layer: HTMLElement, id: number, data: unknown): void {
  for (const element of layer.children as Iterable<WidgetElement>) {
    if (element.dataset.widgetId === String(id)) element.drawWidgetData?.(data);
  }
}

export function clearWidgets(layer: HTMLElement): void {
  layer.replaceChildren();
}
