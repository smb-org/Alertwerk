import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { keys } from "../../src/dashboard/data/keys";
import { backStop } from "../../src/dashboard/shell/back-stop";
import { confirmLive } from "../../src/dashboard/shell/live-ask";
import { clearToast } from "../../src/dashboard/shell/toast";
import { SCENE_RULE_LIMIT } from "../../src/shared/overlays";
import { WIDGET_LIMIT, type WidgetView } from "../../src/shared/widgets";
import { createSceneRule } from "../../src/dashboard/scenes/scene-new-alert";
import { alertWith, contents, createWidget, discard, editor, inValues, irl, openScene, reopened, row, save, saveButton, scene, server, startServer,
  widget, removeAt } from "./scene-editor-utils";

vi.mock("../../src/dashboard/shell/live-ask", async (importOriginal) =>
  (await import("./live-ask-mock")).mockLiveAsk(await importOriginal()));

const size = { w: 800, h: 400, x: 10, y: 20, sw: 40 };
const elsewhere = [{ overlay: "irl", place: { x: 1, y: 2, sw: 30 } }];
const here = [{ overlay: "main", place: { x: 1, y: 2, sw: 30 } }];
const UNCLEAR = "Ob das Widget angelegt wurde, ist unklar. Steht es unter „Vorhandenes“, hole es von dort dazu.";

beforeEach(() => {
  window.localStorage.clear();
  startServer();
  server.alerts = [alertWith(size, [], { name: "Raid" })];
  server.widgets = [];
});
afterEach(() => { clearToast(); vi.restoreAllMocks(); vi.unstubAllGlobals(); window.localStorage.clear(); document.body.removeAttribute("tabindex"); });

const addButton = () => document.querySelector<HTMLButtonElement>("[data-scene-add]")!;
const dialog = () => screen.queryByRole("dialog");
const inDialog = () => within(screen.getByRole("dialog"));
const search = () => inDialog().getByRole("searchbox") as HTMLInputElement;
const kind = (id: string) => document.querySelector<HTMLButtonElement>(`dialog [data-add-kind="${id}"]`)!;
const have = () => [...document.querySelectorAll<HTMLButtonElement>("dialog .scene-add-have [data-item]")]
  .map((item) => item.querySelector("strong")!.textContent);
const posts = () => server.sent.filter(({ method, path }) => method === "POST" && path === "/widgets");
const alertPosts = () => server.sent.filter(({ method, path }) => method === "POST" && path === "/alerts");
const toast = () => document.querySelector("[data-toast]")!;
const problem = () => document.querySelector("dialog [data-add-problem]");
const nameField = () => document.querySelector<HTMLInputElement>("[data-scene-content] [data-widget-name]");
const alertName = () => inDialog().getByLabelText("Name") as HTMLInputElement;
const alertTrigger = () => document.querySelector("[data-scene-new-alert] select")!;
function loseFocusToBody(field: HTMLElement): void {
  field.blur();
  document.body.tabIndex = -1;
  document.body.focus();
}

async function open(sceneKey = "main") {
  const view = await openScene(sceneKey);
  fireEvent.click(addButton());
  return view;
}
/** Hält die Anlage an, bis der Test sie freigibt. */
function holdWrites(): () => Promise<void> {
  let release!: () => void;
  server.gate = new Promise((resolve) => { release = resolve; });
  return async () => { await act(async () => { release(); await server.gate; }); server.gate = null; };
}
const create = async (id: string) => {
  fireEvent.click(kind(id));
  await waitFor(() => expect(dialog()).toBeNull());
};

