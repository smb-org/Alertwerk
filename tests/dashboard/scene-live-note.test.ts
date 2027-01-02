import { describe, expect, it } from "vitest";
import type { OverlayInfo, SceneRule } from "../../src/shared/overlays";
import { emptyDraft, type SceneData } from "../../src/dashboard/scenes/scene-draft";
import { addPendingSceneRule } from "../../src/dashboard/scenes/scene-new-alert";
import { sceneLiveNote } from "../../src/dashboard/scenes/use-scene-draft";
import type { ConnectionStatus } from "../../src/dashboard/sections/connection-data";

const main: OverlayInfo = { key: "main", record_id: null, revision: null, name: "Gaming", w: 1920, h: 1080,
  url: null, alerts: 0, widgets: 0, topfi: true, connected: 0 };
const rule: SceneRule = { record_id: "rule-a", event_type: "channel.follow", name: "Bei Follow",
  alert: { id: 41, record_id: "alert-a" } };
const saved: SceneData = { alerts: [], rules: [], widgets: [], scenes: [main], mainSize: { w: 1920, h: 1080 }, topfi: { x: 60, y: 30, sw: 20 } };
const draft = addPendingSceneRule(emptyDraft("main"), rule, "Neuer Alert");

describe("Hinweis zur offenen OBS-Szene", () => {
  it("bezieht die erste Szene in den Hinweis ein", () => {
    expect(sceneLiveNote(draft, saved, undefined, false)).toContain("Gaming ist gerade nicht in OBS geöffnet.");
  });

  it("nimmt den frischen Verbindungsstand statt der Zahl aus der Szenenliste", () => {
    const status: ConnectionStatus = { scenes: [{ key: "main", name: "Gaming", connected: true, count: 1 }] };
    expect(sceneLiveNote(draft, saved, status, false)).not.toContain("nicht in OBS geöffnet");
  });

  it("zeigt keinen Hinweis, solange der Verbindungsstand unbekannt ist", () => {
    expect(sceneLiveNote(draft, saved, undefined, true)).not.toContain("nicht in OBS geöffnet");
  });

  it("setzt auch Namen wie Neuer Follower und Verschenkte Subs ohne falsche Beugung ein", () => {
    const follow = addPendingSceneRule(emptyDraft("main"), { ...rule, event_type: "channel.follow" }, "Alert");
    const gift = addPendingSceneRule(emptyDraft("main"), { ...rule, event_type: "channel.subscription.gift" }, "Alert");
    expect(sceneLiveNote(follow, saved, undefined, false)).toContain("bei „Neuer Follower“, wenn keine Regel darüber fängt.");
    expect(sceneLiveNote(gift, saved, undefined, false)).toContain("bei „Verschenkte Subs“, wenn keine Regel darüber fängt.");
  });
});
