import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { keys } from "../../src/dashboard/data/keys";
import { backStop } from "../../src/dashboard/shell/back-stop";
import { SettingsPage } from "../../src/dashboard/shell/SettingsPage";
import { defaultHotWordsSettings } from "../../src/shared/hot-words";
import { defaultTextImageItem, defaultTextImageSettings, type TextImageItem, type TextImageSettings } from "../../src/shared/text-image";
import { DEFAULT_WIDGET_PLACE, type WidgetView } from "../../src/shared/widgets";
import { openView } from "./navigation";
import { renderDashboard } from "./test-utils";

const entry = (patch: Partial<TextImageItem>): TextImageItem => ({ ...defaultTextImageItem(), ...patch });

function banner(id: number, name: string, settings: Partial<TextImageSettings> = {}, patch: Partial<WidgetView> = {}): WidgetView {
  return { id, record_id: `record-${String(id)}`, revision: 1, kind: "text_image", name,
    settings: { ...defaultTextImageSettings(), ...settings }, place: DEFAULT_WIDGET_PLACE, live: null, chat: "not_needed",
    overlay_outdated: false, overlay_denied: false, content_print: "abdruck", address_host: null, address_revision: null, places: [{ overlay: "main", place: DEFAULT_WIDGET_PLACE }], shown_in: [], ...patch };
}
const hotWords = (): WidgetView => ({ ...banner(1, "Hot Words"), kind: "hot_words", settings: { ...defaultHotWordsSettings() }, chat: "ok" });

const image = (id: number, name: string, used_by: unknown[] = []) =>
  ({ id, name, kind: "image", mime: "image/png", bytes: 100, url: `/bild/${String(id)}`, used_by });

interface Sent { method: string; path: string; body: Record<string, unknown> }

/** Der Kanal, wie ihn der Server kennt. `refuse` lehnt den nächsten Schreibaufruf ab. */
let stored: WidgetView[];
let media: unknown[];
let refuse: (() => Response) | null;
let sent: Sent[];
/** Hält Antworten auf Schreibaufrufe zurück, bis der Test sie freigibt. */
let held: Promise<void> | null;
let isListFailing: boolean;
let isMediaFailing: boolean;

function hold(): () => void {
  let release!: () => void;
  held = new Promise<void>((resolve) => { release = resolve; });
  return release;
}

function answerWrite({ method, path, body }: Sent): Response {
  if (refuse) return refuse();
  if (path === "/widgets") {
    const made = banner(Math.max(0, ...stored.map(({ id }) => id)) + 1, String(body.name));
    stored = [...stored, made];
    return Response.json(made, { status: 201 });
  }
  if (path.endsWith("/show")) return new Response(null, { status: 204 });
  const found = stored.find(({ id }) => path === `/widgets/${String(id)}`);
  if (!found) return Response.json({ error: "widget_not_found" }, { status: 404 });
  if (method === "DELETE") {
    stored = stored.filter((item) => item !== found);
    return new Response(null, { status: 204 });
  }
  const { name = found.name, settings = found.settings } = body as Partial<WidgetView>;
  const saved = { ...found, name, settings, revision: found.revision + 1 };
  stored = stored.map((item) => item === found ? saved : item);
  return Response.json(saved);
}

let confirmed: ReturnType<typeof vi.fn<(question?: string) => boolean>>;

