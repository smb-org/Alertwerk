import { describe, expect, it } from "vitest";
import {
  insertVariants, missingVariants, restoredName, scaleWeights, variantVersions, type RuleChangeEntry, type RuleVariant
} from "../../src/channel/changes/merge";
import type { ChangeActor } from "../../src/shared/changes";

const ACTOR: ChangeActor = { kind: "user", id: "person-1", login: "beispiel_mod", role: "manager" };
const play = (id: number, ...more: unknown[]): unknown[] => [{ type: "alert", alert_id: id }, ...more];
const say = (text: string): unknown => ({ type: "chat_reply", mode: "fixed", text });
const variant = (weight: number, actions: unknown[]): RuleVariant => ({ weight_pct: weight, actions });
const sum = (weights: readonly number[]): number => weights.reduce((total, weight) => total + weight, 0);

describe("scaleWeights", () => {
  it("verteilt nach größten Resten, bei Gleichstand an den früheren Index", () => {
    expect(scaleWeights([33, 33, 34], 80)).toEqual([27, 26, 27]);
    expect(scaleWeights([1, 1, 1], 100)).toEqual([34, 33, 33]);
    expect(scaleWeights([50], 100)).toEqual([100]);
  });

  it("Gewicht 0 bleibt 0, solange ein anderes größer ist", () => {
    expect(scaleWeights([0, 30, 0, 20], 100)).toEqual([0, 60, 0, 40]);
    expect(scaleWeights([0, 1, 1, 1], 100)).toEqual([0, 34, 33, 33]);
  });

  it("verteilt gleichmäßig, wenn alle auf 0 stehen", () => {
    expect(scaleWeights([0, 0, 0], 100)).toEqual([34, 33, 33]);
  });

  it("ergibt immer genau die Summe", () => {
    for (let first = 0; first <= 100; first += 7) {
      for (let second = 0; second <= 100 - first; second += 3) {
        for (const total of [0, 1, 37, 99, 100]) {
          const scaled = scaleWeights([first, second, 100 - first - second], total);
          expect(sum(scaled)).toBe(total);
          expect(scaled.every((weight) => Number.isInteger(weight) && weight >= 0)).toBe(true);
        }
      }
    }
    expect(scaleWeights([], 100)).toEqual([]);
  });
});

