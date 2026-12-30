import { render } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WidgetScenePreview } from "../../src/dashboard/editor/WidgetScenePreview";
import { defaultHotWordsSettings } from "../../src/shared/hot-words";
import { defaultTextImageItem, defaultTextImageSettings, textImageAt, textImageSize } from "../../src/shared/text-image";
import { renderWidgetData, renderWidgets } from "../../src/shared/widget-render";
import type { WidgetItem } from "../../src/shared/widgets";

const SCENE = { w: 1920, h: 1080 };
const ADDRESS = "https://widget.example/overlay?k=geheim#teil";
const TOPFI = "https://topfi.example";
/** Zeigt fremde Seiten, ohne Topfi in der Szene. */
const ALLOWED = { blockedOrigin: null };

const page = (values: Partial<WidgetItem> = {}): WidgetItem => ({ id: 1, kind: "web_page", v: 1, name: "Spenden",
  place: { x: 10, y: 20, sw: 25 }, shown_at: 0, hide_at: 1_000, settings: { w: 800, h: 600 },
  data: { address: ADDRESS, since: 5 }, ...values });
const banner = (id: number): WidgetItem => page({ id, kind: "text_image", data: { media: {} },
  settings: { ...defaultTextImageSettings(), items: [{ ...defaultTextImageItem(), text: "Hallo" }] } });
const words = (id: number): WidgetItem => page({ id, kind: "hot_words", data: null, settings: { ...defaultHotWordsSettings() } });

/** Nicht im Dokument: Dort versuchte happy-dom, die Adresse zu laden. */
let layer: HTMLElement;
const draw = (items: WidgetItem[], webPage: Parameters<typeof renderWidgets>[5] = ALLOWED, scene = SCENE): void =>
  renderWidgets(layer, scene, items, 0, { at: textImageAt, size: textImageSize }, webPage);
const shell = (id = 1): HTMLElement => layer.querySelector<HTMLElement>(`[data-widget-id="${String(id)}"]`)!;
const frames = (): HTMLIFrameElement[] => [...layer.querySelectorAll("iframe")];

beforeEach(() => { layer = document.createElement("div"); });
afterEach(() => { vi.restoreAllMocks(); });

describe("Rahmen einer fremden Seite", () => {
  it("füllt eine Hülle in der Größe der Einstellungen am Platz des Widgets", () => {
    draw([page()]);
    expect(shell().style.width).toBe("800px");
    expect(shell().style.height).toBe("600px");
    // 25 % von 1920 sind 480, also 0,6 von 800.
    expect(shell().style.transform).toBe("translate(192px,216px) scale(0.6)");
    expect(shell().dataset.hideAt).toBe("1000");
    expect(shell().children).toHaveLength(1);
    const { style, src } = frames()[0]!;
    expect(src).toBe(ADDRESS);
    expect([style.width, style.height, style.display]).toEqual(["100%", "100%", "block"]);
    expect(style.borderWidth).toBe("0px");
  });

  it("trägt genau die vereinbarten Attribute, und alle vor der Adresse und vor dem Einhängen", () => {
    const steps: Array<{ name: string; before: string[]; attached: boolean }> = [];
    const setAttribute = Element.prototype.setAttribute;
    vi.spyOn(HTMLIFrameElement.prototype, "setAttribute").mockImplementation(function (this: Element, name, value) {
      steps.push({ name, before: this.getAttributeNames(), attached: this.parentNode !== null });
      return setAttribute.call(this, name, value);
    });
    draw([page()]);
    const frame = frames()[0]!;
    expect(frame.getAttribute("sandbox")).toBe("allow-scripts allow-same-origin");
    expect(frame.getAttribute("allow")).toBe("autoplay");
    expect(frame.getAttribute("referrerpolicy")).toBe("no-referrer");
    expect(frame.getAttributeNames().filter((name) => name !== "style").sort()).toEqual(["allow", "referrerpolicy", "sandbox", "src"]);
    expect(layer.innerHTML).not.toContain("Spenden");
    expect(steps.every(({ attached }) => !attached)).toBe(true);
    expect(steps.find(({ name }) => name === "src")!.before).toEqual(expect.arrayContaining(["allow", "referrerpolicy", "sandbox"]));
  });

  it("bleibt derselbe und wird nie umgehängt, solange id, Adresse und Einblendzeit gleich sind", () => {
    draw([page()]);
    const [kept, frame] = [shell(), frames()[0]!];
    const touched: Node[] = [];
    const observer = new MutationObserver(() => undefined);
    observer.observe(layer, { childList: true, subtree: true });
    const src = vi.spyOn(frame, "src", "set");
    const moved = page({ name: "Neu", place: { x: 50, y: 0, sw: 50 }, settings: { w: 400, h: 300 }, hide_at: 2_000, shown_at: 9 });
    for (const items of [[page({ name: "Neu" })], [moved], [words(2), moved], [words(2), moved, banner(3)], [moved, banner(3)],
      [banner(3), words(2), moved], [moved]]) {
      draw(items);
      expect(shell()).toBe(kept);
      expect(frames()).toEqual([frame]);
      expect(layer.children).toHaveLength(items.length);
      touched.push(...observer.takeRecords().flatMap(({ addedNodes, removedNodes }) => [...addedNodes, ...removedNodes]));
    }
    renderWidgetData(layer, 1, { address: "https://other.example/", since: 6 });
    // Der Beobachter sieht die anderen Widgets kommen und gehen, die Hülle und ihren Rahmen aber nie.
    expect(touched.length).toBeGreaterThan(0);
    expect(touched.includes(kept) || touched.includes(frame)).toBe(false);
    expect(src).not.toHaveBeenCalled();
    expect([kept.style.width, kept.style.height, kept.dataset.hideAt]).toEqual(["400px", "300px", "2000"]);
    expect(kept.style.transform).toBe("translate(960px,0px) scale(2.4)");
  });

  it.each([
    ["anderer Adresse", { data: { address: `${ADDRESS}2`, since: 5 } }],
    ["neuer Einblendzeit", { data: { address: ADDRESS, since: 6 } }],
    ["anderer id", { id: 2 }]
  ] as const)("entsteht neu bei %s", (_name, values) => {
    draw([page()]);
    const [old, frame] = [shell(), frames()[0]!];
    draw([page(values)]);
    expect(frames()).toHaveLength(1);
    expect(frames()[0]).not.toBe(frame);
    expect(layer.contains(old)).toBe(false);
  });

  it("entsteht auch nach Aus und An neu", () => {
    draw([page()]);
    const frame = frames()[0]!;
    draw([]);
    expect(layer.children).toHaveLength(0);
    draw([page()]);
    expect(frames()[0]).not.toBe(frame);
  });

  it("hält zwei Widgets mit derselben Adresse auseinander", () => {
    draw([page(), page({ id: 2 })]);
    const [first, second] = [shell(1), shell(2)];
    draw([page({ id: 2 }), page()]);
    expect([shell(1), shell(2)]).toEqual([first, second]);
    draw([page({ id: 2 })]);
    expect([...layer.children]).toEqual([second]);
  });

  it("liegt in der Reihenfolge der Nachricht, auch wenn er im Dokument weiter vorn steht", () => {
    draw([page()]);
    draw([banner(3), words(2), page()]);
    expect([...layer.children].map((element) => (element as HTMLElement).dataset.widgetId)[0]).toBe("1");
    const order = (): string[] => [...layer.children].map((element) => element as HTMLElement)
      .sort((a, b) => Number(a.style.zIndex) - Number(b.style.zIndex)).map(({ dataset }) => dataset.widgetId!);
    expect(new Set([...layer.children].map((element) => (element as HTMLElement).style.zIndex)).size).toBe(3);
    expect(order()).toEqual(["3", "2", "1"]);
    draw([page(), words(2)]);
    expect(order()).toEqual(["1", "2"]);
  });
});

