import { describe, expect, it } from "vitest";
import { isDisplayName, isLogin, isTwitchId } from "../../src/channel/helpers";
import { validateRule } from "../../src/rules";
import { EVENT_FIELDS, fieldForCondition, fieldsForEvent, fieldsForRuleEvent } from "../../src/shared/catalog";
import {
  PERSONAL_MEDIA_MAX_PEOPLE, PERSONAL_MEDIA_MAX_VIDEOS, PERSONAL_MEDIA_OP, PERSONAL_MEDIA_RULE_TYPES,
  isPersonalMediaCondition, personalMediaTarget, readPersonalMedia, replaceLayerVideo, validatePersonalMedia
} from "../../src/shared/personal-media";
import {
  EVENT_TYPES, RULE_EVENT_TYPES, type AlertDocument, type CompositionLayer, type RuleEventType
} from "../../src/shared/types";

const person = (patch: Record<string, unknown> = {}) =>
  ({ user_id: "1001", login: "person_a", display_name: "Person_A", media_ids: [12, 15], ...patch });
const table = (people: unknown[] = [person()]) => ({ field: "twitch.user_id", op: "personal_media", value: { people } });
const draft = (conditions: unknown[], patch: Record<string, unknown> = {}) => ({
  name: "Persönlich", priority: 0, cooldown_s: 0, cooldown_scope: "rule",
  conditions: { v: 1, all: conditions }, always_actions: [], choices: [{ weight_pct: 100, actions: [{ type: "alert", alert_id: 1 }] }], ...patch
});
const issues = (conditions: unknown[], type: RuleEventType = "alertwerk.sub", patch: Record<string, unknown> = {}) =>
  validateRule(draft(conditions, patch), type);
const rows = (count: number) => Array.from({ length: count }, (_, i) => person({ user_id: String(1000 + i) }));
const ids = (count: number) => Array.from({ length: count }, (_, i) => i + 1);

describe("Vokabular", () => {
  it("nennt Operator, Regeltypen und Grenzen", () => {
    expect(PERSONAL_MEDIA_OP).toBe("personal_media");
    expect(PERSONAL_MEDIA_RULE_TYPES).toEqual(["alertwerk.sub"]);
    expect([PERSONAL_MEDIA_MAX_PEOPLE, PERSONAL_MEDIA_MAX_VIDEOS]).toEqual([100, 10]);
  });

  it("kennt den Operator nur an der Person von Sub- und Geschenk-Regeln", () => {
    const found = RULE_EVENT_TYPES.flatMap((type) => fieldsForRuleEvent(type)
      .filter((field) => fieldForCondition(type, field.field)?.operators.includes("personal_media"))
      .map((field) => `${type}:${field.field}`));
    expect(found.sort()).toEqual(["alertwerk.sub:twitch.user_id", "channel.subscription.gift:twitch.user_id"]);
    for (const type of ["channel.subscribe", "channel.subscription.message"] as const) {
      expect(fieldForCondition(type, "twitch.user_id")?.operators).toContain("personal_media");
    }
    for (const type of EVENT_TYPES) {
      if (type.startsWith("channel.subscri")) continue;
      for (const field of fieldsForEvent(type)) {
        expect(fieldForCondition(type, field.field)?.operators, `${type}.${field.field}`).not.toContain("personal_media");
      }
      for (const field of EVENT_FIELDS[type]) expect(field.operators).not.toContain("personal_media");
    }
  });

  it("erkennt die Bedingung nur am Operator", () => {
    expect(isPersonalMediaCondition({ field: "ctx.irgendwas", op: "personal_media" })).toBe(true);
    for (const other of [{ field: "twitch.user_id", op: "eq" }, null, "personal_media", []]) {
      expect(isPersonalMediaCondition(other)).toBe(false);
    }
  });
});

