import type { QueryClient } from "@tanstack/react-query";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { contentPrint } from "../../src/channel/changes/print";
import { keys } from "../../src/dashboard/data/keys";
import type { ContentPatch } from "../../src/dashboard/scenes/scene-content";
import { HELD_IN_WIDGETS_TEXT } from "../../src/dashboard/scenes/scene-texts";
import { getDraftSnapshot } from "../../src/dashboard/shell/drafts";
import { confirmLive } from "../../src/dashboard/shell/live-ask";
import { getWidgetHolds, setWidgetHolds } from "../../src/dashboard/widgets/widget-holds";
import { defaultHotWordsSettings } from "../../src/shared/hot-words";
import { defaultTextImageItem, defaultTextImageSettings } from "../../src/shared/text-image";
import type { WidgetView } from "../../src/shared/widgets";
import { storedAddresses } from "./scene-content-server";
import { addHere, contents, discard, editor, eye, openScene, removeAt, reopened, restoreAt, row, save, saveButton, saveState, server, startServer,
  widget } from "./scene-editor-utils";

vi.mock("../../src/dashboard/shell/live-ask", async (importOriginal) =>
  (await import("./live-ask-mock")).mockLiveAsk(await importOriginal()));

const inMain = { overlay: "main", place: { x: 10, y: 20, sw: 20 } };
const inIrl = { overlay: "irl", place: { x: 50, y: 60, sw: 30 } };
const printed = (made: WidgetView): WidgetView => ({ ...made, content_print: contentPrint({ name: made.name, settings: made.settings }) });
const hot = (settings = {}, patch: Partial<WidgetView> = {}) =>
  printed(widget([inMain, inIrl], { settings: { ...defaultHotWordsSettings(), ...settings }, ...patch }));
const page = (patch: Partial<WidgetView> = {}) => printed(widget([inMain], { id: 9, record_id: "record-c", kind: "web_page", name: "Chat-Box",
  settings: { w: 800, h: 600 }, address_host: "alt.example.com", address_revision: 3, ...patch }));
const banner = () => printed(widget([], { id: 8, record_id: "record-b", kind: "text_image", name: "Banner",
  settings: { ...defaultTextImageSettings() } }));
const address = "https://example.com/box?key=geheim";

beforeEach(() => { startServer(); server.widgets = [hot(), page(), banner()]; });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); setWidgetHolds({ form: null, scene: null }); });

const edit = (id: string, patch: ContentPatch) => act(() => { editor.edits!.editContent(id, patch); });
const view = (id = "record-a") => editor.edits!.contentOf(id)!;
const lines = () => within(document.querySelector<HTMLElement>("[data-scene-conflicts]")!).getAllByRole("listitem").map(({ textContent }) => textContent);
const told = () => document.querySelector("[data-scene-announce]")!.textContent;
const draftEntry = () => getDraftSnapshot().get("scene")!;
const change = (next: WidgetView) => { server.widgets = server.widgets.map((item) => item.id === next.id ? next : item); };
async function poll(client: QueryClient): Promise<void> {
  await act(async () => { await client.invalidateQueries({ queryKey: keys.widgets("1234") }); });
  await act(() => new Promise((done) => { setTimeout(done, 30); }));
}