describe("Neu anlegen", () => {
  it("bietet je Art einen Eintrag mit einem Satz, der Satz zu Alerts bleibt", async () => {
    await open();
    expect(inDialog().getByRole("button", { name: /Alert\s+Mit Vorlage und Auslöser/u })).toBeInTheDocument();
    const group = inDialog().getByRole("group", { name: "Widgets neu anlegen" });
    expect(within(group).getAllByRole("button").map((button) => button.textContent)).toEqual([
      "Text und BildText oder Bild an festem Platz", "Hot WordsDie häufigsten Wörter im Chat", "Fremde SeiteSeite eines anderen Dienstes"]);
    expect(screen.getByRole("dialog")).not.toHaveTextContent("Neue Alerts legst du unter „Alerts“ an.");
    expect(screen.getByRole("dialog")).not.toHaveTextContent("Neue Widgets legst du unter");
  });

  it("zeigt das leere Alert-Formular mit Karte, keinem Auslöser und Name im Fokus", async () => {
    await open();
    fireEvent.click(kind("alert"));
    expect(inDialog().getByRole("heading", { name: "Neuer Alert" })).toBeInTheDocument();
    expect(alertName()).toHaveFocus();
    expect(alertTrigger()).toHaveValue("");
    expect(inDialog().getByRole("button", { name: "Karte" })).toHaveAttribute("aria-pressed", "true");
    expect(inDialog().getByText("Ohne Auslöser spielt er nie. Du kannst ihn später unter „Regeln“ wählen.")).toBeInTheDocument();
  });

  it("lässt „Noch nichts“ zu, während die Regeln noch laden", async () => {
    server.misread = (path) => path === "/rules" ? new Promise<Response>(() => undefined) : null;
    await open();
    fireEvent.click(kind("alert"));
    expect(alertTrigger()).toBeDisabled();
    fireEvent.change(alertName(), { target: { value: "Ohne Auslöser" } });
    fireEvent.click(inDialog().getByRole("button", { name: "Anlegen" }));
    await waitFor(() => expect(dialog()).toBeNull());
    expect(alertPosts()).toHaveLength(1);
    expect(server.sceneRules).toEqual([]);
  });

  it("schließt ein ausgefülltes Formular mit Escape ohne Anlage oder Rückfrage", async () => {
    await open();
    fireEvent.click(kind("alert"));
    fireEvent.change(alertName(), { target: { value: "Nicht anlegen" } });
    fireEvent.keyDown(alertName(), { key: "Escape" });
    expect(dialog()).toBeNull();
    expect(alertPosts()).toEqual([]);
    expect(addButton()).toHaveFocus();
  });

  it("behält Formular und Auswahl, während Alerts neu geladen werden", async () => {
    const { client } = await open();
    fireEvent.click(kind("alert"));
    fireEvent.change(alertName(), { target: { value: "Geburtstag" } });
    fireEvent.change(alertTrigger(), { target: { value: "channel.raid" } });
    await act(async () => { await client.invalidateQueries({ queryKey: keys.alerts("1234") }); });
    expect(alertName()).toHaveValue("Geburtstag");
    expect(alertTrigger()).toHaveValue("channel.raid");
    expect(alertName()).toHaveFocus();
  });

  it("nennt die gemeinsame Reihenfolge für verschenkte Subs in der Hilfezeile", async () => {
    server.sceneRules = [{ record_id: "sub-rule", event_type: "alertwerk.sub", position: 0, include_gifts: true }];
    await open();
    fireEvent.click(kind("alert"));
    fireEvent.change(alertTrigger(), { target: { value: "channel.subscription.gift" } });
    expect(screen.getByRole("dialog")).toHaveTextContent("Sie gilt für „Verschenkte Subs“, wenn keine Regel darüber fängt;");
    expect(screen.getByRole("dialog")).toHaveTextContent("Verschenkte Subs werden auch vor Sub-Regeln geprüft, die dafür gelten.");
  });

  it("setzt den Auslösernamen ohne falsche Beugung in die Hilfezeile", async () => {
    await open();
    fireEvent.click(kind("alert"));
    fireEvent.change(alertTrigger(), { target: { value: "channel.follow" } });
    expect(screen.getByRole("dialog")).toHaveTextContent("Sie gilt für „Neuer Follower“, wenn keine Regel darüber fängt;");
  });

  it("erlaubt bis zu hundert Regeln derselben Art und zählt den ausstehenden Auslöser dazu", async () => {
    server.sceneRules = Array.from({ length: 99 }, (_, index) => ({ record_id: `raid-${String(index)}`,
      event_type: "channel.raid", position: index }));
    await open();
    fireEvent.click(kind("alert"));
    expect(inDialog().getByRole("option", { name: "Raid" })).toBeEnabled();
    fireEvent.change(alertName(), { target: { value: "Hundertster Raid Alert" } });
    fireEvent.change(alertTrigger(), { target: { value: "channel.raid" } });
    fireEvent.click(inDialog().getByRole("button", { name: "Anlegen" }));
    await waitFor(() => expect(dialog()).toBeNull());

    fireEvent.click(addButton());
    fireEvent.click(kind("alert"));
    expect(inDialog().getByRole("option", { name: /Raid.*Liste voll/u })).toBeDisabled();
  });

  it("zählt beim Geschenk-Auslöser keine Sub-Regeln mit Geschenkflag zur Grenze", async () => {
    server.sceneRules = Array.from({ length: 100 }, (_, index) => ({ record_id: `sub-${String(index)}`,
      event_type: "alertwerk.sub", position: index, include_gifts: true }));
    await open();
    fireEvent.click(kind("alert"));
    expect(inDialog().getByRole("option", { name: "Verschenkte Subs" })).toBeEnabled();
  });

  it("sperrt genau hundert gespeicherte Regeln derselben Art", async () => {
    server.sceneRules = Array.from({ length: 100 }, (_, index) => ({ record_id: `raid-${String(index)}`,
      event_type: "channel.raid", position: index }));
    await open();
    fireEvent.click(kind("alert"));
    expect(inDialog().getByRole("option", { name: /Raid.*Liste voll/u })).toBeDisabled();
  });

  it("sperrt weitere Auslöser bei zehn ausstehenden Regeln, zählt ruhende mit und erlaubt „Noch nichts“", async () => {
    const { client } = await open();
    const pending = Array.from({ length: SCENE_RULE_LIMIT }, (_, index) => alertWith(size, [], {
      id: 100 + index, record_id: `pending-${String(index)}`, name: `Ausstehender Alert ${String(index)}`, places: []
    }));
    server.alerts = [...server.alerts, ...pending];
    client.setQueryData(keys.alerts("1234"), { alerts: server.alerts });
    fireEvent.click(kind("alert"));
    await waitFor(() => expect(alertTrigger()).toBeEnabled());
    fireEvent.change(alertTrigger(), { target: { value: "channel.raid" } });
    act(() => pending.forEach((alert, index) => {
      editor.edits!.putNewAlert(alert, createSceneRule(alert, "channel.raid", `pending-rule-${String(index)}`));
      if (index === 0) editor.edits!.switchOn([alert.id], false);
    }));

    expect(alertTrigger()).toHaveValue("");
    expect(inDialog().getByRole("option", { name: "Raid" })).toBeDisabled();
    expect(screen.getByRole("dialog")).toHaveTextContent("Mit einem „Speichern“ gehen höchstens 10 neue Auslöser. Speichere die Szene, dann geht der nächste.");
    fireEvent.change(alertName(), { target: { value: "Ohne Auslöser" } });
    fireEvent.click(inDialog().getByRole("button", { name: "Anlegen" }));
    await waitFor(() => expect(dialog()).toBeNull());
    expect(alertPosts()).toHaveLength(1);
    expect(server.sceneRules).toHaveLength(0);
  });

  it("legt Alert und Regel an, lässt beides bis zum Szenen-Speichern aus und nennt den Auslöser", async () => {
    await open();
    fireEvent.click(kind("alert"));
    fireEvent.change(alertName(), { target: { value: "Geburtstag" } });
    fireEvent.change(alertTrigger(), { target: { value: "channel.raid" } });
    expect(screen.getByRole("dialog")).toHaveTextContent("Legt mit „Speichern“ die Regel „Bei Raid“ an. Sie gilt für „Raid“, wenn keine Regel darüber fängt; bis dahin spielt dein bisheriger Alert.");
    fireEvent.click(inDialog().getByRole("button", { name: "Anlegen" }));
    await waitFor(() => expect(dialog()).toBeNull());
    expect(alertPosts()).toHaveLength(1);
    expect(alertPosts()[0]!.body).toMatchObject({ name: "Geburtstag", expected_revision: 0 });
    const made = server.alerts.at(-1)!;
    expect(row(String(made.id))).toHaveAttribute("aria-current", "true");
    expect(row(String(made.id))).toHaveTextContent("kommt dazu");
    expect(toast()).toHaveTextContent("„Geburtstag“ angelegt. In der Szene gilt er erst mit „Speichern“. Die Regel entsteht dann mit.");
    expect(contents()).toEqual([]);
    expect(server.sceneRules).toEqual([]);
    expect(document.querySelector("[data-scene-values]")).toHaveTextContent("Ausgelöst durch Raid, sobald gespeichert ist.");
    expect(inValues().getByRole("button", { name: "Auslöser zurücknehmen" })).toBeInTheDocument();
    await save();
    expect(server.sceneRules).toHaveLength(1);
    expect(contents()[0]!.rules).toMatchObject([{ event_type: "channel.raid", name: "Bei Raid" }]);
  });

  it("zeigt Auslöser an der Zeile und rechts, samt Hinweis bei geschlossener Szene", async () => {
    await open("main");
    fireEvent.click(kind("alert"));
    fireEvent.change(alertName(), { target: { value: "Geburtstag" } });
    fireEvent.change(alertTrigger(), { target: { value: "channel.raid" } });
    fireEvent.click(inDialog().getByRole("button", { name: "Anlegen" }));
    await waitFor(() => expect(dialog()).toBeNull());
    const made = server.alerts.at(-1)!;
    expect(row(String(made.id))!.querySelector("[data-event-kind]")).not.toBeNull();
    expect(document.querySelector(`[data-scene-id="${String(made.id)}"][data-event-kind="raid"]`)).not.toBeNull();
    expect(document.querySelector(`[data-scene-label="${String(made.id)}"] [data-event-kind="raid"]`)).not.toBeNull();
    const values = document.querySelector("[data-scene-values]")!;
    expect(values).toHaveTextContent("Alert · Raid");
    expect(values).toHaveTextContent("Ausgelöst durch Raid, sobald gespeichert ist.");
    expect(values).toHaveTextContent("Gaming ist gerade nicht in OBS geöffnet. Solange das so ist, ist der Alert nicht zu sehen.");
  });

  it("behält die Art des ausstehenden Auslösers, wenn der Alert in der Szene ruht", async () => {
    await open();
    fireEvent.click(kind("alert"));
    fireEvent.change(alertName(), { target: { value: "Ruhender Alert" } });
    fireEvent.change(alertTrigger(), { target: { value: "channel.raid" } });
    fireEvent.click(inDialog().getByRole("button", { name: "Anlegen" }));
    await waitFor(() => expect(dialog()).toBeNull());
    fireEvent.click(inValues().getByRole("switch"));
    const values = document.querySelector("[data-scene-values]")!;
    expect(values).toHaveTextContent("Alert · Raid");
    expect(values).toHaveTextContent("Der Auslöser entsteht erst, wenn der Alert hier an ist.");
  });

  it("nimmt den Auslöser zurück und behält den Alert im Entwurf", async () => {
    await open();
    fireEvent.click(kind("alert"));
    fireEvent.change(alertName(), { target: { value: "Ohne Regel" } });
    fireEvent.change(alertTrigger(), { target: { value: "channel.raid" } });
    fireEvent.click(inDialog().getByRole("button", { name: "Anlegen" }));
    await waitFor(() => expect(dialog()).toBeNull());
    const made = server.alerts.at(-1)!;
    fireEvent.click(inValues().getByRole("button", { name: "Auslöser zurücknehmen" }));
    expect(row(String(made.id))).toHaveTextContent("kommt dazu");
    expect(document.querySelector("[data-scene-values]")).toHaveTextContent("In keiner Regel.");
    await save();
    expect(server.alerts.some(({ id }) => id === made.id)).toBe(true);
    expect(server.sceneRules).toEqual([]);
  });

  it("meldet leere und zu lange Namen direkt am Feld", async () => {
    await open();
    fireEvent.click(kind("alert"));
    fireEvent.click(inDialog().getByRole("button", { name: "Anlegen" }));
    expect(inDialog().getByRole("alert")).toHaveTextContent("Namen");
    fireEvent.change(alertName(), { target: { value: "A".repeat(81) } });
    fireEvent.click(inDialog().getByRole("button", { name: "Anlegen" }));
    expect(inDialog().getByRole("alert")).toHaveTextContent("80 Zeichen");
    expect(alertPosts()).toEqual([]);
  });

  it("zeigt den Fehler für einen belegten Namen am Feld und behält die Eingabe", async () => {
    let refused = false;
    server.refuse = (call) => {
      if (call.path !== "/alerts" || refused) return null;
      refused = true;
      return Response.json({ error: "alert_name_exists" }, { status: 409 });
    };
    await open();
    fireEvent.click(kind("alert"));
    fireEvent.change(alertName(), { target: { value: "Geburtstag" } });
    const release = holdWrites();
    fireEvent.click(inDialog().getByRole("button", { name: "Anlegen" }));
    await waitFor(() => expect(alertName()).toBeDisabled());
    act(() => { loseFocusToBody(alertName()); });
    expect(document.activeElement).toBe(document.body);
    await release();
    await waitFor(() => expect(alertName()).toHaveAttribute("aria-invalid", "true"));
    expect(alertName().getAttribute("aria-describedby")).not.toBeNull();
    expect(alertName()).toHaveValue("Geburtstag");
    expect(alertName()).toHaveAttribute("aria-invalid", "true");
    expect(alertName()).toHaveFocus();
    expect(dialog()).not.toBeNull();
    fireEvent.click(inDialog().getByRole("button", { name: "Anlegen" }));
    expect(alertPosts()).toHaveLength(2);
    await waitFor(() => expect(dialog()).toBeNull());
  });

  it("behält nach einer anderen Ablehnung den Fokus im Alert-Formular", async () => {
    server.refuse = (call) => call.path === "/alerts"
      ? Response.json({ error: "alert_limit" }, { status: 409 }) : null;
    await open();
    fireEvent.click(kind("alert"));
    fireEvent.change(alertName(), { target: { value: "Grenzfall" } });
    const release = holdWrites();
    fireEvent.click(inDialog().getByRole("button", { name: "Anlegen" }));
    await waitFor(() => expect(alertName()).toBeDisabled());
    act(() => { loseFocusToBody(alertName()); });
    expect(document.activeElement).toBe(document.body);
    await release();
    await waitFor(() => expect(inDialog().getByRole("alert")).toHaveTextContent("Die maximale Anzahl an Alerts ist erreicht."));

    expect(inDialog().getByRole("heading", { name: "Neuer Alert" }).closest("form")?.contains(document.activeElement)).toBe(true);
  });

  it("gibt das Alert-Formular frei, wenn das Nachladen sofort fehlschlägt", async () => {
    await open();
    server.refuse = (call) => call.path === "/alerts" ? Response.json({ error: "offline" }, { status: 503 }) : null;
    server.misread = (path) => path === "/alerts" ? Response.json({ error: "offline" }, { status: 503 }) : null;
    fireEvent.click(kind("alert"));
    fireEvent.change(alertName(), { target: { value: "Unklar" } });
    fireEvent.click(inDialog().getByRole("button", { name: "Anlegen" }));

    await waitFor(() => expect(problem()).toHaveTextContent("Ob der Alert angelegt wurde, ist unklar."));
    expect(alertName()).not.toBeDisabled();
    expect(dialog()).not.toBeNull();
  });

  it("sperrt Neu anlegen und das offene Formular, solange eine Widget-Kopie läuft", async () => {
    server.widgets = [widget(elsewhere, { id: 8, record_id: "copy-one", kind: "text_image", name: "Banner eins" }),
      widget(elsewhere, { id: 9, record_id: "copy-two", kind: "text_image", name: "Banner zwei" })];
    await open();
    const release = holdWrites();
    fireEvent.click(inDialog().getByRole("button", { name: "Banner eins als Kopie hinzufügen" }));
    await waitFor(() => expect(inDialog().getByRole("button", { name: "Kopie wird angelegt …" })).toBeInTheDocument());
    expect(kind("alert")).toHaveAttribute("aria-disabled", "true");
    for (const button of document.querySelectorAll<HTMLButtonElement>("dialog [data-add-kind]")) {
      expect(button).toHaveAttribute("aria-disabled", "true");
    }
    await release();

    fireEvent.click(kind("alert"));
    const secondRelease = holdWrites();
    fireEvent.click(inDialog().getByRole("button", { name: "Banner zwei als Kopie hinzufügen" }));
    await waitFor(() => expect(alertName()).toBeDisabled());
    expect(alertTrigger()).toBeDisabled();
    expect(inDialog().getByRole("button", { name: "Zurück" })).toBeDisabled();
    expect(inDialog().getByRole("button", { name: "Anlegen" })).toBeDisabled();
    await secondRelease();
  });

  it("legt auch mit Doppelklick nur einen Alert an", async () => {
    await open();
    fireEvent.click(kind("alert"));
    fireEvent.change(alertName(), { target: { value: "Einmalig" } });
    const release = holdWrites();
    const submit = inDialog().getByRole("button", { name: "Anlegen" });
    fireEvent.click(submit, { detail: 1 });
    fireEvent.click(submit, { detail: 2 });
    expect(alertPosts()).toHaveLength(1);
    await release();
    await waitFor(() => expect(dialog()).toBeNull());
    expect(alertPosts()).toHaveLength(1);
  });

  it("legt sofort an, nimmt es nur in den Entwurf, wählt es und setzt den Fokus ins Namensfeld", async () => {
    await open();
    await create("text_image");
    expect(posts().map(({ body }) => body)).toEqual([{ kind: "text_image", name: "Text und Bild" }]);
    const added = server.widgets.at(-1)!;
    await waitFor(() => expect(row(`widget:${String(added.id)}`)).toHaveAttribute("aria-current", "true"));
    await waitFor(() => expect(nameField()).toHaveFocus());
    expect(nameField()).toHaveValue("Text und Bild");
    expect(screen.getByRole("button", { name: /^Name, Format, Zeitplan/u })).toHaveAttribute("aria-expanded", "true");
    expect(toast()).toHaveTextContent("„Text und Bild“ angelegt. In der Szene gilt es erst mit „Speichern“.");
    // Nichts ist in einer Szene, bis gespeichert ist, und gefragt wird nicht.
    expect(contents()).toEqual([]);
    expect(added.places).toEqual([]);
    expect(confirmLive).not.toHaveBeenCalled();
    await save();
    expect(contents()[0]!.widgets).toEqual([expect.objectContaining({ id: added.id, placed: true, shown: "auto" })]);
  });

  it.each([["hot_words", "Hot Words"], ["web_page", "Fremde Seite"]])("setzt bei %s den Fokus ins erste Inhaltsfeld", async (id, label) => {
    await open();
    await create(id);
    await waitFor(() => expect(document.querySelector("[data-scene-content]")).toContainElement(document.activeElement as HTMLElement));
    expect(document.activeElement!.tagName).toBe("INPUT");
    expect(nameField()).toHaveValue(label);
    expect(nameField()).toHaveFocus();
  });

  it("nimmt den ersten freien Namen", async () => {
    server.widgets = [widget(elsewhere, { id: 3, kind: "text_image", name: "Text und Bild" })];
    await open();
    await create("text_image");
    expect(posts()[0]!.body.name).toBe("Text und Bild 2");
  });

  it("zeigt die Zeile bei gefilterter Liste und klappt eingeklappte Einstellungen auf", async () => {
    await openScene("main");
    fireEvent.change(screen.getByRole("searchbox", { name: "Platzierungen suchen" }), { target: { value: "Raid" } });
    fireEvent.click(screen.getByRole("button", { name: "Einstellungen ein- und ausklappen" }));
    fireEvent.click(addButton());
    await create("text_image");
    await waitFor(() => expect(nameField()).toHaveFocus());
    expect(screen.getByRole("searchbox", { name: "Platzierungen suchen" })).toHaveValue("");
  });

  it("legt mit einem Doppelklick genau eines an", async () => {
    await open();
    const release = holdWrites();
    fireEvent.click(kind("text_image"), { detail: 1 });
    fireEvent.click(kind("text_image"), { detail: 2 });
    fireEvent.click(kind("web_page"), { detail: 1 });
    await release();
    await waitFor(() => expect(dialog()).toBeNull());
    expect(posts()).toHaveLength(1);
    expect(server.widgets).toHaveLength(1);
  });

  it("legt mit einer gehaltenen Eingabetaste nichts an", async () => {
    await open();
    kind("text_image").focus();
    // `false`: Der Browser macht daraus keinen Klick.
    expect(fireEvent.keyDown(kind("text_image"), { key: "Enter", repeat: true })).toBe(false);
  });

  it("ist währenddessen gesperrt, auch gegen Escape, ✕ und „Zurück“", async () => {
    server.widgets = [widget(elsewhere, { id: 3, name: "Wortliste", kind: "text_image" })];
    await open();
    const release = holdWrites();
    fireEvent.click(kind("text_image"));
    expect(kind("text_image")).toHaveTextContent("Wird angelegt …");
    for (const item of screen.getByRole("dialog").querySelectorAll("[data-item]")) expect(item).toHaveAttribute("aria-disabled", "true");
    expect(inDialog().getByRole("button", { name: "Wortliste als Kopie hinzufügen" })).toHaveAttribute("aria-disabled", "true");
    expect(search()).toHaveAttribute("readonly");
    fireEvent.click(screen.getByRole("dialog").querySelector('[data-add-target="widget:3"]')!);
    fireEvent.keyDown(search(), { key: "Escape" });
    fireEvent.click(inDialog().getByRole("button", { name: "Schließen" }));
    fireEvent.pointerDown(screen.getByRole("dialog"));
    act(() => backStop()!());
    expect(dialog()).not.toBeNull();
    expect(backStop()).toBeDefined();
    expect(row("widget:3")).toBeNull();
    await release();
    await waitFor(() => expect(dialog()).toBeNull());
  });
});

