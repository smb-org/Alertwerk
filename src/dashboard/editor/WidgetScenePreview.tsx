import { memo, useLayoutEffect, useRef } from "react";
import { renderWidgets } from "../../shared/widget-render";
import { widgetKindInfo, type WidgetView } from "../../shared/widgets";

/**
 * Ein Widget mit den Beispieldaten seiner Art, gezeichnet von derselben Funktion wie im Overlay. Die Schicht hat die Maße
 * der Art und wird als Ganzes auf die Breite des Rahmens skaliert: Ziehen und Größe ändern zeichnen nicht neu.
 */
export const WidgetScenePreview = memo(function WidgetScenePreview({ id, kind, name, settings }:
  Pick<WidgetView, "id" | "kind" | "name" | "settings">) {
  const layerRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const layer = layerRef.current;
    const info = widgetKindInfo(kind);
    if (!layer || !info) return;
    renderWidgets(layer, info.size, [{ id, kind, v: info.v, name, place: { x: 0, y: 0, sw: 100 }, hide_at: 1,
      settings: info.display(settings), data: info.sample }], 0);
  }, [id, kind, name, settings]);

  useLayoutEffect(() => {
    const layer = layerRef.current;
    const frame = layer?.parentElement;
    const size = widgetKindInfo(kind)?.size;
    if (!layer || !frame || !size) return;
    Object.assign(layer.style, { width: `${String(size.w)}px`, height: `${String(size.h)}px` });
    const fit = (): void => {
      const { width } = frame.getBoundingClientRect();
      if (width > 0) layer.style.transform = `scale(${String(width / size.w)})`;
    };
    fit();
    const resize = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(fit);
    resize?.observe(frame);
    return () => resize?.disconnect();
  }, [kind]);

  return <div ref={layerRef} className="scene-widget-layer" data-scene-widget-layer aria-hidden="true" />;
});
