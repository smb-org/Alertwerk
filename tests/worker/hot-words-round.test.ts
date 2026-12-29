import { describe, expect, it } from "vitest";
import {
  countWord as countVote, hasCounted, isRemoved, parseRound, removeWord, roundView, startRound, withdrawPerson, withdrawVote,
  type HotWordsRound
} from "../../src/channel/widgets/hot-words-round";
import { HOT_WORDS_LIMITS, pickHotWord, defaultHotWordsSettings, type HotWordPick, type HotWordsSettings } from "../../src/shared/hot-words";

const settings = (patch: Partial<HotWordsSettings> = {}): HotWordsSettings => ({ ...defaultHotWordsSettings(), ...patch });
const EVERY_WORD = settings({ min_persons: 1, entries: 10 });

const pick = (text: string): HotWordPick => pickHotWord({ text, fragments: [{ type: "text", text }] }, new Set())!;
const plain = (key: string): HotWordPick => ({ key, label: key, emote_id: null });
const emote = (id: string, label: string): HotWordPick =>
  pickHotWord({ text: label, fragments: [{ type: "emote", text: label, emote: { id } }] }, new Set())!;
const seventv = (id: string, label: string, animated = false): HotWordPick =>
  pickHotWord({ text: label, fragments: [{ type: "text", text: label }] }, new Set(), () => ({ id, animated }))!;