describe("insertVariants", () => {
  const insert = (choices: RuleVariant[], ...variants: Array<RuleVariant & { index: number }>): ReturnType<typeof insertVariants> =>
    insertVariants({ choices }, variants.map((item) => ({ seq: 1, ...item })));

  /** Removes the variants with these actions one after the other, like the editor does, and puts them all back. */
  function removeAndInsert(before: RuleVariant[], gone: unknown[][]): { left: RuleVariant[]; result: ReturnType<typeof insertVariants> } {
    let left = before;
    const removed = gone.map((actions, step) => {
      const index = left.findIndex((choice) => JSON.stringify(choice.actions) === JSON.stringify(actions));
      const { weight_pct } = left[index]!;
      const others = left.filter((_, at) => at !== index);
      const weights = scaleWeights(others.map((choice) => choice.weight_pct), 100);
      left = others.map((choice, at) => ({ ...choice, weight_pct: weights[at]! }));
      return { seq: step + 1, index, weight_pct, actions };
    });
    return { left, result: insertVariants({ choices: left }, removed) };
  }

  it("nimmt nacheinander entfernte Varianten rückwärts zurück", () => {
    const [a1, a2, b, c] = [play(1, say("a")), play(1, say("b")), play(2), play(3)];
    const cases: Array<[number[], unknown[][]]> = [
      [[60, 20, 20], [a1, a2]], [[60, 20, 20], [a2, a1]], [[40, 30, 30], [a1, a2]], [[20, 60, 20], [a1, a2]]];
    for (const [weights, gone] of cases) {
      const before = [a1, a2, b].map((actions, index) => variant(weights[index]!, actions));
      const { left, result } = removeAndInsert(before, gone);
      expect(left).toEqual([variant(100, b)]);
      expect(result, JSON.stringify(weights)).toEqual({ ok: true, rule: { choices: before } });
    }
    // The places are those of the states in between.
    const four = [variant(25, b), variant(25, a1), variant(25, c), variant(25, a2)];
    for (const gone of [[a1, c, a2], [a2, a1, c], [c, a2, a1]]) {
      expect(removeAndInsert(four, gone).result).toEqual({ ok: true, rule: { choices: four } });
    }
  });

  it("setzt zwei völlig gleiche Varianten aus getrennten Einträgen beide wieder ein", () => {
    const before = [variant(25, play(1)), variant(25, play(1)), variant(50, play(2))];
    expect(removeAndInsert(before, [play(1), play(1)])).toEqual({ left: [variant(100, play(2))],
      result: { ok: true, rule: { choices: before } } });
  });

  it("setzt zehn nacheinander entfernte Varianten wieder ein", () => {
    const before = Array.from({ length: 10 }, (_, index) => variant(10, play(index + 1)));
    const all = before.map((choice) => [...choice.actions]);
    expect(removeAndInsert(before, all)).toEqual({ left: [], result: { ok: true, rule: { choices: before } } });
    expect(removeAndInsert(before, all.slice(1)).result).toEqual({ ok: true, rule: { choices: before } });
  });

  it("50/50 wird nach Entfernen und Einfügen wieder 50/50", () => {
    expect(insert([variant(100, play(2))], { index: 0, ...variant(50, play(1)) }))
      .toEqual({ ok: true, rule: { choices: [variant(50, play(1)), variant(50, play(2))] } });
  });

  it("drei Varianten 33/33/34 mit eingefügten 20 ergeben genau 100", () => {
    const result = insert([variant(33, play(1)), variant(33, play(2)), variant(34, play(3))],
      { index: 3, ...variant(20, play(4)) });
    expect(result.ok && result.rule.choices.map((choice) => choice.weight_pct)).toEqual([27, 26, 27, 20]);
  });

  it("lässt alles andere an der Regel und die Eingabe unverändert", () => {
    const rule = { name: "Später umbenannt", enabled: false, choices: [variant(100, play(2, say("neu")))] };
    const before = structuredClone(rule);
    expect(insertVariants(rule, [{ seq: 1, index: 5, ...variant(0, play(1)) }])).toEqual({ ok: true,
      rule: { ...before, choices: [variant(100, play(2, say("neu"))), variant(0, play(1))] } });
    expect(rule).toEqual(before);
  });

  it("setzt mehrere Varianten an ihre alten Plätze", () => {
    const result = insert([variant(100, play(2))],
      { index: 2, ...variant(30, play(3)) }, { index: 0, ...variant(20, play(1)) });
    expect(result).toEqual({ ok: true, rule: { choices: [variant(20, play(1)), variant(50, play(2)), variant(30, play(3))] } });
  });

  it("lehnt die elfte Variante ab", () => {
    const ten = Array.from({ length: 10 }, (_, index) => variant(10, play(index + 1)));
    expect(insert(ten, { index: 0, ...variant(5, play(11)) })).toEqual({ ok: false, reason: "too_many" });
    expect(insert(ten.slice(1), { index: 0, ...variant(5, play(11)) }).ok).toBe(true);
    // One that is already there needs no place.
    expect(insert(ten, { index: 0, ...variant(5, play(3)) })).toEqual({ ok: true, rule: { choices: ten } });
  });

  it("lehnt ab, wenn die alten Gewichte schon 100 ergeben", () => {
    const now = [variant(100, [{ type: "ignore", count_as: null }])];
    expect(insert(now, { index: 0, ...variant(100, play(1)) })).toEqual({ ok: false, reason: "no_weight_left" });
    expect(insert(now, { index: 0, ...variant(60, play(1)) }, { index: 1, ...variant(60, play(2)) }))
      .toEqual({ ok: false, reason: "no_weight_left" });
    expect(insert(now, { index: 0, ...variant(99, play(1)) }).ok).toBe(true);
  });

  it("füllt eine Regel ohne Varianten auf genau 100", () => {
    expect(insert([], { index: 0, ...variant(100, play(1)) })).toEqual({ ok: true, rule: { choices: [variant(100, play(1))] } });
    expect(insert([], { index: 0, ...variant(20, play(1)) }, { index: 1, ...variant(60, play(2)) }))
      .toEqual({ ok: true, rule: { choices: [variant(25, play(1)), variant(75, play(2))] } });
  });

  it("zwei Varianten desselben Alerts zählen einzeln", () => {
    expect(insert([variant(100, play(2))],
      { index: 0, ...variant(30, play(1, say("a"))) }, { index: 1, ...variant(20, play(1, say("b"))) }))
      .toEqual({ ok: true, rule: { choices: [variant(30, play(1, say("a"))), variant(20, play(1, say("b"))), variant(50, play(2))] } });
  });

  it("eine schon gleich vorhandene Variante kommt nicht doppelt", () => {
    const now = [variant(70, play(1, say("a"))), variant(30, play(2))];
    // Another weight or order of keys makes no other variant.
    const same = [{ alert_id: 1, type: "alert" }, say("a")];
    expect(insert(now, { index: 0, ...variant(40, same) })).toEqual({ ok: true, rule: { choices: now } });
    // One in the rule of today stands for all equal ones, from whatever entry.
    expect(insertVariants({ choices: now }, [{ seq: 1, index: 0, ...variant(20, same) }, { seq: 2, index: 1, ...variant(20, same) }]))
      .toEqual({ ok: true, rule: { choices: now } });
  });
});

