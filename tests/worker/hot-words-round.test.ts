import { describe, expect, it } from "vitest";
import { countWord, parseRound, roundView, startRound, type HotWordsRound } from "../../src/channel/widgets/hot-words-round";
import { HOT_WORDS_LIMITS, pickHotWord, defaultHotWordsSettings, type HotWordPick, type HotWordsSettings } from "../../src/shared/hot-words";

const NOW = Date.UTC(2026, 11, 28);
const settings = (patch: Partial<HotWordsSettings> = {}): HotWordsSettings => ({ ...defaultHotWordsSettings(), ...patch });
const EVERY_WORD = settings({ min_persons: 1, entries: 10 });

const pick = (text: string): HotWordPick => pickHotWord({ text, fragments: [{ type: "text", text }] }, new Set())!;
const plain = (key: string): HotWordPick => ({ key, label: key, emote_id: null });
const emote = (id: string, label: string): HotWordPick => ({ key: `e:${id}`, label, emote_id: id });
const person = (index: number): string => `person-${String(index)}`;

/** A round in which `votes[word]` persons wrote the word, one millisecond after the other. */
function roundOf(votes: Array<[HotWordPick, number]>): HotWordsRound {
  const round = startRound();
  let now = NOW;
  for (const [word, count] of votes) {
    for (let index = 0; index < count; index += 1) expect(countWord(round, person(index), word, now += 1)).toBe(true);
  }
  return round;
}
const labels = (round: HotWordsRound, using = EVERY_WORD, terms: string[] = []): string[] =>
  roundView(round, using, terms).rows.map(({ label }) => label);
const stored = (round: HotWordsRound): unknown => JSON.parse(JSON.stringify(round));

describe("counting", () => {
  it("begins empty", () => {
    expect(roundView(startRound(), settings(), [])).toEqual({ persons: 0, rows: [] });
    expect(startRound()).not.toBe(startRound());
  });

  it("counts a person once for each word, and keeps the first way it was written", () => {
    const round = startRound();
    expect(["Ja", "ja!", "JA"].map((text, index) => countWord(round, person(0), pick(text), NOW + index))).toEqual([true, false, false]);
    expect(round.words.ja).toEqual({ n: 1, label: "Ja", emote_id: null, first_at: NOW });
    expect(countWord(round, person(1), pick("JA"), NOW + 5)).toBe(true);
    expect(countWord(round, person(0), pick("nein"), NOW + 6)).toBe(true);
    expect(roundView(round, EVERY_WORD, [])).toEqual({ persons: 2,
      rows: [{ label: "Ja", emote_id: null, n: 2 }, { label: "nein", emote_id: null, n: 1 }] });
  });

  it("counts emotes and words apart", () => {
    const round = roundOf([[emote("25", "Kappa"), 2], [pick("Kappa"), 1], [pick("e:25"), 1]]);
    expect(roundView(round, EVERY_WORD, []).rows).toEqual([{ label: "Kappa", emote_id: "25", n: 2 },
      { label: "Kappa", emote_id: null, n: 1 }, { label: "e:25", emote_id: null, n: 1 }]);
  });

  it("takes names that every object has for words and persons like any other", () => {
    const names = ["__proto__", "constructor", "toString", "hasOwnProperty"];
    const round = startRound();
    for (const name of names) {
      for (const id of ["__proto__", "constructor"]) expect(countWord(round, id, plain(name), NOW)).toBe(true);
      expect(countWord(round, "constructor", plain(name), NOW)).toBe(false);
    }
    for (const read of [round, parseRound(stored(round))!]) {
      expect(roundView(read, settings(), [])).toEqual({ persons: 2, rows: names.map((label) => ({ label, emote_id: null, n: 2 })) });
      expect(countWord(read, "__proto__", plain("__proto__"), NOW)).toBe(false);
    }
  });
});

