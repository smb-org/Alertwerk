import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getDraftSnapshot } from "../../src/dashboard/shell/drafts";
import { SettingsPage } from "../../src/dashboard/shell/SettingsPage";
import type { OverlayInfo } from "../../src/shared/overlays";
import { fakeHistory } from "./fake-history";
import { sceneAlert } from "./scene-test-utils";
import { renderDashboard } from "./test-utils";

const main: OverlayInfo = { key: "main", record_id: null, revision: null, name: "Gaming", w: 1920, h: 1080,
  url: "https://x.test/o/main", alerts: 12, widgets: 3, topfi: true, connected: 1 };
const irl: OverlayInfo = { ...main, key: "irl", record_id: "rec-irl", revision: 1, name: "IRL", w: 1080, h: 1920,
  url: "https://x.test/o/irl", alerts: 1, widgets: 1, topfi: false, connected: 0 };

let scenes: OverlayInfo[];
let role: string;
let status: unknown;
let isListFailing: boolean;
let posted: unknown[];
let refusal: { status: number; body: unknown } | null;
let copied: string[];
let alerts: unknown[];
/** Hält die Alerts auf. */
let alertsGate: Promise<void> | null;
let isAlertsFailing: boolean;

beforeEach(() => {
  scenes = [main, irl];
  role = "owner";
  status = {};
  isListFailing = false;
  posted = [];
  refusal = null;
  copied = [];
  alerts = [];
  alertsGate = null;
  isAlertsFailing = false;
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 1440 });
  Object.defineProperty(navigator, "clipboard", { configurable: true,
    value: { writeText: vi.fn(async (text: string) => { copied.push(text); }) } });
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const path = new URL(String(input), "https://alertwerk.test").pathname.replace(/^\/api\/c\/1234/u, "");
    if (path === "/overlays" && init.method === "POST") {
      const body = JSON.parse(String(init.body)) as { name: string; w: number; h: number };
      posted.push(body);
      if (refusal) return Response.json(refusal.body, { status: refusal.status });
      const made: OverlayInfo = { ...irl, key: "neu", record_id: "rec-neu", name: body.name, w: body.w, h: body.h,
        url: "https://x.test/o/neu", alerts: 0, widgets: 0 };
      scenes = [...scenes, made];
      return Response.json(made);
    }
    switch (path) {
      case "/api/channels": return Response.json({ user_id: "1234", channels: [
        { channelId: "1234", login: "fixture_channel", displayName: "Fixture Channel", status: "active", role }] });
      case "/overlays":
        return isListFailing ? Response.json({ error: "link_signing_unavailable" }, { status: 503 })
          : Response.json({ overlays: scenes });
      case "/status": return status === null ? Response.json({ error: "internal" }, { status: 500 }) : Response.json(status);
      case "/alerts":
        await alertsGate;
        return isAlertsFailing ? Response.json({ error: "internal" }, { status: 500 }) : Response.json({ alerts });
      case "/widgets": return Response.json({ widgets: [] });
      case "/config": return Response.json({ config: { alert_box: { preset: "16:9", w: 1920, h: 1080 } }, block_terms: [], revision: 1 });
      case "/rules": return Response.json({ rules: [] });
      case "/media": return Response.json({ media: [] });
      default: return Response.json({});
    }
  }));
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

function open(address = "#szenen") {
  const browser = fakeHistory(address);
  return { browser, ...renderDashboard(<SettingsPage channelId="1234" />) };
}

