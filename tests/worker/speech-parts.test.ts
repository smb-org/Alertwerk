import { describe, expect, it } from "vitest";
import type { AlertSpeechInput } from "../../src/shared/speech";
import { alertSpeechParts, alertSpeechTexts } from "../../src/shared/speech-parts";
import type { AlertDocument, VoiceOrder, VoicePosition } from "../../src/shared/types";

const none = { type: "none" as const, delay_ms: 0, duration_ms: 0 };

function doc(main: string | null, tts: Partial<AlertDocument["tts"]> = {}): AlertDocument {
  return {
    v: 2, volume: 0.8, sound_media_id: null, ai: { enabled: false, prompt: "" },
    tts: { enabled: true, provider: "google", voice: "de-DE-Neural2-B", read_user_text: true, ...tts },
    duration: { mode: "fixed", min_ms: 4_000, max_ms: 4_000 },
    layers: main === null ? [] : [{ id: "main", name: "Text", type: "text", x: 0, y: 0, w: 50, h: 20, z: 0, opacity: 1,
      states: ["normal"], enter: none, exit: none, text: main, role: "main", font: "Schibsted Grotesk", weight: 700,
      size_pct: 8, color: "#ffffff", stroke: null, shadow: null, align: "center", valign: "middle", max_lines: 2, bg: null }]
  };
}

const order = (announcement: VoicePosition, message: VoicePosition): VoiceOrder => ({ announcement, message });
const afterAfter = order("after", "after");
/** Nr. 4, 7 und 8: Die Nachricht kommt vor der Ansage. */
const messageFirst = [order("with", "before"), order("after", "before"), order("after", "with")];

function speech(main: string | null, message: string | null, options: Partial<AlertSpeechInput> = {}, at = afterAfter) {
  return alertSpeechParts({ doc: doc(main), placeholders: { name: "Testperson", message, args: "Argument" },
    phrase: "folgt jetzt", neutral: false, aiText: null, textOverride: null, readUserText: null, blockTerms: [],
    ...options }, at);
}

function spoken(...args: Parameters<typeof speech>) {
  const result = speech(...args);
  if (!result?.ok) throw new Error("Es wird nichts gesprochen");
  return result;
}

const bytes = (value: string) => new TextEncoder().encode(value).byteLength;