describe("the ranking", () => {
  it("shows a word from min_persons on", () => {
    const round = roundOf([[pick("ja"), 2], [pick("nein"), 1]]);
    expect(labels(round, settings())).toEqual(["ja"]);
    expect(labels(round, settings({ min_persons: 3 }))).toEqual([]);
    expect(labels(round, settings({ min_persons: 1 }))).toEqual(["ja", "nein"]);
  });

  it("is sorted by number, then by who came first, whatever the words are", () => {
    const round = roundOf([[pick("zebra"), 2], [pick("3"), 2], [pick("1"), 2], [pick("ja"), 3], [pick("2"), 2]]);
    for (const read of [round, parseRound(stored(round))!]) expect(labels(read)).toEqual(["ja", "zebra", "3", "1", "2"]);
  });

  it("keeps that order for words of the same millisecond, or if the clock goes back", () => {
    const round = startRound();
    for (const text of ["zebra", "3", "1"]) countWord(round, person(0), pick(text), NOW);
    countWord(round, person(0), pick("2"), NOW - 1000);
    expect(labels(round)).toEqual(["zebra", "3", "1", "2"]);
    expect(labels(parseRound(stored(round))!)).toEqual(["zebra", "3", "1", "2"]);
  });

  it("has at most as many rows as wanted, but counts every person of the round", () => {
    const round = startRound();
    for (let index = 0; index < 12; index += 1) countWord(round, person(index), plain(`wort${String(index)}`), NOW + index);
    const view = roundView(round, settings({ min_persons: 1, entries: 3 }), []);
    expect(view.rows.map(({ label }) => label)).toEqual(["wort0", "wort1", "wort2"]);
    expect(view.persons).toBe(12);
  });

  it("leaves out a word with a blocked term, and the next one takes its row", () => {
    const round = roundOf([[pick("Blödmann"), 3], [emote("25", "Kappa"), 2], [pick("ja"), 1], [pick("nein"), 1]]);
    expect(labels(round, settings({ min_persons: 1, entries: 3 }), ["BLÖD"])).toEqual(["Kappa", "ja", "nein"]);
    expect(labels(round, EVERY_WORD, ["kappa", "blöd"])).toEqual(["ja", "nein"]);
    expect(labels(round)).toHaveLength(4);
  });

  it("finds a blocked term with another apostrophe", () => {
    const round = roundOf([[pick("geht's"), 2], [pick("ja"), 1]]);
    expect(labels(round, EVERY_WORD, ["geht\u2019s"])).toEqual(["ja"]);
  });

  it("has nothing in it that tells who wrote", () => {
    const round = roundOf([[pick("ja"), 3], [emote("25", "Kappa"), 2]]);
    const view = roundView(round, EVERY_WORD, []);
    expect(JSON.stringify(view)).not.toContain("person-");
    expect(Object.keys(view)).toEqual(["persons", "rows"]);
    for (const row of view.rows) expect(Object.keys(row)).toEqual(["label", "emote_id", "n"]);
  });
});