describe("Ausgang unklar", () => {
  it.each([["keine Antwort", () => { throw new TypeError("offline"); }], ["ein 500", () => Response.json({ error: "internal" }, { status: 500 })]])(
    "übernimmt bei %s nichts von selbst und versucht es nicht noch einmal", async (_, answer) => {
      server.refuse = (call) => {
        if (call.path !== "/widgets") return null;
        // Nebenan entstand zur selben Zeit eines gleichen Namens.
        createWidget("text_image", "Text und Bild");
        return answer();
      };
      await open();
      fireEvent.change(search(), { target: { value: "text" } });
      fireEvent.click(inDialog().getByRole("button", { name: /^Alerts/u }));
      fireEvent.click(kind("text_image"));
      await waitFor(() => expect(problem()).toHaveTextContent(UNCLEAR));
      expect(problem()).toHaveAttribute("role", "alert");
      // Filter und Suche verstecken es nicht.
      expect(have()).toEqual(["Text und Bild"]);
      expect(search()).toHaveValue("");
      expect(posts()).toHaveLength(1);
      expect(saveButton()).toBeDisabled();
      expect(document.querySelectorAll('.scene-list-row[data-target-id^="widget:"]')).toHaveLength(0);
      expect(kind("text_image")).not.toHaveAttribute("aria-disabled");
      fireEvent.keyDown(search(), { key: "Escape" });
      fireEvent.click(addButton());
      expect(problem()).toBeNull();
    });

  it("meldet es auch, wenn die Szene inzwischen verlassen ist", async () => {
    server.refuse = (call) => { if (call.path === "/widgets") throw new TypeError("offline"); return null; };
    const view = await open();
    const release = holdWrites();
    fireEvent.click(kind("text_image"));
    view.show("irl");
    await release();
    await waitFor(() => expect(toast()).toHaveTextContent("Ob das Widget angelegt wurde, ist unklar."));
  });
});

