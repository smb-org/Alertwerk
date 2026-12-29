import { describe, expect, it } from "vitest";
import {
  HOT_WORDS_FILLERS, HOT_WORDS_LIMITS, HOT_WORDS_TIMING, matchesHotWordBlockTerms, parseHotWordsCommand, pickHotWord, pickHotWordAnswer
} from "../../src/shared/hot-words";

const FILLERS = new Set(HOT_WORDS_FILLERS);
const text = (value: string) => ({ type: "text", text: value });
const mention = { type: "mention", text: "@Person", mention: { user_id: "9001", user_login: "person", user_name: "Person" } };
const cheermote = { type: "cheermote", text: "Cheer100", cheermote: { prefix: "Cheer", bits: 100, tier: 1 } };
const gif = { type: "gif", text: "hallo", gif: { id: "g1" } };
const emote = (id: unknown, name = "Kappa") => ({ type: "emote", text: name, emote: { id, emote_set_id: "0" } });

const pickOf = (...fragments: unknown[]) =>
  pickHotWord({ text: fragments.map((fragment) => (fragment as { text: string }).text).join(""), fragments }, FILLERS);
const commandOf = (...fragments: unknown[]) =>
  parseHotWordsCommand({ text: fragments.map((fragment) => (fragment as { text: string }).text).join(""), fragments });
const word = (key: string, label: string) => ({ key, label, emote_id: null });

describe("the word of a message", () => {
  it.each([
    ["Ja!!", "ja", "Ja"], ["2", "2", "2"], ["Größe", "größe", "Größe"], ["geht's", "geht's", "geht's"],
    ["e-sport", "e-sport", "e-sport"], ["NEIN", "nein", "NEIN"], ["(„Vielleicht“)…", "vielleicht", "Vielleicht"],
    ["1.", "1", "1"], ["#1", "1", "1"], ["<3", "<3", "<3"], ["ja^^", "ja", "ja"], ["ja nein", "ja", "ja"],
    ["ich nehme die 2", "nehme", "nehme"], ["Der, und: toll", "toll", "toll"], ["- ja", "ja", "ja"], ["b", "b", "b"],
    ["https://alertwerk.test/x toll", "toll", "toll"], ["(alertwerk.test) toll", "toll", "toll"],
    [`${"x".repeat(26)} ok`, "ok", "ok"], ["x".repeat(25), "x".repeat(25), "x".repeat(25)],
    ["ä".repeat(25), "ä".repeat(25), "ä".repeat(25)], [`ok${"!".repeat(40)}`, "ok", "ok"],
    ["constructor", "constructor", "constructor"], ["__proto__", "proto", "proto"]
  ])("%s", (message, key, label) => {
    expect(pickOf(text(message))).toEqual(word(key, label));
  });

  it.each(["", "   ", "ich der und", "!ja", "/ja", ".ja", "...", "?!", "=)", "https://alertwerk.test", "x".repeat(26)])(
    "does not exist in: %s", (message) => {
      expect(pickOf(text(message))).toBeNull();
    });

  it.each([":D", ":3", ";P", "=D", ":-P", ":x", ";-)", ":)", "\uff1a\uff24", ":\u200bD"])("is not the smiley %s, but may follow it", (smiley) => {
    expect(pickOf(text(smiley))).toBeNull();
    expect(pickOf(text(`${smiley} ja`))).toEqual(word("ja", "ja"));
  });

  it.each([["xD", "xd", "xD"], ["<3", "<3", "<3"], ["+2", "+2", "+2"], ["-2", "2", "2"], [":Da", "da", "Da"], ["D:", "d", "D"]])(
    "is still made of %s", (message, key, label) => {
      expect(pickOf(text(message))).toEqual(word(key, label));
    });

  it("is looked for in the first ten candidates only", () => {
    expect(pickOf(text(`${"und ".repeat(9)}ja`))).toEqual(word("ja", "ja"));
    for (const fillers of [10, 11]) expect(pickOf(text(`${"und ".repeat(fillers)}ja`))).toBeNull();
    expect(pickOf(...Array.from({ length: 10 }, () => text("und ")), emote("25"))).toBeNull();
  });

  it("is never what the caller passes as a filler", () => {
    expect(pickHotWord({ text: "Toll 😂 ja", fragments: [text("Toll 😂 ja")] }, new Set(["toll", "😂"]))).toEqual(word("ja", "ja"));
    expect(pickHotWord({ text: "der", fragments: [text("der")] }, new Set())).toEqual(word("der", "der"));
  });

  it("does not run into the next fragment", () => {
    expect(pickOf(text("ja"), mention, text("nein"))).toEqual(word("ja", "ja"));
  });
});

