import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { keys } from "../../src/dashboard/data/keys";
import { getDraftSnapshot } from "../../src/dashboard/shell/drafts";
import { SettingsPage } from "../../src/dashboard/shell/SettingsPage";
import type { OverlayInfo, SceneContent } from "../../src/shared/overlays";
import { fakeHistory } from "./fake-history";
import { applyContent } from "./scene-content-server";
import { clearSelection, sceneAlert, openFromScene, answerLeave } from "./scene-test-utils";
import { renderDashboard } from "./test-utils";

const main: OverlayInfo = { key: "main", record_id: null, revision: null, name: "Gaming", w: 1920, h: 1080,
  url: "https://x.test/o/main", alerts: 3, widgets: 0, topfi: false, connected: 1 };
const irl: OverlayInfo = { ...main, key: "irl", record_id: "rec-irl", revision: 1, name: "IRL", w: 1080, h: 1920,
  url: "https://x.test/o/irl", alerts: 2, connected: 0 };
const bar: OverlayInfo = { ...irl, key: "bar", record_id: "rec-bar", name: "Leiste", w: 1600, h: 400, url: "https://x.test/o/bar" };

const places = (...on: string[]) => on.map((overlay) => ({ overlay, on: true, place: { x: 0, y: 0, sw: 50 } }));
const alert = (id: number, ...on: string[]) => ({ id, record_id: `alert-${String(id)}`, name: `Alert ${String(id)}`,
  revision: 1, doc: sceneAlert().doc, places: places(...on) });

let scenes: OverlayInfo[];
let role: string;
let status: unknown;
let alerts: Array<ReturnType<typeof alert>>;
let mainSize: { w: number; h: number };
let alertsFail: boolean;
let writes: Array<{ path: string; method: string; body: unknown }>;
let refusal: { status: number; body: unknown } | null;
let copied: string[];
let isCopyRefused: boolean;
let asked: string[];
let answer: boolean;
/** Hält die Antwort auf einen Schreibzugriff auf. */
let gate: Promise<void> | null;

beforeEach(() => {
  scenes = [main, irl, bar];
  role = "owner";
  status = {};
  alerts = [alert(1, "main", "irl"), alert(2, "irl"), alert(3, "irl")];
  mainSize = { w: 1920, h: 1080 };
  alertsFail = false;
  writes = [];
  refusal = null;
  copied = [];
  isCopyRefused = false;
  asked = [];
  answer = true;
  gate = null;
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 1440 });
  Object.defineProperty(navigator, "clipboard", { configurable: true,
    value: { writeText: vi.fn(async (text: string) => { if (isCopyRefused) throw new Error("no"); copied.push(text); }) } });
  vi.stubGlobal("confirm", vi.fn((text: string) => { asked.push(text); return answer; }));
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(String(input), "https://alertwerk.test");
    const path = url.pathname.replace(/^\/api\/c\/1234/u, "");
    const method = init.method ?? "GET";
    const body = init.body ? JSON.parse(String(init.body)) as Record<string, unknown> : null;
    if (method !== "GET") {
      writes.push({ path, method, body });
      await gate;
      if (refusal) return Response.json(refusal.body, { status: refusal.status });
    }
    const overlay = path.match(/^\/overlays\/([^/]+)$/u);
    if (overlay && method === "PUT") {
      scenes = scenes.map((scene) => scene.key === overlay[1]
        ? { ...scene, ...(body as Partial<OverlayInfo>), key: scene.key, record_id: scene.record_id,
          revision: scene.revision === null ? null : scene.revision + 1 } : scene);
      return Response.json(scenes.find((scene) => scene.key === overlay[1]));
    }
    if (overlay && method === "DELETE") {
      scenes = scenes.filter((scene) => scene.key !== overlay[1]);
      return Response.json({ ok: true });
    }
    const rotate = path.match(/^\/overlays\/([^/]+)\/rotate$/u);
    if (rotate) {
      scenes = scenes.map((scene) => scene.key === rotate[1] ? { ...scene, url: `${scene.url!}-neu` } : scene);
      return Response.json({ url: scenes.find((scene) => scene.key === rotate[1])!.url });
    }
    const content = path.match(/^\/overlays\/([^/]+)\/content$/u);
    if (content) {
      const saved = applyContent({ scenes, alerts, widgets: [], topfi: { x: 1, y: 2, sw: 20 }, mainSize }, content[1]!, body as SceneContent);
      if (saved instanceof Response) return saved;
      alerts = saved.state.alerts as typeof alerts;
      ({ scenes, mainSize } = saved.state);
      return saved.answer;
    }
    switch (path) {
      case "/api/channels": return Response.json({ user_id: "1234", channels: [
        { channelId: "1234", login: "fixture_channel", displayName: "Fixture Channel", status: "active", role }] });
      case "/overlays": return Response.json({ overlays: scenes });
      case "/status": return Response.json(status);
      case "/alerts": return alertsFail ? Response.json({ error: "internal" }, { status: 500 })
        : Response.json({ alerts });
      case "/widgets": return Response.json({ widgets: [] });
      case "/config": return method === "PUT"
        ? Response.json({ config: body, block_terms: [], revision: 2 })
        : Response.json({ config: { alert_box: { preset: "16:9", ...mainSize } }, block_terms: [], revision: 1 });
      case "/topfi": return Response.json({ scene_place: { x: 1, y: 2, sw: 20 } });
      case "/rules": return Response.json({ rules: [] });
      case "/media": return Response.json({ media: [] });
      case "/changes": return Response.json({ entries: [
        { seq: 7, action: "delete", elements: [{ kind: "overlay", key: "irl" }] }] });
      case "/changes/restore/plan": return Response.json({ plan_id: "p", applicable: true, needs_choice: false,
        needs_chat_slot: false, counts: { limited: 0, impossible: 0 }, related: [], imported: [],
        elements: [{ status: "full", overwrites: false }] });
      case "/changes/restore": return Response.json({ restored: 1, chat_rules: [] });
      default: return Response.json({});
    }
  }));
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