describe("Keine Antwort", () => {
  afterEach(() => { vi.useRealTimers(); });
  const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

  it("gilt nach 15 Sekunden als unklar, und eine späte Antwort legt nichts mehr in den Entwurf", async () => {
    await open();
    const release = holdWrites();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    fireEvent.click(kind("text_image"));
    await waitFor(() => expect(posts()).toHaveLength(1));
    await pass(14_000);
    expect(problem()).toBeNull();
    expect(kind("text_image")).toHaveAttribute("aria-disabled", "true");
    await pass(1_500);
    await waitFor(() => expect(problem()).toHaveTextContent(UNCLEAR));
    expect(kind("text_image")).not.toHaveAttribute("aria-disabled");

    await release();
    expect(server.widgets).toHaveLength(1);
    expect(dialog()).not.toBeNull();
    expect(nameField()).toBeNull();
    expect(document.querySelector(".scene-list-row[data-target-id^=\"widget:\"]")).toBeNull();
    expect(posts()).toHaveLength(1);
  });

  it("gibt das Fenster auch frei, wenn das Neuladen ebenso ohne Antwort bleibt", async () => {
    await open();
    holdWrites();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    fireEvent.click(kind("text_image"));
    await waitFor(() => expect(posts()).toHaveLength(1));
    server.misread = (path) => path === "/widgets" ? new Promise<Response>(() => undefined) : null;
    await pass(15_000);
    await pass(3_000);
    await waitFor(() => expect(problem()).toHaveTextContent(UNCLEAR));
    expect(kind("text_image")).not.toHaveAttribute("aria-disabled");
  });
});