describe("fragments that are no text", () => {
  it("a mention, a cheermote and a gif are skipped", () => {
    expect(pickOf(mention, text(" nein"))).toEqual(word("nein", "nein"));
    expect(pickOf(cheermote, gif, text(" toll"))).toEqual(word("toll", "toll"));
    expect(pickOf(mention, cheermote, gif)).toBeNull();
  });

  it("an emote is a word with the key of its id", () => {
    expect(pickOf(emote("25"), text(" ja"))).toEqual({ key: "emote 25", label: "Kappa", emote_id: "25" });
    expect(pickOf(text("der "), emote("emotesv2_1a", "Hi"))).toEqual({ key: "emote emotesv2_1a", label: "Hi", emote_id: "emotesv2_1a" });
    expect(pickOf(emote("25", "🙂".repeat(40)))!.label).toBe("🙂".repeat(25));
  });

  it("an emote whose id cannot be sent is the word of its name", () => {
    for (const id of [undefined, 25, "", "a/b", "../x", "x".repeat(65)]) expect(pickOf(emote(id)), String(id)).toEqual(word("kappa", "Kappa"));
    expect(pickOf({ type: "emote", text: "Kappa" })).toEqual(word("kappa", "Kappa"));
  });

  it("a text never gets the key of an emote", () => {
    const emoteKey = pickOf(emote("25"))!.key;
    // Whatever is typed is in the key as it is, so that no two words share one.
    for (const [typed, key] of [["e:25", "e:25"], ["E:25", "e:25"], ["e25", "e25"], ["e:e:25", "e:e:25"], ["emote:25", "emote:25"]] as const) {
      expect(pickOf(text(typed))).toEqual(word(key, typed));
      expect(key).not.toBe(emoteKey);
    }
    // A space is what a text cannot have in its key, not even one that only comes with NFKC.
    for (const space of [" ", "\u00a0", "\u2003", "\u3000", "\u00a8", "\u00af", "\u2017", "\u037a", "\u200b \u200b"]) {
      expect(pickOf(text(`emote${space}25`))?.key, JSON.stringify(space)).not.toMatch(/\s/u);
    }
  });

  it("an emote is no filler, whatever is one", () => {
    const fillers = new Set(["25", "e:25", "e25", "kappa"]);
    expect(pickHotWord({ text: "Kappa", fragments: [emote("25")] }, fillers)).toMatchObject({ emote_id: "25" });
    expect(pickHotWord({ text: "e:25 ja", fragments: [text("e:25 ja")] }, fillers)).toEqual(word("ja", "ja"));
  });

  it("broken fragments are skipped", () => {
    const fragments = [null, 5, "nein", {}, { type: "text" }, { type: "text", text: 5 }, { type: "neu", text: "nein" }, text("ja")];
    expect(pickHotWord({ text: "ja", fragments }, FILLERS)).toEqual(word("ja", "ja"));
  });
});