/** An entry that took the variants at `gone` out of `choices` or gave them other actions. Alert 1 is `alert-a`. */
function entry(seq: number, choices: RuleVariant[], gone: number[], extra: Partial<RuleChangeEntry> = {}): RuleChangeEntry {
  return { seq, at: seq * 1_000, actor: ACTOR, before: { choices: JSON.stringify(choices) },
    refs: { alerts: [{ id: 1, record_id: "alert-a", name: "A" }, { id: 2, record_id: "alert-b", name: "B" }] },
    removed: gone.map((index) => ({ index, weight_pct: choices[index]!.weight_pct, actions: choices[index]!.actions,
      alert_record_ids: [(choices[index]!.actions[0] as { alert_id: number }).alert_id === 1 ? "alert-a" : "alert-b"] })),
    ...extra };
}

/** Per variant its versions as `seq:weight:text`. */
function versionsOf(entries: RuleChangeEntry[], recordId = "alert-a"): string[][] {
  const groups: string[][] = [];
  for (const version of variantVersions(entries, recordId)) {
    const text = (version.actions[1] as { text?: string } | undefined)?.text ?? "";
    (groups[version.variant] ??= []).push(`${String(version.seq)}:${String(version.weight_pct)}:${text}`);
  }
  return groups;
}

describe("variantVersions", () => {
  const other = variant(50, play(2));

  it("nennt Eintrag, Gewicht, Aktionen, Person und Zeit", () => {
    expect(variantVersions([entry(7, [other, variant(50, play(1, say("a")))], [1])], "alert-a")).toEqual([
      { variant: 0, seq: 7, at: 7_000, actor: ACTOR, index: 1, weight_pct: 50, actions: play(1, say("a")) }]);
    expect(variantVersions([entry(7, [other, variant(50, play(1))], [1])], "alert-b")).toEqual([]);
    expect(variantVersions([], "alert-a")).toEqual([]);
  });

  it("Zusatzaktionen vorher geändert: zwei Fassungen, die neueste zuerst", () => {
    const entries = [entry(1, [variant(50, play(1, say("alt"))), other], [0]), entry(2, [variant(50, play(1, say("neu"))), other], [0])];
    expect(versionsOf(entries)).toEqual([["2:50:neu", "1:50:alt"]]);
    expect(versionsOf([...entries].reverse())).toEqual([["2:50:neu", "1:50:alt"]]);
  });

  it("nur Gewicht geändert: eine Fassung mit dem letzten Gewicht", () => {
    expect(versionsOf([entry(1, [variant(50, play(1, say("a"))), other], [0]),
      entry(4, [variant(20, play(1, say("a"))), variant(80, play(2))], [0])])).toEqual([["4:20:a"]]);
  });

  it("zwei Varianten desselben Alerts, nacheinander entfernt, sind keine Fassungen voneinander", () => {
    const [a, b] = [variant(30, play(1, say("a"))), variant(20, play(1, say("b")))];
    expect(versionsOf([entry(1, [a, b, other], [0]), entry(2, [variant(29, play(1, say("b"))), variant(71, play(2))], [0])]))
      .toEqual([["1:30:a"], ["2:29:b"]]);
    expect(versionsOf([entry(1, [a, b, other], [0, 1])])).toEqual([["1:30:a"], ["1:20:b"]]);
  });

  it("ordnet eine geänderte Fassung der richtigen von zwei Varianten zu", () => {
    const [a, b, c] = [variant(30, play(1, say("a"))), variant(20, play(1, say("b"))), variant(30, play(1, say("c")))];
    expect(versionsOf([entry(1, [a, b, other], [0]), entry(2, [c, b, other], [0]), entry(3, [b, other], [0])]))
      .toEqual([["2:30:c", "1:30:a"], ["3:20:b"]]);
    // Both changed at once: the place tells which is which.
    const d = variant(20, play(1, say("d")));
    expect(versionsOf([entry(1, [a, b, other], [0, 1]), entry(2, [c, d, other], [0, 1])]))
      .toEqual([["2:30:c", "1:30:a"], ["2:20:d", "1:20:b"]]);
  });

  it("bei mehreren neuen entscheidet der Platz, nicht wer zuerst kommt", () => {
    // `a` became `c`; `b` was added later, in the place of another variant before it.
    const [a, b, c] = [variant(50, play(1, say("a"))), variant(50, play(1, say("b"))), variant(50, play(1, say("c")))];
    expect(versionsOf([entry(1, [variant(50, [{ type: "ignore", count_as: null }]), a], [1]), entry(2, [b, c], [0, 1])]))
      .toEqual([["2:50:c", "1:50:a"], ["2:50:b"]]);
  });

  it("zwei völlig gleiche Varianten bleiben zwei", () => {
    const same = variant(25, play(1, say("a")));
    expect(versionsOf([entry(1, [same, same, other], [0]), entry(2, [variant(33, play(1, say("a"))), other], [0])]))
      .toEqual([["1:25:a"], ["2:33:a"]]);
  });

  it("ein zwischendurch wieder eingetragener Alert ist eine weitere Fassung", () => {
    expect(versionsOf([entry(1, [variant(50, play(1, say("alt"))), other], [0]),
      entry(5, [variant(90, play(2)), variant(10, play(1, say("neu")))], [1])])).toEqual([["5:10:neu", "1:50:alt"]]);
  });

  it("vergleicht Alerts über ihre record_id, nicht über die Zahl", () => {
    // The alert was restored with another id in between, and its old id belongs to another one.
    const moved = entry(3, [variant(40, play(9, say("a"))), other], [], {
      refs: { alerts: [{ id: 9, record_id: "alert-a", name: "A" }, { id: 1, record_id: "alert-c", name: "C" }] },
      removed: [{ index: 0, weight_pct: 40, actions: play(9, say("a")), alert_record_ids: ["alert-a"] }] });
    expect(versionsOf([entry(1, [variant(50, play(1, say("a"))), other], [0]), moved])).toEqual([["3:40:a"]]);
  });

  it("verträgt fehlende und defekte Angaben", () => {
    const actions = play(1, say("a"));
    const removed = [{ index: 0, weight_pct: 50, actions, alert_record_ids: ["alert-a"] }];
    for (const extra of [{ before: null }, { before: { choices: "{" } }, { refs: null }, { refs: { unreadable: true } }]) {
      expect(versionsOf([entry(1, [variant(50, actions)], [0], { removed, ...extra })])).toEqual([["1:50:a"]]);
    }
    for (const broken of [null, "text", [null, 5, { index: 0 }, { fallback_alert_record_id: "alert-a", path: "always_actions[0]" }]]) {
      expect(variantVersions([entry(1, [variant(50, actions)], [], { removed: broken })], "alert-a")).toEqual([]);
    }
  });
});