describe("Angelegt, aber das Neuladen hängt", () => {
  afterEach(() => { vi.useRealTimers(); });
  const never = () => new Promise<Response>(() => undefined);
  const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  /** Ab dem Anlegen antwortet kein Abruf mehr. `answer` ersetzt die Antwort, angelegt ist es trotzdem. */
  function hangAfterCreate(answer?: (made: WidgetView) => Response): void {
    server.refuse = (call) => {
      if (call.path !== "/widgets") return null;
      server.misread = never;
      return answer ? answer(createWidget(String(call.body.kind), String(call.body.name))) : null;
    };
  }

  it("nimmt das Widget aus der Antwort, schließt sofort und lädt im Hintergrund nach", async () => {
    await open();
    hangAfterCreate();
    const reads = server.reads.length;
    await create("text_image");
    expect(toast()).toHaveTextContent("„Text und Bild“ angelegt.");
    await waitFor(() => expect(nameField()).toHaveFocus());
    expect(row(`widget:${String(server.widgets.at(-1)!.id)}`)).toHaveAttribute("aria-current", "true");
    await waitFor(() => expect(saveButton()).toBeEnabled());
    expect(server.reads.slice(reads).filter((path) => path === "/widgets").length).toBeGreaterThan(1);
    expect(posts()).toHaveLength(1);
  });

  it("legt danach noch eines an, ohne auf das hängende Neuladen zu warten", async () => {
    await open();
    hangAfterCreate();
    await create("text_image");
    server.refuse = null;
    server.misread = null;
    fireEvent.click(addButton());
    await create("web_page");
    expect(posts()).toHaveLength(2);
    expect(document.querySelectorAll('.scene-list-row[data-target-id^="widget:"]')).toHaveLength(2);
  });

  it("lädt Alerts nach drei Sekunden im Hintergrund weiter und bricht den Abruf beim nächsten Anlegen ab", async () => {
    const { client } = await open();
    const fetcher = globalThis.fetch;
    const signals: Array<AbortSignal | undefined> = [];
    vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL, init: RequestInit = {}) => {
      const path = String(input).replace("/api/c/1234", "");
      if (path === "/alerts" && (init.method ?? "GET") === "GET") signals.push(init.signal ?? undefined);
      return fetcher(input, init);
    }));
    let late!: (response: Response) => void;
    const oldAlerts = server.alerts;
    server.misread = (path) => path === "/alerts" ? new Promise<Response>((resolve) => { late = resolve; }) : null;
    server.refuse = (call) => { if (call.path === "/alerts") throw new TypeError("offline"); return null; };
    vi.useFakeTimers({ shouldAdvanceTime: true });
    fireEvent.click(kind("alert"));
    fireEvent.change(alertName(), { target: { value: "Unklar" } });
    fireEvent.click(inDialog().getByRole("button", { name: "Anlegen" }));
    await waitFor(() => expect(late).toBeTypeOf("function"));
    await pass(3_100);
    await waitFor(() => expect(problem()).toHaveTextContent("Ob der Alert angelegt wurde, ist unklar."));
    expect(signals.at(-1)?.aborted).toBe(false);

    server.misread = null;
    server.refuse = null;
    const result = await act(async () => editor.createAlert!.create({ name: "Danach angelegt", preset: "card" }));
    if (!result || !("alert" in result)) throw new Error("Der Alert wurde nicht angelegt.");
    expect(signals.at(-1)?.aborted).toBe(true);
    const newer = alertWith(size, [], { id: 99, record_id: "from-another-tab", name: "Nebenan" });
    client.setQueryData(keys.alerts("1234"), (current: { alerts: typeof oldAlerts } | undefined) => ({
      alerts: [...(current?.alerts ?? oldAlerts), newer]
    }));
    await act(async () => { late(Response.json({ alerts: oldAlerts })); await Promise.resolve(); await Promise.resolve(); });
    expect(client.getQueryData<{ alerts: WidgetView[] }>(keys.alerts("1234"))?.alerts).toContainEqual(result.alert);
    expect(client.getQueryData<{ alerts: WidgetView[] }>(keys.alerts("1234"))?.alerts).toContainEqual(newer);
  });

  it("bricht den abgelaufenen Widget-Abruf ab und ignoriert seine späte Antwort", async () => {
    const { client } = await open();
    const fetcher = globalThis.fetch;
    const signals: Array<AbortSignal | undefined> = [];
    vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL, init: RequestInit = {}) => {
      const path = String(input).replace("/api/c/1234", "");
      if (path === "/widgets" && (init.method ?? "GET") === "GET") signals.push(init.signal ?? undefined);
      return fetcher(input, init);
    }));
    let late!: (response: Response) => void;
    server.refuse = (call) => {
      if (call.path !== "/widgets" || call.method !== "POST") return null;
      server.misread = (path) => path === "/widgets" ? new Promise<Response>((resolve) => { late = resolve; }) : null;
      throw new TypeError("offline");
    };
    vi.useFakeTimers({ shouldAdvanceTime: true });
    fireEvent.click(kind("text_image"));
    await waitFor(() => expect(late).toBeTypeOf("function"));
    await pass(3_100);
    await waitFor(() => expect(problem()).toHaveTextContent("Ob das Widget angelegt wurde, ist unklar."));
    const newer = widget([], { id: 99, record_id: "from-another-tab", name: "Nebenan" });
    client.setQueryData(keys.widgets("1234"), [newer]);
    await act(async () => { late(Response.json({ widgets: [] })); await Promise.resolve(); await Promise.resolve(); });
    expect(signals.at(-1)?.aborted).toBe(true);
    expect(client.getQueryData<WidgetView[]>(keys.widgets("1234"))).toEqual([newer]);
  });

  it("verliert es nicht durch einen alten Abruf, der erst danach antwortet", async () => {
    const { client } = await open();
    const release = holdWrites();
    fireEvent.click(kind("text_image"));
    await waitFor(() => expect(posts()).toHaveLength(1));
    let answer!: (response: Response) => void;
    server.misread = (path) => path === "/widgets" ? new Promise<Response>((resolve) => { answer = resolve; }) : null;
    void act(() => { void client.invalidateQueries({ queryKey: keys.widgets("1234") }); });
    await waitFor(() => expect(answer).toBeTypeOf("function"));
    const late = answer;
    await release();
    await waitFor(() => expect(dialog()).toBeNull());
    await act(async () => { late(Response.json({ widgets: [] })); await new Promise((done) => { setTimeout(done, 30); }); });
    expect(row(`widget:${String(server.widgets.at(-1)!.id)}`)).not.toBeNull();
    expect(client.getQueryData<WidgetView[]>(keys.widgets("1234"))).toHaveLength(1);
    expect(saveButton()).toBeEnabled();
  });

  const partial: Array<[string, (made: WidgetView) => Response]> = [["leer", () => new Response("", { status: 201 })],
    ["unvollständig", ({ id, name }) => Response.json({ id, name }, { status: 201 })], ["kein JSON", () => new Response("<p>", { status: 201 })]];
  it.each(partial)("wartet nur kurz, wenn die Antwort %s ist, und meldet es nie als unklar", async (_, answer) => {
    await open();
    hangAfterCreate(answer);
    vi.useFakeTimers({ shouldAdvanceTime: true });
    fireEvent.click(kind("text_image"));
    await waitFor(() => expect(posts()).toHaveLength(1));
    await act(async () => { await vi.advanceTimersByTimeAsync(3_100); });
    await waitFor(() => expect(dialog()).toBeNull());
    expect(toast()).toHaveTextContent("„Text und Bild“ ist angelegt und steht unter „Widgets“. In die Szene kam es nicht.");
    expect(posts()).toHaveLength(1);
  });

  it.each(partial)("holt es aus der neu geladenen Liste, wenn die Antwort %s ist", async (_, answer) => {
    server.refuse = (call) => call.path === "/widgets" ? answer(createWidget(String(call.body.kind), String(call.body.name))) : null;
    await open();
    await create("text_image");
    await waitFor(() => expect(nameField()).toHaveFocus());
    expect(nameField()).toHaveValue("Text und Bild");
    expect(posts()).toHaveLength(1);
  });
});