beforeEach(() => {
  stored = [banner(2, "Sponsoren", { items: [entry({ text: "Erster" }), entry({ text: "Zweiter" })] })];
  media = [image(5, "Logo B"), image(4, "Logo A"), { ...image(6, "Film"), kind: "video" }];
  refuse = null;
  sent = [];
  held = null;
  isListFailing = false;
  isMediaFailing = false;
  confirmed = vi.fn(() => true);
  vi.stubGlobal("confirm", confirmed);
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const path = new URL(String(input), "https://alertwerk.test").pathname.replace(/^\/api\/c\/1234/u, "");
    const method = init.method ?? "GET";
    if (method !== "GET") {
      const call = { method, path, body: init.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {} };
      sent.push(call);
      const response = answerWrite(call);
      await held;
      return response;
    }
    switch (path) {
      case "/api/channels": return Response.json({ user_id: "1234", channels: [
        { channelId: "1234", login: "fixture_channel", displayName: "Fixture Channel", status: "active", role: "owner" }] });
      case "/widgets": return isListFailing ? Response.json({ error: "internal" }, { status: 403 }) : Response.json({ widgets: stored });
      case "/media": {
        if (isMediaFailing) return Response.json({ error: "internal" }, { status: 403 });
        // Ein offenes Versprechen an Stelle der Liste: Die Antwort kommt nie.
        return Response.json({ media: await media });
      }
      case "/status": return Response.json({ configured: {}, unconfigured: [], live_since: null });
      case "/rules": return Response.json({ rules: [] });
      default: return Response.json({});
    }
  }));
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const panel = () => within(document.querySelector<HTMLElement>('[data-panel="widgets"]')!);
const field = (name: string) => panel().getByRole<HTMLInputElement>("textbox", { name });
const type = (name: string, value: string) => fireEvent.change(field(name), { target: { value } });
const button = (name: string | RegExp) => panel().getByRole("button", { name });
const click = (name: string | RegExp) => fireEvent.click(button(name));
const heading = () => panel().getByRole("heading", { level: 2 }).textContent;
const list = () => within(panel().getByRole("list", { name: "Alle Widgets" }));
const choose = (name: RegExp) => fireEvent.click(list().getByRole("button", { name }));
const chosen = () => list().getAllByRole("button", { pressed: true }).map((item) => item.querySelector("span")!.textContent);
const entries = () => within(panel().getByRole("group", { name: "Einträge" })).getAllByRole("button");
const entryNames = () => entries().map((item) => item.textContent);
const preview = () => panel().getByRole("img", { name: "Vorschau des Eintrags" });
const save = () => fireEvent.click(screen.getByRole("button", { name: "Speichern" }));
const puts = () => sent.filter(({ method }) => method === "PUT").map(({ body }) => body as { name?: string; settings: TextImageSettings });
const menu = () => within(document.querySelector<HTMLElement>(".wg-add")!);
const picker = () => within(screen.getByRole("dialog", { name: "Bild wählen" }));
const options = () => picker().queryAllByRole("option");
const optionNames = () => options().map((item) => item.textContent);
const option = (name: string) => picker().getByRole("option", { name });
const picked = () => document.querySelector(".image-pick-name")!.textContent;
const openPicker = (name = "Bild wählen") => {
  fireEvent.click(button(name));
  return screen.getByRole("dialog", { name: "Bild wählen" });
};
const search = () => picker().queryByRole("searchbox", { name: "Bilder suchen" });
const closed = () => expect(screen.queryByRole("dialog", { name: "Bild wählen" })).not.toBeInTheDocument();
const add = (kind: RegExp) => {
  fireEvent.click(menu().getByText("Widget hinzufügen"));
  fireEvent.click(menu().getByRole("button", { name: kind }));
};

async function open(hash = "#widgets") {
  window.history.replaceState(null, "", hash);
  const view = renderDashboard(<SettingsPage channelId="1234" />);
  if (hash === "#widgets") await waitFor(() => expect(panel().queryByText("Widget hinzufügen")).toBeInTheDocument());
  return view;
}

