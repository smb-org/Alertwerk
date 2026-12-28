import { describe, expect, it } from "vitest";
import {
  isPersonalRule, personalRuleHints, rulesBeforePersonal
} from "../../src/dashboard/rules/gift-rules-ui";
import {
  PERSONAL_MEDIA_HINTS, personalAlertNotes, personalRowState, personalRuleWarnings, playbackAlertId, playsAlert,
  type PersonalMediaLibrary
} from "../../src/dashboard/rules/personal-media-notes";
import type { AlertChoice } from "../../src/dashboard/rules/rule-types";
import { mergeGiftRules } from "../../src/shared/gift-rules";
import type { PersonalMediaPerson } from "../../src/shared/personal-media";
import type { AlertDocument, CompositionLayer, Rule, RuleAction, RuleCondition } from "../../src/shared/types";

const personA: PersonalMediaPerson = { user_id: "1001", login: "person_a", display_name: "Person_A", media_ids: [12] };
const personB: PersonalMediaPerson = { user_id: "1002", login: "person_b", display_name: "Person_B", media_ids: [18] };
const personC: PersonalMediaPerson = { user_id: "1003", login: "person_c", display_name: "Person_C", media_ids: [12] };
const table = (people: PersonalMediaPerson[] = [personA]): RuleCondition =>
  ({ field: "twitch.user_id", op: "personal_media", value: { people } });
const months: RuleCondition = { field: "ctx.sub_months", op: "gte", value: 12 };

function makeRule(all: RuleCondition[] = [], patch: Partial<Rule> = {}): Rule {
  return {
    id: 7, event_type: "alertwerk.sub", position: 0, enabled: true, name: "Persönliche Videos",
    conditions: { v: 1, all }, text_override: null, cooldown_s: 0, cooldown_scope: "rule", priority: 0,
    is_fallback: false, include_gifts: false, always_actions: [], choices: [choice({ type: "alert", alert_id: 3 })],
    needs_remote: false, tts_user_text: null, updated_at: 1, revision: 1, ...patch
  };
}
const choice = (...actions: RuleAction[]): Rule["choices"][number] => ({ weight_pct: 50, actions });

const layer = (id: string, type: "video" | "image", patch: Record<string, unknown> = {}) => ({
  id, type, name: id, x: 0, y: 0, w: 10, h: 10, z: 1, opacity: 1, states: ["normal"], media_id: 20, fit: "cover",
  ...(type === "video" ? { audio: true, loop: false } : {}), ...patch
}) as unknown as CompositionLayer;
const video = (id: string, patch?: Record<string, unknown>) => layer(id, "video", patch);
const image = (id: string, patch?: Record<string, unknown>) => layer(id, "image", patch);
const list = { media_list: { ids: [20, 21] } };

function makeAlert(layers: CompositionLayer[], duration: Partial<AlertDocument["duration"]> = {}, patch: Partial<AlertChoice> = {}): AlertChoice {
  return {
    id: 3, name: "Sub-Alerts", doc: {
      v: 2, volume: 1, sound_media_id: null, ai: { enabled: false, prompt: "" },
      tts: { enabled: false, provider: "google", voice: "x", read_user_text: false },
      duration: { mode: "media", min_ms: 1_000, max_ms: 30_000, ...duration }, layers
    }, ...patch
  };
}

const library: PersonalMediaLibrary = {
  media: new Map([
    [12, { name: "a-1.mp4", kind: "video" }], [13, { name: "a-2.mp4", kind: "video", file_missing: false }],
    [14, { name: "weg.mp4", kind: "video", file_missing: true }], [15, { name: "bild.png", kind: "image" }],
    [20, { name: "jubel.webm", kind: "video" }]
  ]),
  trash: new Map([[18, { name: "b-1.mp4" }]])
};
const texts = (alert: AlertChoice | undefined, known: PersonalMediaLibrary | null = library) =>
  personalAlertNotes(alert, known).map((note) => note.text);

const listSentence = "Das Video der Person läuft statt der Medienliste von „Sub-Alerts“.";
const noLayer = "„Sub-Alerts“ hat keine Video-Ebene. Das Video der Person kann dort nicht laufen, der Alert spielt unverändert.";
const imageList = "Die Medienliste von „Sub-Alerts“ liegt auf einer Bild-Ebene. Das Video der Person kann dort nicht laufen, der Alert spielt unverändert.";
const instead = (name: string) => `Das Video der Person läuft statt des Videos der Ebene „${name}“.`;
const muted = (name: string) => `Die Ebene „${name}“ ist stumm. Das Video der Person läuft ohne Ton.`;