describe("Abgelehnt", () => {
  it("öffnet nach einem Sprung von außen ohne die alte Meldung", async () => {
    server.widgets = [widget(elsewhere, { id: 3, name: "Zitat", kind: "text_image" })];
    server.refuse = (call) => call.path === "/widgets" ? Response.json({ error: "widget_limit" }, { status: 409 }) : null;
    const view = await open();
    fireEvent.click(kind("text_image"));
    await waitFor(() => expect(problem()).not.toBeNull());
    fireEvent.keyDown(search(), { key: "Escape" });
    expect(dialog()).toBeNull();
    view.show("main", { id: 1, target: "widget:3" });
    await waitFor(() => expect(dialog()).not.toBeNull());
    expect(search()).toHaveValue("Zitat");
    expect(problem()).toBeNull();
  });

  it.each([["widget_limit", "text_image", `Mehr als ${String(WIDGET_LIMIT)} Widgets gehen nicht.`],
    ["widget_kind_taken", "hot_words", "Hot Words gibt es in diesem Kanal schon."],
    ["widget_kind_limit", "web_page", "Mehr als 10 Widgets „Fremde Seite“ gehen nicht."]])(
    "nennt bei %s den Grund im Fenster und lädt die Liste neu", async (code, id, text) => {
      server.refuse = (call) => call.path === "/widgets" ? Response.json({ error: code }, { status: 409 }) : null;
      await open();
      const reads = () => server.reads.filter((path) => path === "/widgets").length;
      const before = reads();
      fireEvent.click(kind(id));
      await waitFor(() => expect(problem()).toHaveTextContent(text));
      // Einmal für den freien Namen, einmal danach.
      expect(reads()).toBeGreaterThanOrEqual(before + 2);
      expect(toast()).not.toHaveTextContent(text);
      expect(saveButton()).toBeDisabled();
    });

  it("holt ein vorhandenes Hot Words, statt ein zweites anzulegen", async () => {
    server.widgets = [widget(elsewhere, { name: "Wortliste" })];
    await open();
    expect(kind("hot_words")).toHaveTextContent("Nur einmal, holt das vorhandene dazu");
    fireEvent.click(kind("hot_words"));
    await waitFor(() => expect(row("widget:7")).toHaveAttribute("aria-current", "true"));
    expect(posts()).toEqual([]);
  });

  it("sperrt Hot Words, das schon hier liegt, auch erst im Entwurf", async () => {
    server.widgets = [widget(elsewhere, { name: "Wortliste" })];
    await open();
    fireEvent.click(kind("hot_words"));
    fireEvent.click(addButton());
    expect(kind("hot_words")).toHaveAttribute("aria-disabled", "true");
    expect(kind("hot_words")).toHaveTextContent("Nur einmal, liegt schon hier");
    fireEvent.click(kind("hot_words"));
    expect(posts()).toEqual([]);
    fireEvent.keyDown(search(), { key: "Escape" });
    // Nach „Entfernen“ lässt es sich wieder holen.
    fireEvent.click(removeAt("widget:7"));
    fireEvent.click(addButton());
    expect(kind("hot_words")).not.toHaveAttribute("aria-disabled");
  });

  it("sperrt eine volle Art und an der Kanalgrenze alle, mit Grund", async () => {
    server.widgets = Array.from({ length: 10 }, (_, index) => widget(here, { id: index + 10, record_id: `t-${String(index)}`, kind: "text_image",
      name: `Banner ${String(index)}` }));
    await open();
    expect(kind("text_image")).toHaveAttribute("aria-disabled", "true");
    expect(kind("text_image")).toHaveTextContent("Mehr als 10 Widgets „Text und Bild“ gehen nicht.");
    expect(kind("web_page")).not.toHaveAttribute("aria-disabled");
  });

  it("sperrt an der Kanalgrenze jede Art", async () => {
    server.widgets = Array.from({ length: WIDGET_LIMIT }, (_, index) => widget(here, { id: index + 10, record_id: `t-${String(index)}`,
      kind: index % 2 ? "text_image" : "web_page", name: `Banner ${String(index)}` }));
    await open();
    expect(kind("hot_words")).toHaveTextContent(`Mehr als ${String(WIDGET_LIMIT)} Widgets gehen nicht.`);
    expect(kind("hot_words")).toHaveAttribute("aria-disabled", "true");
  });

  it("sperrt im gesperrten Editor mit Grund", async () => {
    await openScene("main");
    fireEvent.click(row("41")!);
    fireEvent.change(await screen.findByLabelText("Raid X %"), { target: { value: "11" } });
    fireEvent.keyDown(screen.getByLabelText("Raid X %"), { key: "Enter" });
    fireEvent.click(screen.getByRole("button", { name: "Gespeicherten Stand zeigen" }));
    fireEvent.click(addButton());
    expect(kind("text_image")).toHaveAttribute("aria-disabled", "true");
    expect(kind("text_image")).toHaveTextContent("Du siehst den gespeicherten Stand.");
    fireEvent.click(kind("text_image"));
    expect(posts()).toEqual([]);
  });
});

