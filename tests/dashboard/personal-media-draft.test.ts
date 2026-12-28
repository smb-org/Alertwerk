import { describe, expect, it } from "vitest";
import { keys } from "../../src/dashboard/data/keys";
import {
  addPerson, addPersonalTable, allowsPersonalTable, checkNewPerson, cleanLogin, conditionLimitReached, hasPersonalTable,
  lostTableNote, personalPeople, personalTableSavable, personCountText, personLabel, personalMediaSentence,
  refreshPersonNames, removePerson, removePersonalTable, setPersonVideos, visibleConditions
} from "../../src/dashboard/rules/personal-media-draft";
import type { PersonalMediaPerson } from "../../src/shared/personal-media";
import type { Rule, RuleCondition } from "../../src/shared/types";

const personA: PersonalMediaPerson = { user_id: "1001", login: "person_a", display_name: "Person_A", media_ids: [12, 15] };
const personB: PersonalMediaPerson = { user_id: "1002", login: "person_b", display_name: "Person_B", media_ids: [18] };
const personC: PersonalMediaPerson = { user_id: "1003", login: "person_c", display_name: "Person_C", media_ids: [] };
const tier: RuleCondition = { field: "twitch.tier", op: "eq", value: "1000" };
const months: RuleCondition = { field: "ctx.sub_months", op: "gte", value: 12 };
const table = (people: unknown[] = [personA, personB]): RuleCondition =>
  ({ field: "twitch.user_id", op: "personal_media", value: { people } });

function makeRule(all: RuleCondition[] = [], patch: Partial<Rule> = {}): Rule {
  return {
    id: 7, record_id: "record-7", event_type: "alertwerk.sub", position: 0, enabled: true, name: "Persönliche Videos",
    conditions: { v: 1, all }, text_override: null, cooldown_s: 0, cooldown_scope: "rule", priority: 0,
    is_fallback: false, include_gifts: false, always_actions: [],
    choices: [{ weight_pct: 100, actions: [{ type: "alert", alert_id: 3 }] }],
    needs_remote: false, tts_user_text: null, updated_at: 1, revision: 1, ...patch
  };
}

const crowd = (count: number): PersonalMediaPerson[] => Array.from({ length: count }, (_, index) =>
  ({ user_id: String(2000 + index), login: `gast_${String(index)}`, display_name: `Gast_${String(index)}`, media_ids: [12] }));

/** Wendet die Änderung auf eine tief eingefrorene Regel an: Wer die Eingabe anfasst, wirft. */
function change(rule: Rule, apply: (rule: Rule) => Rule): Rule {
  return apply(freeze(structuredClone(rule)));
}
function freeze<T>(value: T): T {
  if (typeof value === "object" && value !== null) Object.values(value).forEach(freeze);
  return Object.freeze(value);
}

describe("Tabelle lesen", () => {
  it("liefert die Zeilen und sagt, ob es eine Tabelle gibt", () => {
    expect(personalPeople(makeRule([tier, table()]))).toEqual([personA, personB]);
    expect(personalPeople(makeRule([tier]))).toEqual([]);
    expect(hasPersonalTable(makeRule([tier, table([])]))).toBe(true);
    expect(hasPersonalTable(makeRule([tier]))).toBe(false);
  });

  it("erlaubt eine Tabelle nur in Sub-Regeln, nicht in „Sonst“ und der übernommenen Verlängerungsregel", () => {
    expect(allowsPersonalTable(makeRule())).toBe(true);
    expect(allowsPersonalTable(makeRule([], { event_type: "channel.subscription.gift" }))).toBe(false);
    expect(allowsPersonalTable(makeRule([], { event_type: "channel.raid" }))).toBe(false);
    expect(allowsPersonalTable(makeRule([], { is_fallback: true }))).toBe(false);
    expect(allowsPersonalTable(makeRule([], { is_legacy_fallback: true }))).toBe(false);
  });

  it("nennt eine Person mit Anzeigename, sonst Login, sonst ID", () => {
    expect(personLabel(personA)).toBe("Person_A");
    expect(personLabel({ ...personA, display_name: " " })).toBe("person_a");
    expect(personLabel({ ...personA, display_name: "", login: "" })).toBe("1001");
  });

  it.each([
    ["am Anfang", [table(), tier, months], [1, 2]],
    ["in der Mitte", [tier, table(), months], [0, 2]],
    ["am Ende", [tier, months, table()], [0, 1]]
  ] as const)("behält bei der Tabelle %s die Indizes der sichtbaren Bedingungen", (_name, all, indexes) => {
    expect(visibleConditions(makeRule([...all]))).toEqual([
      { condition: tier, index: indexes[0] }, { condition: months, index: indexes[1] }
    ]);
  });

  it("zeigt ohne Tabelle alle Bedingungen", () => {
    expect(visibleConditions(makeRule([tier]))).toEqual([{ condition: tier, index: 0 }]);
    expect(visibleConditions(makeRule([table()]))).toEqual([]);
  });
});