describe("Hinweise zu einem Alert", () => {
  it.each<[string, CompositionLayer[], string]>([
    ["Medienliste an einer Video-Ebene", [video("Liste", list), video("Rest", { audio: false })], listSentence],
    ["eine Video-Ebene", [image("Bild"), video("Hauptvideo")], "Das Video der Person läuft statt „jubel.webm“."],
    ["mehrere, eine hörbar", [video("Groß", { audio: false, w: 90 }), video("Hauptvideo")], instead("Hauptvideo")],
    ["mehrere, eine davon nur für gesperrte Personen", [video("Hauptvideo"), video("Ersatz", { audio: false, states: ["neutral"] })],
      instead("Hauptvideo")]
  ])("nennt das Ziel: %s", (_name, layers, expected) => {
    expect(personalAlertNotes(makeAlert(layers), library)).toEqual([{ kind: "target", text: expected, warning: false }]);
  });

  it.each<[string, CompositionLayer[], string]>([
    ["nur Bilder", [image("Bild")], noLayer], ["kein Medium", [], noLayer],
    ["Medienliste an einer Bild-Ebene", [image("Bild", list)], imageList],
    ["Medienliste an einer Bild-Ebene neben einem Video", [image("Bild", list), video("Hauptvideo")], imageList]
  ])("warnt ohne Ziel und sagt dann nichts zu Ton und Dauer: %s", (_name, layers, expected) => {
    expect(personalAlertNotes(makeAlert(layers, { mode: "fixed", max_ms: 8_000 }), library))
      .toEqual([{ kind: "no_target", text: expected, warning: true }]);
  });

  it.each<[string, CompositionLayer[], string]>([
    ["die einzige Video-Ebene", [video("Ersatz", { audio: false, states: ["neutral"] })], "Ersatz"],
    ["mehrere, keine davon normal", [video("Klein", { audio: false, states: ["neutral"] }), video("Ersatz", { states: ["neutral"] })], "Ersatz"],
    ["die Medienliste neben einem normalen Video", [video("Liste", { ...list, states: ["neutral"] }), video("Hauptvideo")], "Liste"]
  ])("warnt, wenn die Ziel-Ebene im normalen Alert fehlt: %s", (_name, layers, target) => {
    expect(personalAlertNotes(makeAlert(layers, { mode: "fixed", max_ms: 8_000 }), library)).toEqual([{ kind: "no_target", warning: true,
      text: `Die Ebene „${target}“ ist im normalen Alert nicht zu sehen. Das Video der Person kann dort nicht laufen, der Alert spielt unverändert.` }]);
  });

  it("nennt die stumme Ebene, über die Liste und über die Ebene", () => {
    expect(texts(makeAlert([video("Liste", { ...list, audio: false })]))).toEqual([listSentence, muted("Liste")]);
    expect(texts(makeAlert([video("Klein", { audio: false }), video("Hauptvideo", { audio: false, w: 50 })])))
      .toEqual([instead("Hauptvideo"), muted("Hauptvideo")]);
    expect(personalAlertNotes(makeAlert([video("Liste", { ...list, audio: false })]), library)[1])
      .toMatchObject({ kind: "muted", warning: false });
  });

  it.each([[8_000, "8 s"], [7_500, "7,5 s"]])("nennt die feste Dauer von %i ms als %s", (ms, shown) => {
    const notes = personalAlertNotes(makeAlert([video("Liste", list)], { mode: "fixed", min_ms: ms, max_ms: ms }), library);
    expect(notes[1]).toEqual({ kind: "fixed_duration", warning: false,
      text: `„Sub-Alerts“ läuft fest ${shown}. Längere Videos werden abgeschnitten.` });
  });

  it("nimmt den Namen der Ebene, solange das Medium unbekannt ist", () => {
    expect(texts(makeAlert([video("Hauptvideo", { media_id: 99 })]))).toEqual([instead("Hauptvideo")]);
    expect(texts(makeAlert([video("Hauptvideo")]), null)).toEqual([instead("Hauptvideo")]);
  });

  it("schweigt ohne Dokument und ohne Alert", () => {
    expect(texts({ id: 3, name: "Sub-Alerts" })).toEqual([]);
    expect(texts(undefined)).toEqual([]);
  });
});

