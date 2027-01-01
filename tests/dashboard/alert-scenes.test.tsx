import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AlertsSection } from "../../src/dashboard/editor/AlertsSection";
import type { EditorAlert } from "../../src/dashboard/editor/preview";
import { RulesSection } from "../../src/dashboard/rules/RulesSection";
import { SaveBar } from "../../src/dashboard/shell/SaveBar";
import { Toasts } from "../../src/dashboard/shell/Toasts";
import type { OverlayInfo } from "../../src/shared/overlays";
import { renderSceneSection, sceneAlert } from "./scene-test-utils";
import { renderDashboard } from "./test-utils";

const NOWHERE = "In keiner Szene eingeschaltet, ist nirgends zu sehen";

const LIES_NOWHERE = "Liegt in keiner Szene, ist nirgends zu sehen";

const scene = (key: string, name: string, topfi = false): OverlayInfo => ({ key, record_id: key === "main" ? null : `rec-${key}`,
  revision: key === "main" ? null : 1, name, w: 1920, h: 1080, url: `https://x.test/o/${key}`, alerts: 0, widgets: 0, topfi,
  connected: 0 });

/** Ein Alert, der in genau diesen Szenen an ist. */
const alertIn = (id: number, name: string, on: string[]): EditorAlert => ({ ...sceneAlert({ id, name, record_id: `record-${String(id)}` }),
  places: [...new Set(["main", ...on])].map((overlay) => ({ overlay, on: on.includes(overlay), place: null })) });

let scenes: OverlayInfo[] | "error";
let alerts: EditorAlert[];
let rules: unknown[];
let sent: Array<{ method: string; path: string; body: unknown }>;

beforeEach(() => {
  scenes = [scene("main", "Gaming", true)];
  alerts = [alertIn(3, "Raid", ["main"])];
  rules = [];
  sent = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(String(input), "https://alertwerk.test");
    const path = url.pathname.replace("/api/c/1234", "");
    if ((init.method ?? "GET") !== "GET") {
      sent.push({ method: init.method!, path, body: JSON.parse(String(init.body)) });
      return Response.json({ ...rules[0] as object, revision: 2 });
    }
    if (path === "/overlays") {
      return scenes === "error" ? Response.json({ error: "network_error" }, { status: 500 }) : Response.json({ overlays: scenes });
    }
    if (path === "/alerts") return Response.json({ alerts });
    if (path === "/rules") return Response.json({ rules });
    if (path === "/rules/counts") return Response.json({ counts: {} });
    if (path === "/media") return Response.json({ media: [] });
    return Response.json({});
  }));
});

const onOpenScene = vi.fn();

async function gallery(): Promise<void> {
  onOpenScene.mockReset();
  renderDashboard(<><Toasts /><AlertsSection channelId="1234" activeSection="alerts" onOpenScene={onOpenScene} /></>);
  await screen.findByRole("button", { name: `${alerts[0]!.name} öffnen` });
}

const tile = (id: number) => document.querySelector<HTMLElement>(`[data-alert-id="${String(id)}"]`)!;
const line = (id: number) => tile(id).querySelector<HTMLElement>("[data-alert-scenes]");

