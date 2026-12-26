import { describe, expect, it } from "vitest";
import { validateComposition } from "../../src/shared/compose";
import type { AlertDocument, CompositionLayer, VoiceOrder, VoicePosition } from "../../src/shared/types";
import {
  deriveVideoAnchors, isVideoLayer, playableVoiceOrder, voiceOrderIssue, withoutVoiceOrder
} from "../../src/shared/voice-parts";

const animation = { type: "none" as const, delay_ms: 0, duration_ms: 0 };
const box = { x: 0, y: 0, w: 20, h: 20, z: 1, opacity: 1, enter: animation, exit: animation, states: ["normal" as const] };

const video: CompositionLayer = {
  ...box, id: "video", type: "video", name: "Video", media_id: 1, audio: true, loop: false, fit: "cover"
};
const listImage: CompositionLayer = {
  ...box, id: "list", type: "image", name: "Liste", media_id: 2, fit: "cover", media_list: { ids: [2, 3] }
};
const image: CompositionLayer = { ...box, id: "image", type: "image", name: "Bild", media_id: 2, fit: "cover" };
const text: CompositionLayer = {
  ...box, id: "text", type: "text", name: "Text", text: "{name}", role: "main", font: "Schibsted Grotesk",
  weight: 500, size_pct: 6, color: "#ffffff", stroke: null, shadow: null, align: "left", valign: "top",
  max_lines: 2, bg: null
};

function alert(order?: VoiceOrder, layers: CompositionLayer[] = [video, text]): AlertDocument {
  return {
    v: 2,
    volume: 0.8,
    sound_media_id: null,
    ai: { enabled: false, prompt: "" },
    tts: { enabled: true, provider: "google", voice: "de-DE-Neural2-B", read_user_text: true, ...(order ? { order } : {}) },
    duration: { mode: "media", min_ms: 4_000, max_ms: 30_000 },
    layers
  };
}

const order = (announcement: VoicePosition, message: VoicePosition): VoiceOrder => ({ announcement, message });

const COMBINATIONS: [VoicePosition, VoicePosition, ReturnType<typeof voiceOrderIssue>][] = [
  ["before", "before", "voice_order_default"],
  ["before", "with", "voice_order_unsupported"],
  ["before", "after", "voice_order_unsupported"],
  ["with", "before", "voice_order_unsupported"],
  ["with", "with", "voice_order_default"],
  ["with", "after", "voice_order_unsupported"],
  ["after", "before", "voice_order_unsupported"],
  ["after", "with", "voice_order_unsupported"],
  ["after", "after", null]
];

const INVALID: unknown[] = [
  {}, null, undefined, "after", [], ["after", "after"],
  { announcement: "after" },
  { message: "after" },
  { announcement: "after", message: "after", extra: "after" },
  { announcement: "after", message: "later" },
  { announcement: "later", message: "after" }
];

const orderErrors = (value: unknown) =>
  validateComposition({ ...alert(), tts: { ...alert().tts, order: value } }).errors;

describe("tts.order", () => {
  it.each(COMBINATIONS)("judges %s/%s as %s", (announcement, message, code) => {
    expect(voiceOrderIssue(order(announcement, message))).toBe(code);
    expect(orderErrors(order(announcement, message))).toEqual(code ? [{ path: "tts.order", code }] : []);
  });

  it.each(INVALID)("rejects %j", (value) => {
    expect(voiceOrderIssue(value)).toBe("voice_order");
    expect(orderErrors(value)).toEqual([{ path: "tts.order", code: "voice_order" }]);
  });

  it("accepts a document without the field", () => {
    expect(validateComposition(alert()).errors).toEqual([]);
  });

  it("plays only an order without an issue", () => {
    expect(playableVoiceOrder(alert(order("after", "after")))).toEqual(order("after", "after"));
    expect(playableVoiceOrder(alert(order("before", "after")))).toBeNull();
    expect(playableVoiceOrder(alert(order("with", "with")))).toBeNull();
    expect(playableVoiceOrder(alert())).toBeNull();
  });

  it("removes the field without touching the input", () => {
    const input = alert(order("after", "after"));
    const result = withoutVoiceOrder(input);
    expect(result).toEqual(alert());
    expect("order" in result.tts).toBe(false);
    expect(input.tts.order).toEqual(order("after", "after"));
    const plain = alert();
    expect(withoutVoiceOrder(plain)).toBe(plain);
  });

  it("counts video layers and layers with a media list as the video", () => {
    expect([video, listImage, image, text].map(isVideoLayer)).toEqual([true, true, false, false]);
  });
});

describe("derived video anchors", () => {
  const second: CompositionLayer = { ...video, id: "second" };
  const anchoredText: CompositionLayer = { ...text, start: "after_voice" };
  const endingImage: CompositionLayer = { ...image, end: "with_voice" };
  const layers = [video, second, listImage, endingImage, anchoredText];

  it.each(COMBINATIONS.filter(([, , code]) => code !== "voice_order_default"))(
    "derives the anchors for %s/%s", (announcement, message) => {
      const early = announcement === "before" || message === "before";
      // Ausgangsstand mit dem jeweils falschen Anker am Video.
      const wrong: CompositionLayer[] = [
        { ...video, ...(early ? { end: "with_voice" as const } : { start: "after_voice" as const }) },
        second,
        { ...listImage, end: "with_voice" },
        endingImage,
        anchoredText
      ];
      const input = alert(order(announcement, message), wrong);
      const copy = structuredClone(input);
      const result = deriveVideoAnchors(input);
      const anchor = early ? { start: "after_voice" as const } : {};
      expect(result).toStrictEqual(alert(order(announcement, message), [
        { ...video, ...anchor }, { ...second, ...anchor }, { ...listImage, ...anchor }, endingImage, anchoredText
      ]));
      expect(input).toStrictEqual(copy);
      expect(deriveVideoAnchors(result)).toBe(result);
    });

  it("returns the same object when there is nothing to change", () => {
    const unchanged: unknown[] = [
      alert(undefined, layers),
      alert(undefined, [{ ...video, start: "after_voice", end: "with_voice" }]),
      alert(order("after", "after"), layers),
      alert(order("with", "with"), [{ ...video, start: "after_voice" }]),
      { ...alert(undefined, layers), tts: { ...alert().tts, order: "after" } },
      { tts: { order: order("after", "after") } },
      { tts: { order: order("after", "after") }, layers: "video" },
      { tts: { order: order("after", "after") }, layers: [null, "video", 3] },
      { layers },
      null,
      undefined,
      "doc",
      []
    ];
    for (const input of unchanged) expect(deriveVideoAnchors(input)).toBe(input);
  });
});