describe("Prüfer", () => {
  const path = "conditions.all[0].value";

  it("nimmt eine gültige, eine leere und eine volle Tabelle an", () => {
    expect(issues([table()])).toEqual([]);
    expect(issues([table([])])).toEqual([]);
    expect(issues([table([person({ media_ids: [] })])])).toEqual([]);
    expect(issues([table(rows(100))])).toEqual([]);
    expect(issues([table([person({ media_ids: ids(10) })])])).toEqual([]);
  });

  it.each<[string, unknown, string, string]>([
    ["Wert kein Objekt", [], "", "value"],
    ["people keine Liste", { people: 1 }, "", "value"],
    ["unbekannter Schlüssel am Wert", { people: [], extra: 1 }, ".extra", "unknown_key"],
    ["unbekannter Schlüssel an der Person", { people: [person({ extra: 1 })] }, ".people[0].extra", "unknown_key"],
    ["101 Personen", { people: rows(101) }, ".people", "too_many"],
    ["Zeile kein Objekt", { people: [null] }, ".people[0]", "member"],
    ["user_id", { people: [person({ user_id: "abc" })] }, ".people[0].user_id", "member"],
    ["login", { people: [person({ login: "a b" })] }, ".people[0].login", "member"],
    ["display_name", { people: [person({ display_name: " " })] }, ".people[0].display_name", "member"],
    ["doppelte Person", { people: [person(), person()] }, ".people[1].user_id", "duplicate"],
    ["11 Videos", { people: [person({ media_ids: ids(11) })] }, ".people[0].media_ids", "too_many"],
    ["doppeltes Video", { people: [person({ media_ids: [1, 1] })] }, ".people[0].media_ids", "duplicate"],
    ["keine Liste", { people: [person({ media_ids: 1 })] }, ".people[0].media_ids", "reference"],
    ["ID 0", { people: [person({ media_ids: [1, 0] })] }, ".people[0].media_ids[1]", "reference"],
    ["ID als Text", { people: [person({ media_ids: ["1"] })] }, ".people[0].media_ids[0]", "reference"]
  ])("lehnt ab: %s", (_name, value, suffix, code) => {
    const expected = { field: `${path}${suffix}`, code };
    expect(validatePersonalMedia(value, path)).toEqual(expected);
    expect(issues([{ ...table(), value }])).toEqual([expected]);
  });

  it("erlaubt nur eine Tabelle je Regel", () => {
    expect(issues([table(), table([])])).toEqual([{ field: "conditions.all", code: "multiple_personal_media" }]);
  });

  it("lehnt Geschenk-Regeln und den Ersatz-Altbestand ab", () => {
    const refused = [{ field: "conditions.all[0].op", code: "personal_media_unsupported_type" }];
    expect(issues([table()], "channel.subscription.gift")).toEqual(refused);
    expect(issues([table()], "alertwerk.sub", { is_legacy_fallback: true })).toEqual(refused);
  });

  it("lässt „Sonst“ keine Tabelle tragen", () => {
    expect(issues([table()], "alertwerk.sub", { is_fallback: true }))
      .toEqual([{ field: "conditions.all", code: "fallback_empty" }]);
  });

  it("zählt die Tabelle zur Grenze von 13 Bedingungen", () => {
    const other = { field: "twitch.tier", op: "eq", value: "1000" };
    expect(issues([...Array(12).fill(other), table()])).toEqual([]);
    expect(issues([...Array(13).fill(other), table()])).toEqual([{ field: "conditions.all", code: "too_many" }]);
  });

  it("hat dieselben Formregeln wie die Listenmitglieder", () => {
    const samples = ["", " ", "1", "1".repeat(25), "1".repeat(26), "-1", "1a", "a", "A_b", "ä", "a b",
      "a".repeat(25), "a".repeat(26), "a".repeat(50), "a".repeat(51), " a ", "a\n", null, 1];
    const accepts = (patch: Record<string, unknown>) => validatePersonalMedia({ people: [person(patch)] }, "v") === null;
    for (const sample of samples) {
      const text = typeof sample === "string";
      expect(accepts({ user_id: sample }), `user_id ${String(sample)}`).toBe(isTwitchId(sample));
      expect(accepts({ login: sample }), `login ${String(sample)}`).toBe(text && isLogin(sample));
      expect(accepts({ display_name: sample }), `name ${String(sample)}`).toBe(text && isDisplayName(sample));
    }
  });
});