describe("Inhalt mit der Szene speichern", () => {
  it("schickt ihn mit einer Anfrage und leert danach den Entwurf", async () => {
    await openScene("main");
    edit("record-a", { inputs: { name: "Neu", entries: "7" } });
    expect(row("widget:7")).toHaveAccessibleName("Neu, Inhalt geändert, an");
    const from = server.widgets[0]!.content_print;
    await save();
    expect(contents()).toEqual([{ widgets: [{ id: 7, record_id: "record-a",
      content: { from, name: "Neu", settings: { ...defaultHotWordsSettings(), entries: 7 } } }] }]);
    expect(row("widget:7")).toHaveAccessibleName("Neu, an");
    expect(saveState()).toBe("Alle Änderungen gespeichert");
  });

  it("sperrt, wenn etwas nur hier eingeschaltet und dann geleert ist, mit dem Grund am Auge, bis es wieder aus ist", async () => {
    server.widgets = [printed(widget([inMain], { id: 8, record_id: "record-b", kind: "text_image", name: "Banner", chat: "not_needed", shown_in: [],
      settings: { ...defaultTextImageSettings() } }))];
    await openScene("main");
    fireEvent.click(row("widget:8")!);
    edit("record-b", { inputs: { items: [{ ...defaultTextImageItem(), text: "Hallo", isClear: false }] } });
    fireEvent.click(eye("widget:8"));
    await waitFor(() => expect(saveButton()).toBeEnabled());
    edit("record-b", { inputs: { items: [] } });
    const big = () => screen.getByRole("switch", { name: "An in dieser Szene" });
    for (const at of [eye("widget:8"), big()]) {
      expect(at).toHaveAccessibleDescription("Noch kein Eintrag.");
      expect(at).not.toHaveAttribute("aria-disabled");
    }
    expect(eye("widget:8")).toHaveAttribute("aria-pressed", "true");
    await waitFor(() => expect(saveButton()).toBeDisabled());
    expect(draftEntry().invalidReason).toContain("„Banner“ ist eingeschaltet, lässt sich aber nicht zeigen: Noch kein Eintrag.");
    await act(async () => { expect(await draftEntry().save!()).toBe("failed"); });
    expect(contents()).toEqual([]);
    fireEvent.click(big());
    expect(eye("widget:8")).toHaveAttribute("aria-pressed", "false");
    expect(draftEntry().invalidReason).toBeUndefined();
  });

  it("nennt in der Rückfrage nur dann andere Szenen, wenn dort geänderter Inhalt gilt", async () => {
    await openScene("main");
    fireEvent.click(eye("widget:7"));
    await save();
    expect(vi.mocked(confirmLive).mock.lastCall).toEqual(["save"]);
    edit("record-a", { inputs: { name: "Neu" } });
    await save();
    expect(vi.mocked(confirmLive).mock.lastCall).toEqual(["save", "Geänderter Inhalt gilt auch in IRL."]);
  });

  it("sperrt Ungültiges und nicht Hinzugefügtes mit Grund, auch für den Dialog beim Verlassen", async () => {
    await openScene("main");
    edit("record-a", { inputs: { entries: "99" } });
    await waitFor(() => expect(saveButton()).toBeDisabled());
    expect(draftEntry().invalidReason).toBe("„Wortliste“, Einträge: Eine ganze Zahl von 3 bis 10.");
    await act(async () => { expect(await draftEntry().save()).toBe("failed"); });
    expect(server.sent).toEqual([]);
    edit("record-a", { inputs: { entries: "7" }, typed: { ignored_logins: "bot" } });
    await waitFor(() => expect(draftEntry().invalidReason).toMatch(/^„Wortliste“, Bots, die nicht zählen: .* nicht hinzugefügt/u));
    edit("record-a", { typed: { ignored_logins: "" } });
    await waitFor(() => expect(saveButton()).toBeEnabled());
  });

  it("schickt vom entfernten Widget keinen Inhalt", async () => {
    await openScene("main");
    edit("record-a", { inputs: { name: "Neu", entries: "99" } });
    fireEvent.click(removeAt("widget:7"));
    expect(row("widget:7")).toHaveAccessibleName("Wortliste, wird entfernt, Inhalt wird nicht gespeichert");
    change(hot({}, { name: "Von nebenan" }));
    await save();
    expect(contents()).toEqual([{ widgets: [{ id: 7, record_id: "record-a", placed: false }] }]);
    expect(server.widgets[0]!.name).toBe("Von nebenan");
  });

  it("zeigt einen vergebenen Namen am Feld und behält die Eingaben", async () => {
    await openScene("main");
    edit("record-a", { inputs: { name: "Banner" } });
    await save();
    expect(screen.getByText("„Wortliste“: Ein anderes Widget heißt schon so. Nichts ist gespeichert.")).toBeInTheDocument();
    expect(view()).toMatchObject({ inputs: { name: "Banner" }, problems: { name: "duplicate" } });
    edit("record-a", { inputs: { name: "Banner 2" } });
    expect(view().problems).toEqual({});
    await save();
    expect(server.widgets[0]!.name).toBe("Banner 2");
  });

  it("erkennt nach verlorener Antwort, dass gespeichert ist", async () => {
    await openScene("main");
    edit("record-a", { inputs: { name: "Neu" } });
    server.refuse = ({ path }) => {
      if (!path.endsWith("/content")) return null;
      change(hot({}, { name: "Neu" }));
      return Response.json({ error: "internal" }, { status: 502 });
    };
    await act(async () => { expect(await draftEntry().save()).toBe("saved"); });
    await reopened();
    expect(screen.getByText("Szene gespeichert.")).toBeInTheDocument();
    expect(saveState()).toBe("Alle Änderungen gespeichert");
  });

  it("behält nach verlorener Antwort, was nicht ankam", async () => {
    await openScene("main");
    edit("record-a", { inputs: { name: "Neu" } });
    server.refuse = ({ path }) => path.endsWith("/content") ? Response.json({ error: "internal" }, { status: 502 }) : null;
    await act(async () => { expect(await draftEntry().save()).toBe("failed"); });
    await reopened();
    expect(view().inputs.name).toBe("Neu");
  });

  it("lässt den Inhalt beim gespeicherten Stand weg und nimmt so lange keinen an", async () => {
    await openScene("main");
    edit("record-a", { inputs: { name: "Neu" } });
    fireEvent.click(screen.getByRole("button", { name: "Gespeicherten Stand zeigen" }));
    expect(view().inputs.name).toBe("Wortliste");
    edit("record-a", { inputs: { name: "Anders" } });
    fireEvent.click(screen.getByRole("button", { name: "Gespeicherten Stand zeigen" }));
    expect(view().inputs.name).toBe("Neu");
  });

  it("endet mit „Verwerfen“ und mit dem Verlassen der Szene, auch wenn er nur ruht", async () => {
    const { show } = await openScene("irl");
    addHere("widget:9");
    edit("record-c", { inputs: { w: "900" } });
    fireEvent.click(removeAt("widget:9"));
    expect(getWidgetHolds().scene).toEqual({ key: "irl", widgets: ["record-c"] });
    show("main");
    await waitFor(() => expect(getWidgetHolds().scene).toBeNull());
    edit("record-a", { inputs: { name: "Neu" } });
    await waitFor(() => expect(saveButton()).toBeEnabled());
    discard();
    expect(view().inputs.name).toBe("Wortliste");
    expect(getWidgetHolds().scene).toBeNull();
  });
});