describe("several widgets", () => {
  it("get their own names, the first free number each time", async () => {
    stored = [];
    await open();
    await panel().findByText("Noch kein Widget.");
    add(/^Text und Bild/u);
    await waitFor(() => expect(field("Name")).toHaveValue("Text und Bild"));
    expect(panel().queryByRole("list", { name: "Alle Widgets" })).not.toBeInTheDocument();
    add(/^Text und Bild/u);
    await waitFor(() => expect(field("Name")).toHaveValue("Text und Bild 2"));
    add(/^Text und Bild/u);
    await waitFor(() => expect(field("Name")).toHaveValue("Text und Bild 3"));
    expect(chosen()).toEqual(["Text und Bild 3"]);

    stored = stored.filter(({ name }) => name !== "Text und Bild 2");
    add(/^Text und Bild/u);
    await waitFor(() => expect(sent.at(-1)!.body).toEqual({ kind: "text_image", name: "Text und Bild 2" }));
    expect(confirmed).not.toHaveBeenCalled();
  });

  it("lock the kind at ten, and only this one", async () => {
    stored = Array.from({ length: 10 }, (_, index) => banner(index + 1, `Banner ${String(index)}`));
    await open();
    expect(menu().getByRole("button", { name: /^Text und Bild/u })).toBeDisabled();
    expect(menu().getByRole("button", { name: /^Text und Bild/u })).toHaveTextContent("Mehr als 10 Widgets „Text und Bild“ gehen nicht.");
    expect(menu().getByRole("button", { name: "Hot Words" })).toBeEnabled();
  });

  it("stand in a list, and each has the form of its kind", async () => {
    stored = [hotWords(), ...stored];
    await open();
    expect(list().getAllByRole("button").map((item) => item.textContent)).toEqual(["Hot WordsAusgeblendet", "SponsorenAusgeblendet"]);
    expect(field("Name, auch im Overlay")).toHaveValue("Hot Words");
    choose(/^Sponsoren/u);
    expect(heading()).toBe("Sponsoren");
    expect(field("Name")).toHaveValue("Sponsoren");
    expect(panel().queryByRole("textbox", { name: "Name, auch im Overlay" })).not.toBeInTheDocument();
    expect(confirmed).not.toHaveBeenCalled();
  });

  it("ask before an input is lost, on choosing and on creating", async () => {
    stored = [hotWords(), ...stored];
    await open();
    type("Einträge", "8");
    confirmed.mockReturnValue(false);
    choose(/^Sponsoren/u);
    expect(confirmed).toHaveBeenLastCalledWith("„Hot Words“ hat ungespeicherte Änderungen. Trotzdem das Widget wechseln?");
    add(/^Text und Bild/u);
    expect(confirmed).toHaveBeenLastCalledWith("„Hot Words“ hat ungespeicherte Änderungen. Trotzdem ein neues Widget anlegen?");
    expect(field("Einträge")).toHaveValue("8");
    expect(sent).toEqual([]);
    // Das gewählte noch einmal zu wählen ist kein Wechsel.
    choose(/^Hot Words/u);
    expect(confirmed).toHaveBeenCalledTimes(2);

    confirmed.mockReturnValue(true);
    choose(/^Sponsoren/u);
    expect(field("Name")).toHaveValue("Sponsoren");
    expect(screen.getByRole("button", { name: "Speichern" })).toBeDisabled();
    choose(/^Hot Words/u);
    expect(field("Einträge")).toHaveValue("5");
  });

  it("keep an input whose widget is gone, then go on with the first", async () => {
    stored = [hotWords(), ...stored];
    const { client } = await open();
    choose(/^Sponsoren/u);
    type("Name", "Partner");
    stored = [stored[0]!];
    await act(async () => { await client.refetchQueries({ queryKey: keys.widgets("1234") }); });
    await waitFor(() => expect(panel().getByText("Das Widget gibt es nicht mehr.")).toBeInTheDocument());
    expect(field("Name")).toHaveValue("Partner");
    fireEvent.click(screen.getByRole("button", { name: "Verwerfen" }));
    await waitFor(() => expect(heading()).toBe("Hot Words"));
  });

  it("show the first one after deleting", async () => {
    stored = [hotWords(), ...stored];
    await open();
    choose(/^Sponsoren/u);
    click("Widget löschen");
    await waitFor(() => expect(heading()).toBe("Hot Words"));
    expect(stored).toHaveLength(1);
  });

  it("are opened by name from „Material“, with the question if there is an input", async () => {
    stored = [banner(2, "Sponsoren"), banner(3, "Partner")];
    media = [image(4, "Logo A", [{ kind: "widget", id: 3, name: "Partner" }])];
    await open();
    type("Name", "Neu");
    openView("Medien");
    fireEvent.click(await screen.findByRole("button", { name: "Logo A" }));
    expect(screen.getByRole("list", { name: "Benutzt von" })).toHaveTextContent("Widget „Partner“");
    fireEvent.click(screen.getByRole("button", { name: "Widget Partner öffnen" }));
    await waitFor(() => expect(heading()).toBe("Partner"));
    expect(window.location.hash).toBe("#widgets");
    expect(confirmed).toHaveBeenCalledTimes(1);
  });
});

