import { describe, expect, it } from "vitest";
import { createStandardAlertDocument, STARTER_COMPOSITIONS } from "../../src/composition-presets";
import { validateComposition } from "../../src/shared/compose";
import { RULE_EVENT_TYPES } from "../../src/shared/types";
import { SCENE_RULE_TYPES } from "../../src/shared/overlays";
import { eventLabels } from "../../src/dashboard/labels";
import { ApiError } from "../../src/dashboard/data/api";
import { createProblem } from "../../src/dashboard/scenes/scene-add";
import { createSceneAlertDocument, createSceneRule, rulesForSceneTrigger, sceneAlertTriggers, type SceneAlertPreset } from "../../src/dashboard/scenes/scene-new-alert";

type Box = { x: number; y: number; w: number; h: number };

function boxInScene(doc: ReturnType<typeof createSceneAlertDocument>, layer: { x: number; y: number; w: number; h: number }): Box {
  const frame = doc.frame!;
  const frameHeight = frame.sw * 1920 / 1080 * frame.h / frame.w;
  return { x: frame.x + frame.sw * layer.x / 100, y: frame.y + frameHeight * layer.y / 100,
    w: frame.sw * layer.w / 100, h: frameHeight * layer.h / 100 };
}

function overlaps(left: Box, right: Box): boolean {
  return left.x < right.x + right.w && right.x < left.x + left.w &&
    left.y < right.y + right.h && right.y < left.y + left.h;
}

function expectLayersInsidePanel(doc: ReturnType<typeof createSceneAlertDocument>): void {
  const panelLayer = doc.layers.find((layer) => layer.id === "panel")!;
  const panel = boxInScene(doc, panelLayer);
  const visible = doc.layers.filter((layer) => layer.type === "text" || layer.type === "avatar" || layer.type === "image");
  const boxes = visible.map((layer) => boxInScene(doc, layer));
  for (const box of boxes) {
    expect(box.x).toBeGreaterThanOrEqual(panel.x);
    expect(box.y).toBeGreaterThanOrEqual(panel.y);
    expect(box.x + box.w).toBeLessThanOrEqual(panel.x + panel.w);
    expect(box.y + box.h).toBeLessThanOrEqual(panel.y + panel.h);
  }
  for (let left = 0; left < boxes.length; left += 1) {
    for (let right = left + 1; right < boxes.length; right += 1) expect(overlaps(boxes[left]!, boxes[right]!)).toBe(false);
  }
}

describe("Vorlagen für Alerts in einer Szene", () => {
  it("bietet alle Regelarten außer Chatnachricht und Test in der Reihenfolge des Servers an", () => {
    expect(sceneAlertTriggers.map(({ eventType }) => eventType)).toEqual(SCENE_RULE_TYPES);
    expect(sceneAlertTriggers.map(({ eventType }) => eventType)).toEqual(
      RULE_EVENT_TYPES.filter((type) => type !== "channel.chat.message" && type !== "alertwerk.test"));
    expect(sceneAlertTriggers.every(({ eventType, label }) => label === eventLabels[eventType])).toBe(true);
  });

  it.each<SceneAlertPreset>(["banner", "card"])("macht die Vorlage %s für jeden Auslöser gültig und sichtbar", (preset) => {
    for (const { eventType } of sceneAlertTriggers) {
      const doc = createSceneAlertDocument(preset, eventType);
      expect(validateComposition(doc).valid).toBe(true);
      const text = doc.layers.filter((layer) => layer.type === "text").map((layer) => layer.type === "text" ? layer.text : "");
      expect(text).toContain("{name}");
      expect(text).toContain("{event}");
      expect(text[0]).toBe(eventLabels[eventType]);
      expect(doc.sound_media_id).toBeNull();
      expect(doc.ai?.enabled).toBe(false);
      expect(doc.tts?.enabled).toBe(false);
      expect(doc.layers.some((layer) => layer.type === "video")).toBe(false);
    }
  });

  it("macht die Karte aus dem Sub-Beispiel und zeigt ohne Auslöser den Titel ALERT", () => {
    const doc = createSceneAlertDocument("card");
    expect(doc.layers.some((layer) => layer.id === "months")).toBe(false);
    expect(doc.layers.some((layer) => layer.type === "text" && layer.text === "{event}")).toBe(true);
    expect(doc.layers.find((layer) => layer.id === "title")).toMatchObject({ type: "text", text: "ALERT" });
    expect(STARTER_COMPOSITIONS.find(({ id }) => id === "sub")?.doc.layers.some(({ id }) => id === "months")).toBe(true);
  });

  it.each<SceneAlertPreset>(["card", "banner"])("hält Text und Bild der Vorlage %s getrennt im Panel", (preset) => {
    const doc = createSceneAlertDocument(preset, "channel.channel_points_custom_reward_redemption.add");
    const title = doc.layers.find((layer) => layer.id === "title");
    expect(title?.type).toBe("text");
    if (title?.type === "text") {
      title.text = "Kanalpunkte-Einlösung";
      if (preset === "card") expect(title.max_lines).toBe(2);
    }
    expect(doc.frame).toMatchObject(preset === "card"
      ? { x: 27.5, y: 4.5, sw: 45 }
      : { x: 12, y: 66, sw: 76 });
    expectLayersInsidePanel(doc);
  });

  it("lässt die Vorlagen unter Alerts ohne eigenen Rahmen", () => {
    expect(STARTER_COMPOSITIONS.every(({ doc }) => doc.frame === undefined)).toBe(true);
    expect(createStandardAlertDocument().frame).toBeUndefined();
  });
});

describe("ausstehende Regel", () => {
  it("verknüpft Regel und Alert über ihre Kennungen und übernimmt den Namen aus dem Auslöser", () => {
    expect(createSceneRule({ id: 8, record_id: "alert-record" }, "channel.raid", "rule-record"))
      .toEqual({ record_id: "rule-record", event_type: "channel.raid", name: "Bei Raid",
        alert: { id: 8, record_id: "alert-record" } });
  });

  it("ordnet verschenkte Subs mit derselben Prüfung wie die Auswertung ein", () => {
    const rules = [
      { record_id: "sub-ignored", event_type: "alertwerk.sub", position: 0, include_gifts: false },
      { record_id: "gift-fallback", event_type: "channel.subscription.gift", position: 2, is_fallback: true },
      { record_id: "sub-gifts", event_type: "alertwerk.sub", position: 1, include_gifts: true },
      { record_id: "gift-first", event_type: "channel.subscription.gift", position: 1, is_fallback: false }
    ];
    expect(rulesForSceneTrigger("channel.subscription.gift", rules).map(({ record_id }) => record_id))
      .toEqual(["gift-first", "sub-gifts", "gift-fallback"]);
    expect(rulesForSceneTrigger("alertwerk.sub", rules).map(({ record_id }) => record_id)).toEqual(["sub-ignored", "sub-gifts"]);
  });
});

describe("Fehler beim sofortigen Anlegen", () => {
  it("stellt einen vergebenen Namen ans Feld und eine erreichte Grenze als klare Ablehnung dar", () => {
    expect(createProblem(new ApiError(409, "alert_name_exists"), "alert", true)).toMatchObject({ isUnclear: false, field: "name" });
    expect(createProblem(new ApiError(409, "alert_limit"), "alert", true)).toMatchObject({ isUnclear: false, text: "Die maximale Anzahl an Alerts ist erreicht." });
  });
});
