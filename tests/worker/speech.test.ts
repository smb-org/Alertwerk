import { describe, expect, it } from "vitest";
import { alertSpeech, speakPolicy, type AlertSpeechInput } from "../../src/shared/speech";
import type { AlertDocument } from "../../src/shared/types";

const none = { type: "none" as const, delay_ms: 0, duration_ms: 0 };

function doc(options: { tts?: Partial<AlertDocument["tts"]>; main?: string | null } = {}): AlertDocument {
  const main = options.main === undefined ? "Haupttext {name}" : options.main;
  return {
    v: 2, volume: 0.8, sound_media_id: null, ai: { enabled: false, prompt: "" },
    tts: { enabled: true, provider: "google", voice: "de-DE-Neural2-B", read_user_text: false, ...options.tts },
    duration: { mode: "fixed", min_ms: 4_000, max_ms: 4_000 },
    layers: main === null ? [] : [{ id: "main", name: "Text", type: "text", x: 0, y: 0, w: 50, h: 20, z: 0, opacity: 1,
      states: ["normal"], enter: none, exit: none, text: main, role: "main", font: "Schibsted Grotesk", weight: 700,
      size_pct: 8, color: "#ffffff", stroke: null, shadow: null, align: "center", valign: "middle", max_lines: 2, bg: null }]
  };
}

function speech(input: Partial<AlertSpeechInput> = {}) {
  return alertSpeech({ doc: doc(), placeholders: { name: "Ada" }, phrase: "folgt jetzt", neutral: false, aiText: null,
    textOverride: null, readUserText: null, blockTerms: [], ...input });
}

describe("alertSpeech", () => {
  it("takes the AI text, the text of the rule, the spoken text and the main text in this order", () => {
    const spoken = doc({ tts: { text: "Gesprochen {name}" } });
    expect(speech()).toEqual({ ok: true, text: "Haupttext Ada" });
    expect(speech({ doc: spoken })).toEqual({ ok: true, text: "Gesprochen Ada" });
    expect(speech({ doc: spoken, textOverride: "Regel {name}" })).toEqual({ ok: true, text: "Regel Ada" });
    expect(speech({ doc: spoken, textOverride: "Regel {name}", aiText: "KI" })).toEqual({ ok: true, text: "KI" });
    // Ein leerer gesprochener Text zählt nicht.
    expect(speech({ doc: doc({ tts: { text: "  " } }) })).toEqual({ ok: true, text: "Haupttext Ada" });
  });

  it("speaks the AI text word for word", () => {
    expect(speech({ aiText: "Hallo {name}" })).toEqual({ ok: true, text: "Hallo {name}" });
  });

  it("does not speak without a voice, in the neutral state or without main and spoken text", () => {
    expect(speech({ doc: doc({ tts: { enabled: false } }) })).toBeNull();
    expect(speech({ neutral: true })).toBeNull();
    expect(speech({ doc: doc({ main: null }) })).toBeNull();
    // Auch ein Text der Regel spricht dann nicht, wie bisher auf dem Server.
    expect(speech({ doc: doc({ main: null }), textOverride: "Regel" })).toBeNull();
    expect(speech({ doc: doc({ main: null, tts: { text: "Nur gesprochen" } }) })).toEqual({ ok: true, text: "Nur gesprochen" });
  });

  it("reads the viewer text only when document or rule say so", () => {
    const message = { name: "Ada", message: "Moin", args: "" };
    const only = doc({ tts: { text: "{message}" } });
    expect(speech({ doc: only, placeholders: message })).toEqual({ ok: false, reason: "policy" });
    expect(speech({ doc: only, placeholders: message, readUserText: true })).toEqual({ ok: true, text: "Moin" });
    const reading = doc({ tts: { text: "{message}", read_user_text: true } });
    expect(speech({ doc: reading, placeholders: message })).toEqual({ ok: true, text: "Moin" });
    expect(speech({ doc: reading, placeholders: message, readUserText: false })).toEqual({ ok: false, reason: "policy" });
    // Ohne Platzhalter im Text wird die Nachricht angehängt.
    expect(speech({ placeholders: message, readUserText: true })).toEqual({ ok: true, text: "Haupttext Ada Moin" });
  });

  it("appends the viewer text of a chat command once", () => {
    const command = { name: "Ada", message: "!sr song", command: "!sr", args: "song" };
    expect(speech({ placeholders: command, readUserText: true })).toEqual({ ok: true, text: "Haupttext Ada !sr song" });
    expect(speakPolicy({ template: "Hallo", placeholders: command, readUserText: true, blockTerms: [] }))
      .toEqual({ ok: true, text: "Hallo !sr song" });
    // Mit Platzhalter im Text wird nichts angehängt.
    expect(speech({ doc: doc({ main: "{args}: {message}" }), placeholders: command, readUserText: true }))
      .toEqual({ ok: true, text: "song: !sr song" });
  });

  it("speaks a command that the template already names only once", () => {
    const command = { name: "Ada", message: "!sr song", command: "!sr", args: "song" };
    const say = (template: string, placeholders: Record<string, string> = command, blockTerms: string[] = []) =>
      speakPolicy({ template, placeholders, readUserText: true, blockTerms });
    expect(say("{command}")).toEqual({ ok: true, text: "!sr song" });
    expect(say("{COMMAND} bitte")).toEqual({ ok: true, text: "!sr bitte song" });
    // Ohne Rest hinter dem Befehl wird nichts angehängt.
    expect(say("{command}", { message: "!sr", command: "!sr", args: "" })).toEqual({ ok: true, text: "!sr" });
    // Ohne erkannten Befehl bleibt die Nachricht das Einzige, was der Zuschauer sagt.
    expect(say("{name} {command}", { name: "Ada", message: "Moin", command: "", args: "" }))
      .toEqual({ ok: true, text: "Ada Moin" });
    // Vorlagen mit Nachricht oder Zusatz sprechen wie bisher, ebenso ein wörtlicher Text.
    expect(say("{command} {args}")).toEqual({ ok: true, text: "!sr song" });
    expect(say("{command} {message}")).toEqual({ ok: true, text: "!sr !sr song" });
    expect(speakPolicy({ template: "{command}", placeholders: command, literal: true, readUserText: true, blockTerms: [] }))
      .toEqual({ ok: true, text: "{command} !sr song" });
  });

  it("checks blocked terms of a command on everything it says, with and without the viewer text", () => {
    const placeholders = { message: "!sr song", command: "!sr", args: "song" };
    const say = (template: string, blockTerms: string[]) =>
      speakPolicy({ template, placeholders, readUserText: true, blockTerms });
    // Über der Naht zwischen Befehl und Zusatz: ohne den Zusatz.
    expect(say("{command}", ["sr song"])).toEqual({ ok: true, text: "!sr" });
    // Ein gesperrter Befehl rutscht auch beim Rückfall nicht durch.
    expect(say("{command}", ["!sr"])).toEqual({ ok: false, reason: "policy" });
  });

  it("appends whichever of message and additional text is filled", () => {
    const filled: Record<string, string>[] = [{ name: "Ada", message: "", args: "Moin" }, { name: "Ada", args: "Moin" },
      { name: "Ada", message: "Moin" }];
    for (const placeholders of filled) {
      expect(speech({ placeholders, readUserText: true })).toEqual({ ok: true, text: "Haupttext Ada Moin" });
    }
  });

  it("refuses a blocked term", () => {
    expect(speech({ doc: doc({ main: "böse" }), blockTerms: ["böse"] })).toEqual({ ok: false, reason: "policy" });
  });
});