function open(address: string) {
  const browser = fakeHistory(address);
  return { browser, ...renderDashboard(<SettingsPage channelId="1234" />) };
}

const panel = () => document.querySelector<HTMLElement>('[data-panel="scene"]')!;
const head = () => panel().querySelector<HTMLElement>(".scene-head")!;
const title = (name: string) => screen.findByRole("heading", { name, level: 1 });
/** Die rechte Spalte; ohne Auswahl stehen dort Name, Größe, Adresse und Löschen. */
const settings = () => panel().querySelector<HTMLElement>("[data-scene-settings]")!;
const button = (name: string) => within(settings()).queryByRole("button", { name });
const preset = () => panel().querySelector<HTMLElement>("[data-box-preset]")!;
const saveButton = () => document.querySelector<HTMLButtonElement>("[data-page-save]")!;
const obsNote = () => panel().querySelector("[data-scene-obs-note]");
const toasts = () => document.querySelector<HTMLElement>("[data-toast]")!;
async function ready(name: string) {
  await title(name);
  await waitFor(() => expect(panel().querySelector("[data-box-preset]")).not.toBeNull());
  await act(() => new Promise((done) => { setTimeout(done, 20); }));
}
const row = (id: number) => panel().querySelector<HTMLElement>(`.scene-list-row[data-target-id="${String(id)}"]`)!;
/** Eine Verschiebung mit den Pfeiltasten im Entwurf. */
async function nudge(id: number) {
  await waitFor(() => expect(row(id)).not.toHaveClass("is-disabled"));
  fireEvent.click(row(id));
  fireEvent.keyDown(panel().querySelector(`[data-scene-stage] [data-scene-id="${String(id)}"]`)!, { key: "ArrowRight" });
}
/** Drückt „Speichern“ in der Kopfleiste und wartet, bis der neue Stand geladen ist. */
async function save() {
  await waitFor(() => expect(saveButton()).toBeEnabled());
  await act(async () => { fireEvent.click(saveButton()); });
  await waitFor(() => expect(panel().querySelector(".scene-placement-status")).toHaveAttribute("data-scene-placement-ready", "true"));
}
const write = (path: string, method = "PUT") => writes.find((item) => item.path === path && item.method === method);