describe("Szene verlassen oder gesperrt", () => {
  it("nimmt es nicht in eine andere Szene und sagt, wo es steht", async () => {
    server.scenes = [scene(), irl()];
    const view = await open();
    const release = holdWrites();
    fireEvent.click(kind("text_image"));
    view.show("irl");
    await release();
    await waitFor(() => expect(toast()).toHaveTextContent("„Text und Bild“ ist angelegt und steht unter „Widgets“. In die Szene kam es nicht."));
    expect(saveButton()).toBeDisabled();
    fireEvent.click(within(toast() as HTMLElement).getByRole("button", { name: "Zu „Widgets“" }));
    expect(server.widgetsOpened).toEqual([server.widgets.at(-1)!.id]);
    view.show("main");
    await reopened();
    expect(saveButton()).toBeDisabled();
  });

  it("lässt es in der Bibliothek, wenn der Editor inzwischen gesperrt ist, und sagt das", async () => {
    const { client } = await open();
    const release = holdWrites();
    fireEvent.click(kind("text_image"));
    server.misread = (path) => path === "/config" ? Response.json({ error: "internal" }, { status: 500 }) : null;
    await act(async () => { await client.invalidateQueries({ queryKey: keys.config("1234") }); });
    await release();
    await waitFor(() => expect(toast()).toHaveTextContent("„Text und Bild“ ist angelegt, kam aber nicht in die Szene: "
      + "Der Editor ist gerade gesperrt. Es steht unter „Widgets“."));
    expect(dialog()).toBeNull();
    expect(saveButton()).toBeDisabled();
  });
});