describe("Zwei Tabs", () => {
  it("führt verschiedene Felder nach der Ablehnung zusammen und schickt danach nur das eigene", async () => {
    await openScene("main");
    edit("record-a", { inputs: { entries: "7" } });
    change(hot({}, { name: "Von nebenan" }));
    await save();
    expect(server.widgets[0]!.settings.entries).not.toBe(7);
    expect(view().inputs).toMatchObject({ name: "Von nebenan", entries: "7" });
    const from = server.widgets[0]!.content_print;
    await save();
    expect(contents()[1]!.widgets![0]!.content).toEqual({ from, settings: { ...defaultHotWordsSettings(), entries: 7 } });
    expect(server.widgets[0]).toMatchObject({ name: "Von nebenan", settings: { entries: 7 } });
  });

  it.each([["Meine Werte behalten", "Meins"], ["Stand von nebenan übernehmen", "Von nebenan"]])("fragt beim selben Feld: %s", async (way, name) => {
    const { client } = await openScene("main");
    edit("record-a", { inputs: { name: "Meins", entries: "7" } });
    change(hot({}, { name: "Von nebenan" }));
    await poll(client);
    expect(lines()).toEqual(["Von nebenan: Name nebenan geändert"]);
    await waitFor(() => expect(saveButton()).toBeDisabled());
    await act(async () => { expect(await draftEntry().save()).toBe("failed"); });
    expect(server.sent).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: way }));
    await save();
    expect(server.widgets[0]).toMatchObject({ name, settings: { entries: 7 } });
  });

  it("entscheidet auf Wunsch nur für ein Widget", async () => {
    const { client } = await openScene("main");
    edit("record-a", { inputs: { name: "Meins" } });
    edit("record-c", { inputs: { w: "900" } });
    change(hot({}, { name: "Von nebenan" }));
    change(page({ settings: { w: 700, h: 600 } }));
    await poll(client);
    expect(lines()).toHaveLength(2);
    act(() => { editor.edits!.keepMine("record-c"); });
    expect(lines()).toEqual(["Von nebenan: Name nebenan geändert"]);
    act(() => { editor.edits!.takeTheirs("record-a"); });
    expect(editor.edits!.conflicts).toEqual([]);
    expect(view("record-c").inputs.w).toBe("900");
  });

  it("fragt nach dem Zurückholen", async () => {
    const { client } = await openScene("main");
    edit("record-a", { inputs: { name: "Meins" } });
    fireEvent.click(removeAt("widget:7"));
    change(hot({}, { name: "Von nebenan" }));
    await poll(client);
    expect(editor.edits!.conflicts).toEqual([]);
    await waitFor(() => expect(saveButton()).toBeEnabled());
    fireEvent.click(restoreAt("widget:7"));
    expect(lines()).toEqual(["Von nebenan: Name nebenan geändert"]);
  });

  it("nimmt ein gelöschtes Widget mit Meldung heraus", async () => {
    const { client } = await openScene("main");
    edit("record-a", { inputs: { name: "Meins" } });
    server.widgets = server.widgets.slice(1);
    await poll(client);
    expect(screen.getByText("„Wortliste“ gibt es nicht mehr.")).toBeInTheDocument();
    expect(getWidgetHolds().scene).toBeNull();
  });
});