describe("Kopf der Szene", () => {
  it.each([["owner", true], ["admin", true], ["manager", false]])("zeigt %s die Aktionen nach Rolle", async (as, owns) => {
    role = as as string;
    open("#szenen/irl");
    await ready("IRL");
    expect(within(head()).getByRole("link", { name: "Szenen" })).toBeInTheDocument();
    expect(button("Umbenennen")).toBeInTheDocument();
    expect(button("URL kopieren")).toBeInTheDocument();
    expect(Boolean(button("Neue Adresse"))).toBe(owns);
    // Löschen dürfen alle drei.
    expect(button("Szene löschen")).toBeEnabled();
  });

  it("hat in der ersten Szene kein Löschen und nennt ihren Namen", async () => {
    open("#szenen/main");
    await ready("Gaming");
    expect(button("Neue Adresse")).toBeInTheDocument();
    expect(button("Szene löschen")).toBeNull();
  });

  it.each(["owner", "manager"])("sagt %s in der ersten Szene, warum es dort kein Löschen gibt", async (as) => {
    role = as;
    open("#szenen/main");
    await ready("Gaming");
    expect(settings()).toHaveTextContent("Die erste Szene lässt sich nicht löschen, solange es weitere gibt.");
  });

  it.each([["in einer weiteren", "irl", "IRL", 3], ["solange es nur eine gibt", "main", "Gaming", 1]] as const)(
    "sagt das nicht %s", async (_, key, name, count) => {
      scenes = scenes.slice(0, count);
      open(`#szenen/${key}`);
      await ready(name);
      expect(settings()).not.toHaveTextContent("lässt sich nicht löschen");
    });

  it("nennt in der Hilfe, wie man mehrere Alerts wählt", async () => {
    open("#szenen/irl");
    await ready("IRL");
    expect(panel().querySelector("[data-scene-help]")).toHaveTextContent("Umschalt-Klick nimmt Alerts dazu oder heraus.");
  });

  it("führt mit „Szenen“ zur Liste", async () => {
    open("#szenen/irl");
    await ready("IRL");
    fireEvent.click(within(head()).getByRole("link", { name: "Szenen" }));
    await waitFor(() => expect(panel().querySelector('[data-scene-row="irl"]')).not.toBeNull());
    expect(window.location.hash).toBe("#szenen");
  });

  it("kopiert die Adresse und zeigt sie zum Markieren, wenn der Browser ablehnt", async () => {
    open("#szenen/irl");
    await ready("IRL");
    fireEvent.click(button("URL kopieren")!);
    await waitFor(() => expect(copied).toEqual(["https://x.test/o/irl"]));
    isCopyRefused = true;
    fireEvent.click(button("URL kopieren")!);
    await waitFor(() => expect(within(settings()).getByLabelText("URL von IRL")).toHaveValue("https://x.test/o/irl"));
  });
});

