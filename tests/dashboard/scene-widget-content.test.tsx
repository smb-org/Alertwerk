import type { QueryClient } from "@tanstack/react-query";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { contentPrint } from "../../src/channel/changes/print";
import { keys } from "../../src/dashboard/data/keys";
import { HELD_IN_WIDGETS_TEXT } from "../../src/dashboard/scenes/scene-texts";
import { SceneContent } from "../../src/dashboard/scenes/SceneContent";
import { setWidgetHolds } from "../../src/dashboard/widgets/widget-holds";
import { defaultHotWordsSettings } from "../../src/shared/hot-words";
import { defaultTextImageItem, defaultTextImageSettings, type TextImageItem } from "../../src/shared/text-image";
import type { WidgetView } from "../../src/shared/widgets";
import { storedAddresses } from "./scene-content-server";
import { contents, editor, eye, openScene, pointer, removeAt, restoreAt, row, save, saveButton, server, startServer, target, widget } from "./scene-editor-utils";
import { renderDashboard } from "./test-utils";

vi.mock("../../src/dashboard/shell/live-ask", async (importOriginal) =>
  (await import("./live-ask-mock")).mockLiveAsk(await importOriginal()));

const inMain = { overlay: "main", place: { x: 10, y: 20, sw: 20 } };
const inIrl = { overlay: "irl", place: { x: 50, y: 60, sw: 30 } };
const printed = (made: WidgetView): WidgetView => ({ ...made, content_print: contentPrint({ name: made.name, settings: made.settings }) });
const entry = (patch: Partial<TextImageItem>): TextImageItem => ({ ...defaultTextImageItem(), ...patch });
const hot = (settings = {}, patch: Partial<WidgetView> = {}) =>
  printed(widget([inMain, inIrl], { settings: { ...defaultHotWordsSettings(), ...settings }, ...patch }));
const banner = (settings = {}, patch: Partial<WidgetView> = {}) => printed(widget([inMain], { id: 8, record_id: "record-b", kind: "text_image",
  name: "Banner", chat: "not_needed", settings: { ...defaultTextImageSettings(), items: [entry({ text: "Erster" }), entry({ text: "Zweiter" })], ...settings }, ...patch }));
const page = (patch: Partial<WidgetView> = {}) => printed(widget([inMain], { id: 9, record_id: "record-c", kind: "web_page", name: "Chat-Box",
  chat: "not_needed", settings: { w: 800, h: 600 }, address_host: "alt.example.com", address_revision: 3, ...patch }));

beforeEach(() => { startServer(); server.widgets = [hot(), banner(), page()]; });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); setWidgetHolds({ form: null, scene: null }); });

const pick = (id: string) => fireEvent.click(row(id)!);
const content = () => document.querySelector<HTMLElement>("[data-scene-content]")!;
const inContent = () => within(content());
const field = (name: string) => inContent().getByRole<HTMLInputElement>("textbox", { name });
const fill = (name: string, value: string) => fireEvent.change(field(name), { target: { value } });
const group = (title: string) => inContent().getByRole("button", { name: new RegExp(`^${title}`, "u") });
const stage = () => document.querySelector<HTMLElement>("[data-scene-stage]")!;
const told = () => document.querySelector("[data-scene-announce]")!.textContent;
const sharedNotice = () => content().querySelector<HTMLElement>("[data-content-conflict]");
const change = (next: WidgetView) => { server.widgets = server.widgets.map((item) => item.id === next.id ? next : item); };
async function poll(client: QueryClient): Promise<void> {
  await act(async () => { await client.invalidateQueries({ queryKey: keys.widgets("1234") }); });
  await act(() => new Promise((done) => { setTimeout(done, 30); }));
}
const narrow = (width: number) => { Object.defineProperty(window, "innerWidth", { configurable: true, value: width }); };

