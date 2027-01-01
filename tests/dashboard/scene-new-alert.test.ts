import { describe, expect, it } from "vitest";
import { STARTER_COMPOSITIONS } from "../../src/composition-presets";
import { validateComposition } from "../../src/shared/compose";
import { RULE_EVENT_TYPES } from "../../src/shared/types";
import { SCENE_RULE_TYPES } from "../../src/shared/overlays";
import { eventLabels } from "../../src/dashboard/labels";
import { ApiError } from "../../src/dashboard/data/api";
import { createProblem } from "../../src/dashboard/scenes/scene-add";
import { createSceneAlertDocument, createSceneRule, sceneAlertTriggers, type SceneAlertPreset } from "../../src/dashboard/scenes/scene-new-alert";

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
});

describe("ausstehende Regel", () => {
  it("verknüpft Regel und Alert über ihre Kennungen und übernimmt den Namen aus dem Auslöser", () => {
    expect(createSceneRule({ id: 8, record_id: "alert-record" }, "channel.raid", "rule-record"))
      .toEqual({ record_id: "rule-record", event_type: "channel.raid", name: "Bei Raid",
        alert: { id: 8, record_id: "alert-record" } });
  });
});

describe("Fehler beim sofortigen Anlegen", () => {
  it("stellt einen vergebenen Namen ans Feld und eine erreichte Grenze als klare Ablehnung dar", () => {
    expect(createProblem(new ApiError(409, "alert_name_exists"), "alert", true)).toMatchObject({ isUnclear: false, field: "name" });
    expect(createProblem(new ApiError(409, "alert_limit"), "alert", true)).toMatchObject({ isUnclear: false, text: "Die maximale Anzahl an Alerts ist erreicht." });
  });
});