describe("Umbenennen", () => {
  async function rename(name: string) {
    fireEvent.click(button("Umbenennen")!);
    const input = within(settings()).getByRole("textbox", { name: "Name der Szene" });
    fireEvent.change(input, { target: { value: name } });
    return input;
  }

  it("speichert die erste Szene ohne expected_*", async () => {
    open("#szenen/main");
    await ready("Gaming");
    const input = await rename("Zocken");
    fireEvent.submit(input.closest("form")!);
    await title("Zocken");
    expect(write("/overlays/main")!.body).toEqual({ name: "Zocken" });
    await waitFor(() => expect(button("Umbenennen")).toHaveFocus());
  });

  it("nennt bei einer weiteren Szene Revision und record_id", async () => {
    open("#szenen/irl");
    await ready("IRL");
    await rename("  Unterwegs ");
    fireEvent.click(within(settings()).getByRole("button", { name: "Speichern" }));
    await title("Unterwegs");
    expect(write("/overlays/irl")!.body).toEqual({ name: "Unterwegs", expected_revision: 1, expected_record_id: "rec-irl" });
  });

  it("gilt sofort in den Augen dieser Szene und im Fenster „Hinzufügen“ der anderen", async () => {
    scenes = [main, { ...irl, topfi: true }, bar];
    const { browser } = open("#szenen/irl");
    await ready("IRL");
    expect(within(panel()).getByRole("button", { name: "Alert 1 in IRL ausschalten" })).toBeInTheDocument();
    await rename("Unterwegs");
    fireEvent.click(within(settings()).getByRole("button", { name: "Speichern" }));
    await title("Unterwegs");
    expect(within(panel()).getByRole("button", { name: "Alert 1 in Unterwegs ausschalten" })).toBeInTheDocument();
    await browser.type("#szenen/bar");
    await ready("Leiste");
    fireEvent.click(document.querySelector("[data-scene-list] [data-scene-add]")!);
    expect(document.querySelector('[data-add-target="topfi"]')).toHaveTextContent("liegt in Unterwegs");
  });

  it("ruft bei gleichem Namen nichts auf, Escape bricht ab", async () => {
    open("#szenen/irl");
    await ready("IRL");
    const input = await rename("IRL ");
    fireEvent.submit(input.closest("form")!);
    expect(within(settings()).queryByRole("textbox")).toBeNull();
    const again = await rename("Anders");
    fireEvent.keyDown(again, { key: "Escape" });
    expect(within(settings()).queryByRole("textbox")).toBeNull();
    expect(await title("IRL")).toBeInTheDocument();
    expect(writes).toEqual([]);
  });

  it("bleibt offen, wenn der Server ablehnt", async () => {
    refusal = { status: 400, body: { error: "validation_failed", fields: [{ field: "name", code: "duplicate" }] } };
    open("#szenen/irl");
    await ready("IRL");
    const input = await rename("Gaming");
    fireEvent.submit(input.closest("form")!);
    await waitFor(() => expect(toasts()).toHaveTextContent("Eine andere Szene heißt schon so."));
    expect(within(settings()).getByRole("textbox")).toHaveAttribute("aria-invalid", "true");
  });

  it("überschreibt keinen Namen, der bei offenem Feld nachgeladen wurde, und geht danach vom neuen aus", async () => {
    const { client } = open("#szenen/irl");
    await ready("IRL");
    const input = await rename("Meiner");
    scenes = [main, { ...irl, name: "Fremder", revision: 2 }, bar];
    await act(() => client.invalidateQueries({ queryKey: keys.overlays("1234") }));
    await title("Fremder");
    refusal = { status: 409, body: { error: "revision_conflict", revision: 2 } };
    fireEvent.submit(input.closest("form")!);
    await waitFor(() => expect(toasts()).toHaveTextContent("Konflikt: Szene wurde zwischenzeitlich geändert."));
    expect(writes[0]!.body).toEqual({ name: "Meiner", expected_revision: 1, expected_record_id: "rec-irl" });
    await waitFor(() => expect(within(settings()).queryByRole("textbox")).toBeNull());
    expect(screen.getByRole("heading", { name: "Fremder", level: 1 })).not.toHaveClass("sr-only");
    refusal = null;
    fireEvent.click(button("Umbenennen")!);
    expect(within(settings()).getByRole("textbox")).toHaveValue("Fremder");
    fireEvent.change(within(settings()).getByRole("textbox"), { target: { value: "Meiner" } });
    fireEvent.submit(within(settings()).getByRole("textbox").closest("form")!);
    await title("Meiner");
    expect(writes[1]!.body).toMatchObject({ name: "Meiner", expected_revision: 2 });
  });

  it("nennt nach einer neuen Szene unter demselben Schlüssel die record_id vom Öffnen", async () => {
    const { client } = open("#szenen/irl");
    await ready("IRL");
    const input = await rename("Meiner");
    scenes = [main, { ...irl, record_id: "rec-neu", revision: 5, w: 800 }, bar];
    await act(() => client.invalidateQueries({ queryKey: keys.overlays("1234") }));
    await waitFor(() => expect(panel().querySelector("[data-obs-size]")).toHaveTextContent("800 × 1920"));
    fireEvent.submit(input.closest("form")!);
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0]!.body).toEqual({ name: "Meiner", expected_revision: 1, expected_record_id: "rec-irl" });
  });

  it("zeigt nach einem Konflikt den neuen Stand, auch wenn er hier noch nicht geladen war", async () => {
    open("#szenen/irl");
    await ready("IRL");
    const input = await rename("Meiner");
    scenes = [main, { ...irl, name: "Fremder", revision: 2 }, bar];
    refusal = { status: 409, body: { error: "revision_conflict", revision: 2 } };
    fireEvent.submit(input.closest("form")!);
    expect(await title("Fremder")).not.toHaveClass("sr-only");
    expect(toasts()).toHaveTextContent("Konflikt");
    refusal = null;
    fireEvent.submit((await rename("Meiner")).closest("form")!);
    await title("Meiner");
    expect(writes[1]!.body).toMatchObject({ expected_revision: 2 });
  });

  it("nimmt bei gleichem Namen die aktuelle Revision, etwa nach einer neuen Größe", async () => {
    const { client } = open("#szenen/irl");
    await ready("IRL");
    const input = await rename("Unterwegs");
    scenes = [main, { ...irl, w: 800, h: 600, revision: 2 }, bar];
    await act(() => client.invalidateQueries({ queryKey: keys.overlays("1234") }));
    await waitFor(() => expect(panel().querySelector("[data-obs-size]")).toHaveTextContent("800 × 600"));
    fireEvent.submit(input.closest("form")!);
    await title("Unterwegs");
    expect(writes[0]!.body).toMatchObject({ expected_revision: 2 });
  });
});