describe("Inhalt rechts einstellen", () => {
  it("speichert Inhalt und Platz mit einer Anfrage, und die Zeile nennt beides", async () => {
    await openScene("main");
    pick("widget:7");
    expect(content()).toHaveTextContent("Gilt überall, auch in IRL.");
    fill("Name, auch im Overlay", "Neu");
    fill("Einträge", "7");
    expect(row("widget:7")).toHaveAccessibleName("Neu, Inhalt geändert, an");
    fireEvent.change(screen.getByLabelText("Neu X %"), { target: { value: "15" } });
    const from = server.widgets[0]!.content_print;
    await save();
    expect(contents()).toEqual([{ widgets: [{ id: 7, record_id: "record-a", x: { from: 10, to: 15 },
      content: { from, name: "Neu", settings: { ...defaultHotWordsSettings(), entries: 7 } } }] }]);
    expect(field("Einträge")).toHaveValue("7");
  });

  it("hat zu jeder Art ihre Felder und führt nicht mehr zu „Widgets“", async () => {
    await openScene("main");
    for (const [id, names] of [["widget:7", ["Name, auch im Overlay", "Einträge", "Wort erscheint ab", "Selbst ausblenden nach"]],
      ["widget:8", ["Text"]], ["widget:9", ["Name", "Neue Adresse", "Breite in Pixeln", "Höhe in Pixeln"]]] as const) {
      pick(id);
      expect(inContent().getAllByRole("textbox").map((input) => input.getAttribute("aria-label") ??
        (input as HTMLInputElement).labels![0]!.textContent)).toEqual(names);
      expect(screen.queryByRole("button", { name: /„Widgets“/u })).toBeNull();
    }
  });

  it("nennt eingeklappt den Stand und behält offen, was offen war, solange die Szene offen ist", async () => {
    const { show } = await openScene("main");
    pick("widget:8");
    expect(group("Schrift und Farben")).toHaveAccessibleName("Schrift und Farben Eintrag 1 · Schibsted Grotesk · Mittel");
    expect(group("Name, Format, Zeitplan")).toHaveAttribute("aria-expanded", "false");
    expect(inContent().queryByRole("textbox", { name: "Name" })).toBeNull();
    fireEvent.click(group("Name, Format, Zeitplan"));
    fill("Name", "Sponsoren");
    expect(row("widget:8")).toHaveAccessibleName("Sponsoren, Inhalt geändert, an");
    pick("widget:7");
    fireEvent.click(group("Füllwörter und Bots"));
    pick("widget:8");
    expect(group("Name, Format, Zeitplan")).toHaveAttribute("aria-expanded", "true");
    expect(group("Schrift und Farben")).toHaveAttribute("aria-expanded", "false");
    expect(field("Name")).toHaveValue("Sponsoren");
    show("irl");
    await waitFor(() => expect(row("widget:7")).toBeInTheDocument());
    pick("widget:7");
    expect(group("Füllwörter und Bots")).toHaveAttribute("aria-expanded", "false");
  });

  it("zeigt Ungültiges am Feld und an der Zeile, sperrt das Speichern und öffnet die Gruppe", async () => {
    server.widgets = [hot(), banner({ rotate_s: 12 }), page()];
    await openScene("main");
    pick("widget:7");
    fill("Einträge", "99");
    expect(field("Einträge")).toHaveAttribute("aria-invalid", "true");
    expect(field("Einträge")).toHaveAccessibleDescription(/Eine ganze Zahl von 3 bis 10\./u);
    expect(row("widget:7")).toHaveTextContent("Eingabe prüfen");
    expect(row("widget:7")!.querySelector(".scene-list-sub svg")).not.toBeNull();
    await waitFor(() => expect(saveButton()).toBeDisabled());
    fill("Einträge", "9");
    await waitFor(() => expect(saveButton()).toBeEnabled());
    // Der Server lehnt den Namen ab; sein Feld ist gerade nicht zu sehen.
    pick("widget:8");
    fireEvent.click(group("Name, Format, Zeitplan"));
    fill("Name", "Chat-Box");
    fireEvent.click(group("Name, Format, Zeitplan"));
    server.refuse = ({ path }) => path.endsWith("/content") ? Response.json({ error: "validation_failed", kind: "widget", id: 8,
      fields: [{ field: "widgets[1].name", code: "duplicate" }] }, { status: 400 }) : null;
    await save();
    expect(group("Name, Format, Zeitplan")).toHaveAttribute("aria-expanded", "true");
    expect(field("Name")).toHaveAccessibleDescription("Ein anderes Widget heißt schon so.");
    // Wer sie trotzdem zuklappt, behält recht.
    fireEvent.click(group("Name, Format, Zeitplan"));
    expect(group("Name, Format, Zeitplan")).toHaveAttribute("aria-expanded", "false");
  });

  it("behält halb Getipptes beim Wechsel der Auswahl", async () => {
    await openScene("main");
    pick("widget:7");
    fill("Einträge", "");
    fireEvent.click(group("Füllwörter und Bots"));
    fill("Eigene Füllwörter", "ähm");
    pick("widget:9");
    expect(field("Name")).toHaveValue("Chat-Box");
    pick("widget:7");
    expect(field("Einträge")).toHaveValue("");
    expect(field("Eigene Füllwörter")).toHaveValue("ähm");
    expect(row("widget:7")).toHaveAccessibleName(/Eingabe prüfen/u);
    fireEvent.click(inContent().getByRole("button", { name: "Hinzufügen: Eigene Füllwörter" }));
    expect(inContent().getByRole("list", { name: "Eigene Füllwörter" })).toHaveTextContent("ähm");
    expect(group("Füllwörter und Bots")).toHaveAccessibleName(/1 Füllwort · 1 Bot/u);
  });

  it("schließt den Farbwähler beim Wechsel und lässt die Farbe beim richtigen Eintrag", async () => {
    await openScene("main");
    pick("widget:8");
    fireEvent.click(group("Schrift und Farben"));
    fireEvent.click(inContent().getByRole("button", { name: "Farbe wählen" }));
    expect(document.querySelector("[data-color-picker]")).not.toBeNull();
    fireEvent.click(inContent().getByRole("button", { name: /^2/u }));
    expect(document.querySelector("[data-color-picker]")).toBeNull();
    const input = content().querySelector<HTMLInputElement>("[data-property=widget-color]")!;
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: "#ff0000" } });
    fireEvent.blur(input);
    pick("widget:7");
    const { items } = editor.edits!.contentOf("record-b")!.inputs as unknown as { items: TextImageItem[] };
    expect(items.map(({ color }) => color)).toEqual([defaultTextImageItem().color, "#ff0000"]);
  });

  it.each(["widget-color", "widget-background"])("übernimmt eine getippte Farbe (%s), wenn danach auf der Bühne etwas anderes gegriffen wird", async (property) => {
    await openScene("main");
    pick("widget:8");
    fireEvent.click(group("Schrift und Farben"));
    const input = content().querySelector<HTMLInputElement>(`[data-property=${property}]`)!;
    act(() => input.focus());
    fireEvent.change(input, { target: { value: "#ff0000" } });
    pointer("pointerdown", target("widget:9")!, 200, 200);
    const { items } = editor.edits!.contentOf("record-b")!.inputs as unknown as { items: TextImageItem[] };
    expect(items[0]![property === "widget-color" ? "color" : "background"]).toBe("#ff0000");
    expect(row("widget:9")).toHaveAttribute("aria-current", "true");
  });

  it("sperrt die Felder beim gespeicherten Stand und zeigt ihn", async () => {
    await openScene("main");
    pick("widget:7");
    fill("Einträge", "7");
    fireEvent.click(screen.getByRole("button", { name: "Gespeicherten Stand zeigen" }));
    expect(field("Einträge")).toHaveValue(String(defaultHotWordsSettings().entries));
    expect(content().querySelector("fieldset")).toBeDisabled();
    fireEvent.click(group("Im Chat bedienen"));
    expect(group("Im Chat bedienen")).toHaveAttribute("aria-expanded", "true");
  });
});