describe("Kein Rahmen", () => {
  it.each([
    ["ohne Freigabe", {}, null],
    ["mit Topfis Herkunft", { data: { address: `${TOPFI}/widget#key=k`, since: 5 } }, { blockedOrigin: TOPFI }],
    ["mit Topfis Herkunft, groß geschrieben und mit Port", { data: { address: "https://TOPFI.example:443/x", since: 5 } }, { blockedOrigin: TOPFI }],
    ["ohne Daten", { data: null }, ALLOWED],
    ["mit http", { data: { address: "http://widget.example/", since: 5 } }, ALLOWED],
    ["mit javascript", { data: { address: "javascript:alert(1)", since: 5 } }, ALLOWED],
    ["mit unlesbarer Adresse", { data: { address: "widget.example", since: 5 } }, ALLOWED],
    ["ohne Adresse", { data: { since: 5 } }, ALLOWED],
    ["ohne Einblendzeit", { data: { address: ADDRESS } }, ALLOWED],
    ["mit Einblendzeit als Text", { data: { address: ADDRESS, since: "5" } }, ALLOWED],
    ["ohne Größe", { settings: {} }, ALLOWED],
    ["nach Ablauf", { hide_at: 0 }, ALLOWED],
    ["in neuerer Fassung", { v: 2 }, ALLOWED]
  ] as const)("%s, auch wenn vorher einer stand; der Rest bleibt", (_name, values, webPage) => {
    const logged = (["log", "warn", "error"] as const).map((method) => vi.spyOn(console, method));
    draw([page(), banner(2)]);
    expect(frames()).toHaveLength(1);
    draw([page(values), banner(2)], webPage);
    expect(frames()).toEqual([]);
    expect(shell(2)).toHaveTextContent("Hallo");
    expect(layer.children).toHaveLength(1);
    expect(JSON.stringify(logged.flatMap((spy) => spy.mock.calls))).not.toContain("geheim");
  });

  it("lässt andere Herkünfte neben Topfi zu", () => {
    draw([page()], { blockedOrigin: TOPFI });
    expect(frames()).toHaveLength(1);
  });

  it("im Dashboard", () => {
    const { container } = render(createElement(WidgetScenePreview, { id: 1, kind: "web_page", name: "Spenden", settings: { w: 800, h: 600 }, media: [] }));
    expect(container.querySelector("[data-scene-widget-layer]")).toBeEmptyDOMElement();
  });
});
