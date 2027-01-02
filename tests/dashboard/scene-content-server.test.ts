import { describe, expect, it } from "vitest";
import { applyContent } from "./scene-content-server";

const scene = { key: "irl", record_id: "scene-irl", revision: 1, name: "IRL", w: 1080, h: 1920, url: null,
  alerts: 0, widgets: 0, topfi: false, connected: 0 };
const rule = { record_id: "abcde001-cdef-4abc-8def-abcdefabcdef", event_type: "channel.raid" as const,
  name: "Bei Raid", alert: { id: 41, record_id: "missing-alert" } };
const state = { scenes: [scene], alerts: [], widgets: [], topfi: { x: 60, y: 30, sw: 20 }, mainSize: { w: 1920, h: 1080 }, rules: [] };

describe("Szenenserver für ausstehende Regeln", () => {
  it("meldet einen fehlenden Alert als Regelkonflikt mit derselben record_id", async () => {
    const result = applyContent(state, "irl", { rules: [rule] });
    expect(result).toBeInstanceOf(Response);
    const response = result as Response;
    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toEqual({ error: "record_identity_conflict", kind: "rule", record_id: rule.record_id });
  });

  it("meldet eine ungültige record_id als Formularfehler ohne kind", async () => {
    const result = applyContent(state, "irl", { rules: [{ ...rule, record_id: "ungültig" }] });
    expect(result).toBeInstanceOf(Response);
    const response = result as Response;
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({ error: "validation_failed", fields: [{ field: "rules[0].record_id", code: "uuid" }] });
  });
});