describe("Vorschau", () => {
  const shown = () => target("widget:8")!.textContent;
  const small = () => content().querySelector(".wg-preview");

  it("zeichnet auf der Bühne den gewählten Eintrag, ohne Auswahl den ersten", async () => {
    await openScene("main");
    expect(shown()).toBe("Erster");
    pick("widget:8");
    fireEvent.click(inContent().getByRole("button", { name: /^2/u }));
    expect(shown()).toBe("Zweiter");
    fill("Text", "Anders");
    expect(shown()).toBe("Anders");
    expect(small()).toBeNull();
    pick("widget:7");
    expect(shown()).toBe("Erster");
  });

  it("steht klein daneben, wenn es hier aus ist", async () => {
    await openScene("main");
    pick("widget:8");
    fireEvent.click(eye("widget:8"));
    expect(small()).toHaveTextContent("Erster");
    fireEvent.click(inContent().getByRole("button", { name: /^2/u }));
    expect(small()).toHaveTextContent("Zweiter");
  });

  it("steht auch in einer Spalte, wo die Bühne nicht daneben ist", async () => {
    await openScene("main");
    act(() => { narrow(390); window.dispatchEvent(new Event("resize")); });
    pick("widget:8");
    expect(small()).toHaveTextContent("Erster");
  });
});