describe("Verwerfen", () => {
  it("meldet einmal, dass das Widget unter „Widgets“ bleibt, mit Weg dorthin", async () => {
    await open();
    await create("text_image");
    const added = server.widgets.at(-1)!;
    await waitFor(() => expect(saveButton()).toBeEnabled());
    discard();
    await waitFor(() => expect(toast()).toHaveTextContent("„Text und Bild“ bleibt unter „Widgets“."));
    expect(row(`widget:${String(added.id)}`)).toBeNull();
    expect(server.widgets).toHaveLength(1);
    fireEvent.click(within(toast() as HTMLElement).getByRole("button", { name: "Zu „Widgets“" }));
    expect(server.widgetsOpened).toEqual([added.id]);
    // Das Nächste, das verworfen wird, sagt davon nichts mehr.
    fireEvent.click(removeAt("41"));
    await waitFor(() => expect(saveButton()).toBeEnabled());
    discard();
    expect(toast()).not.toHaveTextContent("bleibt unter");
  });

  it("nennt mehrere zusammen", async () => {
    await open();
    await create("text_image");
    await waitFor(() => expect(nameField()).toHaveFocus());
    fireEvent.click(addButton());
    await create("web_page");
    await waitFor(() => expect(saveButton()).toBeEnabled());
    discard();
    await waitFor(() => expect(toast()).toHaveTextContent("„Text und Bild“ und „Fremde Seite“ bleiben unter „Widgets“."));
  });

  it("sagt nach dem Speichern nichts mehr dazu", async () => {
    await open();
    await create("text_image");
    await waitFor(() => expect(saveButton()).toBeEnabled());
    await save();
    clearToast();
    fireEvent.click(removeAt("41"));
    await waitFor(() => expect(saveButton()).toBeEnabled());
    discard();
    expect(toast()).not.toHaveTextContent("bleibt unter");
  });
});

describe("Suche und Tastatur", () => {
  it("filtert auch die Arten und sagt beide Zahlen", async () => {
    server.widgets = [widget(elsewhere, { id: 3, name: "Seitenleiste", kind: "text_image" })];
    await open();
    fireEvent.change(search(), { target: { value: "seite" } });
    expect(kind("web_page")).not.toBeNull();
    expect(kind("text_image")).toBeNull();
    expect(document.querySelector("[data-add-count]")).toHaveTextContent("1 Treffer, 1 unter „Neu anlegen“");
    fireEvent.change(search(), { target: { value: "xyz" } });
    expect(screen.getByRole("dialog").querySelector(".scene-add-new")).toHaveTextContent("Nichts gefunden.");
  });

  it("legt mit Eingabe im Suchfeld nichts an, mit den Pfeilen kommt man zur Art", async () => {
    await open();
    fireEvent.change(search(), { target: { value: "fremde" } });
    fireEvent.keyDown(search(), { key: "Enter" });
    expect(posts()).toEqual([]);
    expect(dialog()).not.toBeNull();
    fireEvent.keyDown(search(), { key: "ArrowDown" });
    expect(kind("web_page")).toHaveFocus();
  });
});
