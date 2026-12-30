import { describe, expect, it } from "vitest";
import { HOT_WORDS_SAMPLE } from "../../src/shared/hot-words";
import {
  DEFAULT_WIDGET_PLACE, validateWidgetPlace, WIDGET_LIMIT, WIDGET_NAME_MAX, widgetKindInfo
} from "../../src/shared/widgets";

const hotWords = () => widgetKindInfo("hot_words")!;

describe("widget kinds", () => {
  it("describes hot_words", () => {
    expect(hotWords()).toMatchObject({
      kind: "hot_words", label: "Hot Words", max: 1, v: 1, needsChat: true, available: true,
      safetyMs: 6 * 60 * 60 * 1000, sample: HOT_WORDS_SAMPLE
    });
    for (const settings of [{}, hotWords().defaults(), { format: "strip" }]) {
      expect(hotWords().size(settings)).toEqual({ w: 560, h: 560 });
    }
    expect([WIDGET_LIMIT, WIDGET_NAME_MAX]).toEqual([20, 40]);
  });

  it("knows no other kind", () => {
    for (const kind of ["", "poll", "toString", "__proto__"]) expect(widgetKindInfo(kind)).toBeNull();
  });

  it("accepts only the settings of hot_words", () => {
    const settings = hotWords().defaults();
    expect(settings).toEqual({ entries: 5, min_persons: 2, operators: "mods", auto_hide_min: null, extra_fillers: [],
      ignored_logins: ["fossabot"] });
    expect(hotWords().defaults()).not.toBe(hotWords().defaults());
    expect(hotWords().validate(settings)).toEqual({ ok: true, settings });
    expect(hotWords().validate({ ...settings, farbe: "rot" })).toEqual({ ok: false, fields: [{ field: "farbe", code: "unknown" }] });
    for (const raw of [undefined, null, [], "{}", 1]) {
      expect(hotWords().validate(raw)).toEqual({ ok: false, fields: [{ field: "settings", code: "object_required" }] });
    }
  });

  it("shows only what the page needs of the settings and hides hot_words at the safety limit", () => {
    expect(hotWords().display(hotWords().defaults())).toEqual({ entries: 5, min_persons: 2 });
    expect(hotWords().hideAfterMs(hotWords().defaults())).toBe(hotWords().safetyMs);
  });
});

describe("web_page", () => {
  const webPage = () => widgetKindInfo("web_page")!;
  const tenYears = 10 * 365 * 24 * 60 * 60 * 1000;

  it("describes web_page", () => {
    expect(webPage()).toMatchObject({
      kind: "web_page", label: "Fremde Seite", max: 10, v: 1, needsChat: false, available: false,
      safetyMs: tenYears, sample: null
    });
    expect(webPage().defaults()).toEqual({ w: 800, h: 600 });
    expect(webPage().hideAfterMs(webPage().defaults())).toBe(tenYears);
    expect(webPage().safetyMs).toBe(widgetKindInfo("text_image")!.safetyMs);
  });

  it("takes its size from the settings, which are all the page needs", () => {
    const settings = { w: 1920, h: 100 };
    expect(webPage().size(settings)).toEqual(settings);
    expect(webPage().size({})).toEqual({ w: 800, h: 600 });
    expect(webPage().display(settings)).toEqual(settings);
    expect(webPage().validate(settings)).toEqual({ ok: true, settings });
    expect(webPage().validate({ w: 99, h: 100 })).toEqual({ ok: false, fields: [{ field: "w", code: "range" }] });
  });
});

describe("widget place", () => {
  it("accepts the limits and the default", () => {
    for (const place of [{ x: -50, y: -50, sw: 1 }, { x: 150, y: 150, sw: 150 }, { x: 12.5, y: 0, sw: 33.3 }, DEFAULT_WIDGET_PLACE]) {
      expect(validateWidgetPlace(place)).toEqual(place);
    }
  });

  it("returns a copy", () => {
    expect(validateWidgetPlace(DEFAULT_WIDGET_PLACE)).not.toBe(DEFAULT_WIDGET_PLACE);
  });

  it("rejects missing and extra fields, text and values out of range", () => {
    const good = { x: 0, y: 0, sw: 50 };
    const bad: unknown[] = [
      undefined, null, [], "place", {}, { x: 0, y: 0 }, { x: 0, sw: 50 }, { y: 0, sw: 50 }, { ...good, z: 1 },
      { ...good, x: "0" }, { ...good, y: "0" }, { ...good, sw: "50" },
      { ...good, x: -50.1 }, { ...good, x: 150.1 }, { ...good, y: -50.1 }, { ...good, y: 150.1 },
      { ...good, sw: 0.9 }, { ...good, sw: 150.1 }, { ...good, x: Number.NaN }, { ...good, sw: Number.POSITIVE_INFINITY }
    ];
    for (const raw of bad) expect(validateWidgetPlace(raw), JSON.stringify(raw)).toBeNull();
  });
});
