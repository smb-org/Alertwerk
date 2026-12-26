import { describe, expect, it } from "vitest";
import { conditionField, expectedText } from "../../src/dashboard/event-log/condition-text";
import { conditionValueText } from "../../src/dashboard/rules/rule-summary";
import { fieldForCondition, fieldsForRuleEvent, type FieldDescriptor } from "../../src/shared/catalog";
import { RULE_EVENT_TYPES } from "../../src/shared/types";

const sample = (descriptor: FieldDescriptor): unknown =>
  descriptor.type === "bool" ? true : descriptor.type === "int" ? 7 : descriptor.type === "time" ? "2030-01-02T03:04:00.000Z"
    : descriptor.enumValues ? descriptor.enumValues[0] : "Beispiel";

describe("Soll und Ist in Worten", () => {
  it("zeigt für jedes Feld des Katalogs Beschriftungen, Einheiten und Ja/Nein", () => {
    const fields = RULE_EVENT_TYPES.flatMap((type) => fieldsForRuleEvent(type));
    expect(fields.length).toBeGreaterThan(100);
    for (const descriptor of fields) {
      for (const value of descriptor.enumValues ?? [sample(descriptor)]) {
        const text = conditionValueText(value, descriptor);
        const list = conditionValueText([value, value], descriptor);
        if (descriptor.enumValues) {
          // Rohschlüssel sind klein geschrieben oder Stufenzahlen; Beschriftungen nie.
          expect(text, `${descriptor.field} ${String(value)}`).not.toBe(value);
          expect(list, descriptor.field).not.toContain(`${String(value)},`);
        }
        if (descriptor.type === "bool") expect(text, descriptor.field).toBe("Ja");
        // Nur die Session-Summe hat je Ereignisart eine andere Einheit.
        if (descriptor.type === "int" && descriptor.field !== "ctx.session_amount") {
          expect(text, descriptor.field).toMatch(/^7 \p{Lu}/u);
          expect(list, descriptor.field).toMatch(/^7, 7 \p{Lu}/u);
        }
        if (descriptor.type === "time") expect(text, descriptor.field).not.toContain("T03");
      }
      for (const op of descriptor.operators.filter((item) => !item.endsWith("_list"))) {
        const text = expectedText({ field: descriptor.field, op, value: op === "between" ? [sample(descriptor), sample(descriptor)]
          : sample(descriptor) }, descriptor, { known: true, truncated: false });
        expect(text, `${descriptor.field} ${op}`).not.toMatch(/twitch\.|ctx\.|\btrue\b|\bfalse\b|Bedingung|enthält enthält/u);
      }
    }
    expect(conditionField("channel.raid", "ctx.role")?.label).toBe("Rolle");
    expect(conditionValueText(["vip", "mod"], fieldForCondition("alertwerk.sub", "ctx.role"))).toBe("VIP, Moderator");
    expect(conditionValueText(3, fieldForCondition("channel.subscription.gift", "twitch.total"))).toBe("3 Subs");
    expect(conditionValueText({ time: "21:14", day: 5 }, undefined)).toBe("21:14, Fr");
  });

  it("sagt, warum ein Soll fehlt oder gekürzt ist", () => {
    const name = conditionField("channel.raid", "twitch.from_broadcaster_user_name")!;
    const bare = { field: name.field, op: "contains" };
    expect(expectedText(bare, name, { known: true, truncated: false }))
      .toBe("Raider (Anzeigename) enthält (Name steht in der Regel)");
    expect(expectedText(bare, name, { known: false, truncated: false }))
      .toBe("Raider (Anzeigename) enthält (Vergleichswert nicht gespeichert)");
    const viewers = conditionField("channel.raid", "twitch.viewers")!;
    expect(expectedText({ field: viewers.field, op: "gte" }, viewers, { known: true, truncated: true }))
      .toBe("Anzahl Raider mindestens (Vergleichswert gekürzt)");
    expect(expectedText({ field: viewers.field, op: "in", value: [1, 2, 3, 4, 5, 6, 7, 8, "…"] }, viewers,
      { known: true, truncated: false })).toBe("Anzahl Raider ist einer von 1, 2, 3, 4, 5, 6, 7, 8, … Zuschauer (gekürzt)");

    const listed = { field: "twitch.from_broadcaster_user_id", op: "in_list", value: { list_id: 4 } };
    const user = conditionField("channel.raid", listed.field)!;
    expect(expectedText(listed, user, { known: true, truncated: false, lists: [{ id: 4, name: "Stammgäste" }] }))
      .toBe("Raider (Nutzer) ist in Liste „Stammgäste“");
    // Mit Ereignisart derselbe Satz wie im Editor und im Linienplan (#205).
    const shared = { known: true, truncated: false, eventType: "channel.raid" as const, lists: [{ id: 4, name: "Stammgäste" }] };
    expect(expectedText(listed, user, shared)).toBe("Raider in Stammgäste");
    expect(expectedText({ field: viewers.field, op: "gte", value: 5 }, viewers, shared)).toBe("ab 5 Zuschauern");
    expect(expectedText(listed, user, { known: true, truncated: false, lists: [] }))
      .toBe("Raider (Nutzer) ist in Liste (Liste gelöscht)");
  });
});