describe("Unicode", () => {
  it.each([
    ["composed and decomposed umlauts", ["Größe", "Gro\u0308ße"], "größe", "Größe"],
    ["full width and circled digits", ["1", "\uff11", "\u2460", "1\ufe0f\u20e3"], "1", "1"],
    ["every apostrophe", ["geht's", "geht\u2019s", "geht\u00b4s", "geht`s"], "geht's", "geht's"],
    ["invisible characters", ["ja", "\u200bj\u200da\u2060", "j\u00ada", "ja\ufe0f", "\u202eja", "ja\u{e0000}", "ja\u034f", "\u3164ja\u2800"], "ja", "ja"],
    ["emoji next to a word", ["ja", "ja😂", "😂😂ja", "ja❤️", "👍🏽ja", "🇩🇪ja"], "ja", "ja"]
  ])("%s make no other word", (_, messages, key, label) => {
    for (const message of messages) expect(pickOf(text(message)), JSON.stringify(message)).toEqual(word(key, label));
  });

  it.each([
    "evil\u034f.com", "evil.\ufe0fcom", "evil.c\u034fom", "www\ufe0f.evil.c\ufe0fom", "evil\u2800.com", "evil.\u3164com", "e\u200bvil.co\u{e0000}m",
    "\uff45\uff56\uff49\uff4c\uff0e\uff43\uff4f\uff4d", "evil\u3002com", "evil\uff61com", "evil\u2024com", "www\u3002evil", "\u24d4vil.com",
    "evil.c\u0332om", "evil\u0332.com", "evil.\u0332com", "w\u0336ww.evil", "h\u0332ttps://evil",
    "(evil\u034f.com)", "😂evil.\ufe0fcom!!", "https\u034f://evil", "evil.<com"
  ])("a link stays one, however it is disguised: %j", (link) => {
    expect(pickOf(text(link))).toBeNull();
    expect(pickOf(text(`${link} ja`))).toEqual(word("ja", "ja"));
  });

  it("an invisible character does not split a letter from its dots", () => {
    expect(pickOf(text("Gro\u034f\u0308ße"))).toEqual(word("größe", "Größe"));
  });

  it("a mark that is not part of a letter stays, and makes another word", () => {
    expect(pickOf(text("J\u0332a"))).toEqual(word("j\u0332a", "J\u0332a"));
  });

  it("a word is too long, too, if only its key is", () => {
    // The small letter for \u0130 has two characters.
    expect(pickOf(text("\u0130".repeat(12)))).toEqual(word("i\u0307".repeat(12), "\u0130".repeat(12)));
    for (const count of [13, 25]) expect(pickOf(text(`${"\u0130".repeat(count)} ja`))).toEqual(word("ja", "ja"));
  });

  it("invisible characters alone are no word", () => {
    for (const message of ["\u200b", "\u3164", "\u2800", "\u{e0000}", "\ufe0f", "\u200d", "\u0301", "\ud83d"]) {
      expect(pickOf(text(message)), JSON.stringify(message)).toBeNull();
      expect(pickOf(text(`${message} ja`)), JSON.stringify(message)).toEqual(word("ja", "ja"));
    }
  });

  it.each([
    ["😂", "😂"], ["😂😂😂", "😂"], ["(😂🎉", "😂"], ["🇩🇪🇦🇹", "🇩🇪"], ["👨‍👩‍👧‍👦👍", "👨‍👩‍👧‍👦"],
    ["\u{1f3f4}\u{e0067}\u{e0062}\u{e0065}\u{e006e}\u{e0067}\u{e007f}!", "\u{1f3f4}\u{e0067}\u{e0062}\u{e0065}\u{e006e}\u{e0067}\u{e007f}"]
  ])("of %s the first whole emoji counts", (message, emoji) => {
    expect(pickOf(text(message))).toEqual(word(emoji, emoji));
  });

  it("an emoji is the same word in every skin tone and with or without a variation selector", () => {
    expect(["👍", "👍🏻", "👍🏿"].map((message) => pickOf(text(message)))).toEqual([word("👍", "👍"), word("👍", "👍🏻"), word("👍", "👍🏿")]);
    expect(["\u2764", "\u2764\ufe0f"].map((message) => pickOf(text(message))!.key)).toEqual(["\u2764", "\u2764"]);
  });
});

