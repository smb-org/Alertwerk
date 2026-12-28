import { describe, expect, it } from "vitest";
import { HOT_WORDS_FILLERS, HOT_WORDS_SAMPLE, pickHotWord } from "../../src/shared/hot-words";
import { widgetKindInfo } from "../../src/shared/widgets";

const info = () => widgetKindInfo("hot_words")!;
const validate = (patch: Record<string, unknown>) => info().validate({ ...info().defaults(), ...patch });
const accepted = (patch: Record<string, unknown>) => ({ ok: true, settings: { ...info().defaults(), ...patch } });
const rejected = (field: string, code: string) => ({ ok: false, fields: [{ field, code }] });
const words = (count: number) => Array.from({ length: count }, (_, index) => `wort${String(index)}`);

describe("settings of hot_words", () => {
  it("have defaults that are valid and never shared", () => {
    expect(info().defaults()).toEqual({ entries: 5, min_persons: 2, operators: "mods", auto_hide_min: null,
      extra_fillers: [], ignored_logins: ["fossabot"] });
    expect(validate({})).toEqual(accepted({}));
    (info().defaults().ignored_logins as string[]).push("person");
    expect(info().defaults().ignored_logins).toEqual(["fossabot"]);
  });

  it.each([
    ["entries", [3, 10], [2, 11, 5.5, "5", null, Number.NaN]],
    ["min_persons", [1, 10], [0, 11, 1.5, "2", null]],
    ["auto_hide_min", [1, 120, null], [0, 121, 1.5, "10", false]]
  ])("%s accepts its limits and nothing beside them", (field, good, bad) => {
    for (const value of good) expect(validate({ [field]: value })).toEqual(accepted({ [field]: value }));
    for (const value of bad) expect(validate({ [field]: value }), String(value)).toEqual(rejected(field, "range"));
  });

  it("operators are mods or broadcaster", () => {
    for (const operators of ["mods", "broadcaster"]) expect(validate({ operators })).toEqual(accepted({ operators }));
    for (const operators of ["vips", "", null, 1, "toString"]) expect(validate({ operators })).toEqual(rejected("operators", "enum"));
  });

  it("must be complete and name every field that is wrong", () => {
    expect(info().validate({})).toEqual({ ok: false, fields: [{ field: "entries", code: "range" }, { field: "min_persons", code: "range" },
      { field: "operators", code: "enum" }, { field: "auto_hide_min", code: "range" }, { field: "extra_fillers", code: "array_required" },
      { field: "ignored_logins", code: "array_required" }] });
    expect(validate({ entries: 2, farbe: "rot", v: 1 })).toEqual({ ok: false,
      fields: [{ field: "farbe", code: "unknown" }, { field: "v", code: "unknown" }, { field: "entries", code: "range" }] });
    expect(info().validate(JSON.parse(`{"__proto__":1,${JSON.stringify(info().defaults()).slice(1)}`))).toEqual(rejected("__proto__", "unknown"));
    for (const raw of [undefined, null, [], "{}", 1]) expect(info().validate(raw)).toEqual(rejected("settings", "object_required"));
  });
});