describe("missingVariants", () => {
  const version = (group: number, seq: number, text: string): { variant: number; seq: number; actions: unknown[] } =>
    ({ variant: group, seq, actions: play(1, say(text)) });
  const missing = (texts: string[], ...versions: Array<ReturnType<typeof version>>): string[] =>
    missingVariants({ choices: texts.map((text) => variant(10, play(1, say(text)))) }, versions)
      .map((item) => `${String(item.variant)}:${(item.actions[1] as { text: string }).text}`);

  it("lässt eine ganze Gruppe weg, wenn eine ihrer Fassungen schon in der Regel steht", () => {
    expect(missing(["alt"], version(0, 2, "neu"), version(0, 1, "alt"), version(1, 3, "b"))).toEqual(["1:b"]);
    expect(missing([], version(0, 2, "neu"), version(0, 1, "alt"))).toEqual(["0:neu", "0:alt"]);
  });

  it("eine Variante der Regel erledigt nur eine Gruppe, die mit der neuesten gleichen Fassung", () => {
    expect(missing(["a"], version(0, 2, "c"), version(0, 1, "a"), version(1, 3, "a"))).toEqual(["0:c"]);
    expect(missing(["a", "c"], version(0, 2, "c"), version(0, 1, "a"), version(1, 3, "a"))).toEqual([]);
  });

  it("nennt nichts, was insertVariants auslassen würde", () => {
    expect(missing(["a"], version(0, 1, "a"), version(1, 2, "a"))).toEqual([]);
  });
});

