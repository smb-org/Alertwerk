import { describe, expect, it } from "vitest";
import {
  hasTypedWords, hotWordsFields, noTypedWords, textImageFields, webPageFields, wholeNumber
} from "../../src/dashboard/widgets/widget-values";
import { defaultHotWordsSettings } from "../../src/shared/hot-words";
import { defaultTextImageItem, defaultTextImageSettings } from "../../src/shared/text-image";
import { defaultWebPageSettings } from "../../src/shared/web-page";

describe("widget values", () => {
  it("reads only whole numbers of up to four digits", () => {
    expect(wholeNumber(" 12 ")).toBe(12);
    for (const text of ["", "0x5", "1e1", "1.5", "-1", "10000"]) expect(wholeNumber(text)).toBeNaN();
  });

  it("reads and checks hot words", () => {
    const defaults = defaultHotWordsSettings();
    const values = hotWordsFields.read({});
    expect(values).toMatchObject({ entries: String(defaults.entries), auto_hide_min: "" });
    expect(hotWordsFields.check(values)).toEqual({ ok: true, settings: defaults });
    expect(hotWordsFields.check({ ...values, entries: "x" })).toMatchObject({ ok: false, fields: [{ field: "entries" }] });
    expect(hotWordsFields.address).toBeUndefined();
  });

  it("keeps typed words apart from the values", () => {
    expect(hasTypedWords(noTypedWords)).toBe(false);
    expect(hasTypedWords({ ...noTypedWords, extra_fillers: "  " })).toBe(false);
    expect(hasTypedWords({ ...noTypedWords, ignored_logins: "bot" })).toBe(true);
  });

  it("keeps the background colour and the schedule numbers while they do not apply", () => {
    const item = { ...defaultTextImageItem(), text: "Hallo", background: null };
    const values = textImageFields.read({ ...defaultTextImageSettings(), items: [item], schedule: null });
    expect(values).toMatchObject({ schedule: false, every_min: "20", for_s: "30" });
    expect(values.items[0]).toMatchObject({ isClear: true, background: defaultTextImageItem().background });
    const checked = textImageFields.check(values);
    expect(checked).toMatchObject({ ok: true, settings: { items: [item], schedule: null } });
  });

  it("never reads an address and trims the typed one", () => {
    const { w, h } = defaultWebPageSettings();
    const values = webPageFields.read({});
    expect(values).toEqual({ address: "", w: String(w), h: String(h) });
    expect(webPageFields.address!({ ...values, address: " https://seite.example " })).toBe("https://seite.example");
    expect(webPageFields.check({ ...values, address: "kaputt" })).toMatchObject({ ok: true });
  });
});