describe("leaving a widget while something is going on", () => {
  const layout = () => document.querySelector(".wg-layout");

  beforeEach(() => { stored = [hotWords(), ...stored, banner(3, "Partner", { items: [entry({ text: "A" })] })]; });

  it.each([
    ["choosing", () => choose(/^Partner/u), "Partner"],
    ["creating", () => add(/^Text und Bild/u), "Text und Bild"]
  ])("closes the conflict of the widget before on %s", async (_how, leave, name) => {
    await open();
    choose(/^Sponsoren/u);
    type("Name", "Neu");
    refuse = () => Response.json({ error: "revision_conflict" }, { status: 409 });
    save();
    expect(await screen.findByRole("button", { name: "Neu laden" })).toBeInTheDocument();
    refuse = null;
    leave();
    await waitFor(() => expect(field("Name")).toHaveValue(name));
    // „Neu laden“ verwürfe sonst die Eingabe am neuen Widget.
    expect(screen.queryByRole("button", { name: "Neu laden" })).not.toBeInTheDocument();
  });

  it("takes no input while one is deleted or created", async () => {
    await open();
    choose(/^Sponsoren/u);
    let release = hold();
    click("Widget löschen");
    await waitFor(() => expect(layout()).toHaveAttribute("inert"));
    release();
    await waitFor(() => expect(layout()).not.toHaveAttribute("inert"));
    expect(heading()).toBe("Hot Words");

    release = hold();
    add(/^Text und Bild/u);
    await waitFor(() => expect(layout()).toHaveAttribute("inert"));
    release();
    await waitFor(() => expect(layout()).not.toHaveAttribute("inert"));
    expect(field("Name")).toHaveValue("Text und Bild");
  });

  it("shows the next one although the one before is still on its way", async () => {
    await open();
    choose(/^Sponsoren/u);
    const release = hold();
    click("Einblenden: Sponsoren");
    await waitFor(() => expect(sent).toHaveLength(1));
    choose(/^Partner/u);
    click("Einblenden: Partner");
    release();
    await waitFor(() => expect(sent.map(({ path }) => path)).toEqual(["/widgets/2/show", "/widgets/3/show"]));
  });

  it("chooses the created one even if the reading afterwards fails", async () => {
    await open();
    refuse = () => {
      refuse = null;
      isListFailing = true;
      return answerWrite(sent.at(-1)!);
    };
    add(/^Text und Bild/u);
    expect(await screen.findByText("Widget angelegt.")).toBeInTheDocument();
    expect(heading()).toBe("Text und Bild");
    expect(chosen()).toEqual(["Text und Bild"]);
  });

  it("asks before a word is lost that is typed but not added", async () => {
    const { client } = await open();
    type("Eigene Füllwörter", "naja");
    confirmed.mockReturnValue(false);
    choose(/^Sponsoren/u);
    expect(confirmed).toHaveBeenLastCalledWith("„Hot Words“ hat ungespeicherte Änderungen. Trotzdem das Widget wechseln?");
    expect(field("Eigene Füllwörter")).toHaveValue("naja");
    // Ist das Widget gelöscht, hält das Wort allein die Seite nicht fest.
    stored = stored.slice(1);
    await act(async () => { await client.refetchQueries({ queryKey: keys.widgets("1234") }); });
    await waitFor(() => expect(heading()).toBe("Sponsoren"));
  });

  it("waits for a running save instead of asking about it", async () => {
    media = [image(4, "Logo A", [{ kind: "widget", id: 3, name: "Partner" }])];
    await open();
    choose(/^Sponsoren/u);
    type("Name", "Neu");
    const release = hold();
    save();
    await waitFor(() => expect(panel().getByRole("list", { name: "Alle Widgets" })).toHaveAttribute("inert"));
    // Weiterschreiben geht, anlegen nicht.
    expect(layout()).not.toHaveAttribute("inert");
    expect(menu().getByRole("button", { name: /^Text und Bild/u })).toBeDisabled();

    openView("Medien");
    fireEvent.click(await screen.findByRole("button", { name: "Logo A" }));
    fireEvent.click(screen.getByRole("button", { name: "Widget Partner öffnen" }));
    await waitFor(() => expect(window.location.hash).toBe("#widgets"));
    expect(heading()).toBe("Sponsoren");
    release();
    await waitFor(() => expect(heading()).toBe("Partner"));
    expect(confirmed).not.toHaveBeenCalled();
    expect(stored[1]!.name).toBe("Neu");
  });
});

