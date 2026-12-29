import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { render } from "@testing-library/react";
import {
  examplePlaceholdersForType, placeholderNames, resolveEditorScene, sampleTextForTemplate
} from "../../src/dashboard/editor/preview";
import { TextTemplateEditor } from "../../src/dashboard/rules/TextTemplateEditor";
import { EXPECTED_VERSIONS, parseEvent, subscriptionUpgradeTestStamp } from "../../src/events";
import { fixtureFor } from "../../src/fixtures";
import { PLACEHOLDERS_BY_EVENT } from "../../src/shared/catalog";
import { sceneAlert } from "./scene-test-utils";
import { EVENT_TYPES, type RuleCondition } from "../../src/shared/types";

describe("example placeholders", () => {
  it("fill every placeholder in the editor, whatever the event", () => {
    const values = examplePlaceholdersForType("channel.cheer");
    expect(values.viewers).toBe("24");
    expect(values.count).toBe("12");
  });

  it("fill only what the event fills live when previewing a rule", () => {
    const cheer = examplePlaceholdersForType("channel.cheer", true);
    expect(cheer.amount).not.toBe("");
    expect(cheer.message).not.toBe("");
    // Ein Raid-Alert unter einer Cheer-Regel: `{viewers}` bleibt leer wie live.
    expect(cheer.viewers).toBe("");
    expect(cheer.category).toBe("");
    expect(cheer.count).toBe("");
    const raid = examplePlaceholdersForType("channel.raid", true);
    expect(raid.viewers).toBe("5");
    expect(raid.amount).not.toBe("");
    expect(raid.message).toBe("");
  });

  it("shows the months a test of the same event sends", () => {
    for (const onlyLive of [true, false]) {
      expect(examplePlaceholdersForType("channel.subscribe", onlyLive)).toMatchObject({ months: "1", duration_months: "1" });
      expect(examplePlaceholdersForType("channel.subscription.message", onlyLive))
        .toMatchObject({ months: "6", duration_months: "1" });
    }
  });

  it("follows the conditions of a sub rule like its test does", () => {
    const values = (condition?: RuleCondition) => examplePlaceholdersForType("channel.subscribe", true,
      { v: 1, all: condition ? [condition] : [] });
    expect(values()).toMatchObject({ months: "1", duration_months: "1", previous_tier: "", upgrade_kind: "" });
    expect(values({ field: "ctx.upgrade", op: "eq", value: true }))
      .toMatchObject({ months: "", previous_tier: "Stufe 1", upgrade_kind: "Höhere Stufe" });
    expect(values({ field: "ctx.upgrade_kind", op: "eq", value: "prime" }))
      .toMatchObject({ months: "", upgrade_kind: "Prime zu bezahlt" });
    expect(values({ field: "ctx.duration_months", op: "gte", value: 3 })).toMatchObject({ months: "1", duration_months: "3" });
  });

  it("uses the event fields of the rule test for both sub types", () => {
    const values = (type: string, condition: RuleCondition) => examplePlaceholdersForType(type, true, { v: 1, all: [condition] });
    expect(values("channel.subscribe", { field: "twitch.is_gift", op: "eq", value: true }).months).toBe("");
    expect(values("channel.subscribe", { field: "twitch.tier", op: "eq", value: "3000" }).tier).toBe("Stufe 3");
    expect(values("channel.subscription.message", { field: "twitch.duration_months", op: "eq", value: 3 }))
      .toMatchObject({ name: "Mara", months: "6", duration_months: "3", message: "Hallo zusammen!" });
    expect(values("channel.subscription.message", { field: "ctx.sub_months", op: "gte", value: 12 }).months).toBe("12");
  });

  it("never fills a name the catalog does not list for the event", () => {
    // Der Beispiel-Sub ist kein Upgrade, die Beispielnachricht kein Befehl: Das bleibt leer wie im Test, nur der Chat
    // zeigt einen Beispielbefehl.
    const empty = (type: string) => type === "channel.chat.message" ? []
      : ["command", "args", ...(type === "channel.subscribe" ? ["previous_tier", "upgrade_kind"] : [])];
    for (const type of EVENT_TYPES) {
      const filled = Object.entries(examplePlaceholdersForType(type, true))
        .filter(([key, value]) => value !== "" && key !== "ai" && key !== "event" && key !== "channel").map(([key]) => key);
      expect(filled.sort(), type).toEqual(PLACEHOLDERS_BY_EVENT[type].filter((name) => !empty(type).includes(name)).sort());
    }
  });

  it("show for every event what its test sends", () => {
    for (const type of EVENT_TYPES) {
      const event = fixtureFor(type);
      if (type === "channel.subscribe") event.alertwerk_sub = subscriptionUpgradeTestStamp({});
      const parsed = parseEvent(type, EXPECTED_VERSIONS[type], event);
      if (!parsed.ok) throw new Error(`parse_failed: ${type} ${parsed.field}`);
      const live = [...PLACEHOLDERS_BY_EVENT[type], "channel"].filter((name) => name !== "category");
      const values = examplePlaceholdersForType(type, true);
      const editor = examplePlaceholdersForType(type);
      for (const name of live) {
        const sent = String(parsed.event.placeholders[name] ?? "");
        const example = type === "channel.chat.message" ? { command: "!hallo", args: "an alle" }[name] : undefined;
        expect(values[name], `${type} ${name}`).toBe(example ?? sent);
        // Im Editor steht nur dort ein Beispiel, wo der Test nichts füllt (#39).
        if (sent) expect(editor[name], `${type} ${name}`).toBe(sent);
        else expect(editor[name], `${type} ${name}`).not.toBe("");
      }
      for (const { event: phrase } of [values, editor]) expect(phrase, type).toBe(parsed.event.placeholders.event);
    }
    expect(examplePlaceholdersForType("channel.raid", true).category).toBe("Just Chatting");
  });

  it("take own test values, on top of the conditions of a sub rule", () => {
    expect(examplePlaceholdersForType("channel.raid", false, undefined, { from_broadcaster_user_name: "Tom", viewers: 80 }))
      .toMatchObject({ name: "Tom", viewers: "80", amount: "80", category: "Just Chatting" });
    const months: RuleCondition = { field: "ctx.sub_months", op: "gte", value: 12 };
    expect(examplePlaceholdersForType("channel.subscription.message", true, { v: 1, all: [months] },
      { cumulative_months: 24, "message.text": "Zwei Jahre!" })).toMatchObject({ months: "24", message: "Zwei Jahre!" });
  });

  it("name nobody for an anonymous event, even with an own name", () => {
    for (const type of ["channel.cheer", "channel.subscription.gift"]) for (const onlyLive of [true, false]) {
      expect(examplePlaceholdersForType(type, onlyLive, undefined, { is_anonymous: true, user_name: "Tom" }).name, type).toBe("");
    }
  });

  it("keep the sample event when an unfinished condition gives no valid event", () => {
    const sample = { name: "Mara", months: "6", tier: "Stufe 1", message: "Hallo zusammen!" };
    for (const [field, op, value] of [["twitch.user_id", "eq", ""], ["twitch.cumulative_months", "gte", Number.NaN],
      ["twitch.cumulative_months", "in", "3, 6"]] as const) {
      const all: RuleCondition[] = [{ field: "ctx.sub_kind", op: "eq", value: "renewal" }, { field, op, value }];
      const values = (own?: Record<string, unknown>) =>
        examplePlaceholdersForType("channel.subscription.message", true, { v: 1, all }, own);
      expect(values(), field).toMatchObject(sample);
      expect(values({ user_name: "Tom" }), field).toMatchObject({ ...sample, name: "Tom" });
      expect(values({ user_name: "Tom", streak_months: "3, 6" }), field).toMatchObject(sample);
    }
  });

  it("show an example command in every chat preview until the message has one", () => {
    const text = "{command}|{args}|{message}|{event}";
    const shown = (all: RuleCondition[]) => {
      const conditions = { v: 1 as const, all };
      const view = render(createElement(TextTemplateEditor, { eventType: "channel.chat.message", conditions, value: text,
        onChange: () => undefined }));
      const field = view.container.querySelector("[data-text-preview]")!.textContent;
      view.unmount();
      const { doc } = sceneAlert();
      const scene = resolveEditorScene(doc, [], { w: 1920, h: 1080 }, "channel.chat.message", "normal", undefined, undefined,
        text, true, 0, false, conditions);
      return [field, scene.layers.find((layer) => layer.id === "main")?.text];
    };
    const sample = "!hallo|an alle|Hallo zusammen!|schreibt im Chat";
    expect(shown([])).toEqual([sample, sample]);
    expect(sampleTextForTemplate(text, "channel.chat.message")).toBe(sample);
    const command = "!so|Tom|!so Tom|schreibt !so";
    expect(shown([{ field: "twitch.message.text", op: "eq", value: "!so Tom" }])).toEqual([command, command]);
    expect(examplePlaceholdersForType("channel.chat.message", false, undefined, { "message.text": "!so Tom" }))
      .toMatchObject({ command: "!so", args: "Tom", event: "schreibt !so" });
  });

  it("offers the editor chips the catalog lists", () => {
    for (const type of EVENT_TYPES) {
      const chips = placeholderNames(type).filter((name) => name !== "event" && name !== "channel" && name !== "ai");
      expect(chips, type).toEqual([...PLACEHOLDERS_BY_EVENT[type]]);
    }
  });
});

describe("scene of a rule preview", () => {
  function mainText(type: string, onlyLive: boolean): string | undefined {
    const alert = sceneAlert();
    const main = alert.doc.layers[0]!;
    if (main.type !== "text") throw new Error("Fixture must contain a text layer.");
    main.text = "{viewers} Zuschauer, {amount} Bits";
    const scene = resolveEditorScene(alert.doc, [], { w: 1920, h: 1080 }, type, "normal", undefined, undefined, null, onlyLive);
    return scene.layers.find((layer) => layer.id === "main")?.text;
  }

  it("leaves a placeholder of another event empty, as live", () => {
    expect(mainText("channel.cheer", true)).toBe("Zuschauer, 100 Bits");
  });

  it("keeps filling every placeholder elsewhere", () => {
    expect(mainText("channel.cheer", false)).toBe("24 Zuschauer, 100 Bits");
  });
});