const panel = () => document.querySelector<HTMLElement>('[data-panel="scene"]')!;
const row = async (key: string) => {
  await waitFor(() => expect(panel().querySelector(`[data-scene-row="${key}"]`)).not.toBeNull());
  return panel().querySelector<HTMLElement>(`[data-scene-row="${key}"]`)!;
};
const addButton = () => screen.findByRole("button", { name: "Szene hinzufügen" });
// Wie im Browser hat der Knopf beim Klick den Fokus.
const openForm = async () => { const add = await addButton(); add.focus(); fireEvent.click(add); return screen.getByRole("dialog", { name: "Szene hinzufügen" }); };
const field = (dialog: HTMLElement, label: string) => within(dialog).getByLabelText(label);
const size = (dialog: HTMLElement) => [field(dialog, "Breite"), field(dialog, "Höhe")].map((input) => (input as HTMLInputElement).value);
const submit = (dialog: HTMLElement) => fireEvent.click(within(dialog).getByRole("button", { name: "Anlegen" }));

describe("Liste der Szenen", () => {
  it("steht unter #szenen, auch bei nur einer Szene, ohne Editor", async () => {
    scenes = [main];
    open();
    await row("main");
    expect(screen.getByRole("heading", { name: "Szenen", level: 1 })).toBeInTheDocument();
    expect(document.querySelector("[data-scene-stage]")).toBeNull();
    expect(within(panel()).getByText(/je Szene eine Browserquelle/u)).toBeInTheDocument();
    expect(within(panel()).getByText("Mehr zum Ton")).toBeInTheDocument();
  });

  it("nennt Größe, Inhalt mit Einzahl und Zustand", async () => {
    open();
    const first = await row("main");
    expect(first).toHaveTextContent("Gaming");
    expect(first).toHaveTextContent("1920 × 1080");
    expect(first).toHaveTextContent("12 Alerts · 3 Widgets · Topfi");
    expect(first).toHaveTextContent("verbunden");
    const second = await row("irl");
    expect(second).toHaveTextContent("1080 × 1920");
    expect(second).toHaveTextContent("1 Alert · 1 Widget");
    expect(second).not.toHaveTextContent("Topfi");
    expect(second).toHaveTextContent("nicht geöffnet");
  });

  it("nimmt den Zustand aus dem Status, ohne ihn aus der Liste", async () => {
    status = { scenes: [{ key: "main", name: "Gaming", connected: false, count: 0 }, { key: "irl", name: "IRL", connected: true, count: 1 }] };
    open();
    await waitFor(async () => expect(await row("irl")).toHaveTextContent(/(?<!nicht )verbunden/u));
    expect(await row("main")).toHaveTextContent("nicht geöffnet");
  });

  it("sagt „unbekannt“, wenn der Status nicht abrufbar ist", async () => {
    status = null;
    open();
    await waitFor(async () => expect(await row("main")).toHaveTextContent("unbekannt"), { timeout: 5_000 });
  });

  it("kopiert die Adresse der Szene", async () => {
    open();
    fireEvent.click(within(await row("irl")).getByRole("button", { name: "URL von IRL kopieren" }));
    await waitFor(() => expect(copied).toEqual(["https://x.test/o/irl"]));
  });

  it("zeigt die Adresse zum Markieren, wenn der Browser nicht kopiert", async () => {
    Object.defineProperty(navigator, "clipboard", { configurable: true,
      value: { writeText: vi.fn(async () => { throw new Error("no"); }) } });
    open();
    const item = await row("irl");
    fireEvent.click(within(item).getByRole("button", { name: "URL von IRL kopieren" }));
    expect(await within(item).findByRole("textbox", { name: "URL von IRL" })).toHaveValue("https://x.test/o/irl");
  });

  it("sperrt das Kopieren ohne Adresse und nennt den Grund", async () => {
    scenes = [main, { ...irl, url: null }];
    open();
    const item = await row("irl");
    expect(within(item).getByRole("button", { name: "URL von IRL kopieren" })).toBeDisabled();
    expect(item).toHaveTextContent("Keine Adresse");
  });

  it("öffnet mit „Bearbeiten“ den Editor dieser Szene und setzt den Fokus auf die Überschrift", async () => {
    open();
    fireEvent.click(within(await row("irl")).getByRole("link", { name: "IRL bearbeiten" }));
    expect(window.location.hash).toBe("#szenen/irl");
    await waitFor(() => expect(screen.getByRole("heading", { name: "IRL", level: 1 })).toHaveFocus());
  });

  it("zeigt Managern alles außer den zwei Aktionen der Besitzer", async () => {
    role = "manager";
    open();
    const item = await row("irl");
    expect(await addButton()).toBeEnabled();
    expect(within(item).getByRole("button", { name: "URL von IRL kopieren" })).toBeEnabled();
    expect(within(item).getByRole("link", { name: "IRL bearbeiten" })).toBeInTheDocument();
    expect(within(panel()).queryByRole("button", { name: /Neue Adresse/u })).toBeNull();
    // Löschen dürfen auch sie.
    expect(within(item).getByRole("button", { name: "IRL löschen" })).toBeEnabled();
  });

  describe("„Löschen“", () => {
    const bar: OverlayInfo = { ...irl, key: "bar", record_id: "rec-bar", name: "Leiste" };
    const question = "Szene „IRL“ löschen? Ihre Adresse gilt dann nicht mehr. Alerts und Widgets bleiben.";
    let asked: string[];
    let answer: boolean;
    beforeEach(() => {
      asked = [];
      answer = true;
      scenes = [main, irl, bar];
      vi.stubGlobal("confirm", vi.fn((text: string) => { asked.push(text); return answer; }));
      const serve = fetch;
      vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
        const match = String(input).match(/\/overlays\/([^/?]+)$/u);
        if (!match || init.method !== "DELETE") return serve(input, init);
        posted.push(JSON.parse(String(init.body)));
        scenes = scenes.filter(({ key }) => key !== match[1]);
        return new Response(null, { status: 204 });
      }));
    });
    const remove = async (key: string, name: string) => {
      const button = within(await row(key)).getByRole("button", { name: `${name} löschen` });
      button.focus();
      fireEvent.click(button);
    };
    const gone = (key: string) => waitFor(() => expect(panel().querySelector(`[data-scene-row="${key}"]`)).toBeNull());

    it("steht bei jeder weiteren Szene, nicht bei der ersten, und ohne Hinweis je Zeile", async () => {
      open();
      expect(within(await row("irl")).getByRole("button", { name: "IRL löschen" })).toHaveTextContent("Löschen");
      expect(within(await row("main")).queryByRole("button", { name: /löschen/u })).toBeNull();
      expect(panel()).not.toHaveTextContent("lässt sich nicht löschen");
    });

    it("fragt wie im Editor, löscht, meldet es mit Zurückholen und gibt den Fokus der nächsten Zeile", async () => {
      open();
      await remove("irl", "IRL");
      await gone("irl");
      expect(asked).toEqual([question]);
      expect(posted).toEqual([{ expected_revision: 1, expected_record_id: "rec-irl" }]);
      const toasts = () => document.querySelector<HTMLElement>("[data-toast]")!;
      await waitFor(() => expect(toasts()).toHaveTextContent("Szene gelöscht."));
      expect(within(toasts()).getByRole("button", { name: "Rückgängig" })).toBeInTheDocument();
      await waitFor(() => expect(within(panel()).getByRole("link", { name: "Leiste" })).toHaveFocus());
      expect(window.location.hash).toBe("#szenen");
    });

    it("nennt, wie viele Alerts nur dort laufen", async () => {
      answer = false;
      alerts = [{ ...sceneAlert(), places: [{ overlay: "irl", on: true, place: null }] }];
      open();
      await waitFor(async () => {
        await remove("irl", "IRL");
        expect(asked.at(-1)).toBe(`${question}\n1 Alert läuft nur hier und ist dann nirgends zu sehen.`);
      });
    });

    it("wartet auf die Alerts und fragt auch nach einem Doppelklick nur einmal", async () => {
      let finish!: () => void;
      alertsGate = new Promise((resolve) => { finish = resolve; });
      alerts = [{ ...sceneAlert(), places: [{ overlay: "irl", on: true, place: null }] }];
      open();
      await remove("irl", "IRL");
      await remove("irl", "IRL");
      expect(asked).toEqual([]);
      await act(async () => { finish(); });
      await gone("irl");
      expect(asked).toEqual([`${question}\n1 Alert läuft nur hier und ist dann nirgends zu sehen.`]);
      expect(posted).toHaveLength(1);
    });

    it("sagt, dass sich die Alerts nicht prüfen ließen, wenn ihr Abruf scheitert", async () => {
      answer = false;
      isAlertsFailing = true;
      open();
      await remove("irl", "IRL");
      await waitFor(() => expect(asked).toEqual([
        `${question}\nOb Alerts nur hier laufen und dann nirgends zu sehen sind, ließ sich nicht prüfen.`]));
      expect(posted).toEqual([]);
    });

    it("fragt nicht mehr, wenn man während des Ladens weggeht", async () => {
      let finish!: () => void;
      alertsGate = new Promise((resolve) => { finish = resolve; });
      const { browser } = open();
      await remove("irl", "IRL");
      await browser.type("#live");
      await act(async () => { finish(); await new Promise((done) => { setTimeout(done, 0); }); });
      expect(asked).toEqual([]);
      expect(posted).toEqual([]);
    });

    it("ist wie im Editor gesperrt, solange eine Szene gespeichert wird", async () => {
      let finish!: () => void;
      const gate = new Promise<void>((resolve) => { finish = resolve; });
      const serve = fetch;
      vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
        if (String(input).endsWith("/content")) { await gate; return new Response(null, { status: 204 }); }
        return serve(input, init);
      }));
      vi.stubGlobal("confirm", vi.fn(() => true));
      const { browser } = open("#szenen/irl");
      const preset = () => document.querySelector<HTMLSelectElement>("[data-box-preset]")!;
      await waitFor(() => expect(preset()).toBeEnabled());
      fireEvent.change(preset(), { target: { value: "1:1" } });
      await act(async () => { fireEvent.click(document.querySelector("[data-page-save]")!); });
      await browser.type("#szenen");
      const button = within(await row("irl")).getByRole("button", { name: "IRL löschen" });
      expect(button).toBeDisabled();
      await act(async () => { finish(); });
      await waitFor(() => expect(button).toBeEnabled());
    });

    it("gibt den Fokus nach der letzten Zeile der Überschrift", async () => {
      open();
      await remove("bar", "Leiste");
      await gone("bar");
      await waitFor(() => expect(screen.getByRole("heading", { name: "Szenen", level: 1 })).toHaveFocus());
    });

    it("lässt alles stehen, wenn man die Rückfrage abbricht", async () => {
      answer = false;
      open();
      await remove("irl", "IRL");
      expect(asked).toEqual([question]);
      expect(posted).toEqual([]);
      expect(await row("irl")).toBeInTheDocument();
    });

    it("ist gesperrt, solange Topfi dort liegt, und sagt warum", async () => {
      scenes = [main, { ...irl, topfi: true }];
      open();
      const button = within(await row("irl")).getByRole("button", { name: "IRL löschen" });
      expect(button).toBeDisabled();
      expect(button).toHaveAccessibleDescription("Topfi liegt hier. Lege Topfi erst in eine andere Szene.");
    });
  });

  it("lädt die Zählung neu, wenn man zur Liste zurückkommt", async () => {
    const { browser } = open();
    await row("main");
    await browser.type("#live");
    scenes = [{ ...main, alerts: 13 }, irl];
    await browser.type("#szenen");
    await waitFor(async () => expect(await row("main")).toHaveTextContent("13 Alerts"));
  });

  it("sperrt die 21. Szene mit Grund", async () => {
    scenes = [main, ...Array.from({ length: 19 }, (_, index) => ({ ...irl, key: `s${String(index)}`, name: `Szene ${String(index)}` }))];
    open();
    await row("s18");
    expect(await addButton()).toBeDisabled();
    expect(within(panel()).getByText("Höchstens 20 Szenen je Kanal.")).toBeInTheDocument();
  });

  it("nennt bei einem Fehler den Grund, lädt neu und lässt die erste Szene bearbeiten", async () => {
    isListFailing = true;
    open();
    await screen.findByRole("heading", { name: "Szenen konnten nicht geladen werden." });
    expect(panel()).toHaveTextContent("Der Server kann gerade keine Adressen ausstellen.");
    expect(within(panel()).getByRole("link", { name: "Erste Szene bearbeiten" })).toHaveAttribute("href", "#szenen/main");
    isListFailing = false;
    fireEvent.click(within(panel()).getByRole("button", { name: "Neu laden" }));
    await row("main");
  });
});