describe("a blocked term", () => {
  it.each([
    ["geht's", "geht\u2019s"], ["Geht\u2019s", "geht's"], ["geht\u00b4s", "geht`s"], ["geht's", " GEHT\u2018S "], ["blödmann", "blo\u0308d"],
    ["blöd", "bl\u034föd"], ["\u2764", "\u2764\ufe0f"], ["\u2764\ufe0f", "\u2764"], ["\uff22löd", "blöd"]
  ])("is found in %j as %j", (message, term) => {
    expect(matchesHotWordBlockTerms(pickOf(text(message))!.label, ["anderes", term])).toBe(true);
  });

  it("is not found if it is another word or nothing that can be seen", () => {
    expect(matchesHotWordBlockTerms("geht's", ["gehts", "", " ", "\u034f"])).toBe(false);
    expect(matchesHotWordBlockTerms("ja", [])).toBe(false);
  });

  const NAZI = "n\u0332a\u0332z\u0332i\u0332";
  it.each([
    ["marks in the word", NAZI, "nazi"], ["marks in the term", "nazi", NAZI], ["marks in both", NAZI, "na\u0336zi"],
    ["a mark that hides behind something invisible", "na\u034f\u0332zi", "nazi"], ["a mark around the letter", "na\u20ddzi", "nazi"],
    ["a word in Devanagari", "\u0939\u093f\u0928\u094d\u0926\u0940", "\u0939\u093f\u0928\u094d\u0926\u0940"]
  ])("is found with %s", (_, message, term) => {
    expect(matchesHotWordBlockTerms(pickOf(text(message))!.label, [term])).toBe(true);
  });

  it.each([["İstanbul", "istanbul"], ["istanbul", "İstanbul"], ["I\u0307stanbul", "istanbul"], ["nİe", "nie"], ["NİE", "nie"],
    ["nie", "Nİe"], ["i\u0307stanbul", "İstanbul"]])("is found in %j as %j, although the dot is a mark in small letters only", (message, term) => {
    expect(matchesHotWordBlockTerms(pickOf(text(message))!.label, [term])).toBe(true);
  });

  it("is not found in a word with another letter, and marks alone are no term", () => {
    for (const message of ["möse", "MÖSE", "mo\u0308se", "mo\u0332\u0308se"]) {
      expect(matchesHotWordBlockTerms(pickOf(text(message))!.label, ["mose"]), JSON.stringify(message)).toBe(false);
      expect(matchesHotWordBlockTerms(pickOf(text(message))!.label, ["möse"]), JSON.stringify(message)).toBe(true);
    }
    for (const term of ["\u0332", "\u0308\u0332", "\u200b\u0301"]) {
      expect(matchesHotWordBlockTerms(NAZI, [term]), JSON.stringify(term)).toBe(false);
    }
  });
});

describe("a long text", () => {
  it("is read in a time that grows with its length only", () => {
    // The clock stands still in here. With time that grows with the square of the length this would not come to an end.
    for (const long of ["!".repeat(200_000), "😂".repeat(100_000)]) expect(pickOf(text(`x${long}x ja`))).toEqual(word("ja", "ja"));
  });
});

describe("the default fillers", () => {
  it("have no answer in them", () => {
    for (const answer of ["ja", "nein", "yes", "no", "vielleicht"]) expect(HOT_WORDS_FILLERS).not.toContain(answer);
    for (const filler of HOT_WORDS_FILLERS) {
      expect(filler).not.toMatch(/\p{N}/u);
      expect(filler.length, filler).toBeGreaterThan(1);
    }
  });

  it("are about 80 different words that each match themselves", () => {
    expect(FILLERS.size).toBe(HOT_WORDS_FILLERS.length);
    expect(Math.abs(FILLERS.size - 80)).toBeLessThanOrEqual(10);
    for (const filler of ["der", "ich", "und", "the", "is", "äh"]) expect(HOT_WORDS_FILLERS).toContain(filler);
    for (const filler of HOT_WORDS_FILLERS) {
      expect(pickHotWord({ text: filler, fragments: [text(filler)] }, new Set())).toEqual(word(filler, filler));
    }
  });
});