describe("the limits", () => {
  it("person 3001 does not count, the others go on", () => {
    const round = startRound();
    for (let index = 1; index < HOT_WORDS_LIMITS.persons; index += 1) countWord(round, person(index), pick("ja"), NOW);
    expect(round.capped).toBe(false);
    expect(countWord(round, person(3000), pick("ja"), NOW)).toBe(true);
    expect(countWord(round, person(1), pick("ja"), NOW)).toBe(false);
    expect(round.capped).toBe(false);
    expect(countWord(round, person(3001), pick("ja"), NOW)).toBe(false);
    expect(round.capped).toBe(true);
    expect(countWord(round, person(1), pick("nein"), NOW)).toBe(true);
    expect(roundView(round, EVERY_WORD, [])).toMatchObject({ persons: 3000, rows: [{ n: 3000 }, { n: 1 }] });
  });

  it("the eleventh word of a person does not count, even if others wrote it", () => {
    const round = startRound();
    countWord(round, person(1), plain("wort10"), NOW);
    for (let index = 0; index < 9; index += 1) countWord(round, person(0), plain(`wort${String(index)}`), NOW);
    expect(round.capped).toBe(false);
    expect(countWord(round, person(0), plain("wort9"), NOW)).toBe(true);
    for (const word of ["wort10", "neu"]) expect(countWord(round, person(0), plain(word), NOW)).toBe(false);
    // One person who writes a lot is no reason for a notice.
    expect(round.capped).toBe(false);
    expect(round.words.wort10!.n).toBe(1);
    expect(countWord(round, person(2), plain("wort10"), NOW)).toBe(true);
  });

  it("word 501 does not count and its person is not one of the round, but known words go on", () => {
    const round = startRound();
    for (let index = 1; index < HOT_WORDS_LIMITS.words; index += 1) {
      countWord(round, person(Math.floor(index / 5)), plain(`wort${String(index)}`), NOW);
    }
    expect(countWord(round, person(200), plain("wort500"), NOW)).toBe(true);
    expect(round.capped).toBe(false);
    const { persons } = roundView(round, EVERY_WORD, []);
    expect(countWord(round, "neu", plain("wort501"), NOW)).toBe(false);
    expect(round.capped).toBe(true);
    expect(roundView(round, EVERY_WORD, []).persons).toBe(persons);
    expect(countWord(round, "neu", plain("wort7"), NOW)).toBe(true);
    expect(round.words.wort7!.n).toBe(2);
  });
});

describe("a stored round", () => {
  it("goes on where it was", () => {
    const round = roundOf([[pick("Ja"), 2], [emote("25", "Kappa"), 1]]);
    const read = parseRound(stored(round))!;
    expect(read).toEqual(round);
    expect(countWord(read, person(0), pick("ja"), NOW)).toBe(false);
    expect(countWord(read, person(2), pick("ja"), NOW)).toBe(true);
    expect(roundView(read, settings(), [])).toEqual({ persons: 3, rows: [{ label: "Ja", emote_id: null, n: 3 }] });
    expect(parseRound(stored(startRound()))).toEqual(startRound());
  });

  it("is a copy", () => {
    const raw = roundOf([[pick("ja"), 1]]);
    const read = parseRound(raw)!;
    countWord(read, person(5), pick("ja"), NOW);
    expect(raw.words.ja!.n).toBe(1);
    expect(raw.persons).not.toHaveProperty(person(5));
  });

  const good = { v: 1, persons: { a: ["ja"] }, words: { ja: { n: 1, label: "Ja", emote_id: null, first_at: NOW } }, capped: false };
  const word = (patch: Record<string, unknown>) => ({ ...good, words: { ja: { ...good.words.ja, ...patch } } });
  it("has this form", () => { expect(parseRound(good)).toEqual(good); });

  it.each<[string, unknown]>([
    ["nothing", null], ["a missing value", undefined], ["a text", JSON.stringify(good)], ["a list", [good]], ["an empty object", {}],
    ["another version", { ...good, v: 2 }], ["no version", { ...good, v: undefined }], ["no capped", { ...good, capped: undefined }],
    ["persons as a list", { ...good, persons: [] }], ["words as a list", { ...good, words: [] }],
    ["a person without a list", { ...good, persons: { a: "ja" } }], ["a word of a person that is no text", { ...good, persons: { a: [1] } }],
    ["a word that is no object", { ...good, words: { ja: 1 } }], ["a number of zero", word({ n: 0 })], ["a broken number", word({ n: 1.5 })],
    ["a number as text", word({ n: "1" })], ["no label", word({ label: undefined })], ["an empty label", word({ label: "" })],
    ["an emote id that cannot be sent", word({ emote_id: "../x" })], ["no emote id", word({ emote_id: undefined })],
    ["no time", word({ first_at: null })]
  ])("is refused: %s", (_, raw) => { expect(parseRound(raw)).toBeNull(); });
});