describe("Nebenan geändert", () => {
  it.each([["Meine Eingaben behalten", "7"], ["Stand von nebenan übernehmen", "9"]])("nennt Feld und fremden Wert: %s", async (way, entries) => {
    const { client } = await openScene("main");
    pick("widget:7");
    fill("Einträge", "7");
    change(hot({ entries: 9 }));
    await poll(client);
    expect(sharedNotice()).toHaveTextContent("Einträge: 9");
    await waitFor(() => expect(saveButton()).toBeDisabled());
    fireEvent.click(within(sharedNotice()!).getByRole("button", { name: way }));
    expect(sharedNotice()).toBeNull();
    expect(field("Einträge")).toHaveValue(entries);
    await waitFor(() => expect(content()).toContainElement(document.activeElement as HTMLElement));
  });

  it("entscheidet nur für dieses Widget", async () => {
    const { client } = await openScene("main");
    pick("widget:7");
    fill("Einträge", "7");
    pick("widget:9");
    fill("Breite in Pixeln", "900");
    change(hot({ entries: 9 }));
    change(page({ settings: { w: 700, h: 600 } }));
    await poll(client);
    expect(sharedNotice()).toHaveTextContent("Breite: 700 Pixel");
    fireEvent.click(within(sharedNotice()!).getByRole("button", { name: "Stand von nebenan übernehmen" }));
    expect(field("Breite in Pixeln")).toHaveValue("700");
    pick("widget:7");
    expect(sharedNotice()).toHaveTextContent("Einträge: 9");
  });

  it("meldet still Übernommenes einmal in der Statuszeile", async () => {
    const { client } = await openScene("main");
    pick("widget:7");
    fill("Einträge", "7");
    change(hot({ min_persons: 5 }, { name: "Von nebenan" }));
    await poll(client);
    expect(told()).toBe("„Von nebenan“: Name und Wort erscheint ab von nebenan übernommen.");
    expect(field("Wort erscheint ab")).toHaveValue("5");
    fireEvent.click(eye("widget:9"));
    expect(told()).toBe("„Chat-Box“ ausgeschaltet.");
    await poll(client);
    expect(told()).toBe("„Chat-Box“ ausgeschaltet.");
  });
});

describe("Fremde Seite", () => {
  const address = "https://neu.example.com/box?key=geheim";
  /** Alles, was Text oder Attribut ist, außer dem Wert des Adressfelds: Den schreibt React auch in sein Attribut. */
  const everywhere = () => [...document.querySelectorAll("*")].flatMap((node) => [...node.attributes]
    .filter(({ name }) => name !== "value" || node.id !== "sc-address").map(({ value }) => value))
    .concat(document.documentElement.textContent, document.title).join("\n");

  it("zeigt die gespeicherte nie und die getippte nur im Feld, auf der Bühne ihren Host", async () => {
    const { client } = await openScene("main");
    pick("widget:9");
    expect(field("Neue Adresse")).toHaveValue("");
    expect(content()).toHaveTextContent("alt.example.com ist eingetragen.");
    fill("Neue Adresse", address);
    expect(target("widget:9")).toHaveTextContent("Chat-Boxneu.example.com");
    // Eingetragen ist noch die alte.
    expect(content()).toHaveTextContent("alt.example.com ist eingetragen.");
    expect(everywhere()).not.toContain("geheim");
    change(page({ address_revision: 5 }));
    await poll(client);
    expect(sharedNotice()).toHaveTextContent("Adresse: alt.example.com");
    expect(everywhere()).not.toContain("geheim");
    fireEvent.click(within(sharedNotice()!).getByRole("button", { name: "Meine Eingaben behalten" }));
    await save();
    expect(storedAddresses.get("record-c")).toBe(address);
    expect(field("Neue Adresse")).toHaveValue("");
    expect(content()).toHaveTextContent("neu.example.com ist eingetragen.");
    expect(everywhere()).not.toContain("geheim");
  });

  it("sagt, wenn die eingetragene gesperrt ist", async () => {
    server.widgets = [page({ address_host: null })];
    await openScene("main");
    pick("widget:9");
    expect(field("Neue Adresse")).toHaveAccessibleDescription("Die eingetragene Adresse ist gesperrt.");
  });
});