describe("the entries", () => {
  it("are added with the style of the last one", async () => {
    stored = [banner(2, "Sponsoren", { items: [entry({ text: "A" }), entry({ text: "B", font: "Commit Mono", size: "l", color: "#ff0000", background: null })] })];
    await open();
    click("Eintrag hinzufügen");
    expect(entryNames()).toEqual(["1 A", "2 B", "3 leer"]);
    expect(field("Text")).toHaveValue("");
    // Weder Text noch Bild: Das Feld sagt es, die Reihe auch, und gespeichert wird so nicht.
    expect(panel().getByText("Gib einen Text ein oder wähle ein Bild.")).toBeInTheDocument();
    expect(entries()[2]).toHaveAccessibleName("3 leer, unvollständig");
    expect(screen.getByRole("button", { name: "Speichern" })).toBeDisabled();
    type("Text", "C");
    save();
    await waitFor(() => expect(puts()).toHaveLength(1));
    expect(puts()[0]!.settings.items[2]).toEqual({ media_id: null, text: "C", font: "Commit Mono", size: "l", color: "#ff0000", background: null });
    expect(puts()[0]).not.toHaveProperty("name");
  });

  it("change their order, and the chosen one stays chosen", async () => {
    await open();
    expect(button("Nach vorn")).toBeDisabled();
    click("Nach hinten");
    expect(entryNames()).toEqual(["1 Zweiter", "2 Erster"]);
    expect(entries()[1]).toHaveAttribute("aria-pressed", "true");
    expect(button("Nach hinten")).toBeDisabled();
    expect(field("Text")).toHaveValue("Erster");
    save();
    await waitFor(() => expect(puts()[0]!.settings.items.map(({ text }) => text)).toEqual(["Zweiter", "Erster"]));
  });

  it("are deleted one by one, and an invalid change goes with the second last", async () => {
    await open();
    type("Wechsel in Sekunden", "1");
    expect(panel().getByText("Eine ganze Zahl von 3 bis 600.")).toBeInTheDocument();
    click("Eintrag löschen");
    expect(entryNames()).toEqual(["1 Zweiter"]);
    expect(panel().queryByRole("textbox", { name: "Wechsel in Sekunden" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Speichern" })).toBeEnabled();
    click("Eintrag löschen");
    expect(panel().getByText("Noch kein Eintrag.")).toBeInTheDocument();
    save();
    await waitFor(() => expect(puts()[0]!.settings).toEqual(defaultTextImageSettings()));
  });

  it("are back with fields and preview when deleting the last one is discarded", async () => {
    stored = [banner(2, "Sponsoren", { items: [entry({ text: "Erster" })] })];
    await open();
    click("Eintrag löschen");
    expect(panel().queryByRole("img", { name: "Vorschau des Eintrags" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Verwerfen" }));
    expect(entries()[0]).toHaveAttribute("aria-pressed", "true");
    expect(field("Text")).toHaveValue("Erster");
    expect(preview()).toHaveTextContent("Erster");
  });

  it("end at ten", async () => {
    stored = [banner(2, "Sponsoren", { items: Array.from({ length: 10 }, (_, index) => entry({ text: `Nr ${String(index)}` })) })];
    await open();
    expect(entries()).toHaveLength(10);
    expect(button("Eintrag hinzufügen")).toBeDisabled();
    expect(panel().getByText("Höchstens 10 Einträge.")).toBeInTheDocument();
  });

  it("take an image of the channel, and the preview shows the chosen entry as the overlay does", async () => {
    await open();
    expect(preview()).toHaveTextContent("Erster");
    fireEvent.click(entries()[1]!);
    expect(preview()).toHaveTextContent("Zweiter");
    await waitFor(() => expect(button("Bild wählen")).toBeInTheDocument());
    expect(picked()).toBe("Kein Bild");
    openPicker();
    await waitFor(() => expect(optionNames()).toEqual(["Kein Bild", "Logo A", "Logo B"]));
    expect(picker().getByRole("link", { name: "Material" })).toHaveAttribute("href", "#material/medien");
    fireEvent.click(option("Logo A"));
    closed();
    expect(picked()).toBe("Logo A");
    expect(preview().querySelector("img")).toHaveAttribute("src", "/bild/4");
    expect(button("Ändern")).toHaveFocus();
    type("Text", "");
    expect(entryNames()).toEqual(["1 Erster", "2 Logo A"]);
    save();
    await waitFor(() => expect(puts()[0]!.settings.items[1]).toEqual(entry({ media_id: 4 })));
  });

  it("have colours of their own, and get the background back after „ohne“", async () => {
    await open();
    const colour = (name: string, value: string) => {
      fireEvent.focus(field(name));
      type(name, value);
      fireEvent.keyDown(field(name), { key: "Enter" });
    };
    colour("Farbe", "#ff0000");
    colour("Hintergrund", "#00ff0080");
    const clear = panel().getByRole("checkbox", { name: "Ohne Hintergrund" });
    fireEvent.click(clear);
    expect(panel().queryByRole("textbox", { name: "Hintergrund" })).not.toBeInTheDocument();
    fireEvent.click(clear);
    expect(field("Hintergrund")).toHaveValue("#00ff0080");
    fireEvent.click(clear);
    click("Groß");
    fireEvent.click(entries()[1]!);
    expect(field("Farbe")).toHaveValue("#f1f5ee");
    save();
    await waitFor(() => expect(puts()[0]!.settings.items).toEqual([
      entry({ text: "Erster", color: "#ff0000", background: null, size: "l" }), entry({ text: "Zweiter" })]));
  });

  it("say what the server refused, at the field and in the message", async () => {
    refuse = () => Response.json({ error: "validation_failed", fields: [{ field: "items[1].media_id", code: "media_missing" }] }, { status: 400 });
    await open();
    type("Name", "Partner");
    save();
    expect(await screen.findByText("Eintrag 2: Das Bild gibt es nicht mehr. Wähle ein anderes.")).toBeInTheDocument();
    expect(entries()[1]).toHaveAccessibleName("2 Zweiter, unvollständig");
    expect(button("Bild wählen")).not.toHaveAttribute("aria-invalid");
    fireEvent.click(entries()[1]!);
    expect(panel().getByText("Das Bild gibt es nicht mehr. Wähle ein anderes.")).toBeInTheDocument();
    expect(button("Bild wählen")).toHaveAttribute("aria-invalid", "true");
    type("Text", "Neu");
    expect(panel().queryByText("Das Bild gibt es nicht mehr. Wähle ein anderes.")).not.toBeInTheDocument();
  });
});

describe("the image choice", () => {
  const withImage = (media_id: number | null) => {
    stored = [banner(2, "Sponsoren", { items: [entry({ text: "Erster", media_id })] })];
  };
  const many = (count: number) => {
    media = Array.from({ length: count }, (_, index) => image(20 + index, `Bild ${"ABCDEFGHIJKL"[index]!}`));
  };
  const key = (name: string, at: Element = document.activeElement!) => fireEvent.keyDown(at, { key: name });

  it("shows the chosen image with preview and name, and „Entfernen“ takes it out", async () => {
    withImage(4);
    await open();
    await waitFor(() => expect(picked()).toBe("Logo A"));
    expect(document.querySelector(".image-pick img")).toHaveAttribute("src", "/bild/4");
    expect(button("Ändern")).toHaveAccessibleDescription(/Logo A/u);
    click("Entfernen");
    expect(picked()).toBe("Kein Bild");
    expect(button("Bild wählen")).toHaveFocus();
    expect(panel().queryByRole("button", { name: "Entfernen" })).not.toBeInTheDocument();
    expect(panel().queryByRole("button", { name: "Ändern" })).not.toBeInTheDocument();
    save();
    await waitFor(() => expect(puts()[0]!.settings.items[0]!.media_id).toBeNull());
  });

  it("opens as a list with the chosen one marked, and „Kein Bild“ takes it out", async () => {
    withImage(5);
    await open();
    await waitFor(() => expect(picked()).toBe("Logo B"));
    openPicker("Ändern");
    expect(button("Ändern")).toHaveAttribute("aria-expanded", "true");
    expect(picker().getByRole("listbox", { name: "Bilder" })).toBeInTheDocument();
    expect(option("Logo B")).toHaveAttribute("aria-selected", "true");
    expect(option("Logo A")).toHaveAttribute("aria-selected", "false");
    expect(option("Logo B")).toHaveFocus();
    fireEvent.click(option("Kein Bild"));
    closed();
    expect(picked()).toBe("Kein Bild");
    expect(button("Bild wählen")).toHaveFocus();
    expect(button("Bild wählen")).toHaveAttribute("aria-expanded", "false");
  });

  it("is operated with arrows, Home and End, and Escape gives the focus back without a change", async () => {
    await open();
    await waitFor(() => expect(button("Bild wählen")).toBeInTheDocument());
    openPicker();
    await waitFor(() => expect(options()).toHaveLength(3));
    await waitFor(() => expect(option("Kein Bild")).toHaveFocus());
    expect(options().map((item) => item.tabIndex)).toEqual([0, -1, -1]);
    key("ArrowDown");
    expect(option("Logo A")).toHaveFocus();
    key("End");
    expect(option("Logo B")).toHaveFocus();
    key("ArrowDown");
    expect(option("Logo B")).toHaveFocus();
    key("ArrowUp");
    expect(option("Logo A")).toHaveFocus();
    key("Home");
    expect(option("Kein Bild")).toHaveFocus();
    key("ArrowDown");
    key("Escape");
    closed();
    expect(button("Bild wählen")).toHaveFocus();
    expect(picked()).toBe("Kein Bild");
  });

  it("keeps keys to itself and ignores a held Enter", async () => {
    await open();
    await waitFor(() => expect(button("Bild wählen")).toBeInTheDocument());
    const outside = vi.fn();
    window.addEventListener("keydown", outside);
    const window_ = openPicker();
    key("ArrowDown", window_);
    expect(outside).not.toHaveBeenCalled();
    window.removeEventListener("keydown", outside);
    expect(fireEvent.keyDown(window_, { key: "Enter", repeat: true })).toBe(false);
    key("Escape", window_);
    expect(fireEvent.keyDown(button("Bild wählen"), { key: "Enter", repeat: true })).toBe(false);
  });

  it("closes on a click beside it, but not on the second half of a double click", async () => {
    await open();
    await waitFor(() => expect(button("Bild wählen")).toBeInTheDocument());
    const dialog = openPicker();
    expect(fireEvent.mouseDown(dialog, { detail: 2 })).toBe(false);
    expect(dialog).toBeInTheDocument();
    // Liegt das Fenster über dem Knopf, trifft der zweite Klick einen Eintrag.
    await waitFor(() => expect(options()).toHaveLength(3));
    fireEvent.click(option("Logo A"), { detail: 2 });
    expect(picked()).toBe("Kein Bild");
    fireEvent.mouseDown(option("Kein Bild"), { detail: 1 });
    expect(dialog).toBeInTheDocument();
    fireEvent.mouseDown(dialog, { detail: 1 });
    closed();
  });

  it("closes on the way to „Material“ and on „Zurück“", async () => {
    await open();
    await waitFor(() => expect(button("Bild wählen")).toBeInTheDocument());
    openPicker();
    act(() => { backStop()!(); });
    closed();
    openPicker();
    fireEvent.click(picker().getByRole("link", { name: "Material" }));
    closed();
  });

  it("has no search below eight images", async () => {
    many(7);
    await open();
    await waitFor(() => expect(button("Bild wählen")).toBeInTheDocument());
    openPicker();
    await waitFor(() => expect(options()).toHaveLength(8));
    expect(search()).not.toBeInTheDocument();
  });

  it("searches from eight images on, and says when nothing is found", async () => {
    many(8);
    await open();
    await waitFor(() => expect(button("Bild wählen")).toBeInTheDocument());
    openPicker();
    await waitFor(() => expect(search()).toHaveFocus());
    // Ohne Suchwort wählt die Eingabetaste nichts, sonst nähme sie das Bild heraus.
    key("Enter");
    expect(screen.getByRole("dialog", { name: "Bild wählen" })).toBeInTheDocument();
    fireEvent.change(search()!, { target: { value: "zebra" } });
    expect(options()).toEqual([]);
    expect(picker().getByText("Nichts zu „zebra“ gefunden.")).toBeInTheDocument();
    key("Enter");
    fireEvent.change(search()!, { target: { value: "bild c" } });
    expect(optionNames()).toEqual(["Bild C"]);
    key("ArrowDown");
    expect(option("Bild C")).toHaveFocus();
    key("ArrowUp");
    expect(search()).toHaveFocus();
    key("Enter");
    closed();
    expect(picked()).toBe("Bild C");
  });

  it("calls a missing image „Bild fehlt“ and keeps it until another one is chosen", async () => {
    withImage(99);
    await open();
    await waitFor(() => expect(picked()).toBe("Bild fehlt"));
    expect(document.querySelector(".image-pick img")).toBeNull();
    openPicker("Ändern");
    expect(optionNames()).toEqual(["Kein Bild", "Bild fehlt", "Logo A", "Logo B"]);
    expect(option("Bild fehlt")).toHaveAttribute("aria-selected", "true");
    fireEvent.click(option("Bild fehlt"));
    expect(picked()).toBe("Bild fehlt");
    expect(screen.getByRole("button", { name: "Speichern" })).toBeDisabled();
  });

  it.each([["another order", () => [entry({ text: "Zweiter" }), entry({ text: "Erster" })], ["1 Zweiter", "2 Erster"]],
    ["the entry deleted", () => [entry({ text: "Zweiter" })], ["1 Zweiter"]],
    ["entries that differ only in their image", () => [entry({ media_id: 5 }), entry({ text: "Erster" })], ["1 Logo B", "2 Erster"]]])(
    "takes nothing into another entry: a reading brings %s while the window is open", async (_, next, names) => {
      const { client } = await open();
      await waitFor(() => expect(button("Bild wählen")).toBeInTheDocument());
      openPicker();
      await waitFor(() => expect(options()).toHaveLength(3));
      stored = [{ ...banner(2, "Sponsoren", { items: next() }), revision: 2 }];
      await act(async () => { await client.invalidateQueries({ queryKey: keys.widgets("1234") }); });
      await waitFor(() => expect(entryNames()).toEqual(names));
      fireEvent.click(option("Logo A"));
      closed();
      expect(entryNames()).toEqual(names);
      expect(picked()).not.toBe("Logo A");
      expect(document.querySelector(".image-pick-link")).toHaveFocus();
      expect(sent).toEqual([]);
    });

  it("still takes the image if a reading leaves the entry as it is", async () => {
    const { client } = await open();
    await waitFor(() => expect(button("Bild wählen")).toBeInTheDocument());
    openPicker();
    await waitFor(() => expect(options()).toHaveLength(3));
    stored = [{ ...banner(2, "Sponsoren", { items: [entry({ text: "Erster" }), entry({ text: "Neu" })] }), revision: 2 }];
    await act(async () => { await client.invalidateQueries({ queryKey: keys.widgets("1234") }); });
    await waitFor(() => expect(entryNames()).toEqual(["1 Erster", "2 Neu"]));
    fireEvent.click(option("Logo A"));
    closed();
    expect(picked()).toBe("Logo A");
  });

  it("says that there is no image yet", async () => {
    media = [];
    await open();
    await waitFor(() => expect(button("Bild wählen")).toBeInTheDocument());
    openPicker();
    await picker().findByText("Noch keine Bilder.");
    expect(optionNames()).toEqual(["Kein Bild"]);
    expect(picker().getByRole("link", { name: "Material" })).toBeInTheDocument();
  });

  it("does not call a chosen image missing while the images are still loading", async () => {
    withImage(4);
    media = new Promise(() => {}) as unknown as unknown[];
    await open();
    expect(picked()).toBe("Gewähltes Bild");
    openPicker("Ändern");
    expect(picker().getByText("Bilder werden geladen …")).toBeInTheDocument();
    expect(optionNames()).toEqual(["Kein Bild", "Gewähltes Bild"]);
  });

  it("says that the images could not be loaded", async () => {
    withImage(4);
    isMediaFailing = true;
    await open();
    await panel().findByText("Die Bilder konnten nicht geladen werden.");
    expect(picked()).toBe("Gewähltes Bild");
    openPicker("Ändern");
    expect(picker().getByText("Die Bilder konnten nicht geladen werden.")).toBeInTheDocument();
    expect(picker().queryByText("Bilder werden geladen …")).not.toBeInTheDocument();
  });
});

describe("the schedule", () => {
  const every = () => field("Abstand in Minuten");

  it("is off, and typing a number turns it on", async () => {
    await open();
    expect(panel().getByRole("radio", { name: "dauernd" })).toBeChecked();
    type("Abstand in Minuten", "15");
    expect(panel().getByRole("radio", { name: "nach Zeitplan" })).toBeChecked();
    save();
    await waitFor(() => expect(puts()[0]!.settings.schedule).toEqual({ every_min: 15, for_s: 30 }));
    expect(await panel().findByText("Ausgeblendet · alle 15 Min. für 30 s")).toBeInTheDocument();
  });

  it.each([
    ["Abstand in Minuten", "241", "Der Abstand ist eine ganze Zahl von 1 bis 240 Minuten."],
    ["Dauer in Sekunden", "1200", "Die Dauer ist eine ganze Zahl von 5 bis 3600 Sekunden und kürzer als der Abstand."]
  ])("explains at %s why %s does not go, and forgets it with „dauernd“", async (name, value, text) => {
    await open();
    type(name, value);
    expect(panel().getByText(text)).toBeInTheDocument();
    expect(field(name)).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByRole("button", { name: "Speichern" })).toBeDisabled();
    fireEvent.click(panel().getByRole("radio", { name: "dauernd" }));
    expect(panel().queryByText(text)).not.toBeInTheDocument();
    expect(every()).toHaveAttribute("aria-invalid", "false");
  });
});

describe("showing", () => {
  it("is locked without an entry, but hiding is not", async () => {
    stored = [banner(2, "Sponsoren")];
    const { client } = await open();
    expect(button("Einblenden: Sponsoren")).toBeDisabled();
    expect(panel().getByText("Ausgeblendet · Noch kein Eintrag.")).toBeInTheDocument();
    stored = [banner(2, "Sponsoren", {}, { live: { shown_at: Date.now(), hide_at: Date.now() + 1000, notice: null } })];
    await act(async () => { await client.refetchQueries({ queryKey: keys.widgets("1234") }); });
    await waitFor(() => expect(button("Ausblenden: Sponsoren")).toBeEnabled());
  });

  it("names the day once it is longer ago, and an overlay page without this kind", async () => {
    stored = [banner(2, "Sponsoren", { items: [entry({ text: "A" })] },
      { live: { shown_at: Date.UTC(2026, 0, 2, 20, 15), hide_at: Date.UTC(2036, 0, 2), notice: null }, overlay_outdated: true })];
    await open();
    expect(panel().getByText(/^Eingeblendet seit 02\.01\.,? 20:15$/u)).toBeInTheDocument();
    expect(panel().getByText("Die Overlay-Seite in OBS kennt „Text und Bild“ noch nicht. Lade die Browserquelle in OBS neu."))
      .toBeInTheDocument();
  });
});