describe("Größe", () => {
  it("wird in jeder Szene mit „Speichern“ gespeichert und nennt den OBS-Schritt, bis man die Szene verlässt", async () => {
    const { browser } = open("#szenen/bar");
    await ready("Leiste");
    expect(preset()).toHaveValue("4:1");
    expect(obsNote()).toBeNull();
    fireEvent.change(preset(), { target: { value: "9:16" } });
    expect(obsNote()).toHaveTextContent("Danach in OBS die Quelle auf 1080 × 1920 stellen.");
    expect(writes).toEqual([]);
    await save();
    expect(writes).toEqual([{ path: "/overlays/bar/content", method: "PUT",
      body: { size: { from: { w: 1600, h: 400 }, to: { w: 1080, h: 1920 } } } }]);
    expect(saveButton()).toBeDisabled();
    expect(obsNote()).toHaveTextContent("1080 × 1920");
    expect(preset()).toHaveValue("9:16");
    await browser.type("#szenen/main");
    await ready("Gaming");
    expect(obsNote()).toBeNull();
    fireEvent.change(preset(), { target: { value: "9:16" } });
    await save();
    expect(writes[1]).toEqual({ path: "/overlays/main/content", method: "PUT",
      body: { size: { from: { w: 1920, h: 1080 }, to: { w: 1080, h: 1920 } } } });
    expect(preset()).toHaveValue("9:16");
  });

  it("lässt sich nach dem Umbenennen ohne Konflikt speichern", async () => {
    open("#szenen/irl");
    await ready("IRL");
    fireEvent.change(preset(), { target: { value: "1:1" } });
    fireEvent.click(button("Umbenennen")!);
    fireEvent.change(within(settings()).getByRole("textbox"), { target: { value: "Unterwegs" } });
    fireEvent.click(within(settings()).getByRole("button", { name: "Speichern" }));
    await title("Unterwegs");
    await save();
    expect(writes[1]!.body).toEqual({ size: { from: { w: 1080, h: 1920 }, to: { w: 1080, h: 1080 } } });
    expect(scenes[1]).toMatchObject({ name: "Unterwegs", w: 1080, h: 1080 });
  });

  it("ist während des Speicherns gesperrt, samt Name, Adresse und Löschen", async () => {
    let finish!: () => void;
    gate = new Promise((resolve) => { finish = resolve; });
    open("#szenen/irl");
    await ready("IRL");
    fireEvent.change(preset(), { target: { value: "1:1" } });
    await waitFor(() => expect(saveButton()).toBeEnabled());
    fireEvent.click(saveButton());
    await waitFor(() => expect(writes).toHaveLength(1));
    const locked = [preset(), ...["Umbenennen", "Neue Adresse", "Szene löschen"].map((name) => button(name)!)];
    for (const control of locked) expect(control).toBeDisabled();
    await act(async () => { finish(); });
    await waitFor(() => { for (const control of locked) expect(control).toBeEnabled(); });
    expect(preset()).toHaveValue("1:1");
  });

  it("wird nicht abgebrochen, wenn man während des Speicherns wechselt; die neue Szene öffnet sich danach", async () => {
    let finish!: () => void;
    gate = new Promise((resolve) => { finish = resolve; });
    const { browser } = open("#szenen/irl");
    await ready("IRL");
    fireEvent.change(preset(), { target: { value: "1:1" } });
    await waitFor(() => expect(saveButton()).toBeEnabled());
    fireEvent.click(saveButton());
    await waitFor(() => expect(writes).toHaveLength(1));
    await browser.type("#szenen/bar");
    await answerLeave("Verwerfen");
    await ready("Leiste");
    expect(preset()).toBeDisabled();
    expect(preset()).toHaveValue("4:1");
    await act(async () => { finish(); });
    await waitFor(() => expect(toasts()).toHaveTextContent("Szene gespeichert."));
    await waitFor(() => expect(preset()).toBeEnabled());
    expect(preset()).toHaveValue("4:1");
    fireEvent.change(preset(), { target: { value: "9:16" } });
    await save();
    expect(writes.map(({ path }) => path)).toEqual(["/overlays/irl/content", "/overlays/bar/content"]);
    expect(scenes.map(({ w, h }) => [w, h])).toEqual([[1920, 1080], [1080, 1080], [1080, 1920]]);
  });

  it("bleibt nach einem Konflikt im Entwurf und geht beim zweiten Mal durch", async () => {
    open("#szenen/irl");
    await ready("IRL");
    fireEvent.change(preset(), { target: { value: "1:1" } });
    scenes = [main, { ...irl, w: 800, h: 600, revision: 2 }, bar];
    await save();
    expect(toasts()).toHaveTextContent("Die Szene wurde inzwischen geändert. Nichts ist gespeichert.");
    expect(preset()).toHaveValue("1:1");
    fireEvent.click(screen.getByRole("button", { name: "Meine Werte behalten" }));
    await save();
    expect(writes[1]!.body).toEqual({ size: { from: { w: 800, h: 600 }, to: { w: 1080, h: 1080 } } });
    expect(getDraftSnapshot().get("scene")?.dirty).toBe(false);
  });

  it("gehört zu seiner Szene und wird beim Wechsel nie auf eine andere gespeichert", async () => {
    const { browser } = open("#szenen/bar");
    await ready("Leiste");
    await browser.type("#szenen/irl");
    await ready("IRL");
    fireEvent.change(preset(), { target: { value: "1:1" } });
    await browser.go(-1);
    await answerLeave("Verwerfen");
    await ready("Leiste");
    expect(getDraftSnapshot().get("scene")?.dirty).toBe(false);
    expect(panel().querySelector("[data-obs-size]")).toHaveTextContent("1600 × 400");
    await browser.go(1);
    await ready("IRL");
    expect(panel().querySelector("[data-obs-size]")).toHaveTextContent("1080 × 1920");
    expect(writes).toEqual([]);
  });

  it("wird beim Wechsel nach einer Frage zusammen mit allem anderen verworfen", async () => {
    const { browser } = open("#szenen/irl");
    await ready("IRL");
    fireEvent.change(preset(), { target: { value: "1:1" } });
    await nudge(2);
    await browser.type("#szenen/bar");
    await answerLeave("Verwerfen");
    await ready("Leiste");
    expect(writes).toEqual([]);
    expect(getDraftSnapshot().get("scene")?.dirty).toBe(false);
  });

  it("wird auch verworfen, wenn man einen Alert öffnet; „Abbrechen“ lässt alles stehen", async () => {
    open("#szenen/irl");
    await ready("IRL");
    await nudge(2);
    const openAlert = () => document.querySelector<HTMLInputElement>("[data-editor-workspace]:not([hidden]) [data-alert-name]")?.value;
    openFromScene("2");
    await answerLeave("Abbrechen");
    expect(openAlert()).toBeUndefined();
    expect(getDraftSnapshot().get("scene")?.dirty).toBe(true);
    openFromScene("2");
    await answerLeave("Verwerfen");
    await waitFor(() => expect(openAlert()).toBe("Alert 2"));
    expect(getDraftSnapshot().get("scene")?.dirty).toBe(false);
    expect(writes).toEqual([]);
  });

  it("verwirft den Entwurf, wenn die Szene verschwindet", async () => {
    const { client } = open("#szenen/irl");
    await ready("IRL");
    fireEvent.change(preset(), { target: { value: "1:1" } });
    scenes = [main, bar];
    await act(() => client.invalidateQueries());
    await screen.findByText("Diese Szene gibt es nicht mehr.");
    await waitFor(() => expect(getDraftSnapshot().get("scene")?.dirty).toBe(false));
  });

  it("nennt den Hintergrund nur in weiteren Szenen „für alle Szenen“", async () => {
    const { browser } = open("#szenen/irl");
    await ready("IRL");
    expect(within(panel()).getByRole("group", { name: "Hintergrund (alle Szenen)" })).toBeInTheDocument();
    await browser.type("#szenen/main");
    await ready("Gaming");
    expect(within(panel()).getByRole("group", { name: "Hintergrund" })).toBeInTheDocument();
  });
});

