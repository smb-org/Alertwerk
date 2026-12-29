import { describe, expect, it } from "vitest";
import { WIDGET_REQUEST_BYTES } from "../../src/channel/widgets/routes";
import {
  defaultTextImageItem, defaultTextImageSettings, TEXT_IMAGE_SAMPLE, textImageAt, textImageSize, validateTextImageSettings,
  type TextImageItem, type TextImageSettings
} from "../../src/shared/text-image";
import { widgetKindInfo } from "../../src/shared/widgets";

const item = (values: Record<string, unknown> = {}) => ({ ...defaultTextImageItem(), text: "Hallo", ...values });
const settings = (values: Record<string, unknown> = {}) => ({ ...defaultTextImageSettings(), items: [item()], ...values });
const issues = (raw: unknown) => {
  const checked = validateTextImageSettings(raw);
  return checked.ok ? [] : checked.fields.map(({ field, code }) => `${field} ${code}`);
};

describe("the kind text_image", () => {
  const info = () => widgetKindInfo("text_image")!;

  it("is described, and not available yet", () => {
    expect(info()).toMatchObject({ kind: "text_image", label: "Text und Bild", max: 10, v: 1, needsChat: false,
      available: false, safetyMs: 10 * 365 * 24 * 60 * 60 * 1000, sample: TEXT_IMAGE_SAMPLE });
    expect(info().hideAfterMs(info().defaults())).toBe(info().safetyMs);
  });

  it("starts empty, and shows the page all of its settings", () => {
    expect(info().defaults()).toEqual({ items: [], rotate_s: 10, schedule: null, format: "banner" });
    expect(info().validate(info().defaults())).toEqual({ ok: true, settings: info().defaults() });
    expect(info().display(settings())).toEqual(settings());
  });

  it("has an area 800 wide, as high as the format says", () => {
    for (const [format, h] of [["strip", 100], ["banner", 200], ["wide", 450], ["square", 800], [undefined, 200]] as const) {
      expect(textImageSize(format)).toEqual({ w: 800, h });
      expect(info().size({ format })).toEqual({ w: 800, h });
    }
  });
});

describe("settings of text_image", () => {
  it("accepts the limits of every field", () => {
    const good = [
      settings({ items: [] }), settings({ items: Array.from({ length: 10 }, () => item()) }),
      settings({ rotate_s: 3 }), settings({ rotate_s: 600 }),
      settings({ schedule: { every_min: 1, for_s: 5 } }), settings({ schedule: { every_min: 1, for_s: 59 } }),
      settings({ schedule: { every_min: 240, for_s: 3600 } }),
      ...["strip", "banner", "wide", "square"].map((format) => settings({ format })),
      settings({ items: [item({ text: "x".repeat(120) }), item({ text: "zwei\nZeilen", font: "Commit Mono", size: "s" })] }),
      settings({ items: [item({ text: "", media_id: 1 }), item({ media_id: 7, size: "l", color: "#FFFFFF80", background: null })] })
    ];
    for (const raw of good) expect(validateTextImageSettings(raw), JSON.stringify(raw)).toEqual({ ok: true, settings: raw });
  });

  it.each<[string, unknown]>([
    ["items array_required", { items: {} }], ["items array_required", { items: undefined }],
    ["items limit_reached", { items: Array.from({ length: 11 }, () => item()) }],
    ["rotate_s range", { rotate_s: 2 }], ["rotate_s range", { rotate_s: 601 }], ["rotate_s range", { rotate_s: 3.5 }],
    ["rotate_s range", { rotate_s: "10" }],
    ["schedule object_required", { schedule: undefined }], ["schedule object_required", { schedule: 20 }],
    ["schedule.every_min range", { schedule: { every_min: 0, for_s: 30 } }],
    ["schedule.every_min range", { schedule: { every_min: 241, for_s: 30 } }],
    ["schedule.for_s range", { schedule: { every_min: 20, for_s: 4 } }],
    ["schedule.for_s range", { schedule: { every_min: 120, for_s: 3601 } }],
    ["schedule.for_s range", { schedule: { every_min: 1, for_s: 60 } }],
    ["schedule.for_s range", { schedule: { every_min: 1, for_s: 61 } }],
    ["schedule.tag unknown", { schedule: { every_min: 20, for_s: 30, tag: 1 } }],
    ["format enum", { format: "tall" }],
    ["entries unknown", { entries: 5 }]
  ])("refuses with %s: %j", (issue, values) => {
    expect(issues(settings(values as Record<string, unknown>))).toEqual([issue]);
  });

  it.each<[string, Record<string, unknown>]>([
    ["media_id media_id", { media_id: 0 }], ["media_id media_id", { media_id: "1" }], ["media_id media_id", { media_id: 1.5 }],
    ["media_id media_id", { media_id: undefined }],
    ["text text_length", { text: "x".repeat(121) }], ["text text_length", { text: null }],
    ["text required", { text: "" }], ["text required", { text: " \n " }],
    ["font font", { font: "Arial" }], ["size enum", { size: "xl" }],
    ["color color", { color: "rot" }], ["color color", { color: null }],
    ["background color", { background: "#fff" }], ["background color", { background: undefined }],
    ["link unknown", { link: "x" }]
  ])("names the item: %s", (issue, values) => {
    expect(issues(settings({ items: [item(), item(), item(values)] }))).toEqual([`items[2].${issue}`]);
  });

  it("refuses what is no object", () => {
    for (const raw of [undefined, null, [], "{}", 1]) expect(issues(raw)).toEqual(["settings object_required"]);
    expect(issues(settings({ items: ["Hallo"] }))).toEqual(["items[0] object_required"]);
  });

  it("fits the largest possible settings into a request", () => {
    // What takes the most bytes in JSON for what it counts: an escaped control character, and an emoji.
    for (const text of ["\u0001".repeat(120), "😀".repeat(60), "€".repeat(120)]) {
      const largest = settings({ rotate_s: 600, schedule: { every_min: 240, for_s: 3600 }, format: "square",
        items: Array.from({ length: 10 }, () => item({ media_id: Number.MAX_SAFE_INTEGER, text, font: "Schibsted Grotesk",
          color: "#ffffffff", background: "#ffffffff" })) });
      expect(validateTextImageSettings(largest).ok).toBe(true);
      // Every character of the name can take as much as one of an item.
      const body = JSON.stringify({ name: "\u0001".repeat(40), settings: largest, place: { x: -49.99999, y: -49.99999, sw: 150 },
        expected_revision: Number.MAX_SAFE_INTEGER, expected_record_id: crypto.randomUUID() });
      expect(new TextEncoder().encode(body).byteLength).toBeLessThan(WIDGET_REQUEST_BYTES);
    }
  });
});