describe("Tabelle ändern", () => {
  it("legt eine leere Tabelle am Ende an, höchstens eine", () => {
    const rule = change(makeRule([tier, months]), addPersonalTable);
    expect(rule).toEqual(makeRule([tier, months, table([])]));
    expect(addPersonalTable(rule)).toBe(rule);
  });

  it("legt an der Grenze der Bedingungen und in anderen Regeln keine an", () => {
    const twelve = makeRule(Array.from({ length: 12 }, () => tier));
    expect(conditionLimitReached(twelve)).toBe(false);
    expect(addPersonalTable(twelve).conditions.all).toHaveLength(13);
    const full = makeRule(Array.from({ length: 13 }, () => tier));
    expect(conditionLimitReached(full)).toBe(true);
    expect(addPersonalTable(full)).toBe(full);
    expect(conditionLimitReached(makeRule(twelve.conditions.all, { event_type: "channel.raid" }))).toBe(true);
    for (const patch of [{ is_fallback: true }, { is_legacy_fallback: true }, { event_type: "channel.raid" }] as const) {
      const other = makeRule([], patch);
      expect(addPersonalTable(other)).toBe(other);
    }
  });

  // Ein späterer Stand kann Schlüssel tragen, die dieses Dashboard nicht kennt.
  const foreignRow = { ...personA, note: "bleibt" };
  const foreignTable = { ...table(), hint: 1, value: { people: [foreignRow, personB], mode: "x" } } as unknown as RuleCondition;
  const foreignTier = { ...tier, hint: 2 } as RuleCondition;
  const foreignRule = (all: RuleCondition[]): Rule => {
    const rule = makeRule(all);
    return { ...rule, conditions: { ...rule.conditions, extra: true } as Rule["conditions"] };
  };
  const withRows = (people: unknown[]) => ({ ...foreignTable, value: { people, mode: "x" } } as RuleCondition);

  it.each<[string, (rule: Rule) => Rule, unknown[]]>([
    ["Person anhängen", (rule) => addPerson(rule, personC), [foreignRow, personB, personC]],
    ["Person entfernen", (rule) => removePerson(rule, "1002"), [foreignRow]],
    ["Videos setzen", (rule) => setPersonVideos(rule, "1001", [20, 12]), [{ ...foreignRow, media_ids: [20, 12] }, personB]],
    ["Namen auffrischen", (rule) => refreshPersonNames(rule, new Map([["1002", { login: "neu_b", display_name: "Neu_B" }]])),
      [foreignRow, { ...personB, login: "neu_b", display_name: "Neu_B" }]]
  ])("%s lässt Platz, Reihenfolge, andere Bedingungen und unbekannte Schlüssel stehen", (_name, apply, people) => {
    for (const place of [0, 1, 2]) {
      const all: RuleCondition[] = [foreignTier, months];
      all.splice(place, 0, foreignTable);
      const expected: RuleCondition[] = [foreignTier, months];
      expected.splice(place, 0, withRows(people));
      expect(change(foreignRule(all), apply)).toEqual(foreignRule(expected));
    }
  });

  it("entfernt nur die Tabelle", () => {
    expect(change(foreignRule([foreignTier, foreignTable, months]), removePersonalTable)).toEqual(foreignRule([foreignTier, months]));
  });

  it("lässt nach der letzten Person die leere Tabelle stehen", () => {
    const rule = change(makeRule([table([personA]), tier]), (draft) => removePerson(draft, "1001"));
    expect(rule.conditions.all).toEqual([table([]), tier]);
    expect(hasPersonalTable(rule)).toBe(true);
  });

  it("gibt denselben Entwurf zurück, wenn es nichts zu ändern gibt", () => {
    const rule = makeRule([table()]);
    expect(addPerson(rule, { ...personA, media_ids: [] })).toBe(rule);
    expect(removePerson(rule, "1003")).toBe(rule);
    expect(setPersonVideos(rule, "1003", [12])).toBe(rule);
    expect(setPersonVideos(rule, "1001", [12, 15])).toBe(rule);
    const none = makeRule([tier]);
    expect(addPerson(none, personA)).toBe(none);
    expect(removePerson(none, "1001")).toBe(none);
    expect(removePersonalTable(none)).toBe(none);
    const full = makeRule([table(crowd(100))]);
    expect(addPerson(full, personA)).toBe(full);
    expect(personalPeople(addPerson(makeRule([table(crowd(99))]), personA))).toHaveLength(100);
  });

  it("setzt jedes Video nur einmal", () => {
    expect(personalPeople(setPersonVideos(makeRule([table()]), "1002", [18, 12, 18]))[1]!.media_ids).toEqual([18, 12]);
  });
});