describe("the lists", () => {
  it("are stored in lower case, trimmed and without duplicates or empty lines", () => {
    expect(validate({ extra_fillers: [" Moin ", "moin!", "", "  ", "GRÖSSE", "Gro\u0308ße", "😂"], ignored_logins: [" FossaBot", "@Person_1", "fossabot", ""] }))
      .toEqual(accepted({ extra_fillers: ["moin", "grösse", "größe", "😂"], ignored_logins: ["fossabot", "person_1"] }));
  });

  it("have a longest length, counted without duplicates", () => {
    expect(validate({ extra_fillers: words(100) })).toEqual(accepted({ extra_fillers: words(100) }));
    expect(validate({ extra_fillers: [...words(100), "Wort1"] })).toEqual(accepted({ extra_fillers: words(100) }));
    expect(validate({ extra_fillers: words(101) })).toEqual(rejected("extra_fillers", "limit_reached"));
    expect(validate({ ignored_logins: words(50) })).toEqual(accepted({ ignored_logins: words(50) }));
    expect(validate({ ignored_logins: words(51) })).toEqual(rejected("ignored_logins", "limit_reached"));
  });

  it("hold only what can match", () => {
    for (const entry of [5, null, "guten morgen", "!!!", "x".repeat(26), "alertwerk.test", "\u0130".repeat(25), "\u0130".repeat(13)]) {
      expect(validate({ extra_fillers: ["moin", entry] }), String(entry)).toEqual(rejected("extra_fillers", "text"));
    }
    for (const entry of [5, null, "zwei namen", "jörg", "x".repeat(26), "@"]) {
      expect(validate({ ignored_logins: [entry] }), String(entry)).toEqual(rejected("ignored_logins", "text"));
    }
    for (const field of ["extra_fillers", "ignored_logins"]) {
      for (const value of [undefined, null, "moin", {}]) expect(validate({ [field]: value })).toEqual(rejected(field, "array_required"));
    }
  });

  it("refuse what is far too long before they read it", () => {
    // The clock stands still in here. With time that grows with the square of the length this would not come to an end.
    for (const field of ["extra_fillers", "ignored_logins"]) {
      for (const long of ["!".repeat(4_000_000) + "a", " ".repeat(4_000_000), `${"!".repeat(200)}moin`]) {
        expect(validate({ [field]: [long] })).toEqual(rejected(field, "text"));
      }
      expect(validate({ [field]: Array.from({ length: 1_000_000 }, () => "moin") })).toEqual(rejected(field, "limit_reached"));
    }
    expect(validate({ extra_fillers: [`  ${"o\u0308".repeat(25)}!!  `] })).toEqual(accepted({ extra_fillers: ["ö".repeat(25)] }));
  });

  it("stay the same when they are saved again, and skip the word as it is written in the chat", () => {
    const typed = ["Moin", "geht´s", "E:25", "👍🏽", "<3", "1️⃣", "İstanbul"];
    const first = validate({ extra_fillers: typed });
    if (!first.ok) throw new Error(JSON.stringify(first));
    expect(info().validate(first.settings)).toEqual(first);
    const fillers = new Set([...HOT_WORDS_FILLERS, ...first.settings.extra_fillers as string[]]);
    for (const text of typed) expect(pickHotWord({ text, fragments: [{ type: "text", text }] }, fillers), text).toBeNull();
  });
});

describe("a list of fillers that has been stored", () => {
  it("is as valid as before, whatever case and form its words had", () => {
    const typed = ["\u0130".repeat(12), "İstanbul", "ΟΔΟΣ", "ẞ".repeat(25), "ǅ", "e:e:5", "E:25", "e25", "geht´s", "\uff28allo", "j\u0332a",
      "wie\uff40s", "\u0149"];
    const first = validate({ extra_fillers: typed });
    expect(first).toEqual(accepted({ extra_fillers: ["i\u0307".repeat(12), "i\u0307stanbul", "οδος", "ß".repeat(25), "dž", "e:e:5",
      "e:25", "e25", "geht's", "hallo", "j\u0332a", "wie's", "n"] }));
    if (first.ok) expect(info().validate(first.settings)).toEqual(first);
  });
});

describe("a filler whose key would be read as something else", () => {
  it.each(["x.İo", "n.İD", "=D!", "(=P)", ":=3", "\u0130\u0332"])("is refused when it is saved first: %j", (entry) => {
    expect(validate({ extra_fillers: ["moin", entry] })).toEqual(rejected("extra_fillers", "text"));
  });
});

describe("what follows from the settings", () => {
  it("the overlay gets the number of rows and the least number of persons", () => {
    expect(info().display({ ...info().defaults(), entries: 7, min_persons: 3 })).toEqual({ entries: 7, min_persons: 3 });
  });

  it("the widget hides after auto_hide_min, otherwise at the safety limit", () => {
    expect(info().hideAfterMs({ ...info().defaults(), auto_hide_min: 10 })).toBe(10 * 60 * 1000);
    expect(info().hideAfterMs(info().defaults())).toBe(info().safetyMs);
    expect(info().safetyMs).toBe(6 * 60 * 60 * 1000);
  });

  it("the sample is a full ranking with the default settings", () => {
    expect(info().sample).toBe(HOT_WORDS_SAMPLE);
    const counts = HOT_WORDS_SAMPLE.rows.map(({ n }) => n);
    expect(counts).toHaveLength(5);
    expect(counts).toEqual([...counts].sort((a, b) => b - a));
    expect(HOT_WORDS_SAMPLE.persons).toBeGreaterThanOrEqual(counts[0]!);
  });

  it("it can be created", () => {
    expect(info().available).toBe(true);
  });
});