describe("Neue Adresse", () => {
  const message = "Neue Adresse für „IRL“ erzeugen? Die alte Browserquelle in OBS zeigt dann nichts mehr.";

  it("fragt und gibt sofort die neue Adresse", async () => {
    open("#szenen/irl");
    await ready("IRL");
    fireEvent.click(button("Neue Adresse")!);
    await waitFor(() => expect(toasts()).toHaveTextContent("Neue Adresse erzeugt. Kopiere sie in die Browserquelle."));
    expect(asked).toEqual([message]);
    expect(write("/overlays/irl/rotate", "POST")).toBeDefined();
    fireEvent.click(button("URL kopieren")!);
    await waitFor(() => expect(copied).toEqual(["https://x.test/o/irl-neu"]));
  });

  it("lässt nach „Abbrechen“ alles", async () => {
    answer = false;
    open("#szenen/irl");
    await ready("IRL");
    fireEvent.click(button("Neue Adresse")!);
    expect(writes).toEqual([]);
  });

  it("stellt bei laufendem Stream genau eine Rückfrage", async () => {
    status = { live_since: Date.now() - 60_000 };
    open("#szenen/irl");
    await ready("IRL");
    fireEvent.click(button("Neue Adresse")!);
    const dialog = await waitFor(() => {
      const found = document.querySelector<HTMLElement>("[data-live-ask][open]");
      expect(found).not.toBeNull();
      return found!;
    });
    await waitFor(() => expect(dialog).toHaveTextContent("Stream läuft gerade"));
    expect(dialog).toHaveTextContent(message);
    expect(asked).toEqual([]);
    fireEvent.click(dialog.querySelector("[data-live-confirm]")!);
    await waitFor(() => expect(write("/overlays/irl/rotate", "POST")).toBeDefined());
    expect(document.querySelector("[data-live-ask][open]")).toBeNull();
  });
});

