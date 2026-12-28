import { describe, expect, it } from "vitest";
import { countWord, hasCounted, parseRound, roundView, startRound, type HotWordsRound } from "../../src/channel/widgets/hot-words-round";
import { HOT_WORDS_LIMITS, pickHotWord, defaultHotWordsSettings, type HotWordPick, type HotWordsSettings } from "../../src/shared/hot-words";

const settings = (patch: Partial<HotWordsSettings> = {}): HotWordsSettings => ({ ...defaultHotWordsSettings(), ...patch });
const EVERY_WORD = settings({ min_persons: 1, entries: 10 });

const pick = (text: string): HotWordPick => pickHotWord({ text, fragments: [{ type: "text", text }] }, new Set())!;
const plain = (key: string): HotWordPick => ({ key, label: key, emote_id: null });
const emote = (id: string, label: string): HotWordPick =>
  pickHotWord({ text: label, fragments: [{ type: "emote", text: label, emote: { id } }] }, new Set())!;
const person = (index: number): string => `person-${String(index)}`;

/** A round in which `votes[word]` persons wrote the word, one word after the other. */
function roundOf(votes: Array<[HotWordPick, number]>): HotWordsRound {
  const round = startRound();
  for (const [word, count] of votes) {
    for (let index = 0; index < count; index += 1) expect(countWord(round, person(index), word)).toBe(true);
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
    expect(["Ja", "ja!", "JA"].map((text) => countWord(round, person(0), pick(text)))).toEqual([true, false, false]);
    expect(round.words.ja).toEqual({ id: 0, n: 1, label: "Ja", emote_id: null });
    expect(countWord(round, person(1), pick("JA"))).toBe(true);
    expect(countWord(round, person(0), pick("nein"))).toBe(true);
    expect(roundView(round, EVERY_WORD, [])).toEqual({ persons: 2,
      rows: [{ label: "Ja", emote_id: null, n: 2 }, { label: "nein", emote_id: null, n: 1 }] });
  });

  it("counts emotes and words apart", () => {
    const round = roundOf([[emote("25", "Kappa"), 2], [pick("Kappa"), 1], [pick("e:25"), 1], [pick("e25"), 1]]);
    expect(roundView(round, EVERY_WORD, []).rows).toEqual([{ label: "Kappa", emote_id: "25", n: 2 },
      { label: "Kappa", emote_id: null, n: 1 }, { label: "e:25", emote_id: null, n: 1 }, { label: "e25", emote_id: null, n: 1 }]);
  });

  it("takes names that every object has for words and persons like any other", () => {
    const names = ["__proto__", "constructor", "toString", "hasOwnProperty"];
    const round = startRound();
    for (const name of names) {
      for (const id of ["__proto__", "constructor"]) expect(countWord(round, id, plain(name))).toBe(true);
      expect(countWord(round, "constructor", plain(name))).toBe(false);
    }
    for (const read of [round, parseRound(stored(round))!]) {
      expect(roundView(read, settings(), [])).toEqual({ persons: 2, rows: names.map((label) => ({ label, emote_id: null, n: 2 })) });
      expect(countWord(read, "__proto__", plain("__proto__"))).toBe(false);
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

  it("keeps that order for the words of one person", () => {
    const round = startRound();
    for (const text of ["zebra", "3", "1"]) countWord(round, person(0), pick(text));
    countWord(round, person(0), pick("2"));
    expect(labels(round)).toEqual(["zebra", "3", "1", "2"]);
    expect(labels(parseRound(stored(round))!)).toEqual(["zebra", "3", "1", "2"]);
  });

  it("has at most as many rows as wanted, but counts every person of the round", () => {
    const round = startRound();
    for (let index = 0; index < 12; index += 1) countWord(round, person(index), plain(`wort${String(index)}`));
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

  it("finds a blocked term in a word that was counted with marks", () => {
    const round = roundOf([[pick("n\u0332a\u0332z\u0332i\u0332"), 2], [pick("j\u0332a"), 1]]);
    expect(labels(round)).toEqual(["n\u0332a\u0332z\u0332i\u0332", "j\u0332a"]);
    expect(labels(round, EVERY_WORD, ["nazi"])).toEqual(["j\u0332a"]);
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
    for (let index = 1; index < HOT_WORDS_LIMITS.persons; index += 1) countWord(round, person(index), pick("ja"));
    expect(round.capped).toBe(false);
    expect(countWord(round, person(3000), pick("ja"))).toBe(true);
    expect(countWord(round, person(1), pick("ja"))).toBe(false);
    expect(round.capped).toBe(false);
    expect(countWord(round, person(3001), pick("ja"))).toBe(false);
    expect(round.capped).toBe(true);
    expect(countWord(round, person(1), pick("nein"))).toBe(true);
    expect(roundView(round, EVERY_WORD, [])).toMatchObject({ persons: 3000, rows: [{ n: 3000 }, { n: 1 }] });
  });

  it("the eleventh word of a person does not count, even if others wrote it", () => {
    const round = startRound();
    countWord(round, person(1), plain("wort10"));
    for (let index = 0; index < 9; index += 1) countWord(round, person(0), plain(`wort${String(index)}`));
    expect(round.capped).toBe(false);
    expect(countWord(round, person(0), plain("wort9"))).toBe(true);
    for (const word of ["wort10", "neu"]) expect(countWord(round, person(0), plain(word))).toBe(false);
    // One person who writes a lot is no reason for a notice.
    expect(round.capped).toBe(false);
    expect(round.words.wort10!.n).toBe(1);
    expect(countWord(round, person(2), plain("wort10"))).toBe(true);
  });

  /** As many words as there is room for, `wort0` first: every one has two persons, only those named by `singles` have one. */
  function fullRound(...singles: number[]): HotWordsRound {
    const round = startRound();
    for (let index = 0; index < HOT_WORDS_LIMITS.words; index += 1) {
      for (const side of singles.includes(index) ? ["a"] : ["a", "b"]) {
        expect(countWord(round, `${side}${String(Math.floor(index / 5))}`, plain(`wort${String(index)}`))).toBe(true);
      }
    }
    expect(Object.keys(round.words)).toHaveLength(HOT_WORDS_LIMITS.words);
    expect(round.capped).toBe(false);
    return round;
  }

  it("word 501 takes the place of the oldest word that only one person wrote", () => {
    const round = fullRound(7, 8, 300);
    expect(countWord(round, "neu", plain("wort501"))).toBe(true);
    expect(round.words.wort501).toEqual({ id: 500, n: 1, label: "wort501", emote_id: null });
    expect(round.words).not.toHaveProperty("wort7");
    // Older, but with two persons, or with one, but newer.
    for (const word of ["wort0", "wort6", "wort8", "wort300"]) expect(round.words).toHaveProperty(word);
    expect(Object.keys(round.words)).toHaveLength(HOT_WORDS_LIMITS.words);
    expect(round.capped).toBe(true);
    // Whoever wrote the word that is gone still takes part.
    expect(roundView(round, EVERY_WORD, []).persons).toBe(201);
  });

  it("word 501 does not count if every word has two persons, and its person is not one of the round, but known words go on", () => {
    const round = fullRound();
    const { persons } = roundView(round, EVERY_WORD, []);
    const { words, next } = structuredClone(round);
    expect(countWord(round, "neu", plain("wort501"))).toBe(false);
    expect(round.capped).toBe(true);
    expect(round).toMatchObject({ words, next });
    expect(roundView(round, EVERY_WORD, []).persons).toBe(persons);
    expect(countWord(round, "neu", plain("wort7"))).toBe(true);
    expect(round.words.wort7!.n).toBe(3);
  });

  it("a word that lost its place is a new one if its person writes it again", () => {
    const round = fullRound(0, 1);
    countWord(round, "neu", plain("wort501"));
    expect(hasCounted(round, "a0", "wort0")).toBe(false);
    const others = structuredClone(round.words);
    expect(countWord(round, "a0", plain("wort0"))).toBe(true);
    expect(round.words.wort0).toEqual({ id: 501, n: 1, label: "wort0", emote_id: null });
    expect(hasCounted(round, "a0", "wort0")).toBe(true);
    expect(countWord(round, "a0", plain("wort0"))).toBe(false);
    // Again the oldest with one person made room, nothing else has changed.
    delete others.wort1;
    expect(round.words).toEqual({ ...others, wort0: round.words.wort0 });
    // Its old number still takes one of the ten places.
    expect(round.persons.a0).toEqual([0, 1, 2, 3, 4, 501]);
  });

  it("a word that lost its place still is one of the ten of its person, and a vote that is refused drops nothing", () => {
    const round = fullRound(0, 1, 2);
    for (let index = 10; index < 15; index += 1) expect(countWord(round, "a0", plain(`wort${String(index)}`))).toBe(true);
    countWord(round, "neu", plain("wort501"));
    expect(round.words).not.toHaveProperty("wort0");
    const before = structuredClone(round);
    for (const word of ["wort0", "wort502", "wort20"]) expect(countWord(round, "a0", plain(word))).toBe(false);
    expect(round).toEqual(before);
  });

  it("person 3001 with a new word drops nothing", () => {
    const round = fullRound(0);
    for (let index = Object.keys(round.persons).length; index < HOT_WORDS_LIMITS.persons; index += 1) {
      countWord(round, person(index), plain("wort5"));
    }
    expect(round.capped).toBe(false);
    const before = structuredClone(round);
    expect(countWord(round, "neu", plain("wort501"))).toBe(false);
    expect(round).toEqual({ ...before, capped: true });
  });

  it("words with the same number stay in the order in which they were counted first, also after one is gone", () => {
    const round = fullRound(0, 1);
    for (const id of ["neu", "auch"]) countWord(round, id, plain("wort501"));
    const last = HOT_WORDS_LIMITS.words - 1;
    for (const read of [round, parseRound(stored(round))!]) {
      // `wort0` is gone, and the word that came for it does not get its place in the order.
      expect(labels(read, settings({ min_persons: 1, entries: HOT_WORDS_LIMITS.words }))).toEqual(
        [...Array.from({ length: last - 1 }, (_, index) => `wort${String(index + 2)}`), "wort501", "wort1"]);
    }
  });
});

describe("a stored round", () => {
  it("goes on where it was", () => {
    const round = roundOf([[pick("Ja"), 2], [emote("25", "Kappa"), 1]]);
    const read = parseRound(stored(round))!;
    expect(read).toEqual(round);
    expect(countWord(read, person(0), pick("ja"))).toBe(false);
    expect(countWord(read, person(2), pick("ja"))).toBe(true);
    expect(roundView(read, settings(), [])).toEqual({ persons: 3, rows: [{ label: "Ja", emote_id: null, n: 3 }] });
    expect(parseRound(stored(startRound()))).toEqual(startRound());
  });

  it("is a copy", () => {
    const raw = roundOf([[pick("ja"), 1]]);
    const read = parseRound(raw)!;
    countWord(read, person(5), pick("ja"));
    expect(raw.words.ja!.n).toBe(1);
    expect(raw.persons).not.toHaveProperty(person(5));
  });

  it("goes on where it was after words have lost their place", () => {
    const round = startRound();
    for (let index = 0; index < HOT_WORDS_LIMITS.words + 3; index += 1) {
      expect(countWord(round, person(Math.floor(index / 5)), plain(`wort${String(index)}`))).toBe(true);
    }
    const read = parseRound(stored(round))!;
    expect(read).toEqual(round);
    expect(Object.keys(read.words)).toHaveLength(HOT_WORDS_LIMITS.words);
    // The numbers of the first three words are still with their person, and nobody gets them again.
    expect(read.persons[person(0)]).toEqual([0, 1, 2, 3, 4]);
    expect(countWord(read, "neu", plain("wort0"))).toBe(true);
    expect(read.words.wort0!.id).toBe(HOT_WORDS_LIMITS.words + 3);
    expect(hasCounted(read, person(0), "wort0")).toBe(false);
  });

  it("stays below half a megabyte, whatever the words are", () => {
    const round = startRound();
    const words = Array.from({ length: HOT_WORDS_LIMITS.words }, (_, index) =>
      plain("字".repeat(HOT_WORDS_LIMITS.wordLength - 1) + String.fromCodePoint(0x4e00 + index)));
    for (let index = 0; index < HOT_WORDS_LIMITS.persons; index += 1) {
      for (let vote = 0; vote < HOT_WORDS_LIMITS.wordsPerPerson; vote += 1) {
        // As long as an id of Twitch gets.
        expect(countWord(round, String(index).padStart(10, "0"), words[(index + vote * 50) % words.length]!)).toBe(true);
      }
    }
    // As after many words that lost their place: every number has as many digits as it can get.
    const most = HOT_WORDS_LIMITS.persons * HOT_WORDS_LIMITS.wordsPerPerson - 1;
    for (const [id, numbers] of Object.entries(round.persons)) round.persons[id] = numbers.map((number) => most - number);
    round.next = most + 1;
    expect(parseRound(round)).toEqual(round);
    expect(new TextEncoder().encode(JSON.stringify(round)).length).toBeLessThan(512 * 1024);
  });

  const good = { v: 1, next: 2, persons: { a: [1] }, words: { ja: { id: 1, n: 1, label: "Ja", emote_id: null } }, capped: false };
  const word = (patch: Record<string, unknown>) => ({ ...good, words: { ja: { ...good.words.ja, ...patch } } });
  const other = { id: 0, n: 1, label: "Nein", emote_id: null };
  it("has this form", () => {
    expect(parseRound(good)).toEqual(good);
    // A number that belongs to no word any more is fine.
    const stale = { ...good, persons: { a: [0, 1], b: [] }, words: { ...good.words } };
    expect(parseRound(stale)).toEqual(stale);
    expect(parseRound({ ...good, words: { ...good.words, nein: other } })).not.toBeNull();
  });

  it.each<[string, unknown]>([
    ["nothing", null], ["a missing value", undefined], ["a text", JSON.stringify(good)], ["a list", [good]], ["an empty object", {}],
    ["another version", { ...good, v: 2 }], ["no version", { ...good, v: undefined }], ["no capped", { ...good, capped: undefined }],
    ["persons as a list", { ...good, persons: [] }], ["words as a list", { ...good, words: [] }],
    ["a person without a list", { ...good, persons: { a: "ja" } }], ["a word of a person that is no number", { ...good, persons: { a: ["ja"] } }],
    ["a broken number of a person", { ...good, persons: { a: [0.5] } }], ["a negative number of a person", { ...good, persons: { a: [-1] } }],
    ["a number of a person that was never given", { ...good, persons: { a: [2] } }],
    ["a word that is no object", { ...good, words: { ja: 1 } }], ["a number of zero", word({ n: 0 })], ["a broken number", word({ n: 1.5 })],
    ["a number as text", word({ n: "1" })], ["no label", word({ label: undefined })], ["an empty label", word({ label: "" })],
    ["an emote id that cannot be sent", word({ emote_id: "../x" })], ["no emote id", word({ emote_id: undefined })],
    ["no id", word({ id: undefined })], ["an id as text", word({ id: "1" })], ["a broken id", word({ id: 0.5 })],
    ["a negative id", word({ id: -1 })], ["an id that was never given", word({ id: 2 })],
    ["an id twice", { ...good, words: { ...good.words, nein: { ...other, id: 1 } } }],
    ["no next id", { ...good, next: undefined }], ["a negative next id", { ...good, next: -1, persons: {}, words: {} }],
    ["a broken next id", { ...good, next: 2.5 }], ["a next id that is too large", { ...good, next: 2 ** 53 }],
    ["the form with times", { v: 1, persons: { a: ["ja"] }, words: { ja: { n: 1, label: "Ja", emote_id: null, first_at: 1 } }, capped: false }]
  ])("is refused: %s", (_, raw) => { expect(parseRound(raw)).toBeNull(); });
});