describe("Adresse", () => {
  /** Alles, was Seite, Speicher, Adresse, Cache und Konsole hergeben. */
  const everywhere = (client: QueryClient, logs: readonly { mock: { calls: unknown[] } }[]): string => [document.documentElement.outerHTML,
    JSON.stringify(Object.entries(localStorage)), JSON.stringify(Object.entries(sessionStorage)), window.location.href, document.title,
    JSON.stringify(client.getQueryCache().getAll().map(({ queryKey, state }) => [queryKey, state.data])),
    JSON.stringify(client.getMutationCache().getAll().map(({ options, state }) => [options.mutationKey, state.variables])),
    JSON.stringify(getWidgetHolds()), JSON.stringify([...getDraftSnapshot()]), JSON.stringify(logs.map(({ mock }) => mock.calls))].join("\n");

  it("steht nur im Feld und im Auftrag, auch bei Konflikt, Fehler und gespeichertem Stand", async () => {
    const logs = (["log", "warn", "error", "info", "debug"] as const).map((name) => vi.spyOn(console, name));
    const { client } = await openScene("main");
    edit("record-c", { inputs: { address } });
    expect(view("record-c").inputs.address).toBe(address);
    expect(document.querySelector("[data-scene-stage]")).toHaveTextContent("example.com");
    expect(everywhere(client, logs)).not.toContain("geheim");
    change(page({ address_revision: 7 }));
    await save();
    expect(lines()).toEqual(["Chat-Box: neuere Adresse nebenan (alt.example.com)"]);
    expect(everywhere(client, logs)).not.toContain("geheim");
    fireEvent.click(screen.getByRole("button", { name: "Meine Werte behalten" }));
    server.refuse = () => Response.json({ error: "validation_failed", kind: "widget", id: 9,
      fields: [{ field: "widgets[0].address", code: "topfi_origin" }] }, { status: 400 });
    await save();
    expect(view("record-c")).toMatchObject({ inputs: { address }, problems: { address: "topfi_origin" } });
    fireEvent.click(screen.getByRole("button", { name: "Gespeicherten Stand zeigen" }));
    expect(view("record-c").inputs.address).toBe("");
    expect(everywhere(client, logs)).not.toContain("geheim");
    fireEvent.click(screen.getByRole("button", { name: "Gespeicherten Stand zeigen" }));
    server.refuse = null;
    await save();
    expect(contents().at(-1)).toEqual({ widgets: [{ id: 9, record_id: "record-c", address: { to: address, from_revision: 7 } }] });
    expect(storedAddresses.get("record-c")).toBe(address);
    expect(view("record-c").inputs.address).toBe("");
    expect(everywhere(client, logs)).not.toContain("geheim");
  });

  it("ist nach dem Speichern auch dann leer, wenn der neue Stand nicht lädt", async () => {
    await openScene("main");
    edit("record-c", { inputs: { address } });
    server.misread = (path) => path === "/widgets" ? Response.json({ error: "internal" }, { status: 500 }) : null;
    await act(async () => { fireEvent.click(saveButton()); });
    await screen.findByText("Gespeichert. Der neue Stand ließ sich nicht laden.");
    expect(view("record-c").inputs.address).toBe("");
  });

  it("behauptet nach verlorener Antwort nichts: Eine neuere Adresse kann auch von nebenan sein", async () => {
    await openScene("main");
    edit("record-c", { inputs: { address } });
    server.refuse = ({ path }) => {
      if (!path.endsWith("/content")) return null;
      storedAddresses.set("record-c", address);
      change(page({ address_host: "example.com", address_revision: 4, revision: 4 }));
      return Response.json({ error: "internal" }, { status: 502 });
    };
    await act(async () => { expect(await draftEntry().save()).toBe("failed"); });
    await reopened();
    expect(screen.getByText("Ob gespeichert wurde, ist unklar. Entscheide über der Bühne, was gilt.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Meine Werte behalten" }));
    server.refuse = null;
    await save();
    expect(saveState()).toBe("Alle Änderungen gespeichert");
  });
});

