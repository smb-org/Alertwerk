import { describe, expect, it } from "vitest";
import {
  checkWebPageAddress, defaultWebPageSettings, validateWebPageSettings, WEB_PAGE_ADDRESS_MAX
} from "../../src/shared/web-page";

const OWN = "alertwerk.example";
const check = (raw: unknown, ownHost: string | null = OWN) => checkWebPageAddress(raw, ownHost);
const BASE = "https://widget.example/";

describe("web page address", () => {
  it("nimmt eine https-Adresse und nennt den Host", () => {
    for (const [raw, address, host] of [
      ["https://widget.example/overlay", "https://widget.example/overlay", "widget.example"],
      ["HTTPS://Widget.Example", "https://widget.example/", "widget.example"],
      ["https://widget.example:8443/a", "https://widget.example:8443/a", "widget.example:8443"],
      ["https://widget.example:443/a", "https://widget.example/a", "widget.example"],
      ["https://müller.example/", "https://xn--mller-kva.example/", "xn--mller-kva.example"],
      ["https://widget.example/a?b=c&d=e#f", "https://widget.example/a?b=c&d=e#f", "widget.example"]
    ]) {
      expect(check(raw), raw).toEqual({ ok: true, address, host });
    }
  });

  it("lehnt ab", () => {
    for (const [raw, code] of [
      ["http://widget.example/", "url"], ["javascript:alert(1)", "url"], ["data:text/html,<p>x</p>", "url"],
      ["", "url"], ["   ", "url"], ["widget.example", "url"], [42, "url"], [null, "url"], [undefined, "url"],
      [["https://widget.example/"], "url"],
      ["https://name@widget.example/", "credentials"], ["https://:geheim@widget.example/", "credentials"],
      ["https://name:geheim@widget.example/", "credentials"]
    ] as const) {
      expect(check(raw), String(raw)).toEqual({ ok: false, code });
    }
  });

  it("2048 Zeichen gehen, 2049 nicht", () => {
    expect(WEB_PAGE_ADDRESS_MAX).toBe(2048);
    const longest = BASE + "a".repeat(2048 - BASE.length);
    expect(check(longest)).toEqual({ ok: true, address: longest, host: "widget.example" });
    expect(check(`${longest}a`)).toEqual({ ok: false, code: "length" });
    // Die Eingabe passt, erst das Umschreiben in `href` macht sie zu lang.
    const umlauts = BASE + "ä".repeat(400);
    expect(umlauts.length).toBeLessThan(2048);
    expect(check(umlauts)).toEqual({ ok: false, code: "length" });
    // Die Eingabe ist zu lang, `href` wäre kurz genug.
    expect(check(`${BASE}${" ".repeat(2048)}`)).toEqual({ ok: false, code: "length" });
  });

  it("eigener Host", () => {
    for (const raw of [
      "https://alertwerk.example/", "https://ALERTWERK.Example/o/x", "https://alertwerk.example:8443/",
      "https://alertwerk.example./"
    ]) {
      expect(check(raw), raw).toEqual({ ok: false, code: "own_host" });
    }
    for (const own of ["ALERTWERK.example", "alertwerk.example.", "alertwerk.example:8787"]) {
      expect(check("https://alertwerk.example/", own), own).toEqual({ ok: false, code: "own_host" });
    }
    for (const raw of [
      "https://sub.alertwerk.example/", "https://alertwerk.example.widget.example/", "https://meinalertwerk.example/",
      "https://widget.example/alertwerk.example"
    ]) {
      expect(check(raw), raw).toMatchObject({ ok: true });
    }
    for (const own of [null, "", "kein host"]) expect(check("https://alertwerk.example/", own)).toMatchObject({ ok: true });
  });

  it("nennt den ersten Fehler", () => {
    expect(check(`http://name@alertwerk.example/${"a".repeat(2048)}`)).toEqual({ ok: false, code: "url" });
    expect(check(`https://name@alertwerk.example/${"a".repeat(2048)}`)).toEqual({ ok: false, code: "length" });
    expect(check("https://name@alertwerk.example/")).toEqual({ ok: false, code: "credentials" });
  });
});

describe("web page settings", () => {
  it("beginnt bei 800 × 600", () => {
    expect(defaultWebPageSettings()).toEqual({ w: 800, h: 600 });
    expect(defaultWebPageSettings()).not.toBe(defaultWebPageSettings());
  });

  it("nimmt ganze Zahlen von 100 bis 1920", () => {
    for (const settings of [{ w: 100, h: 100 }, { w: 1920, h: 1920 }, { w: 800, h: 600 }]) {
      const checked = validateWebPageSettings(settings);
      expect(checked).toEqual({ ok: true, settings });
      expect(checked.ok && checked.settings).not.toBe(settings);
    }
    for (const value of [99, 1921, 100.5, "800", null, undefined, Number.NaN]) {
      for (const field of ["w", "h"]) {
        expect(validateWebPageSettings({ w: 800, h: 600, [field]: value }), `${field} ${String(value)}`)
          .toEqual({ ok: false, fields: [{ field, code: "range" }] });
      }
    }
  });

  it("lehnt Unbekanntes und Nicht-Objekte ab", () => {
    expect(validateWebPageSettings({ w: 800, h: 600, address: BASE }))
      .toEqual({ ok: false, fields: [{ field: "address", code: "unknown" }] });
    for (const raw of [undefined, null, [], "{}", 1]) {
      expect(validateWebPageSettings(raw)).toEqual({ ok: false, fields: [{ field: "settings", code: "object_required" }] });
    }
  });
});