describe("Szene anlegen", () => {
  it("legt eine leere Szene in der Größe der ersten an und öffnet sie", async () => {
    open();
    await row("main");
    const dialog = await openForm();
    expect(field(dialog, "Name")).toHaveFocus();
    expect(size(dialog)).toEqual(["1920", "1080"]);
    expect(dialog).not.toHaveTextContent("Widgets sind in der Kopie");
    fireEvent.change(field(dialog, "Name"), { target: { value: "Pause" } });
    submit(dialog);
    await waitFor(() => expect(window.location.hash).toBe("#szenen/neu"));
    expect(posted).toEqual([{ name: "Pause", w: 1920, h: 1080 }]);
    expect(await screen.findByText("Szene angelegt. Füge ihre URL in OBS als Browserquelle ein.")).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() => expect(screen.getByRole("heading", { name: "Pause", level: 1 })).toHaveFocus());
  });

  it("legt eine Kopie an, und die Größe folgt ihr", async () => {
    open();
    await row("main");
    const dialog = await openForm();
    fireEvent.change(field(dialog, "Name"), { target: { value: "IRL 2" } });
    fireEvent.change(field(dialog, "Inhalt"), { target: { value: "irl" } });
    expect(size(dialog)).toEqual(["1080", "1920"]);
    expect(field(dialog, "Größe")).toHaveValue("9:16");
    expect(dialog).toHaveTextContent("Widgets sind in der Kopie zuerst ausgeblendet.");
    fireEvent.change(field(dialog, "Inhalt"), { target: { value: "" } });
    expect(size(dialog)).toEqual(["1920", "1080"]);
    fireEvent.change(field(dialog, "Inhalt"), { target: { value: "irl" } });
    submit(dialog);
    await waitFor(() => expect(posted).toEqual([{ name: "IRL 2", w: 1080, h: 1920, copy_of: "irl" }]));
  });

  it.each([
    { how: "ein Format", choose: (dialog: HTMLElement) => fireEvent.change(field(dialog, "Größe"), { target: { value: "1:1" } }),
      wanted: ["1080", "1080"] },
    { how: "eine Zahl", choose: (dialog: HTMLElement) => fireEvent.change(field(dialog, "Breite"), { target: { value: "800" } }),
      wanted: ["800", "1080"] }
  ])("behält eine eigene Größe nach $how, wenn man eine Kopie wählt", async ({ choose, wanted }) => {
    open();
    await row("main");
    const dialog = await openForm();
    choose(dialog);
    fireEvent.change(field(dialog, "Inhalt"), { target: { value: "irl" } });
    expect(size(dialog)).toEqual(wanted);
  });

  it.each([
    { field: "name", code: "duplicate", label: "Name", text: "Eine andere Szene heißt schon so." },
    { field: "w", code: "range", label: "Breite", text: "Breite und Höhe müssen zwischen 200 und 4096 Pixeln liegen." }
  ])("zeigt den Fehler zu $field am Feld", async ({ field: name, code, label, text }) => {
    refusal = { status: 400, body: { error: "validation_failed", fields: [{ field: name, code }] } };
    open();
    await row("main");
    const dialog = await openForm();
    fireEvent.change(field(dialog, "Name"), { target: { value: "Gaming" } });
    submit(dialog);
    await waitFor(() => expect(field(dialog, label)).toHaveAttribute("aria-invalid", "true"));
    expect(field(dialog, label)).toHaveAccessibleDescription(expect.stringContaining(text));
    expect(field(dialog, label)).toHaveFocus();
    expect(window.location.hash).toBe("#szenen");
    fireEvent.change(field(dialog, label), { target: { value: "900" } });
    expect(field(dialog, label)).toHaveAttribute("aria-invalid", "false");
  });

  it("zeigt andere Fehler im Dialog", async () => {
    refusal = { status: 409, body: { error: "overlay_limit" } };
    open();
    await row("main");
    const dialog = await openForm();
    submit(dialog);
    await waitFor(() => expect(within(dialog).getAllByRole("alert").map((item) => item.textContent).join(" "))
      .toContain("höchstens 20 Szenen"));
  });

  it("schließt mit Escape und „Abbrechen“ und gibt den Fokus zurück", async () => {
    open();
    await row("main");
    const dialog = await openForm();
    fireEvent(dialog, new Event("cancel", { cancelable: true }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(await addButton()).toHaveFocus();
    fireEvent.click(within(await openForm()).getByRole("button", { name: "Abbrechen" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(posted).toEqual([]);
  });

  it("nimmt den Dialog nicht in einen anderen Bereich mit", async () => {
    const { browser } = open();
    await row("main");
    await openForm();
    await browser.type("#live");
    expect(document.querySelector(".sc-dialog")).toBeNull();
    await browser.type("#szenen");
    await row("main");
    expect(document.querySelector(".sc-dialog")).toBeNull();
  });
});

describe("Bestätigte Rückfrage verwirft den Entwurf der Größe", () => {
  const sizeField = () => document.querySelector<HTMLElement>("[data-box-preset]")!;
  const dirty = async () => {
    await waitFor(() => expect(document.querySelector("[data-box-preset]")).not.toBeNull());
    await waitFor(() => expect(document.querySelector("[data-scene-stage]")).not.toBeNull());
    await act(() => new Promise((done) => { setTimeout(done, 20); }));
    fireEvent.change(sizeField(), { target: { value: "9:16" } });
    expect(getDraftSnapshot().get("scene")?.dirty).toBe(true);
  };

  it.each([
    { way: "Klick in der Leiste", leave: async () => { fireEvent.click(document.querySelector('.rail [data-place="scenes"]')!); } },
    { way: "Zurück", leave: async (browser: ReturnType<typeof fakeHistory>) => { await browser.go(-1); } },
    { way: "eingetippte Adresse", leave: async (browser: ReturnType<typeof fakeHistory>) => { await browser.type("#szenen"); } }
  ])("bei: $way", async ({ leave }) => {
    const { browser } = open();
    await row("main");
    await browser.type("#szenen/main");
    await dirty();
    const confirm = vi.fn(() => true);
    vi.stubGlobal("confirm", confirm);
    await leave(browser);
    await row("main");
    expect(window.location.hash).toBe("#szenen");
    expect(getDraftSnapshot().get("scene")?.dirty).toBe(false);
    await browser.type("#live");
    await browser.type("#szenen/main");
    await waitFor(() => expect(sizeField()).toHaveValue("16:9"));
    expect(confirm).toHaveBeenCalledTimes(1);
  });

  it("behält ihn, wenn man bleibt", async () => {
    const { browser } = open("#szenen/main");
    await dirty();
    vi.stubGlobal("confirm", vi.fn(() => false));
    await browser.type("#szenen");
    expect(window.location.hash).toBe("#szenen/main");
    expect(sizeField()).toHaveValue("9:16");
    expect(getDraftSnapshot().get("scene")?.dirty).toBe(true);
  });
});