describe("restoredName", () => {
  const name = (wanted: string, taken: string[], limit = 80): string => restoredName(wanted, (value) => taken.includes(value), limit);

  it("lässt einen freien Namen stehen", () => {
    expect(name("Tanz", [])).toBe("Tanz");
  });

  it("belegter Name bekommt den Zusatz, dann eine Zahl", () => {
    expect(name("Tanz", ["Tanz"])).toBe("Tanz wiederhergestellt");
    expect(name("Tanz", ["Tanz", "Tanz wiederhergestellt"])).toBe("Tanz wiederhergestellt 2");
    expect(name("Tanz", ["Tanz", "Tanz wiederhergestellt", "Tanz wiederhergestellt 2"])).toBe("Tanz wiederhergestellt 3");
  });

  it("80 Zeichen mit Emoji am Ende bleiben gültig", () => {
    const suffix = " wiederhergestellt";
    const room = 80 - suffix.length;
    for (const emoji of ["😀", "👩‍👩‍👧", "🇩🇪", "e\u0301"]) {
      // The emoji ends exactly where the shortened name has to end, or one to all of its units later.
      for (let over = 0; over <= emoji.length; over += 1) {
        const start = "x".repeat(room - emoji.length + over);
        const long = `${start}${emoji}`.padEnd(80, "y");
        const restored = name(long, [long]);
        expect(restored).toBe(`${over === 0 ? start + emoji : start.slice(0, room)}${suffix}`);
        expect(restored.length).toBeLessThanOrEqual(80);
      }
    }
    const long = `${"x".repeat(78)}😀`;
    expect(name(long, [long, `${"x".repeat(62)}${suffix}`])).toBe(`${"x".repeat(60)}${suffix} 2`);
  });

  it("hält die Grenzen für Listen und Zähler ein und lässt kein doppeltes Leerzeichen", () => {
    const list = `${"Gast ".repeat(7)}Liste`;
    expect(name(list, [list], 40)).toBe("Gast Gast Gast Gast Ga wiederhergestellt");
    const spaced = `${"x".repeat(21)} ${"y".repeat(18)}`;
    expect(name(spaced, [spaced], 40)).toBe(`${"x".repeat(21)} wiederhergestellt`);
  });
});