/** For tests in which it does not matter which message it was. */
const countWord = (round: HotWordsRound, userId: string, word: HotWordPick, messageId: string = crypto.randomUUID()): boolean =>
  countVote(round, userId, word, messageId);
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
/** The numbers of the words that a person has been counted for. */
const numbersOf = (round: HotWordsRound, userId: string): number[] => round.persons[userId]!.map(([id]) => id);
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

  it("counts an emote of 7TV apart from both, and shows whether it is animated", () => {
    const round = roundOf([[seventv("25", "Kappa", true), 3], [emote("25", "Kappa"), 2], [pick("Kappa"), 1]]);
    const rows = [{ label: "Kappa", emote_id: null, seventv: { id: "25", animated: true }, n: 3 }, { label: "Kappa", emote_id: "25", n: 2 },
      { label: "Kappa", emote_id: null, n: 1 }];
    for (const read of [round, parseRound(stored(round))!]) expect(roundView(read, EVERY_WORD, []).rows).toEqual(rows);
    removeWord(round, pick("kappa"));
    expect(roundView(round, EVERY_WORD, []).rows).toEqual([]);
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
    expect(numbersOf(round, "a0")).toEqual([0, 1, 2, 3, 4, 501]);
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

/** Every vote of a word that is still there is one of its `n`, and nobody is in the round without a vote. */
function expectConsistent(round: HotWordsRound): void {
  const votes = Object.values(round.persons).flat().map(([id]) => id);
  for (const { id, n } of Object.values(round.words)) expect(votes.filter((vote) => vote === id)).toHaveLength(n);
  for (const own of Object.values(round.persons)) expect(own).not.toEqual([]);
  expect(parseRound(stored(round))).toEqual(round);
}

describe("a vote that is taken back", () => {
  it("is the one of this message and this person, and a word without a vote is gone", () => {
    const round = startRound();
    countWord(round, person(0), pick("ja"), "m1");
    expect(countWord(round, person(0), pick("ja"), "m2")).toBe(false);
    countWord(round, person(0), pick("nein"), "m3");
    countWord(round, person(1), pick("ja"), "m4");
    // The second message did not count, and the first one is not of the other person.
    for (const [who, message] of [[person(0), "m2"], [person(1), "m1"], ["niemand", "m1"], ["__proto__", "m1"]] as const) {
      expect(withdrawVote(round, who, message)).toBe(false);
    }
    expect(withdrawVote(round, person(0), "m1")).toBe(true);
    expect(withdrawVote(round, person(0), "m1")).toBe(false);
    expect(roundView(round, EVERY_WORD, [])).toMatchObject({ persons: 2, rows: [{ label: "ja", n: 1 }, { label: "nein", n: 1 }] });
    expect(withdrawVote(round, person(0), "m3")).toBe(true);
    expect(roundView(round, EVERY_WORD, [])).toMatchObject({ persons: 1, rows: [{ label: "ja", n: 1 }] });
    expect(round.words).not.toHaveProperty("nein");
    expectConsistent(round);
  });

  it("can be given again, for a word that is a new one if nobody else wrote it", () => {
    const round = roundOf([[pick("ja"), 2], [pick("nein"), 1]]);
    withdrawPerson(round, person(0));
    expect(countWord(round, person(0), pick("nein"))).toBe(true);
    expect(round.words.nein).toMatchObject({ id: 2, n: 1 });
    expect(countWord(round, person(0), pick("ja"))).toBe(true);
    expect(round.words.ja).toMatchObject({ id: 0, n: 2 });
    expectConsistent(round);
  });

  it("is the only one of its message, also if that reads as another word when it is delivered again", () => {
    const round = startRound();
    expect(countWord(round, person(0), plain("catjam"), "m1")).toBe(true);
    expect(countWord(round, person(0), seventv("a1", "catJAM"), "m1")).toBe(false);
    expect(countWord(round, person(1), plain("catjam"), "m1")).toBe(true);
    expectConsistent(round);
  });

  it("does not stand in the way of another one of a message without an id", () => {
    const round = startRound();
    for (const word of ["ja", "nein"]) expect(countWord(round, person(0), plain(word), "")).toBe(true);
  });

  it("is found after the round was stored", () => {
    const round = startRound();
    const id = crypto.randomUUID();
    countWord(round, person(0), pick("ja"), id);
    expect(JSON.stringify(round)).not.toContain(id);
    const read = parseRound(stored(round))!;
    expect(withdrawVote(read, person(0), id)).toBe(true);
    expect(read).toEqual({ ...startRound(), next: 1 });
  });

  it("of a word that lost its place touches no other word, not even the same one with a new number", () => {
    const round = startRound();
    countWord(round, person(0), plain("alt"), "m1");
    countWord(round, person(0), plain("ja"), "m2");
    // As if it had lost its place and somebody else had written it again.
    delete round.words.alt;
    countWord(round, person(1), plain("alt"), "m3");
    const words = structuredClone(round.words);
    expect(withdrawVote(round, person(0), "m1")).toBe(true);
    expect(round.words).toEqual(words);
    expect(numbersOf(round, person(0))).toEqual([1]);
    expectConsistent(round);
  });

  it("makes room among the ten words of its person, and among the persons", () => {
    const round = startRound();
    for (let index = 0; index < 10; index += 1) countWord(round, person(0), plain(`wort${String(index)}`), `m${String(index)}`);
    expect(countWord(round, person(0), plain("neu"))).toBe(false);
    withdrawVote(round, person(0), "m4");
    expect(countWord(round, person(0), plain("neu"))).toBe(true);
    expect(countWord(round, person(0), plain("noch eins"))).toBe(false);

    for (let index = 1; index < HOT_WORDS_LIMITS.persons; index += 1) countWord(round, person(index), plain("ja"));
    expect(countWord(round, "neu", plain("ja"))).toBe(false);
    expect(withdrawPerson(round, person(5))).toBe(true);
    expect(countWord(round, "neu", plain("ja"))).toBe(true);
    expectConsistent(round);
  });

  it("leaves a word of one person, which then can lose its place to a new one", () => {
    const round = startRound();
    for (let index = 0; index < HOT_WORDS_LIMITS.words; index += 1) {
      for (const side of ["a", "b"]) countWord(round, `${side}${String(Math.floor(index / 5))}`, plain(`wort${String(index)}`), String(index));
    }
    expect(countWord(round, "neu", plain("wort501"))).toBe(false);
    withdrawVote(round, "a1", "7");
    expect(countWord(round, "neu", plain("wort501"))).toBe(true);
    expect(round.words).not.toHaveProperty("wort7");
    expect(Object.keys(round.words)).toHaveLength(HOT_WORDS_LIMITS.words);
    // The other one who wrote it: the vote goes, and nothing else changes.
    const words = structuredClone(round.words);
    expect(withdrawVote(round, "b1", "7")).toBe(true);
    expect(round.words).toEqual(words);
    expectConsistent(round);
  });

  it("takes all of a person with it, and nobody else", () => {
    const round = roundOf([[pick("ja"), 3], [pick("nein"), 1], [emote("25", "Kappa"), 2]]);
    expect(withdrawPerson(round, person(0))).toBe(true);
    expect(roundView(round, EVERY_WORD, [])).toEqual({ persons: 2,
      rows: [{ label: "ja", emote_id: null, n: 2 }, { label: "Kappa", emote_id: "25", n: 1 }] });
    for (const who of [person(0), "niemand", "__proto__"]) expect(withdrawPerson(round, who)).toBe(false);
    expectConsistent(round);
  });
});

describe("a word that is removed", () => {
  it("is gone with its votes and does not come back, the others stay", () => {
    const round = roundOf([[pick("Blöd"), 3], [pick("ja"), 2]]);
    removeWord(round, pick("BLÖD"));
    expect(roundView(round, EVERY_WORD, [])).toEqual({ persons: 2, rows: [{ label: "ja", emote_id: null, n: 2 }] });
    for (const who of [person(0), "neu"]) expect(countWord(round, who, pick("blöd!"))).toBe(false);
    expect(round.persons).not.toHaveProperty("neu");
    for (const read of [round, parseRound(stored(round))!]) expect(isRemoved(read, pick("Blöd"))).toBe(true);
    expect(isRemoved(startRound(), pick("Blöd"))).toBe(false);
    expectConsistent(round);
  });

  it("can be one that nobody has written yet", () => {
    const round = startRound();
    removeWord(round, pick("blöd"));
    expect(round).toEqual({ ...startRound(), removed: ["blöd"] });
    expect(countWord(round, person(0), pick("Blöd"))).toBe(false);
    expect(countWord(round, person(0), pick("blöder"))).toBe(true);
  });

  it.each<[string, HotWordPick]>([["its name", pick("kappa")], ["itself", emote("25", "Kappa")]])(
    "takes the emote and the word along if it is named by %s", (_, named) => {
      const [picture, word] = [emote("25", "Kappa"), pick("KAPPA")];
      const round = roundOf([[picture, 2], [word, 1], [emote("26", "Keepo"), 1]]);
      removeWord(round, named);
      expect(labels(round)).toEqual(["Keepo"]);
      for (const again of [picture, word]) expect(countWord(round, "neu", again)).toBe(false);
      expectConsistent(round);
    });

  it("is an emoji in every skin tone", () => {
    const round = roundOf([[pick("👍🏿"), 1]]);
    removeWord(round, pick("👍🏻"));
    expect(labels(round)).toEqual([]);
    expect(countWord(round, person(0), pick("👍"))).toBe(false);
  });

  it("is forgotten first if there are more than fifty", () => {
    const round = startRound();
    for (let index = 0; index <= HOT_WORDS_LIMITS.removed; index += 1) removeWord(round, plain(`wort${String(index)}`));
    // The same once more takes no room.
    removeWord(round, plain("wort50"));
    expect(round.removed).toHaveLength(HOT_WORDS_LIMITS.removed);
    expect(countWord(round, person(0), plain("wort0"))).toBe(true);
    for (const word of ["wort1", "wort50"]) expect(countWord(round, person(0), plain(word))).toBe(false);
  });
});

describe("a round with answers", () => {
  const ANSWERS = [pick("3"), pick("und"), emote("25", "Kappa")];
  const rowsOf = (round: HotWordsRound, using = settings()): Array<[string, number]> =>
    roundView(round, using, []).rows.map(({ label, n }) => [label, n]);

  it("shows all of them from the beginning, as they were typed, whatever the settings are", () => {
    const round = startRound(ANSWERS);
    expect(roundView(round, settings({ min_persons: 10, entries: 3 }), [])).toEqual({ persons: 0, fixed: true, rows: [
      { label: "3", emote_id: null, n: 0 }, { label: "und", emote_id: null, n: 0 }, { label: "Kappa", emote_id: "25", n: 0 }] });
    const ten = startRound(Array.from({ length: 10 }, (_, index) => plain(`wort${String(index)}`)));
    expect(rowsOf(ten, settings({ entries: 3 }))).toHaveLength(10);
    expectConsistent(round);
  });

  it("counts nothing else, and sorts by votes, then as they were typed", () => {
    const round = startRound(ANSWERS);
    expect(countWord(round, person(0), pick("4"))).toBe(false);
    expect(round).toEqual(startRound(ANSWERS));
    countWord(round, person(0), ANSWERS[2]!);
    expect(rowsOf(round)).toEqual([["Kappa", 1], ["3", 0], ["und", 0]]);
    countWord(round, person(0), ANSWERS[1]!);
    expect(countWord(round, person(0), ANSWERS[1]!)).toBe(false);
    for (const read of [round, parseRound(stored(round))!]) expect(rowsOf(read)).toEqual([["und", 1], ["Kappa", 1], ["3", 0]]);
    expect(roundView(round, settings(), []).persons).toBe(1);
  });

  it("keeps an answer whose last vote is taken back, in its place", () => {
    const round = startRound(ANSWERS);
    countWord(round, person(0), ANSWERS[1]!, "m1");
    withdrawVote(round, person(0), "m1");
    expect(round).toEqual(startRound(ANSWERS));
    for (const answer of ANSWERS) countWord(round, person(0), answer);
    withdrawPerson(round, person(0));
    expect(round).toEqual(startRound(ANSWERS));
    expect(countWord(round, person(0), ANSWERS[1]!)).toBe(true);
  });

  it("loses an answer that is removed, also the last one", () => {
    const round = startRound(ANSWERS);
    countWord(round, person(0), ANSWERS[2]!);
    removeWord(round, pick("kappa"));
    expect(roundView(round, settings(), [])).toMatchObject({ persons: 0, rows: [{ label: "3" }, { label: "und" }] });
    expect(countWord(round, person(0), ANSWERS[2]!)).toBe(false);
    for (const answer of ANSWERS) removeWord(round, answer);
    expect(roundView(round, settings(), [])).toEqual({ persons: 0, rows: [], fixed: true });
    expect(countWord(round, person(0), pick("neu"))).toBe(false);
    expectConsistent(round);
  });

  it("hides an answer with a blocked term", () => {
    expect(roundView(startRound(ANSWERS), settings(), ["kappa"]).rows.map(({ label }) => label)).toEqual(["3", "und"]);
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
    expect(numbersOf(read, person(0))).toEqual([0, 1, 2, 3, 4]);
    expect(countWord(read, "neu", plain("wort0"))).toBe(true);
    expect(read.words.wort0!.id).toBe(HOT_WORDS_LIMITS.words + 3);
    expect(hasCounted(read, person(0), "wort0")).toBe(false);
  });

  it("stays below a megabyte, whatever the words are", () => {
    const round = startRound();
    // With an emote of 7TV each, which no word has: that is more than there can be.
    const words = Array.from({ length: HOT_WORDS_LIMITS.words }, (_, index): HotWordPick => ({
      ...plain("字".repeat(HOT_WORDS_LIMITS.wordLength - 1) + String.fromCodePoint(0x4e00 + index)),
      seventv: { id: String(index).padStart(64, "x"), animated: false } }));
    for (let index = 0; index < HOT_WORDS_LIMITS.persons; index += 1) {
      for (let vote = 0; vote < HOT_WORDS_LIMITS.wordsPerPerson; vote += 1) {
        // As long as an id of Twitch gets.
        expect(countWord(round, String(index).padStart(10, "0"), words[(index + vote * 50) % words.length]!,
          crypto.randomUUID())).toBe(true);
      }
    }
    // As after many words that lost their place: every number has as many digits as it can get.
    const most = HOT_WORDS_LIMITS.persons * HOT_WORDS_LIMITS.wordsPerPerson - 1;
    for (const [id, votes] of Object.entries(round.persons)) round.persons[id] = votes.map(([number, mark]) => [most - number, mark]);
    round.next = most + 1;
    round.removed = words.slice(0, HOT_WORDS_LIMITS.removed).map(({ key }) => key);
    expect(parseRound(round)).toEqual(round);
    expect(new TextEncoder().encode(JSON.stringify(round)).length).toBeLessThan(1024 * 1024);
  });

  const good = { v: 2, next: 2, persons: { a: [[1, 7]] }, words: { ja: { id: 1, n: 1, label: "Ja", emote_id: null } },
    removed: ["weg"], answers: null, capped: false };
  const word = (patch: Record<string, unknown>) => ({ ...good, words: { ja: { ...good.words.ja, ...patch } } });
  const other = { id: 0, n: 1, label: "Nein", emote_id: null };
  const vote = (value: unknown) => ({ ...good, persons: { a: [value] } });
  const [ja, nein] = [{ key: "ja", label: "Ja", emote_id: null }, { key: "nein", label: "Nein", emote_id: null }];
  const fixed = { ...good, words: { ...good.words, nein: { ...other, n: 0 } }, answers: [ja, nein] };
  it("has this form", () => {
    expect(parseRound(good)).toEqual(good);
    // A number that belongs to no word any more is fine.
    const stale = { ...good, persons: { a: [[0, 0], [1, 2 ** 32 - 1]], b: [] }, words: { ...good.words } };
    expect(parseRound(stale)).toEqual(stale);
    expect(parseRound({ ...good, words: { ...good.words, nein: other } })).not.toBeNull();
    expect(parseRound(fixed)).toEqual(fixed);
    const emotes = { ...fixed, words: { ja: { ...good.words.ja, seventv: { id: "a1", animated: true } } },
      answers: [{ ...ja, seventv: { id: "a1", animated: true } }, nein] };
    expect(parseRound(emotes)).toEqual(emotes);
    // An answer that was removed has no word any more.
    expect(parseRound({ ...fixed, words: good.words })).not.toBeNull();
  });

  it.each<[string, unknown]>([
    ["nothing", null], ["a missing value", undefined], ["a text", JSON.stringify(good)], ["a list", [good]], ["an empty object", {}],
    ["another version", { ...good, v: 3 }], ["the version before", { ...good, v: 1 }], ["no version", { ...good, v: undefined }], ["no capped", { ...good, capped: undefined }],
    ["persons as a list", { ...good, persons: [] }], ["words as a list", { ...good, words: [] }],
    ["a person without a list", { ...good, persons: { a: "ja" } }], ["a word of a person that is no number", { ...good, persons: { a: ["ja"] } }],
    ["a broken number of a person", vote([0.5, 7])], ["a negative number of a person", vote([-1, 7])],
    ["a number of a person that was never given", vote([2, 7])],
    ["a vote without a message", vote([1])], ["a vote that is only a number", vote(1)], ["a vote with something more", vote([1, 7, 7])],
    ["a message as text", vote([1, "7"])], ["a broken message", vote([1, 0.5])], ["a negative message", vote([1, -1])],
    ["a message with more than 32 bits", vote([1, 2 ** 32])],
    ["nothing removed", { ...good, removed: undefined }], ["a removed word that is no text", { ...good, removed: [1] }],
    ["an empty removed word", { ...good, removed: [""] }],
    ["too many removed words", { ...good, removed: Array.from({ length: 51 }, (_, index) => String(index)) }],
    ["no answers and no null", { ...good, answers: undefined }], ["answers as an object", { ...fixed, answers: { ja, nein } }],
    ["only one answer", { ...good, answers: [ja] }],
    ["too many answers", { ...fixed, answers: [ja, nein, ...Array.from({ length: 9 }, (_, index) => ({ ...ja, key: String(index) }))] }],
    ["an answer twice", { ...good, answers: [ja, ja] }], ["an answer that is no object", { ...fixed, answers: [ja, nein, "2"] }],
    ["an answer without a key", { ...fixed, answers: [ja, nein, { ...ja, key: "" }] }],
    ["an answer without a label", { ...fixed, answers: [ja, { ...nein, label: "" }] }],
    ["an answer whose emote cannot be sent", { ...fixed, answers: [ja, { ...nein, emote_id: "../x" }] }],
    ["a word that is no answer", { ...fixed, words: { ...good.words, vielleicht: other } }],
    ["a word that is no object", { ...good, words: { ja: 1 } }], ["a number of zero", word({ n: 0 })], ["a broken number", word({ n: 1.5 })],
    ["a number as text", word({ n: "1" })], ["no label", word({ label: undefined })], ["an empty label", word({ label: "" })],
    ["an emote id that cannot be sent", word({ emote_id: "../x" })], ["no emote id", word({ emote_id: undefined })],
    ["an emote of 7TV without an id", word({ seventv: { animated: true } })], ["an emote of 7TV that is null", word({ seventv: null })],
    ["an id of 7TV that cannot be sent", word({ seventv: { id: "../x", animated: true } })],
    ["an emote of 7TV that may be animated", word({ seventv: { id: "a1" } })],
    ["an answer whose emote of 7TV cannot be sent", { ...fixed, answers: [ja, { ...nein, seventv: { id: "", animated: true } }] }],
    ["no id", word({ id: undefined })], ["an id as text", word({ id: "1" })], ["a broken id", word({ id: 0.5 })],
    ["a negative id", word({ id: -1 })], ["an id that was never given", word({ id: 2 })],
    ["an id twice", { ...good, words: { ...good.words, nein: { ...other, id: 1 } } }],
    ["no next id", { ...good, next: undefined }], ["a negative next id", { ...good, next: -1, persons: {}, words: {} }],
    ["a broken next id", { ...good, next: 2.5 }], ["a next id that is too large", { ...good, next: 2 ** 53 }],
    ["the whole form of the version before", { v: 1, next: 2, persons: { a: [1] }, words: good.words, capped: false }]
  ])("is refused: %s", (_, raw) => { expect(parseRound(raw)).toBeNull(); });
});
