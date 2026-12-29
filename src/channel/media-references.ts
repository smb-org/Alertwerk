/** Wo ein Medium benutzt wird: die Liste hinter „Benutzt von“ und dem Löschschutz. */
import { readPersonalMedia } from "../shared/personal-media";
import { layerMedia, widgetMedia } from "./changes/references";
import type { ChangeContext } from "./changes/context";
import { isRecord, parseJson } from "./helpers";

export interface MediaReference {
  kind: "alert" | "topfi" | "scene" | "rule" | "widget";
  id: number;
  name: string;
  layer?: string;
  /** Nur bei `rule`: Anzeigenamen der Zeilen mit diesem Medium, in Tabellenreihenfolge. */
  people?: string[];
}

export function mediaReferences(ctx: Pick<ChangeContext, "sql" | "readKv">): Map<number, MediaReference[]> {
  const references = new Map<number, MediaReference[]>();
  const add = (id: unknown, reference: MediaReference): void => {
    if (!Number.isSafeInteger(id)) return;
    const entries = references.get(id as number) ?? [];
    entries.push(reference);
    references.set(id as number, entries);
  };
  for (const alert of ctx.sql.exec<{ id: number; name: string; doc: string }>(
    "SELECT id, name, doc FROM alert").toArray()) {
    const doc = parseJson(alert.doc);
    if (!isRecord(doc)) continue;
    const base = { kind: "alert" as const, id: alert.id, name: alert.name };
    add(doc.sound_media_id, { ...base, layer: "sound" });
    const listed: unknown[] = [];
    if (Array.isArray(doc.layers)) for (const layer of doc.layers) {
      if (!isRecord(layer)) continue;
      const media = layerMedia(layer);
      add(media.own, { ...base, ...(typeof layer.name === "string" ? { layer: layer.name } : {}) });
      listed.push(...media.listed);
    }
    for (const id of listed as number[]) {
      if (!references.get(id)?.some((reference) => reference.kind === "alert" && reference.id === alert.id)) {
        add(id, { ...base, layer: "Medienliste" });
      }
    }
  }
  for (const rule of ctx.sql.exec<{ id: number; name: string; conditions: string }>(
    "SELECT id, name, conditions FROM rule").toArray()) {
    const people = new Map<number, string[]>();
    for (const row of readPersonalMedia(parseJson(rule.conditions))) {
      for (const id of row.media_ids) people.set(id, [...people.get(id) ?? [], row.display_name]);
    }
    for (const [id, names] of people) add(id, { kind: "rule", id: rule.id, name: rule.name, people: names });
  }
  for (const widget of ctx.sql.exec<{ id: number; name: string; kind: string; settings: string }>(
    "SELECT id, name, kind, settings FROM widget ORDER BY id").toArray()) {
    for (const id of widgetMedia(widget.kind, parseJson(widget.settings))) {
      add(id, { kind: "widget", id: widget.id, name: widget.name });
    }
  }
  const config = parseJson(ctx.readKv("config"));
  if (isRecord(config) && isRecord(config.scene_bg) && config.scene_bg.kind === "image") {
    add(config.scene_bg.media_id, { kind: "scene", id: 0, name: "Szene", layer: "Hintergrund" });
  }
  const topfi = parseJson(ctx.readKv("topfi"));
  if (isRecord(topfi) && typeof topfi.preview_media_id === "number" && Number.isSafeInteger(topfi.preview_media_id) &&
      topfi.preview_media_id > 0) {
    add(topfi.preview_media_id, { kind: "topfi", id: 0, name: "Topfi", layer: "Vorschaubild" });
  }
  return references;
}