describe("the command", () => {
  it.each([
    ["!hotwords", "toggle"], ["!HotWords", "toggle"], ["  !hotwords  ", "toggle"], ["!hotwords \u{e0000}", "toggle"],
    ["!hotwords stop", "stop"], ["!HOTWORDS   Stop ", "stop"], ["!hotwords stop \u{e0000}", "stop"],
    ["!hotwords 1 2 3", "answers"], ["!hotwords weg x", "remove"], ["!hotwords stop jetzt", null], ["!hotwordsx", null],
    ["hotwords", null], ["! hotwords", null], ["ja !hotwords", null], ["", null]
  ])("%j is %s", (message, command) => {
    expect(commandOf(text(message))?.type ?? null).toBe(command);
  });

  it("is known without fragments if it needs none", () => {
    expect(parseHotWordsCommand({ text: "!hotwords", fragments: [] })).toEqual({ type: "toggle" });
    expect(parseHotWordsCommand({ text: "!hotwords stop", fragments: [] })).toEqual({ type: "stop" });
    for (const addition of ["weg ja", "ja nein"]) expect(parseHotWordsCommand({ text: `!hotwords ${addition}`, fragments: [] })).toBeNull();
  });
});

describe("the command that removes a word", () => {
  const KAPPA = { key: "emote 25", label: "Kappa", emote_id: "25" };

  it("names one word as it would be counted, also a filler", () => {
    for (const message of ["!HotWords  WEG  Blöd \u{e0000}", "\u3164 \uff01hotwords weg Blöd", `!hotwords weg Blöd${"!".repeat(22)}`]) {
      expect(commandOf(text(message)), message).toEqual({ type: "remove", word: word("blöd", "Blöd") });
    }
    // An emote could have that name.
    expect(commandOf(text("!hotwords weg Blöd!"))).toEqual({ type: "remove", word: word("blöd", "Blöd"), typed: "blöd!" });
    expect(commandOf(text("!hotwords weg und"))).toEqual({ type: "remove", word: word("und", "und") });
    for (const name of ["weg", "stop", "2"]) expect(commandOf(text(`!hotwords weg ${name}`))).toEqual({ type: "remove", word: word(name, name) });
  });

  it("names an emote", () => {
    expect(commandOf(text("!hotwords weg "), emote("25"))).toEqual({ type: "remove", word: KAPPA });
    expect(commandOf(text("!hotwords weg "), emote("25"), text(" \u{e0000}"))).toEqual({ type: "remove", word: KAPPA });
  });

  it("is none without a word, with more than one, or with something that is no word", () => {
    for (const message of ["!hotwords weg", "!hotwords weg \u{e0000}", "!hotwords weg ja nein", "!hotwords weg ja ja", "!hotwords weg ...",
      "!hotwords weg :D", "!hotwords weg: ja", `!hotwords weg ${"x".repeat(26)}`, "!hotwords weg alertwerk.test"]) {
      expect(commandOf(text(message)), message).toBeNull();
    }
    expect(commandOf(text("!hotwords weg "), emote("25"), text(" ja"))).toBeNull();
    for (const other of [mention, cheermote, gif]) {
      expect(commandOf(text("!hotwords weg "), other)).toBeNull();
      expect(commandOf(text("!hotwords weg ja "), other)).toBeNull();
    }
  });
});