describe("Eingabe und Prüfen", () => {
  it.each([
    ["@Person_A ", "person_a"], ["  PERSON_A", "person_a"], [" @ person_a", "person_a"], ["a", "a"],
    ["a".repeat(25), "a".repeat(25)], ["a".repeat(26), null], ["", null], ["  ", null], ["@", null],
    ["person a", null], ["person-a", null], ["pérson", null], ["person_a!", null]
  ])("säubert „%s“ zu %s", (input, expected) => {
    expect(cleanLogin(input)).toBe(expected);
  });

  it("findet eine vorhandene Person über den Namen und über die ID", () => {
    const rule = makeRule([table()]);
    expect(checkNewPerson(rule, { login: "person_b" })).toEqual({ issue: "duplicate", person: personB });
    expect(checkNewPerson(rule, { user_id: "1001" })).toEqual({ issue: "duplicate", person: personA });
    expect(checkNewPerson(rule, { login: "person_c" })).toBeNull();
    expect(checkNewPerson(rule, { user_id: "1003" })).toBeNull();
    const shouted = makeRule([table([{ ...personA, login: "Person_A" }])]);
    expect(checkNewPerson(shouted, { login: "person_a" })).toMatchObject({ issue: "duplicate" });
  });

  it("meldet eine volle Tabelle ab 100 Personen", () => {
    expect(checkNewPerson(makeRule([table(crowd(99))]), { login: "person_a" })).toBeNull();
    const full = makeRule([table(crowd(100))]);
    expect(checkNewPerson(full, { login: "person_a" })).toEqual({ issue: "full" });
    expect(checkNewPerson(full, { login: "gast_5" })).toMatchObject({ issue: "duplicate" });
  });

  it("sperrt das Speichern nur bei einer Zeile ohne Video", () => {
    expect(personalTableSavable(makeRule([table([personA, personC])]))).toBe(false);
    expect(personalTableSavable(makeRule([table()]))).toBe(true);
    expect(personalTableSavable(makeRule([table([])]))).toBe(true);
    expect(personalTableSavable(makeRule([tier]))).toBe(true);
  });
});

describe("Tabelle verloren", () => {
  const everyone = "Ohne Tabelle greift diese Regel nach dem Speichern für alle Subs, nicht mehr nur für die eingetragenen Personen.";
  const conditions = "Ohne Tabelle greift diese Regel nach dem Speichern für alle, auf die die übrigen Bedingungen passen.";

  it("warnt erst, wenn die Tabelle selbst weg ist", () => {
    const stored = makeRule([table([personA])]);
    const emptied = removePerson(stored, "1001");
    expect(lostTableNote(stored, emptied)).toBeNull();
    expect(lostTableNote(stored, removePersonalTable(emptied))).toBe(everyone);
  });

  it("nennt die übrigen Bedingungen", () => {
    expect(lostTableNote(makeRule([table(), tier]), makeRule([tier]))).toBe(conditions);
  });

  it("schweigt bei neuer Regel und bei gespeicherter Regel ohne Tabelle", () => {
    expect(lostTableNote(undefined, makeRule())).toBeNull();
    expect(lostTableNote(makeRule([tier]), makeRule())).toBeNull();
  });
});

describe("Namen auffrischen", () => {
  it("setzt neue Namen ein und behält unbekannte, Videos und Reihenfolge", () => {
    const rule = change(makeRule([table(), tier]), (draft) =>
      refreshPersonNames(draft, new Map([["1001", { login: "neu_a", display_name: "Neu_A" }]])));
    expect(personalPeople(rule)).toEqual([{ ...personA, login: "neu_a", display_name: "Neu_A" }, personB]);
  });

  it("gibt ohne Änderung denselben Entwurf zurück", () => {
    const rule = makeRule([table()]);
    expect(refreshPersonNames(rule, new Map())).toBe(rule);
    expect(refreshPersonNames(rule, new Map([["1001", { login: "person_a", display_name: "Person_A" }],
      ["1009", { login: "fremd", display_name: "Fremd" }]]))).toBe(rule);
    const none = makeRule([tier]);
    expect(refreshPersonNames(none, new Map([["1001", { login: "x", display_name: "X" }]]))).toBe(none);
  });
});

describe("Satz und Schlüssel", () => {
  it("zählt die Personen", () => {
    expect(personCountText(1)).toBe("1 Person");
    expect(personCountText(3)).toBe("3 Personen");
    expect(personalMediaSentence(1)).toBe("Video je Person (1 Person)");
    expect(personalMediaSentence(3)).toBe("Video je Person (3 Personen)");
  });

  it("fragt dieselben Personen unabhängig von der Reihenfolge unter einem Schlüssel ab", () => {
    const ids = ["1002", "1001"];
    expect(keys.userLookup("12", ids)).toEqual(keys.userLookup("12", ["1001", "1002"]));
    expect(ids).toEqual(["1002", "1001"]);
    expect(keys.userLookup("12", ids)).not.toEqual(keys.userLookup("12", ["1001"]));
    expect(keys.userLookup("12", ids).slice(0, 2)).toEqual(["c", "12"]);
  });
});