describe("Zustand einer Zeile", () => {
  it("unterscheidet vorhanden, Datei fehlt, Papierkorb, fehlt und kein Video", () => {
    expect(personalRowState({ ...personA, media_ids: [12, 13, 14, 18, 99, 15] }, library)).toEqual({
      names: ["a-1.mp4", "a-2.mp4"],
      videos: [
        { media_id: 12, state: "ok", name: "a-1.mp4" }, { media_id: 13, state: "ok", name: "a-2.mp4" },
        { media_id: 14, state: "file_missing", name: "weg.mp4" }, { media_id: 18, state: "trashed", name: "b-1.mp4" },
        { media_id: 99, state: "missing", name: null }, { media_id: 15, state: "missing", name: null }
      ]
    });
  });

  it("sagt ohne Mediathek nichts und kennt die Zeile ohne Video", () => {
    expect(personalRowState(personA, null)).toBeNull();
    expect(personalRowState({ ...personA, media_ids: [] }, library)).toEqual({ names: [], videos: [] });
  });
});

describe("Was die Regel spielt", () => {
  const nothing: RuleAction = { type: "ignore", count_as: null };

  it("nennt den Alert einer Aktion, bei Topfi den Ersatz-Alert", () => {
    expect(playbackAlertId({ type: "alert", alert_id: 3 })).toBe(3);
    expect(playbackAlertId({ type: "topfi", fallback_alert_id: 4 })).toBe(4);
    expect(playbackAlertId(nothing)).toBeNull();
  });

  it("erkennt eine Regel ohne Alert", () => {
    expect(playsAlert(makeRule())).toBe(true);
    expect(playsAlert(makeRule([], { choices: [choice(nothing), choice({ type: "topfi", fallback_alert_id: 4 })] }))).toBe(true);
    expect(playsAlert(makeRule([], { choices: [choice(nothing)], always_actions: [{ type: "alert", alert_id: 3 }] }))).toBe(true);
    expect(playsAlert(makeRule([], { choices: [], always_actions: [{ type: "alert", alert_id: 3 }] }))).toBe(true);
    expect(playsAlert(makeRule([], { choices: [choice(nothing), choice({ type: "chat_reply", mode: "fixed", text: "x" })] }))).toBe(false);
    expect(playsAlert(makeRule([], { choices: [] }))).toBe(false);
  });
});

describe("Warnungen der Regelzeile", () => {
  const good = makeAlert([video("Hauptvideo")]);
  const bad = makeAlert([image("Bild")]);

  it("nennt eine Person mit Namen, mehrere mit der Zahl", () => {
    const broken = (media_ids: number[]) => personalRuleWarnings(makeRule([table([{ ...personA, media_ids }])]), [good], library);
    for (const ids of [[12, 99], [18], [14], [15], []]) expect(broken(ids)).toEqual(["Bei Person_A fehlt ein Video."]);
    expect(broken([12, 13])).toEqual([]);
    expect(personalRuleWarnings(makeRule([table([{ ...personA, media_ids: [99] }, personB, { ...personC, media_ids: [14, 99] }])]),
      [good], library)).toEqual(["Bei 3 Personen fehlt ein Video."]);
  });

  it("erklärt ohne Mediathek kein Video für fehlend, warnt aber vor dem fehlenden Ziel", () => {
    const rule = makeRule([table([{ ...personA, media_ids: [99] }, { ...personB, media_ids: [] }])]);
    expect(personalRuleWarnings(rule, [good], null)).toEqual([]);
    expect(personalRuleWarnings(rule, [bad], undefined)).toEqual([noLayer]);
  });

  it("meldet jeden Alert ohne Ziel einmal, auch den Ersatz-Alert von Topfi", () => {
    const other = makeAlert([image("Bild", list)], {}, { id: 4, name: "Ersatz" });
    const rule = makeRule([table()], { choices: [choice({ type: "alert", alert_id: 3 }), choice({ type: "alert", alert_id: 3 }),
      choice({ type: "topfi", fallback_alert_id: 4 })] });
    expect(personalRuleWarnings(rule, [bad, other], library)).toEqual([noLayer, imageList.replace("Sub-Alerts", "Ersatz")]);
    const namesake = makeAlert([], {}, { id: 4 });
    expect(personalRuleWarnings(rule, [bad, namesake], library)).toEqual([noLayer]);
  });

  it("enthält keine Hinweise ohne Warncharakter und nichts zu Regeln ohne Tabelle", () => {
    const quiet = makeAlert([video("Hauptvideo", { audio: false })], { mode: "fixed", max_ms: 8_000 });
    expect(personalRuleWarnings(makeRule([table()]), [quiet], library)).toEqual([]);
    expect(personalRuleWarnings(makeRule([months]), [bad], library)).toEqual([]);
    expect(personalRuleWarnings(makeRule([table()], { choices: [] }), [bad], library)).toEqual([]);
  });
});