describe("the command with answers", () => {
  const answersOf = (...fragments: unknown[]): string[] | null => {
    const command = commandOf(...fragments);
    return command?.type === "answers" ? command.answers.map(({ label }) => label) : null;
  };
  const numbers = (count: number) => Array.from({ length: count }, (_, index) => String(index + 1));

  it.each([
    ["1 2 3", ["1", "2", "3"]], ["1, 2, 3", ["1", "2", "3"]], ["Ja NEIN", ["Ja", "NEIN"]], ["1 1 2", ["1", "2"]], ["Ja ja nein", ["Ja", "nein"]],
    ["ja nein \u{e0000}", ["ja", "nein"]], ["ich du", ["ich", "du"]], ["weiter stop", ["weiter", "stop"]], ["ja weg", ["ja", "weg"]],
    ["👍 👎", ["👍", "👎"]], [numbers(10).join(" "), numbers(10)], [`${numbers(10).join(" ")} 1`, numbers(10)]
  ])("takes %j", (addition, answers) => {
    expect(answersOf(text(`!hotwords ${addition}`))).toEqual(answers);
  });

  it.each(["1", "stpo", "an", "1 1", "1,2,3", numbers(11).join(" "), "stop 2", "stop! 2", "STOP ja nein", "weg 1 2", "weg, 2", "ja \u{e0000}",
    "ja https://alertwerk.test", "ja alertwerk.test nein", `ja nein ${"x".repeat(26)}`, "ja nein :D", "ja - nein"])(
    "does not take %j", (addition) => {
      expect(commandOf(text(`!hotwords ${addition}`))).toBeNull();
    });

  it("reads no further than the first answer that is too many", () => {
    const unread = { type: "text", get text(): string { throw new Error("read"); } };
    const command = (addition: string) =>
      parseHotWordsCommand({ text: `!hotwords ${addition}`, fragments: [text(`!hotwords ${addition}`), unread] });
    expect(command(Array.from({ length: 50_000 }, (_, index) => `w${String(index)}`).join(" "))).toBeNull();
    expect(() => command(numbers(10).join(" "))).toThrow("read");
    // The same few answers again and again are not too many.
    expect(answersOf(text(`!hotwords ${"ja nein ".repeat(25_000)}`))).toEqual(["ja", "nein"]);
  });

  it("takes emotes, but nothing else that is no text", () => {
    expect(commandOf(text("!hotwords "), emote("25"), text(" nein"))).toEqual({ type: "answers",
      answers: [{ key: "emote 25", label: "Kappa", emote_id: "25" }, word("nein", "nein")] });
    expect(answersOf(text("!hotwords "), emote("25"), text(" "), emote("26", "Keepo"))).toEqual(["Kappa", "Keepo"]);
    // The same answer, whichever is first.
    expect(answersOf(text("!hotwords "), emote("25"), text(" kappa"))).toBeNull();
    expect(answersOf(text("!hotwords kappa "), emote("25"), text(" ja"))).toEqual(["kappa", "ja"]);
    for (const other of [mention, cheermote, gif, { type: "neu", text: "vielleicht" }]) {
      expect(commandOf(text("!hotwords ja nein "), other)).toBeNull();
    }
  });
});

describe("the answer of a message", () => {
  const ANSWERS = [word("2", "2"), word("ich", "ich"), { key: "emote 25", label: "Kappa", emote_id: "25" }, word("keepo", "Keepo")];
  const answerOf = (...fragments: unknown[]) =>
    pickHotWordAnswer({ text: fragments.map((fragment) => (fragment as { text: string }).text).join(""), fragments }, ANSWERS)?.key ?? null;

  it("is the first word that is one, wherever it is", () => {
    for (const message of ["2", "nehme 2!", "die 2, nicht ich", `${"und ".repeat(30)}2`]) expect(answerOf(text(message)), message).toBe("2");
    expect(answerOf(text("ICH nehme 2"))).toBe("ich");
    expect(answerOf(mention, text(" 2"))).toBe("2");
    for (const message of ["", "3", "22", "nein danke", ":2", "!2", "/me 2"]) expect(answerOf(text(message)), message).toBeNull();
  });

  it("is the same as an emote and as the word of its name", () => {
    expect(answerOf(emote("25"))).toBe("emote 25");
    expect(answerOf(text("na kappa"))).toBe("emote 25");
    expect(answerOf(text("na "), emote("26", "Keepo"))).toBe("keepo");
    expect(answerOf(emote("27", "PogChamp"))).toBeNull();
  });
});