describe("alertSpeechParts", () => {
  describe("Ansage und Nachricht", () => {
    it("nimmt die Nachricht aus der Vorlage und spricht sie danach", () => {
      expect(speech("{name} schreibt: {message}", "Hallo")).toEqual({ ok: true,
        parts: [{ at: "after", text: "Testperson schreibt: Hallo" }], text: "Testperson schreibt: Hallo", last_at: "after" });
      expect(spoken("{name} {args} da", "Hallo").text).toBe("Testperson da Hallo");
    });

    it("spricht bei einer Vorlage nur aus der Nachricht nur die Nachricht", () => {
      expect(spoken("{message}", "Hallo", {}, order("with", "after")).parts).toEqual([{ at: "after", text: "Hallo" }]);
    });

    it("spricht einen Befehl aus der Vorlage nur einmal", () => {
      const say = (main: string, message: string, command: string, args: string, at = afterAfter) =>
        spoken(main, message, { placeholders: { message, command, args } }, at);
      expect(say("{command}", "!sr song", "!sr", "song").text).toBe("!sr song");
      expect(say("{command}", "!sr song", "!sr", "song", order("before", "after")).parts)
        .toEqual([{ at: "before", text: "!sr" }, { at: "after", text: "song" }]);
      expect(say("{command}", "!sr", "!sr", "").parts).toEqual([{ at: "after", text: "!sr" }]);
      // Die Ansage nimmt Nachricht und Zusatz aus der Vorlage, also kommt nur der Rest dazu.
      expect(say("{command} {args}", "!sr song", "!sr", "song").text).toBe("!sr song");
      expect(say("{command} {message}", "!sr song", "!sr", "song").text).toBe("!sr song");
      // Ohne erkannten Befehl und ohne {command} spricht wie bisher die ganze Nachricht.
      expect(say("Neu {command}", "Moin", "", "").text).toBe("Neu Moin");
      expect(say("Neu", "!sr song", "!sr", "song").text).toBe("Neu !sr song");
    });

    it("lässt den Befehl nicht weg, wenn ihn erst die Kürzung aus der Ansage nimmt", () => {
      const say = (main: string, name: string, at = afterAfter) =>
        spoken(main, "!sr hi", { placeholders: { name, message: "!sr hi", command: "!sr", args: "hi" } }, at);
      // 399 Bytes in einem Wort: Die Bytegrenze streicht es samt Befehl, für die Nachricht bleibt Platz.
      expect(say("ja {name}{command}", "€".repeat(133)).text).toBe("ja !sr hi");
      expect(say("ja {name}{command}", "€".repeat(133), order("before", "after")).parts)
        .toEqual([{ at: "before", text: "ja" }, { at: "after", text: "!sr hi" }]);
      // Die Zeichengrenze schneidet mitten durch den Befehl: Der Rest allein steht nicht für ihn.
      expect(say("{name} {command}", "a".repeat(197)).text).not.toContain("hi");
      // Übersteht der Befehl die Kürzung, folgt weiter nur der Rest.
      expect(say("{command} {name}", "€".repeat(133)).text).toBe("!sr hi");
    });

    it("wählt die Vorlage in der heutigen Rangfolge", () => {
      const withText = doc("Haupttext", { text: "Gesprochen" });
      expect(spoken("Haupttext", null).text).toBe("Haupttext");
      expect(spoken(null, null, { doc: withText }).text).toBe("Gesprochen");
      expect(spoken(null, null, { doc: withText, textOverride: "Regel" }).text).toBe("Regel");
      expect(spoken(null, null, { doc: withText, textOverride: "Regel", aiText: "KI" }).text).toBe("KI");
    });

    it("spricht den KI-Text wörtlich als Ansage", () => {
      expect(spoken("Haupttext", "Hallo", { aiText: "Text mit {message}" }, order("before", "after")).parts)
        .toEqual([{ at: "before", text: "Text mit {message}" }, { at: "after", text: "Hallo" }]);
    });

    it("liest die Nachricht nur, wenn Alert oder Regel es sagen", () => {
      expect(spoken("Ansage {message}", "Hallo", { readUserText: false }).text).toBe("Ansage");
      const silent = doc("Ansage", { read_user_text: false });
      expect(spoken(null, "Hallo", { doc: silent }).text).toBe("Ansage");
      expect(spoken(null, "Hallo", { doc: silent, readUserText: true }).text).toBe("Ansage Hallo");
    });

    it("spricht nicht, wenn auch alertSpeech nicht spricht", () => {
      expect(speech("Ansage", "Hallo", { neutral: true })).toBeNull();
      expect(speech(null, "Hallo", { doc: doc("Ansage", { enabled: false }) })).toBeNull();
      expect(speech(null, "Hallo", { textOverride: "Regel" })).toBeNull();
    });
  });

  describe("Kürzung", () => {
    it("spricht die Ansage vollständig und kürzt die Nachricht (K8)", () => {
      const { text } = spoken("{message}, sagt {name}", "a".repeat(200));
      expect(text).toBe(`, sagt Testperson ${"a".repeat(182)}`);
      expect(text).toHaveLength(200);
    });

    it("lässt die Nachricht weg, wenn die Ansage das Budget füllt", () => {
      for (const length of [199, 200, 250]) {
        expect(spoken("b".repeat(length), "Hallo").text).toBe("b".repeat(Math.min(length, 200)));
      }
      expect(spoken("b".repeat(198), "Hallo").text).toBe(`${"b".repeat(198)} H`);
    });

    it("kürzt an der Bytegrenze zwischen Wörtern und zerschneidet kein Zeichen", () => {
      const word = "😀".repeat(10);
      const words = (count: number) => Array(count).fill(word).join(" ");
      expect(spoken("Ansage", words(12)).text).toBe(`Ansage ${words(9)}`);
      expect(spoken(words(12), null).text).toBe(words(9));
      // Nach der Ansage bleiben 31 Bytes: „Hallo“ passt, das Wort aus Emojis nicht mehr.
      const { text } = spoken(words(12), `Hallo ${word}`);
      expect(text).toBe(`${words(9)} Hallo`);
      expect(bytes(text)).toBeLessThanOrEqual(400);
    });

    it("zählt das Leerzeichen zwischen den Teilen bei den Bytes mit", () => {
      const euros = "€".repeat(130);
      const message = `${euros} abc`;
      expect(bytes("Ansage") + bytes(message)).toBe(400);
      expect(spoken("Ansage", message).text).toBe(`Ansage ${euros}`);
      expect(spoken("Ansag", message).text).toBe(`Ansag ${message}`);
    });

    it("bleibt stumm, wenn von der Ansage nach der Kürzung nichts übrig ist", () => {
      expect(speech("😀".repeat(101), "Hallo")).toEqual({ ok: false, reason: "policy" });
      expect(speech("Haupttext", "Hallo", { aiText: "あ".repeat(134) })).toEqual({ ok: false, reason: "policy" });
      expect(spoken("あ".repeat(133), null).text).toBe("あ".repeat(133));
    });
  });

  describe("Prüfung (K10)", () => {
    const blockTerms = ["foo bar"];

    it("streicht nur die Nachricht, wenn sie durchfällt", () => {
      expect(speech("Ansage", "ganz böse", { blockTerms: ["böse"] })).toEqual({ ok: true,
        parts: [{ at: "after", text: "Ansage" }], text: "Ansage", last_at: "after" });
      expect(spoken("Ansage", "schau auf example.com").text).toBe("Ansage");
    });

    it("meldet den Verstoß, wenn nach der durchgefallenen Nachricht nichts zu sagen bleibt", () => {
      for (const at of [afterAfter, ...messageFirst]) {
        expect(speech("{message}", "böse", { blockTerms: ["böse"] }, at)).toEqual({ ok: false, reason: "policy" });
      }
      expect(speech("{message}", "schau auf example.com")).toEqual({ ok: false, reason: "policy" });
    });

    it("streicht die Nachricht bei einem Sperrbegriff über der Naht", () => {
      expect(spoken("Das ist foo", "bar und mehr", { blockTerms }).text).toBe("Das ist foo");
      for (const at of messageFirst) {
        expect(spoken("bar", "foo", { blockTerms }, at).parts).toEqual([{ at: at.announcement, text: "bar" }]);
        expect(spoken("foo", "bar", { blockTerms }, at).text).toBe("bar foo");
      }
    });

    it("bleibt stumm, wenn die Ansage durchfällt", () => {
      expect(speech("ganz böse", "Hallo", { blockTerms: ["böse"] })).toEqual({ ok: false, reason: "policy" });
      expect(speech("Besuche example.com", "Hallo")).toEqual({ ok: false, reason: "policy" });
    });

    it("hat bei leerer Ansage und leerer Nachricht nichts zu sagen", () => {
      expect(speech("{message}", null)).toEqual({ ok: true, parts: [], text: "", last_at: "after" });
      expect(speech("{message}", "  ")).toEqual({ ok: true, parts: [], text: "", last_at: "after" });
    });

    it("sieht über der Naht keine Domain", () => {
      expect(spoken("Danke.", "Hallo").text).toBe("Danke. Hallo");
      for (const at of messageFirst) expect(spoken("Hallo", "Danke.", {}, at).text).toBe("Danke. Hallo");
    });
  });

  describe("Trennung", () => {
    const A = "Ansage";
    const N = "Nachricht";
    it.each<[number, VoicePosition, VoicePosition, Array<[VoicePosition, string]>, VoicePosition]>([
      [2, "before", "with", [["before", A], ["with", N]], "with"],
      [3, "before", "after", [["before", A], ["after", N]], "after"],
      [4, "with", "before", [["before", N], ["with", A]], "with"],
      [6, "with", "after", [["with", A], ["after", N]], "after"],
      [7, "after", "before", [["before", N], ["after", A]], "after"],
      [8, "after", "with", [["with", N], ["after", A]], "after"],
      [9, "after", "after", [["after", `${A} ${N}`]], "after"]
    ])("Nr. %i: Ansage %s, Nachricht %s", (_number, announcement, message, parts, lastAt) => {
      const at = order(announcement, message);
      expect(speech(A, N, {}, at)).toEqual({ ok: true, parts: parts.map(([position, text]) => ({ at: position, text })),
        text: parts.map(([, text]) => text).join(" "), last_at: lastAt });
      const only = { ok: true, parts: [{ at: announcement, text: A }], text: A };
      // Die Stelle einer leeren Nachricht bleibt möglich, die einer nicht vorgelesenen nicht.
      expect(speech(A, null, {}, at)).toEqual({ ...only, last_at: lastAt });
      expect(speech(A, N, { readUserText: false }, at)).toEqual({ ...only, last_at: announcement });
    });

    it("beginnt auch mit einer gekürzten Nachricht, wenn sie vorn steht", () => {
      for (const at of messageFirst) {
        expect(spoken("Ansage", "a".repeat(200), {}, at).text).toBe(`${"a".repeat(193)} Ansage`);
      }
    });
  });
});