describe("Varianten mit 0 %", () => {
  const off = (action: RuleAction): Rule["choices"][number] => ({ weight_pct: 0, actions: [action] });
  const bad = makeAlert([image("Bild")]);
  const play: RuleAction = { type: "alert", alert_id: 3 };
  const nothing: RuleAction = { type: "ignore", count_as: null };

  it("spielen nichts und warnen nicht", () => {
    const rule = makeRule([table()], { choices: [off(play), choice(nothing)] });
    expect(playsAlert(rule)).toBe(false);
    expect(personalRuleWarnings(rule, [bad], library)).toEqual([]);
    const other = makeRule([table()], { choices: [off(nothing), choice(play)] });
    expect(playsAlert(other)).toBe(true);
    expect(personalRuleWarnings(other, [bad], library)).toEqual([noLayer]);
  });

  it("nehmen auch die immer laufende Wiedergabe nicht mit", () => {
    expect(playsAlert(makeRule([table()], { choices: [off(nothing)], always_actions: [play] }))).toBe(false);
    expect(playsAlert(makeRule([table()], { choices: [], always_actions: [play] }))).toBe(true);
  });
});

describe("Regel darüber geht vor", () => {
  const above = (id: number, name: string, patch: Partial<Rule> = {}) => makeRule([months], { id, name, ...patch });
  const personal = makeRule([table()], { include_gifts: true });
  const pull = "Zieh diese Regel nach oben, wenn das Video der Person immer laufen soll.";

  it("nennt eine und mehrere Regeln", () => {
    expect(personalRuleHints(personal, [above(1, "Ab 12 Monaten"), personal], false))
      .toEqual([`„Ab 12 Monaten“ steht darüber und geht vor, wenn sie passt. ${pull}`]);
    expect(personalRuleHints(personal, [above(1, "Ab 12 Monaten"), above(2, "B"), above(3, "C"), personal, above(4, "D")], false))
      .toEqual([`„Ab 12 Monaten“ und 2 weitere stehen darüber und gehen vor, wenn sie passen. ${pull}`]);
  });

  it("sagt bei genau zwei Regeln „und eine weitere“", () => {
    expect(personalRuleHints(personal, [above(1, "Ab 12 Monaten"), above(2, "B"), personal], false))
      .toEqual([`„Ab 12 Monaten“ und eine weitere stehen darüber und gehen vor, wenn sie passen. ${pull}`]);
  });

  it("zählt ausgeschaltete und persönliche Regeln nicht", () => {
    const others = [above(1, "Aus", { enabled: false }), makeRule([table()], { id: 2 }),
      makeRule([{ field: "twitch.user_login", op: "eq", value: "person_b" }], { id: 3 })];
    expect(personalRuleHints(personal, [...others, personal], false)).toEqual([]);
    expect(personalRuleHints(personal, [personal, above(4, "Darunter")], false)).toEqual([]);
  });

  it("überlässt eine Regel ohne Bedingungen der Warnung „Wird nie erreicht“", () => {
    expect(personalRuleHints(personal, [above(1, "A"), makeRule([], { id: 2 }), personal], false)).toEqual([]);
    expect(personalRuleHints(personal, [above(1, "A"), makeRule([], { id: 2, enabled: false }), personal], false)).toHaveLength(1);
  });

  it("gilt nur für eine eingeschaltete Regel mit Tabelle in der Liste", () => {
    const off = { ...personal, enabled: false };
    expect(personalRuleHints(off, [above(1, "A"), off], false)).toEqual([]);
    const byName = makeRule([{ field: "twitch.user_login", op: "eq", value: "person_a" }]);
    expect(personalRuleHints(byName, [above(1, "A"), byName], false)).toEqual([]);
    expect(personalRuleHints(personal, [above(1, "A")], false)).toEqual([]);
  });

  describe("im Reiter „Verschenkte Subs“", () => {
    const gift = (id: number, name: string) => makeRule([{ field: "twitch.total", op: "gte", value: 5 }],
      { id, name, event_type: "channel.subscription.gift" });
    const sub = (id: number, name: string) => makeRule([{ field: "twitch.tier", op: "eq", value: "1000" }],
      { id, name, include_gifts: true });
    const one = "„Großes Geschenk“ ist eine Geschenk-Regel und geht bei verschenkten Subs vor, wenn sie passt. " +
      "Übernommene Sub-Regeln stehen immer dahinter.";
    const subHint = "„Ab 12 Monaten“ steht darüber und geht vor, wenn sie passt. " +
      "Zieh diese Regel im Reiter „Subs“ nach oben, wenn das Video der Person immer laufen soll.";

    it("nennt eigene Geschenk-Regeln ohne den Rat zum Ziehen", () => {
      expect(personalRuleHints(personal, mergeGiftRules([gift(1, "Großes Geschenk")], [personal]), true)).toEqual([one]);
      expect(personalRuleHints(personal, mergeGiftRules([gift(1, "Großes Geschenk"), gift(2, "B"), gift(3, "C")], [personal]), true))
        .toEqual(["„Großes Geschenk“ und 2 weitere sind Geschenk-Regeln und gehen bei verschenkten Subs vor, wenn sie passen. " +
          "Übernommene Sub-Regeln stehen immer dahinter."]);
    });

    it("schickt für eine übernommene Sub-Regel in den Reiter „Subs“", () => {
      expect(personalRuleHints(personal, mergeGiftRules([], [sub(1, "Ab 12 Monaten"), personal]), true)).toEqual([subHint]);
      expect(personalRuleHints(personal, mergeGiftRules([], [sub(1, "Ab 12 Monaten"), sub(2, "B"), personal]), true))
        .toEqual(["„Ab 12 Monaten“ und eine weitere stehen darüber und gehen vor, wenn sie passen. " +
          "Zieh diese Regel im Reiter „Subs“ nach oben, wenn das Video der Person immer laufen soll."]);
    });

    it("übergeht Sub-Regeln, die bei Geschenken nie zutreffen, im Reiter „Subs“ aber nicht", () => {
      const never = makeRule([{ field: "ctx.sub_months", op: "gte", value: 12 }], { id: 1, name: "Nie", include_gifts: true });
      const reachable = makeRule([{ field: "twitch.tier", op: "eq", value: "1000" }],
        { id: 2, name: "Ab 12 Monaten", include_gifts: true });
      const ordered = mergeGiftRules([], [never, reachable, personal]);
      expect(personalRuleHints(personal, ordered, true)).toEqual([subHint]);
      expect(personalRuleHints(personal, mergeGiftRules([], [never, personal]), true)).toEqual([]);
      expect(personalRuleHints(personal, [never, personal], false)).toHaveLength(1);
    });

    it("sagt nichts zu einer persönlichen Regel, die selbst nie bei Geschenken zutrifft", () => {
      const subOnly = makeRule([table(), months], { include_gifts: true });
      expect(personalRuleHints(subOnly, mergeGiftRules([gift(1, "Großes Geschenk")], [subOnly]), true)).toEqual([]);
      expect(personalRuleHints(subOnly, [above(1, "A"), subOnly], false)).toHaveLength(1);
    });

    it("nennt beides getrennt, die Geschenk-Regel zuerst", () => {
      const ordered = mergeGiftRules([gift(1, "Großes Geschenk")], [sub(2, "Ab 12 Monaten"), personal]);
      expect(personalRuleHints(personal, ordered, true)).toEqual([one, subHint]);
      const before = rulesBeforePersonal(personal, ordered);
      expect([before.gift.map((rule) => rule.id), before.sub.map((rule) => rule.id)]).toEqual([[1], [2]]);
    });
  });

  it("hält eine Regel nur mit Tabelle für persönlich", () => {
    expect(isPersonalRule(makeRule([table()]))).toBe(true);
    expect(isPersonalRule(makeRule([months]))).toBe(false);
  });
});

it("nennt die festen Hinweise wörtlich", () => {
  expect(PERSONAL_MEDIA_HINTS).toEqual({
    noAlert: "Diese Regel spielt keinen Alert. Die Videos laufen nicht.",
    topfi: "Übernimmt Topfi, läuft kein persönliches Video.",
    cooldown: "In der Pause läuft für diese Personen nichts, auch nicht die nächste Regel.",
    gifts: "Verschenkt eine dieser Personen Subs, läuft ihr Video."
  });
});