describe("a hidden prefix of a command", () => {
  it.each(["\u034f!drop", "\ufe0f!drop", "\u3164 /drop", "\u2800.drop", "\u{e0000}\uff01drop"])("%j counts for nothing", (message) => {
    expect(pickOf(text(message))).toBeNull();
  });

  it.each(["!hotwords", "\u034f!hotwords", "\u3164 !hotwords", "\uff01hotwords stop", "\u200b!hot\u034fwords\ufe0f stop"])(
    "what is the command never counts as a word: %j", (message) => {
      expect(commandOf(text(message))).not.toBeNull();
      expect(pickOf(text(message))).toBeNull();
    });
});

describe("an emote of 7TV", () => {
  const EMOTES = new Map([["catJAM", { id: "a1", animated: true }], ["D:", { id: "a2", animated: false }], [":tf:", { id: "a3", animated: false }],
    ["(7TV)", { id: "a4", animated: true }], ["Kappa", { id: "a5", animated: false }], ["und", { id: "a6", animated: false }],
    ["!join", { id: "a7", animated: false }], ["\u034f", { id: "a8", animated: false }], ["x".repeat(30), { id: "a9", animated: false }],
    ["25", { id: "25", animated: false }], ["stop", { id: "b1", animated: false }], ["weg", { id: "b2", animated: false }]]);
  const lookup = (name: string) => EMOTES.get(name);
  const messageOf = (...fragments: unknown[]) =>
    ({ text: fragments.map((fragment) => (fragment as { text: string }).text).join(""), fragments });
  const pickWith = (...fragments: unknown[]) => pickHotWord(messageOf(...fragments), FILLERS, lookup);
  const seventv = (name: string, label = name) =>
    ({ key: `7tv ${EMOTES.get(name)!.id}`, label, emote_id: null, seventv: EMOTES.get(name)! });

  it.each([["catJAM", "catJAM"], ["D:", "D:"], ["der :tf: ja", ":tf:"], ["\u3000(7TV)\u2003ja", "(7TV)"], ["und", "und"]])(
    "is found in %j as it was typed", (message, name) => {
      expect(pickWith(text(message))).toEqual(seventv(name));
    });

  it.each([["catjam", "catjam", "catjam"], ["catJAM!", "catjam", "catJAM"], ["d:", "d", "d"], ["(D:)", "d", "D"], ["Und nein", "nein", "nein"],
    ["cat\u200bJAM", "catjam", "catJAM"]])("is not what %j means", (message, key, label) => {
    expect(pickWith(text(message))).toEqual(word(key, label));
  });

  it("gives way to an emote of Twitch with the same name", () => {
    expect(pickWith(emote("25"), text(" catJAM"))).toEqual({ key: "emote 25", label: "Kappa", emote_id: "25" });
    expect(pickWith(text("Kappa"))).toEqual(seventv("Kappa"));
  });

  it("never has the key of a word or of an emote of Twitch, not even with the same id", () => {
    const keys = [pickWith(text("25"))!.key, pickOf(text("25"))!.key, pickOf(emote("25"))!.key, pickOf(text("7tv\u00a025"))!.key];
    expect(new Set(keys).size).toBe(4);
  });

  it("has a label that can be shown", () => {
    expect(pickWith(text("x".repeat(30)))!.label).toBe("x".repeat(HOT_WORDS_LIMITS.wordLength));
    expect(pickWith(text("\u034f"))!.label).toBe("a8");
  });

  it("does not count in a command", () => {
    for (const message of ["!join", "!drop catJAM", "/me catJAM"]) expect(pickWith(text(message)), message).toBeNull();
  });

  it("splits a text into the same words as before", () => {
    for (const message of ["geht\u00b4s", "\u00a8 ja", "a\u00a8b", "\u2003ja\u3000nein", "\ufeffja", "\u00a0\uff11\u2028"]) {
      expect(pickWith(text(message)), JSON.stringify(message)).toEqual(pickOf(text(message)));
    }
  });

  it("is what `weg` names, and can be an answer", () => {
    const command = (...fragments: unknown[]) => parseHotWordsCommand(messageOf(...fragments), lookup);
    expect(command(text("!hotwords weg D:"))).toEqual({ type: "remove", word: seventv("D:") });
    expect(command(text("!hotwords weg weg"))).toEqual({ type: "remove", word: seventv("weg") });
    expect(command(text("!hotwords weg D: ja"))).toBeNull();
    expect(command(text("!hotwords catJAM D: 2"))).toEqual({ type: "answers", answers: [seventv("catJAM"), seventv("D:"), word("2", "2")] });
    // The first word stays reserved, whatever it is called there.
    expect(command(text("!hotwords stop"))).toEqual({ type: "stop" });
    for (const message of ["!hotwords stop 2", "!hotwords weg 1 2"]) expect(command(text(message)), message).toBeNull();
  });

  it("is the same answer as the word of its name", () => {
    const answerOf = (answers: ReturnType<typeof word>[], message: string) => pickHotWordAnswer(messageOf(text(message)), answers, lookup)?.key;
    expect(answerOf([seventv("catJAM"), word("2", "2")], "na catjam")).toBe("7tv a1");
    expect(answerOf([word("catjam", "catjam"), word("2", "2")], "na catJAM")).toBe("catjam");
    expect(answerOf([seventv("D:"), word("2", "2")], "oh D: 2")).toBe("7tv a2");
  });

  it("is an answer in capital or small letters, before the word that is left without its punctuation", () => {
    const answerOf = (answers: ReturnType<typeof word>[], message: string, using?: typeof lookup) =>
      pickHotWordAnswer(messageOf(text(message)), answers, using)?.key;
    // Also if the set has lost it since.
    for (const using of [lookup, undefined]) {
      for (const message of ["d:", "oh D: 2", "d\u200b:"]) expect(answerOf([word("d", "d"), seventv("D:"), word("2", "2")], message, using)).toBe("7tv a2");
      expect(answerOf([seventv("D:"), word("d", "d")], "d", using)).toBe("d");
      expect(answerOf([seventv(":tf:"), word("2", "2")], ":TF:", using)).toBe("7tv a3");
    }
    expect(answerOf([seventv("D:"), word("2", "2")], "d", lookup)).toBeUndefined();
    const command = (message: string) => parseHotWordsCommand(messageOf(text(message)), lookup);
    expect(command("!hotwords D: d:")).toBeNull();
    expect(command("!hotwords D: d: d")).toEqual({ type: "answers", answers: [seventv("D:"), word("d", "d")] });
  });

  it("is what `weg` names in capital or small letters if it was counted, also if the set has lost it since", () => {
    const smiley = { key: "7tv c1", label: ":D", emote_id: null, seventv: { id: "c1", animated: false } };
    const counted = [word("d", "d"), seventv("D:"), seventv(":tf:"), smiley];
    const removed = (name: string, using?: typeof lookup) =>
      parseHotWordsCommand(messageOf(text(`!hotwords weg ${name}`)), using, () => counted);
    for (const using of [lookup, undefined]) {
      for (const name of ["D:", "d:"]) expect(removed(name, using)).toEqual({ type: "remove", word: seventv("D:", name) });
      expect(removed(":TF:", using)).toEqual({ type: "remove", word: seventv(":tf:", ":TF:") });
      // Without the emote this is no word at all.
      expect(removed(":d", using)).toEqual({ type: "remove", word: { ...smiley, label: ":d" } });
      expect(removed("d", using)).toEqual({ type: "remove", word: word("d", "d") });
      expect(removed("d: ja", using)).toBeNull();
    }
    // The answers of a new round have nothing to do with the round before.
    expect(parseHotWordsCommand(messageOf(text("!hotwords d: 2")), lookup, () => counted))
      .toEqual({ type: "answers", answers: [word("d", "d"), word("2", "2")] });
  });
});

it("limits and times are those of the spec", () => {
  expect(HOT_WORDS_LIMITS).toEqual({ persons: 3000, wordsPerPerson: 10, words: 500, wordLength: 25, candidates: 10, removed: 50,
    answers: 10 });
  expect(HOT_WORDS_TIMING).toEqual({ sendMs: 1000, saveMs: 5000, toggleLockMs: 3000 });
});
