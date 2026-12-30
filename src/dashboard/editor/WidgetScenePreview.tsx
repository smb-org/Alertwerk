import { memo, useLayoutEffect, useMemo, useRef } from "react";
import { textImageAt, textImageSize } from "../../shared/text-image";
import { renderWidgets } from "../../shared/widget-render";
import { widgetKindInfo, type WidgetView } from "../../shared/widgets";
import type { EditorMedia } from "./preview";

/**
 * Ein Widget mit den Beispieldaten seiner Art, gezeichnet von derselben Funktion wie im Overlay. Die Schicht hat die Maße
 * der Art und wird als Ganzes auf die Breite des Rahmens skaliert: Ziehen und Größe ändern zeichnen nicht neu.
 * Ohne Zeitgeber: „Text und Bild“ zeigt den ersten Eintrag, mit seinem Bild aus `media`. Die anderen bekommt die
 * Zeichenfunktion nicht, sie lüde sonst auch deren Bilder. Eine fremde Seite lädt das Dashboard nie.
 */
export const WidgetScenePreview = memo(function WidgetScenePreview({ id, kind, name, settings, media }:
  Pick<WidgetView, "id" | "kind" | "name" | "settings"> & { media: readonly EditorMedia[] }) {
  const layerRef = useRef<HTMLDivElement>(null);
  // Nur für die Art, die Bilder braucht: Neu geladene Medien zeichnen die anderen nicht neu.
  const images = kind === "text_image" ? media : null;
  const data = useMemo(() => images === null ? widgetKindInfo(kind)?.sample
    : { media: Object.fromEntries(images.map((item) => [item.id, item.url])) }, [images, kind]);

  useLayoutEffect(() => {
    const layer = layerRef.current;
    const info = widgetKindInfo(kind);
    if (!layer || !info) return;
    const shown = info.display(settings);
    if (Array.isArray(shown.items)) shown.items = shown.items.slice(0, 1);
    renderWidgets(layer, info.size(settings), [{ id, kind, v: info.v, name, place: { x: 0, y: 0, sw: 100 },
      shown_at: 0, hide_at: 1, settings: shown, data }], 0,
      { at: textImageAt, size: textImageSize }, null);
  }, [id, kind, name, settings, data]);

  const { w, h } = widgetKindInfo(kind)?.size(settings) ?? { w: 0, h: 0 };
  useLayoutEffect(() => {
    const layer = layerRef.current;
    const frame = layer?.parentElement;
    if (!layer || !frame || w === 0) return;
    Object.assign(layer.style, { width: `${String(w)}px`, height: `${String(h)}px` });
    const fit = (): void => {
      const { width } = frame.getBoundingClientRect();
      if (width > 0) layer.style.transform = `scale(${String(width / w)})`;
    };
    fit();
    const resize = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(fit);
    resize?.observe(frame);
    return () => resize?.disconnect();
  }, [w, h]);

  return <div ref={layerRef} className="scene-widget-layer" data-scene-widget-layer aria-hidden="true" />;
});