describe("Galerie: Szenen je Alert", () => {
  it("zeigt mit nur einer Szene nichts, solange der Alert dort an ist", async () => {
    await gallery();
    expect(line(3)).toBeNull();
    expect(within(tile(3)).queryByText(NOWHERE)).toBeNull();
  });

  it("warnt auch mit nur einer Szene und springt mit dem Alert in die erste", async () => {
    alerts = [alertIn(3, "Raid", [])];
    await gallery();
    expect(line(3)).toHaveTextContent(NOWHERE);
    fireEvent.click(within(tile(3)).getByRole("button", { name: "Zu den Szenen: Raid" }));
    expect(onOpenScene).toHaveBeenCalledWith(3, "main");
  });

  it("sagt, wenn er in keiner Szene liegt, und führt sonst in eine, in der er liegt", async () => {
    alerts = [{ ...alertIn(3, "Raid", []), places: [] }, { ...alertIn(4, "Sub", []), places: [{ overlay: "irl", on: false, place: null }] }];
    await gallery();
    expect(line(3)).toHaveTextContent(LIES_NOWHERE);
    expect(line(4)).toHaveTextContent(NOWHERE);
    fireEvent.click(screen.getByRole("button", { name: "Zu den Szenen: Raid" }));
    fireEvent.click(screen.getByRole("button", { name: "Zu den Szenen: Sub" }));
    expect(onOpenScene.mock.calls).toEqual([[3, "main"], [4, "irl"]]);
  });

  it("nennt bis zwei Szenen mit Namen, ab drei ihre Zahl mit allen Namen im Titel", async () => {
    scenes = [scene("main", "Gaming", true), scene("irl", "IRL"), scene("a", "Pause"), scene("b", "Ende"), scene("c", "Start")];
    alerts = [alertIn(3, "Raid", ["irl"]), alertIn(4, "Sub", ["main", "irl"]), alertIn(5, "Bits", ["main", "irl", "a", "b"]),
      alertIn(6, "Follow", [])];
    await gallery();
    await waitFor(() => expect(line(3)).toHaveTextContent(/^in IRL$/u));
    expect(line(4)).toHaveTextContent(/^in Gaming, IRL$/u);
    expect(line(5)).toHaveTextContent(/^in 4 Szenen$/u);
    expect(line(5)).toHaveAttribute("title", "in Gaming, IRL, Pause, Ende");
    expect(line(6)).toHaveTextContent(NOWHERE);
  });

  it("nennt an der Topfi-Kachel ab zwei Szenen, wo er liegt", async () => {
    scenes = [scene("main", "Gaming"), scene("irl", "IRL", true)];
    await gallery();
    await waitFor(() => expect(document.querySelector("[data-topfi-tile]")).toHaveTextContent("liegt in „IRL“"));
  });

  it("lässt die Topfi-Kachel mit einer Szene wie sie ist", async () => {
    await gallery();
    await waitFor(() => expect(document.querySelector("[data-topfi-tile]")).toHaveTextContent("in der Szene platzierbar"));
    expect(document.querySelector("[data-topfi-tile]")).not.toHaveTextContent("liegt in");
  });

  it("bleibt ohne die Szenenliste bedienbar und warnt nur, was die Alerts selbst sagen", async () => {
    scenes = "error";
    alerts = [alertIn(3, "Raid", ["irl"]), alertIn(4, "Sub", [])];
    await gallery();
    expect(line(3)).toBeNull();
    expect(line(4)).toHaveTextContent(NOWHERE);
    expect(screen.getByRole("button", { name: "Raid öffnen" })).toBeEnabled();
  });

  it("warnt nicht bei einem Alert aus altem Cache ohne Plätze", async () => {
    alerts = [sceneAlert({ id: 3 })];
    await gallery();
    expect(line(3)).toBeNull();
  });
});

describe("Alert-Editor: nirgends zu sehen", () => {
  const warning = () => document.querySelector("[data-editor-nowhere]");
  async function editor(places: EditorAlert["places"]): Promise<void> {
    alerts = [{ ...alertIn(3, "Raid", []), places }];
    await gallery();
    fireEvent.click(screen.getByRole("button", { name: "Raid öffnen" }));
  }

  it.each([[[], LIES_NOWHERE, "main"], [[{ overlay: "irl", on: false, place: null }], NOWHERE, "irl"]] as const)(
    "warnt dauerhaft mit dem Weg in eine Szene: %j", async (places, text, target) => {
      await editor([...places]);
      expect(warning()).toHaveTextContent(`${text}. Zu den Szenen`);
      fireEvent.click(within(warning() as HTMLElement).getByRole("button", { name: "Zu den Szenen" }));
      expect(onOpenScene).toHaveBeenCalledWith(3, target);
    });

  it("sagt nichts, solange er irgendwo an ist oder noch nicht gespeichert ist", async () => {
    await editor([{ overlay: "irl", on: true, place: null }]);
    expect(warning()).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Galerie" }));
    fireEvent.click(document.querySelector("[data-alert-create]")!);
    expect(warning()).toBeNull();
  });
});

