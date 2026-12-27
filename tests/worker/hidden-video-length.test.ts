import { describe, expect, it } from "vitest";
import { composeAlertScene, readSceneMedia } from "../../src/channel/scene-media";
import { resolveEditorScene, type EditorMedia } from "../../src/dashboard/editor/preview";
import { groupLength } from "../../src/shared/voice-order";
import type { AlertDocument, RenderState, VideoLayer } from "../../src/shared/types";

/** Ohne genaue Dauer zählt ein Video, das der gespielte Zustand nicht zeigt, nicht mit (#210). */

const SHOWN = 1, HIDDEN = 2;
const none = { type: "none" as const, delay_ms: 0, duration_ms: 0 };
const video = (id: string, mediaId: number, states: RenderState[]): VideoLayer => ({ id, type: "video", name: id,
  media_id: mediaId, audio: false, loop: false, fit: "cover", x: 0, y: 0, w: 50, h: 50, z: 0, opacity: 1,
  enter: none, exit: none, states });
const shown = video("shown", SHOWN, ["normal"]);
const hidden = video("hidden", HIDDEN, ["neutral"]);

const document = (layers: AlertDocument["layers"]): AlertDocument => ({ v: 2, volume: 1, sound_media_id: null,
  ai: { enabled: false, prompt: "" }, tts: { enabled: false, provider: "google", voice: "v", read_user_text: false },
  duration: { mode: "media", min_ms: 4_000, max_ms: 30_000 }, layers });

interface Row { duration_ms: number; trim_start_ms: number | null; trim_end_ms: number | null }
const file = (duration_ms: number, start: number | null = null, end: number | null = null): Row =>
  ({ duration_ms, trim_start_ms: start, trim_end_ms: end });

function both(layers: AlertDocument["layers"], files: Array<[number, Row]>) {
  const doc = document(layers);
  const rows = new Map(files.map(([id, row]) => [id, { r2_key: String(id), kind: "video" as const, ...row }]));
  const sql = { exec: (_query: string, id: number) => ({ toArray: () => [rows.get(id)] }) } as unknown as SqlStorage;
  const stream = composeAlertScene({ storedDoc: doc, doc, choice: null, lengthState: "normal",
    event: { type: "channel.raid", placeholders: { name: "Mira" }, avatarUrl: null, blocked: false },
    canvas: { w: 1920, h: 1080 }, ttsUrl: null, ttsMs: 0, textOverride: null, aiText: null },
  readSceneMedia(sql, doc, "token"));
  const media = [...rows].map(([id, row]): EditorMedia => ({ id, name: String(id), mime: "", bytes: 1, url: `/m/${id}`,
    kind: row.kind, duration_ms: row.duration_ms, trim_start_ms: row.trim_start_ms, trim_end_ms: row.trim_end_ms }));
  const editor = resolveEditorScene(doc, media, { w: 1920, h: 1080 }, "channel.raid", "normal");
  return { stream, editor };
}

describe("Dauer nach Medium ohne genaue Dauer", () => {
  it("zeigt in Editor und Stream dieselbe Länge bei einem unsichtbaren, zugeschnittenen Video", () => {
    const { stream, editor } = both([shown, hidden], [[SHOWN, file(6_000)], [HIDDEN, file(20_000, 0, 9_000)]]);
    expect(stream.trim).toBeNull();
    expect(stream.scene.visible_ms).toBe(6_000);
    expect(editor.visible_ms).toBe(6_000);
    expect(editor.visual_ms).toBe(stream.scene.visual_ms);
  });

  it("zählt ein unsichtbares Video auch ohne Zuschnitt nicht", () => {
    const { stream, editor } = both([hidden], [[HIDDEN, file(20_000)]]);
    expect(stream.scene.visible_ms).toBe(4_000);
    expect(editor.visible_ms).toBe(4_000);
  });

  it("lässt die Länge sichtbarer Videos, wie sie war", () => {
    const second = video("second", HIDDEN, ["normal", "neutral"]);
    const { stream, editor } = both([shown, second], [[SHOWN, file(6_000)], [HIDDEN, file(20_000)]]);
    expect(stream.scene.visible_ms).toBe(20_000);
    expect(editor.visible_ms).toBe(20_000);
  });

  it("rechnet die Länge einer Gruppe im gespielten Zustand", () => {
    const length = (state: RenderState) => groupLength({ doc: document([shown, hidden]), choice: null, state,
      layerIds: new Set(), visualMs: 0,
      lengths: new Map([[SHOWN, { state: "exact", ms: 6_000 }], [HIDDEN, { state: "exact", ms: 20_000 }]]) },
    [shown, hidden]);
    expect(length("normal")).toBe(6_000);
    expect(length("neutral")).toBe(20_000);
  });
});