describe("what text_image shows at a time", () => {
  const START = 50_000;
  const of = (count: number, values: Partial<TextImageSettings> = {}) => ({ rotate_s: 10, schedule: null,
    items: Array.from({ length: count }, () => item() as TextImageItem), ...values });
  const at = (input: ReturnType<typeof of>, second: number) => {
    const { visible, index, nextAt } = textImageAt(input, START, START + second * 1000);
    return [visible, index, nextAt === null ? null : (nextAt - START) / 1000];
  };

  it.each<[number, boolean, number, number]>([
    [-5, true, 0, 10], [0, true, 0, 10], [9.999, true, 0, 10], [10, true, 1, 20], [25, true, 2, 30], [30, true, 0, 40],
    [3600, true, 0, 3610]
  ])("without a schedule, after %d s", (second, visible, index, next) => {
    expect(at(of(3), second)).toEqual([visible, index, next]);
  });

  // 30 s every 2 minutes, five entries of 10 s: the entries go on over the time that is visible.
  it.each<[number, boolean, number, number]>([
    [-5, true, 0, 10], [0, true, 0, 10], [10, true, 1, 20], [20, true, 2, 30], [29.999, true, 2, 30], [30, false, 3, 120],
    [119.999, false, 3, 120], [120, true, 3, 130], [130, true, 4, 140], [140, true, 0, 150], [150, false, 1, 240],
    [240, true, 1, 250]
  ])("with a schedule, after %d s", (second, visible, index, next) => {
    expect(at(of(5, { schedule: { every_min: 2, for_s: 30 } }), second)).toEqual([visible, index, next]);
  });

  it("keeps the rest of an entry for the next showing", () => {
    const input = of(3, { schedule: { every_min: 1, for_s: 25 } });
    expect([20, 25, 60, 65, 75].map((second) => at(input, second))).toEqual([
      [true, 2, 25], [false, 2, 60], [true, 2, 65], [true, 0, 75], [true, 1, 85]
    ]);
  });

  it("changes only the visibility of a single entry", () => {
    expect(at(of(1), 0)).toEqual([true, 0, null]);
    expect(at(of(1), 3600)).toEqual([true, 0, null]);
    const planned = of(1, { schedule: { every_min: 2, for_s: 30 } });
    expect([0, 30, 120].map((second) => at(planned, second))).toEqual([[true, 0, 30], [false, 0, 120], [true, 0, 150]]);
  });

  it("shows nothing without an entry", () => {
    expect(at(of(0), 0)).toEqual([false, 0, null]);
    expect(at(of(0, { schedule: { every_min: 2, for_s: 30 } }), 40)).toEqual([false, 0, null]);
  });

  it("works on its own, as copied into the page of the overlay", () => {
    const copy = new Function(`return (${textImageAt.toString()})`)() as typeof textImageAt;
    const planned = of(2, { schedule: { every_min: 1, for_s: 30 } });
    expect(copy(planned, 0, 10_000)).toEqual({ visible: true, index: 1, nextAt: 20_000 });
    expect(copy(planned, 0, 30_000)).toEqual({ visible: false, index: 1, nextAt: 60_000 });
    expect(copy(of(2), 0, 10_000)).toEqual({ visible: true, index: 1, nextAt: 20_000 });
    expect(copy(of(0), 0, 10_000)).toEqual({ visible: false, index: 0, nextAt: null });
    const copiedSize = new Function(`return (${textImageSize.toString()})`)() as typeof textImageSize;
    for (const format of ["strip", "banner", "wide", "square", undefined]) expect(copiedSize(format)).toEqual(textImageSize(format));
  });
});