describe("Auge und Sperre", () => {
  it("meldet, wenn Inhalt ein hinzugefügtes Widget einschaltet", async () => {
    await openScene("main");
    addHere("widget:8");
    expect(row("widget:8")).toHaveAccessibleName("Banner, kommt dazu, aus, Noch kein Eintrag.");
    edit("record-b", { inputs: { items: [{ ...defaultTextImageItem(), text: "Hallo", isClear: false }] } });
    expect(row("widget:8")).toHaveAccessibleName("Banner, kommt dazu, Inhalt geändert");
    expect(told()).toBe("„Banner“ ist dann an.");
    await save();
    expect(server.widgets[2]!.shown_in).toEqual(["main"]);
  });

  it("nimmt keinen Inhalt an, solange „Widgets“ für dieses Widget Eingaben hält", async () => {
    await openScene("main");
    act(() => setWidgetHolds({ form: "record-a" }));
    expect(view().held).toBe(HELD_IN_WIDGETS_TEXT);
    edit("record-a", { inputs: { name: "Neu" } });
    expect(view().inputs.name).toBe("Wortliste");
    expect(view("record-c").held).toBeUndefined();
    edit("record-c", { inputs: { w: "900" } });
    expect(view("record-c").inputs.w).toBe("900");
    act(() => setWidgetHolds({ form: null }));
    edit("record-a", { inputs: { name: "Neu" } });
    expect(view().inputs.name).toBe("Neu");
  });

  it("hält die Widgets, solange gespeichert wird, und gibt sie danach frei", async () => {
    await openScene("main");
    edit("record-a", { inputs: { name: "Neu" } });
    let open!: () => void;
    server.gate = new Promise((resolve) => { open = resolve; });
    await act(async () => { fireEvent.click(saveButton()); });
    expect(getWidgetHolds().scene).toEqual({ key: "main", widgets: ["record-a"] });
    await act(async () => { open(); });
    await reopened();
    expect(getWidgetHolds().scene).toBeNull();
  });
});