describe("Alert-Editor: erste Szene", () => {
  async function editor(): Promise<void> {
    await gallery();
    fireEvent.click(screen.getByRole("button", { name: "Raid öffnen" }));
  }

  it("nennt die erste Szene beim Namen", async () => {
    await editor();
    fireEvent.click(screen.getByText("Alert-Box"));
    expect(screen.getByRole("heading", { name: "Erste Szene" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Größe ändern" })).toBeInTheDocument();
    expect(document.querySelector("[data-canvas-dimensions]")).toHaveTextContent("Rahmen Vollbild · erste Szene 1920 × 1080");
    expect(screen.getByRole("option", { name: "Größe der ersten Szene" })).toBeInTheDocument();
  });

  it("nennt nach „An Inhalt anpassen“ die weiteren Szenen, in denen der Alert an ist", async () => {
    scenes = [scene("main", "Gaming", true), scene("irl", "IRL")];
    alerts = [alertIn(3, "Raid", ["main", "irl"])];
    await editor();
    await waitFor(() => expect(line(3)).toHaveTextContent("in Gaming, IRL"));
    fireEvent.click(document.querySelector("[data-frame-crop]")!);
    expect(await screen.findByText("Rahmen angepasst. Nach dem Speichern hat der Alert in IRL eine andere Höhe: Prüfe dort den Platz."))
      .toBeInTheDocument();
  });

  it("meldet beim Anpassen ohne weitere Szene nichts davon", async () => {
    await editor();
    fireEvent.click(document.querySelector("[data-frame-crop]")!);
    expect(screen.queryByText(/Prüfe dort den Platz/u)).toBeNull();
  });
});

describe("Sprung „Zu den Szenen“", () => {
  it("markiert den Alert in der Szene", async () => {
    const app = renderSceneSection({ ...sceneAlert(), places: [{ overlay: "main", on: false, place: null }] } as EditorAlert);
    fireEvent.click(await screen.findByRole("button", { name: "Zu den Szenen: Raid" }));
    await waitFor(() => expect(document.querySelector('.scene-list-row[data-target-id="41"]'))
      .toHaveAttribute("aria-current", "true"));
    expect(app.calls.filter(({ method }) => method !== "GET")).toEqual([]);
  });

  it("lässt den Fokus auf seiner gewählten Zeile, wenn er in der Szene liegt und aus ist", async () => {
    renderSceneSection({ ...sceneAlert(), places: [{ overlay: "main", on: false, place: null }] } as EditorAlert);
    fireEvent.click(await screen.findByRole("button", { name: "Zu den Szenen: Raid" }));
    await waitFor(() => expect(document.querySelector('.scene-list-row[data-target-id="41"]')).toHaveFocus());
  });

  it("öffnet das Fenster „Hinzufügen“ auf seinem Eintrag, wenn er in keiner liegt", async () => {
    renderSceneSection({ ...sceneAlert(), places: [] } as EditorAlert);
    fireEvent.click(await screen.findByRole("button", { name: "Zu den Szenen: Raid" }));
    await waitFor(() => expect(document.querySelector('[data-add-target="41"]')).toHaveFocus());
    expect(screen.getByRole("dialog")).toContainElement(document.querySelector<HTMLElement>('[data-add-target="41"]'));
  });
});

describe("Regel-Editor: Alert, der nirgends an ist", () => {
  const rule = (choices: unknown[]) => ({ id: 77, record_id: "rule-record-77", event_type: "channel.raid", position: 0,
    enabled: true, name: "Raid groß", conditions: { v: 1, all: [] }, text_override: null, cooldown_s: 0, cooldown_scope: "rule",
    priority: 0, is_fallback: false, always_actions: [], choices, needs_remote: false, tts_user_text: null, updated_at: 100,
    revision: 1 });

  async function editor(choices: unknown[]): Promise<void> {
    rules = [rule(choices)];
    renderDashboard(<><RulesSection channelId="1234" active /><SaveBar activeSection="rules" /><Toasts /></>);
    fireEvent.click(document.querySelector<HTMLButtonElement>('[data-open-line="channel.raid"]')!);
    await waitFor(() => expect(document.querySelector("[data-choice-row] [data-action-alert]")).not.toBeNull());
  }

  const rows = () => [...document.querySelectorAll<HTMLElement>("[data-choice-row]")];

  it("warnt je Variante, folgt der Auswahl und lässt speichern", async () => {
    alerts = [alertIn(3, "Raid", ["main"]), alertIn(4, "Stumm", [])];
    await editor([{ weight_pct: 50, actions: [{ type: "alert", alert_id: 3 }] },
      { weight_pct: 50, actions: [{ type: "alert", alert_id: 4 }] }]);
    await waitFor(() => expect(rows()[1]).toHaveTextContent(NOWHERE));
    expect(rows()[1]).not.toHaveTextContent(LIES_NOWHERE);
    expect(rows()[0]).not.toHaveTextContent(NOWHERE);
    fireEvent.change(within(rows()[0]!).getByRole("combobox", { name: "Alert" }), { target: { value: "4" } });
    expect(rows()[0]).toHaveTextContent(NOWHERE);
    fireEvent.click(await screen.findByRole("button", { name: "Speichern" }));
    await waitFor(() => expect(sent.map(({ method }) => method)).toContain("PUT"));
    fireEvent.change(within(rows()[1]!).getByRole("combobox", { name: "Alert" }), { target: { value: "3" } });
    expect(rows()[1]).not.toHaveTextContent(NOWHERE);
  });

  it("sagt, wenn er in keiner Szene liegt", async () => {
    alerts = [{ ...alertIn(4, "Neu", []), places: [] }];
    await editor([{ weight_pct: 100, actions: [{ type: "alert", alert_id: 4 }] }]);
    await waitFor(() => expect(rows()[0]).toHaveTextContent(LIES_NOWHERE));
  });

  it("warnt auch am Ersatz-Alert einer Topfi-Regel", async () => {
    alerts = [alertIn(4, "Stumm", [])];
    await editor([{ weight_pct: 100, actions: [{ type: "topfi", fallback_alert_id: 4, after_busy: "fallback" }] }]);
    await waitFor(() => expect(rows()[0]).toHaveTextContent(NOWHERE));
    expect(rows()[0]).toHaveTextContent("Ist Topfi nicht bereit, spielt der Ersatz-Alert.");
  });
});
