import type { Page } from "@playwright/test";
import type { SceneContent } from "../../src/shared/overlays";
import { DEFAULT_WIDGET_PLACE, type WidgetPlace, type WidgetView } from "../../src/shared/widgets";
import { expect } from "./fixtures";

/*
 * Szenen über die Route herrichten, die auch „Speichern“ nimmt. Jeder Aufruf liest vorher den gespeicherten Stand, weil
 * die Route nur ändert, was noch ihrem `from` gleicht. Der Kanal der E2E-Tests ist 4567; die Seite ist angemeldet.
 */

const read = <T>(page: Page, path: string): Promise<T> => page.evaluate(async (path) => {
  const response = await fetch(`/api/c/4567${path}`);
  if (!response.ok) throw new Error(`GET ${path}: ${response.status}`);
  return response.json();
}, path) as Promise<T>;

export async function putContent(page: Page, overlay: string, content: SceneContent): Promise<void> {
  const result = await page.evaluate(async ({ overlay, content }) => {
    const response = await fetch(`/api/c/4567/overlays/${overlay}/content`, { method: "PUT",
      headers: { "content-type": "application/json" }, body: JSON.stringify(content) });
    return { status: response.status, text: await response.text() };
  }, { overlay, content });
  expect(result.status, `PUT /overlays/${overlay}/content: ${result.text}`).toBe(204);
}

const changes = (from: Partial<WidgetPlace> & WidgetPlace, to: Partial<WidgetPlace>) => Object.fromEntries(
  Object.entries(to).map(([field, value]) => [field, { from: from[field as keyof WidgetPlace], to: value }]));

/** Schaltet einen Alert in einer Szene, auf Wunsch samt Platz. Liegt er dort noch nicht, legt ihn dieser Aufruf hinein. */
export async function switchAlert(page: Page, overlay: string, id: number, on: boolean, place?: WidgetPlace): Promise<void> {
  const { record_id, doc, places } = await read<{ record_id: string; doc: { frame?: WidgetPlace };
    places: Array<{ overlay: string; place: WidgetPlace | null }> }>(page, `/alerts/${String(id)}`);
  const here = places.find((item) => item.overlay === overlay);
  const now = here?.place ?? doc.frame ?? { x: 0, y: 0, sw: 100 };
  await putContent(page, overlay, { alerts: [{ id, record_id, ...(here ? {} : { placed: true }), on, ...(place ? changes(now, place) : {}) }] });
}

/** Ein neuer Alert liegt nirgends. Schaltet den mit diesem Namen in der ersten Szene ein. */
export async function alertIntoFirstScene(page: Page, name: string): Promise<void> {
  const { alerts } = await read<{ alerts: Array<{ id: number; name: string }> }>(page, "/alerts");
  await switchAlert(page, "main", alerts.find((alert) => alert.name === name)!.id, true);
}

async function widgetNow(page: Page, id: number): Promise<WidgetView> {
  const { widgets } = await read<{ widgets: WidgetView[] }>(page, "/widgets");
  return widgets.find((widget) => widget.id === id)!;
}

/** Legt ein Widget in eine Szene oder verschiebt es dort. */
export async function placeWidget(page: Page, overlay: string, id: number, place: WidgetPlace): Promise<void> {
  const widget = await widgetNow(page, id);
  const now = widget.places.find((item) => item.overlay === overlay)?.place;
  await putContent(page, overlay, { widgets: [{ id, record_id: widget.record_id, ...(now ? {} : { placed: true }),
    ...changes(now ?? DEFAULT_WIDGET_PLACE, place) }] });
}

/** Ein neues Widget liegt nirgends. Legt es an den üblichen Platz der ersten Szene und liefert den Stand danach. */
export async function intoFirstScene(page: Page, { id }: WidgetView): Promise<WidgetView> {
  await placeWidget(page, "main", id, DEFAULT_WIDGET_PLACE);
  return widgetNow(page, id);
}

/** Blendet ein Widget in nur dieser Szene ein oder aus. */
export async function showWidget(page: Page, overlay: string, id: number, shown: boolean): Promise<void> {
  const { record_id } = await widgetNow(page, id);
  await putContent(page, overlay, { widgets: [{ id, record_id, shown }] });
}

/** Verschiebt Topfi in der Szene, in der er liegt. */
export async function placeTopfi(page: Page, overlay: string, place: Partial<WidgetPlace>): Promise<void> {
  const { scene_place } = await read<{ scene_place: WidgetPlace }>(page, "/topfi");
  await putContent(page, overlay, { topfi: changes(scene_place, place) });
}