describe("Sperre, Entfernt und unbekannt", () => {
  it("sperrt die Felder, solange „Widgets“ Eingaben hält, und führt dorthin", async () => {
    await openScene("main");
    pick("widget:7");
    act(() => setWidgetHolds({ form: "record-a" }));
    expect(content()).toHaveTextContent(HELD_IN_WIDGETS_TEXT);
    expect(content().querySelector("fieldset")).toBeDisabled();
    fireEvent.click(inContent().getByRole("button", { name: "Zu „Widgets“" }));
    expect(server.widgetsOpened).toEqual([7]);
    pick("widget:9");
    expect(content().querySelector("fieldset")).toBeEnabled();
  });

  it("sagt am Entfernten, dass sein geänderter Inhalt nicht gespeichert wird", async () => {
    await openScene("main");
    const rests = "Geänderter Inhalt wird nicht gespeichert, solange es entfernt ist.";
    pick("widget:9");
    fireEvent.click(removeAt("widget:9"));
    expect(screen.queryByText(rests)).toBeNull();
    pick("widget:7");
    fill("Einträge", "7");
    fireEvent.click(removeAt("widget:7"));
    expect(document.querySelector("[data-scene-values]")).toHaveTextContent(rests);
    fireEvent.click(restoreAt("widget:7"));
    expect(field("Einträge")).toHaveValue("7");
  });

  it("hat zu einer unbekannten Art keine Felder, nur den Weg zu „Widgets“", () => {
    const onOpenWidget = vi.fn();
    renderDashboard(<SceneContent channelId="1234" widget={widget([inMain], { kind: "etwas_neues" })} saved={undefined} sceneKey="main" scenes={[]}
      media={[]} content={null} conflict={undefined} isLocked={false} isOnStage isSingle={false}
      panel={{ open: new Set(), setOpen: vi.fn(), picked: { index: 0, turn: 0, pick: vi.fn() } }}
      onEdit={vi.fn()} onKeep={vi.fn()} onTake={vi.fn()} onOpenWidget={onOpenWidget} canCopy={false} copyBlocked={null}
      copyPending={false} onCopy={vi.fn()} />);
    expect(content()).toHaveTextContent("Diese Art lässt sich hier nicht einstellen.");
    expect(content().querySelector("fieldset")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Unter „Widgets“ einstellen" }));
    expect(onOpenWidget).toHaveBeenCalledWith(7);
  });
});

describe("Doppelklick auf der Bühne", () => {
  it("führt in das erste Feld und verlässt die Szene nicht", async () => {
    await openScene("main");
    for (const [id, name] of [["widget:7", "Name, auch im Overlay"], ["widget:8", "Text"], ["widget:9", "Name"]] as const) {
      fireEvent.doubleClick(target(id)!);
      await waitFor(() => expect(field(name)).toHaveFocus());
      expect(row(id)).toHaveAttribute("aria-current", "true");
    }
    expect(server.widgetsOpened).toEqual([]);
    expect(stage()).toBeInTheDocument();
  });

  it("klappt dafür die Einstellungen auf", async () => {
    await openScene("main");
    fireEvent.click(screen.getByRole("button", { name: "Einstellungen ein- und ausklappen" }));
    fireEvent.doubleClick(target("widget:7")!);
    await waitFor(() => expect(field("Name, auch im Overlay")).toHaveFocus());
  });
});