describe("Lesen", () => {
  it("liest die Zeilen der ersten Tabelle", () => {
    const conditions = { v: 1, all: [{ field: "twitch.tier", op: "eq", value: "1000" }, table(),
      table([person({ user_id: "1002" })])] };
    expect(readPersonalMedia(conditions)).toEqual([person()]);
  });

  it("wirft nie und lässt Unlesbares weg", () => {
    for (const broken of [undefined, null, 1, "x", [], {}, { all: 1 }, { all: [null, 1, "x"] },
      { all: [{ op: "personal_media" }] }, { all: [{ ...table(), value: { people: 1 } }] }]) {
      expect(readPersonalMedia(broken)).toEqual([]);
    }
    const conditions = { all: [table([null, 1, person({ user_id: "abc" }), person({ user_id: 1001 }),
      person({ login: 1, display_name: null, media_ids: [12, "13", 0, -1, 1.5, null, 12, 15] }),
      person({ user_id: "1002", media_ids: "12" })])] };
    expect(readPersonalMedia(conditions)).toEqual([
      { user_id: "1001", login: "", display_name: "", media_ids: [12, 15] },
      person({ user_id: "1002", media_ids: [] })
    ]);
  });
});

const video = (id: string, patch: Record<string, unknown> = {}) =>
  ({ id, type: "video", media_id: 1, audio: false, w: 10, h: 10, z: 0, ...patch }) as unknown as CompositionLayer;
const image = (id: string, patch: Record<string, unknown> = {}) =>
  ({ id, type: "image", media_id: 2, w: 10, h: 10, z: 0, ...patch }) as unknown as CompositionLayer;
const doc = (...layers: CompositionLayer[]) => ({ v: 2, layers }) as unknown as AlertDocument;

describe("Ziel-Ebene", () => {
  const list = { media_list: { ids: [1, 3] } };

  it.each<[string, AlertDocument, ReturnType<typeof personalMediaTarget>]>([
    ["Liste an Video-Ebene", doc(video("a", { audio: true }), video("b", list)), { layer_id: "b", via: "list" }],
    ["Liste an Bild-Ebene", doc(image("a", list)), null],
    ["Liste an Bild-Ebene neben Video", doc(image("a", list), video("b", { audio: true })), null],
    ["eine Video-Ebene", doc(image("a"), video("b")), { layer_id: "b", via: "layer" }],
    ["die hörbare", doc(video("a", { w: 90, h: 90 }), video("b", { audio: true })), { layer_id: "b", via: "layer" }],
    ["keine hörbar: größte Fläche", doc(video("a", { z: 5 }), video("b", { w: 30, h: 5 })), { layer_id: "b", via: "layer" }],
    ["gleiche Fläche: oberste", doc(video("a", { z: 3 }), video("b", { w: 20, h: 5, z: 1 })), { layer_id: "a", via: "layer" }],
    ["hörbar nur für gesperrte Personen", doc(video("a", { states: ["normal"] }),
      video("b", { audio: true, w: 90, h: 90, z: 5, states: ["neutral"] })), { layer_id: "a", via: "layer" }],
    ["im Zustand normal: die hörbare", doc(video("a", { w: 90, h: 90, states: ["normal"] }),
      video("b", { audio: true, states: ["normal", "neutral"] }), video("c", { w: 95, h: 95, states: ["neutral"] })),
    { layer_id: "b", via: "layer" }],
    ["im Zustand normal: größte Fläche, dann oberste", doc(video("a", { z: 1, states: ["normal"] }),
      video("b", { z: 2, states: ["normal"] }), video("c", { w: 90, z: 9, states: ["neutral"] })), { layer_id: "b", via: "layer" }],
    ["alle nur für gesperrte Personen", doc(video("a", { w: 90, states: ["neutral"] }),
      video("b", { audio: true, states: ["neutral"] })), { layer_id: "b", via: "layer" }],
    ["Liste nur für gesperrte Personen", doc(video("a", { ...list, states: ["neutral"] }), video("b", { states: ["normal"] })),
      { layer_id: "a", via: "list" }],
    ["nur Bilder", doc(image("a")), null],
    ["kein Medium", doc(), null]
  ])("%s", (_name, document, expected) => {
    expect(personalMediaTarget(document)).toEqual(expected);
  });

  it("ersetzt nur das Video der einen Ebene und lässt die Eingabe unberührt", () => {
    const input = doc(video("a", list), video("b"), image("c"));
    const before = structuredClone(input);
    const result = replaceLayerVideo(input, "a", 9);
    expect(input).toEqual(before);
    expect(result).toEqual({ ...before, layers: [{ ...before.layers[0], media_id: 9 }, before.layers[1], before.layers[2]] });
  });
});