describe("Löschen", () => {
  const question = "Szene „IRL“ löschen? Ihre Adresse gilt dann nicht mehr. Alerts und Widgets bleiben.";

  it("nennt, was nur hier läuft, führt zur Liste und holt zurück", async () => {
    open("#szenen/irl");
    await ready("IRL");
    await waitFor(() => expect(panel().querySelectorAll(".scene-list-row")).not.toHaveLength(0));
    fireEvent.click(button("Szene löschen")!);
    await waitFor(() => expect(panel().querySelector('[data-scene-row="main"]')).not.toBeNull());
    expect(asked).toEqual([`${question}\n2 Alerts sind nur hier eingeschaltet und spielen dann nirgends.`]);
    expect(write("/overlays/irl", "DELETE")!.body).toEqual({ expected_revision: 1, expected_record_id: "rec-irl" });
    expect(window.location.hash).toBe("#szenen");
    expect(screen.queryByText("Diese Szene gibt es nicht mehr.")).toBeNull();
    await waitFor(() => expect(toasts()).toHaveTextContent("Szene gelöscht."));
    fireEvent.click(within(toasts()).getByRole("button", { name: "Rückgängig" }));
    await waitFor(() => expect(toasts()).toHaveTextContent(
      "Szene zurückgeholt. Sie hat eine neue Adresse: In OBS neu eintragen."));
  });

  it("löscht auch als Manager, holt zurück und lässt die neue Adresse kopieren", async () => {
    role = "manager";
    open("#szenen/irl");
    await ready("IRL");
    fireEvent.click(button("Szene löschen")!);
    await waitFor(() => expect(toasts()).toHaveTextContent("Szene gelöscht."));
    expect(write("/overlays/irl", "DELETE")).toBeDefined();
    scenes = [main, { ...irl, url: "https://x.test/o/irl-neu" }, bar];
    fireEvent.click(within(toasts()).getByRole("button", { name: "Rückgängig" }));
    await waitFor(() => expect(toasts()).toHaveTextContent("Szene zurückgeholt."));
    fireEvent.click(await within(panel()).findByRole("button", { name: "URL von IRL kopieren" }));
    await waitFor(() => expect(copied).toEqual(["https://x.test/o/irl-neu"]));
  });

  it("sagt ohne geladene Alerts, dass sich das nicht prüfen ließ", async () => {
    alertsFail = true;
    answer = false;
    open("#szenen/irl");
    await ready("IRL");
    fireEvent.click(button("Szene löschen")!);
    await waitFor(() => expect(asked).toEqual([
      `${question}\nOb Alerts danach nirgends spielen, ließ sich nicht prüfen.`]));
    expect(writes).toEqual([]);
  });

  it("verwirft den Entwurf der Größe, ohne noch einmal zu fragen", async () => {
    open("#szenen/bar");
    await ready("Leiste");
    fireEvent.change(preset(), { target: { value: "1:1" } });
    fireEvent.click(button("Szene löschen")!);
    await waitFor(() => expect(panel().querySelector('[data-scene-row="main"]')).not.toBeNull());
    expect(asked).toHaveLength(1);
    expect(window.location.hash).toBe("#szenen");
    expect(getDraftSnapshot().get("scene")?.dirty).toBe(false);
  });

  it.each([["einer weiteren", "bar", "Leiste"], ["der ersten", "main", "Gaming"]])(
    "lässt den Entwurf %s Szene stehen, wenn man inzwischen dort ist", async (_, key, name) => {
      let finish!: () => void;
      gate = new Promise((resolve) => { finish = resolve; });
      const { browser } = open("#szenen/irl");
      await ready("IRL");
      fireEvent.click(button("Szene löschen")!);
      await waitFor(() => expect(write("/overlays/irl", "DELETE")).toBeDefined());
      await browser.type(`#szenen/${key}`);
      await ready(name);
      fireEvent.change(preset(), { target: { value: "1:1" } });
      await act(async () => { finish(); });
      await waitFor(() => expect(toasts()).toHaveTextContent("Szene gelöscht."));
      expect(window.location.hash).toBe(`#szenen/${key}`);
      expect(preset()).toHaveValue("1:1");
      expect(getDraftSnapshot().get("scene")?.dirty).toBe(true);
    });

  it("verwirft auch Verschobenes, ohne es zu schreiben; „Rückgängig“ bleibt stehen", async () => {
    open("#szenen/irl");
    await ready("IRL");
    await nudge(2);
    clearSelection();
    fireEvent.click(button("Szene löschen")!);
    await waitFor(() => expect(toasts()).toHaveTextContent("Szene gelöscht."));
    await act(() => new Promise((done) => { setTimeout(done, 30); }));
    expect(writes.map(({ path }) => path)).toEqual(["/overlays/irl"]);
    expect(within(toasts()).getByRole("button", { name: "Rückgängig" })).toBeInTheDocument();
  });

  it("zählt, was gespeichert ist, nicht was nur im Entwurf aus ist", async () => {
    answer = false;
    open("#szenen/irl");
    await ready("IRL");
    fireEvent.click(within(panel()).getByRole("button", { name: "Alert 2 in IRL ausschalten" }));
    fireEvent.click(button("Szene löschen")!);
    expect(asked).toEqual([`${question}\n2 Alerts sind nur hier eingeschaltet und spielen dann nirgends.`]);
    expect(writes).toEqual([]);
  });

  it("ist frei, sobald Topfi in eine andere Szene geht", async () => {
    scenes = [main, { ...irl, topfi: true }, bar];
    const { browser } = open("#szenen/irl");
    await ready("IRL");
    expect(button("Szene löschen")).toBeDisabled();
    await browser.type("#szenen/bar");
    await ready("Leiste");
    expect(button("Szene löschen")).toBeEnabled();
    fireEvent.click(document.querySelector("[data-scene-list] [data-scene-add]")!);
    fireEvent.click(document.querySelector('[data-add-target="topfi"]')!);
    clearSelection();
    expect(button("Szene löschen")).toBeEnabled();
    await save();
    await waitFor(() => expect(button("Szene löschen")).toBeDisabled());
    await browser.type("#szenen/irl");
    await title("IRL");
    expect(button("Szene löschen")).toBeEnabled();
  });

  it("ist gesperrt, solange Topfi hier liegt", async () => {
    scenes = [main, { ...irl, topfi: true }];
    open("#szenen/irl");
    await ready("IRL");
    expect(button("Szene löschen")).toBeDisabled();
    expect(button("Szene löschen")).toHaveAccessibleDescription("Topfi liegt hier. Lege Topfi erst in eine andere Szene.");
  });
});