describe("alertSpeechTexts", () => {
  const texts = (at: VoiceOrder, message: string | null = "Hallo", options: Partial<AlertSpeechInput> = {}) =>
    alertSpeechTexts({ doc: doc("{name} schreibt: {message}"), placeholders: { name: "Testperson", message, args: "" },
      phrase: "folgt jetzt", neutral: false, aiText: null, textOverride: null, readUserText: null, blockTerms: [], ...options }, at);
  const announcement = (at: VoicePosition) => ({ kind: "announcement", at, text: "Testperson schreibt:" });
  const message = (at: VoicePosition) => ({ kind: "message", at, text: "Hallo" });

  it("nennt beide Texte auch an derselben Stelle einzeln", () => {
    expect(texts(afterAfter)).toEqual({ ok: true, texts: [announcement("after"), message("after")],
      text: "Testperson schreibt: Hallo", last_at: "after" });
  });

  it("folgt der Abspielreihenfolge und lässt weg, was nicht gesprochen wird", () => {
    expect(texts(order("after", "before"))).toMatchObject({ texts: [message("before"), announcement("after")], last_at: "after" });
    expect(texts(order("with", "after"), null)).toMatchObject({ texts: [announcement("with")], last_at: "after" });
    expect(texts(order("with", "after"), "Hallo", { readUserText: false })).toMatchObject({ texts: [announcement("with")], last_at: "with" });
    expect(texts(order("with", "after"), "Pfui", { blockTerms: ["pfui"] })).toMatchObject({ texts: [announcement("with")] });
    expect(texts(afterAfter, "Hallo", { neutral: true })).toBeNull();
    expect(texts(afterAfter, "Hallo", { blockTerms: ["schreibt"] })).toEqual({ ok: false, reason: "policy" });
  });
});
