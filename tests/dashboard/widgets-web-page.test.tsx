import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { keys } from "../../src/dashboard/data/keys";
import { LiveAsk } from "../../src/dashboard/shell/live-ask";
import { SaveBar } from "../../src/dashboard/shell/SaveBar";
import { Toasts } from "../../src/dashboard/shell/Toasts";
import { WidgetsSection } from "../../src/dashboard/widgets/WidgetsSection";
import { showBlockedText } from "../../src/dashboard/widgets/widget-texts";
import { DEFAULT_WIDGET_PLACE, type WidgetView } from "../../src/shared/widgets";
import { renderDashboard } from "./test-utils";

const ADDRESS = "https://widget.example/overlay?key=geheimwort";
const hint = "Blende das Widget vor dem Stream einmal ein und sieh in OBS nach: Ob die Seite erscheint, kann Alertwerk nicht erkennen. "
  + "Jede offene Szene lädt sie einmal. Verschwindet sie beim Ausblenden nicht, ist die Verbindung weg: Blende die Quelle in OBS "
  + "aus oder lade sie neu. Ihr Betreiber sieht die IP-Adresse deines Stream-Rechners.";
const savedText = "Gespeichert. Blende das Widget einmal ein und sieh in OBS nach, solange du nicht sendest. "
  + "Öffne den Link der Szene dafür nicht im Browser: Die jüngste Seite bekommt die Alerts.";
const deniedText = "Seitenberechtigungen der Browserquelle zu hoch. Wähle in OBS „Lesezugriff auf OBS-Statusinformation“. "
  + "Steht das schon da, lade die Quelle neu; hilft das nicht, aktualisiere OBS.";
const outdatedText = "Die Overlay-Seite in OBS kennt „Fremde Seite“ noch nicht. Lade die Browserquelle in OBS neu.";
const live = { shown_at: Date.UTC(2026, 0, 2, 20, 15), hide_at: Date.UTC(2036, 0, 3), notice: null };

function page(patch: Partial<WidgetView> = {}): WidgetView {
  return { id: 7, record_id: "record-a", revision: 3, kind: "web_page", name: "Seite", settings: { w: 800, h: 600 },
    place: DEFAULT_WIDGET_PLACE, live: null, chat: "not_needed", overlay_outdated: false, overlay_denied: false,
    content_print: "abdruck", address_host: null, address_revision: null, places: [{ overlay: "main", place: DEFAULT_WIDGET_PLACE }], shown_in: [], ...patch };
}
const entered = (patch: Partial<WidgetView> = {}) => page({ address_host: "widget.example", address_revision: 2, ...patch });

interface Sent { method: string; path: string; body: Record<string, unknown> }

let stored: WidgetView[];
let refuse: (() => Response) | null;
let sent: Sent[];
let liveSince: number | null;
/** Hält die Antwort auf Schreibaufrufe zurück, bis der Test sie freigibt. */
let held: Promise<void> | null;

function answerWrite({ method, path, body }: Sent): Response {
  if (refuse) return refuse();
  if (path === "/widgets") {
    const made = page({ id: Math.max(0, ...stored.map(({ id }) => id)) + 1, name: String(body.name), revision: 1 });
    stored = [...stored, made];
    return Response.json(made, { status: 201 });
  }
  const [, id, action] = /^\/widgets\/(\d+)(?:\/(show|hide))?$/u.exec(path) ?? [];
  const found = stored.find((item) => item.id === Number(id));
  if (!found) return Response.json({ error: "widget_not_found" }, { status: 404 });
  if (action) {
    stored = stored.map((item) => item === found ? { ...item, live: action === "show" ? live : null } : item);
    return new Response(null, { status: 204 });
  }
  if (body.expected_revision !== found.revision) return Response.json({ error: "revision_conflict" }, { status: 409 });
  if (method === "DELETE") return new Response(null, { status: 204 });
  const { name = found.name, settings = found.settings, address } = body as { name?: string; settings?: WidgetView["settings"]; address?: string };
  const revision = found.revision + 1;
  const saved = { ...found, name, settings, revision,
    ...(address === undefined ? {} : { address_host: new URL(address).host, address_revision: revision }) };
  stored = stored.map((item) => item === found ? saved : item);
  return Response.json(saved);
}

beforeEach(() => {
  stored = [page()];
  refuse = null;
  sent = [];
  liveSince = null;
  held = null;
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const path = new URL(String(input), "https://alertwerk.test").pathname.replace(/^\/api\/c\/1234/u, "");
    const method = init.method ?? "GET";
    if (path === "/api/channels") return Response.json({ user_id: "1234", channels: [
      { channelId: "1234", login: "fixture_channel", displayName: "Fixture Channel", status: "active", role: "owner" }] });
    if (method === "GET" && path === "/widgets") return Response.json({ widgets: stored });
    if (method === "GET" && path === "/status") return Response.json({ configured: {}, unconfigured: [], live_since: liveSince });
    if (method === "GET") return Response.json({});
    const call = { method, path, body: init.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {} };
    sent.push(call);
    const response = answerWrite(call);
    await held;
    return response;
  }));
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const panel = () => within(document.querySelector<HTMLElement>('[data-panel="widgets"]')!);
const input = (name: string) => panel().getByLabelText<HTMLInputElement>(name, { exact: true });
const type = (name: string, value: string) => fireEvent.change(input(name), { target: { value } });
const saveButton = () => screen.getByRole("button", { name: "Speichern" });
const save = () => fireEvent.click(saveButton());
const puts = () => sent.filter(({ method }) => method === "PUT").map(({ body }) => body);
const helpOf = (name: string) => (input(name).getAttribute("aria-describedby") ?? "").split(" ")
  .map((id) => document.getElementById(id)?.textContent ?? "").join(" ");
/** Was die Fehlerzeilen des Formulars gerade sagen. */
const alerts = () => panel().queryAllByRole("alert").map((item) => item.textContent).join("");
const toggle = () => panel().getByRole("button", { name: /^(Ein|Aus)blenden: Seite$/u });
const reason = () => document.getElementById(toggle().getAttribute("aria-describedby")!);
const menu = () => within(document.querySelector<HTMLElement>(".wg-add")!);
const addPage = () => {
  fireEvent.click(menu().getByText("Widget hinzufügen"));
  fireEvent.click(menu().getByRole("button", { name: /^Fremde Seite/u }));
};

async function open({ waitForForm = true } = {}) {
  window.history.replaceState(null, "", "#widgets");
  const view = renderDashboard(<>
    <Toasts /><LiveAsk channelId="1234" channelName="Fixture Channel" /><SaveBar activeSection="widgets" />
    <section data-panel="widgets"><WidgetsSection channelId="1234" active /></section>
  </>);
  if (waitForForm) await waitFor(() => expect(input("Name")).toBeInTheDocument());
  const poll = async () => {
    await act(async () => { await view.client.refetchQueries({ queryKey: keys.widgets("1234") }); });
    await act(() => new Promise<void>((done) => { setTimeout(done, 0); }));
  };
  return { ...view, poll };
}

describe("the form of a foreign page", () => {
  it("is created without an address, with the focus on the name", async () => {
    stored = [];
    await open({ waitForForm: false });
    await panel().findByText("Noch kein Widget.");
    addPage();

    await waitFor(() => expect(input("Name")).toHaveValue("Fremde Seite"));
    expect(sent).toEqual([{ method: "POST", path: "/widgets", body: { kind: "web_page", name: "Fremde Seite" } }]);
    await waitFor(() => expect(input("Name")).toHaveFocus());
    expect(input("Adresse")).toHaveValue("");
    expect(saveButton()).toBeDisabled();
  });

  it("starts empty, with the size in two fields and the hints", async () => {
    await open();
    const address = input("Adresse");
    expect(address).toHaveAttribute("type", "url");
    expect(address).toHaveAttribute("autocomplete", "off");
    expect(address).toHaveAttribute("placeholder", "https://…");
    expect(address).toHaveValue("");
    expect(input("Breite in Pixeln")).toHaveValue("800");
    expect(input("Höhe in Pixeln")).toHaveValue("600");
    expect(panel().getByRole("group", { name: "Größe" })).toHaveTextContent("Pixel");
    expect(panel().getByText("So groß wie die Browserquelle, die der Dienst vorschlägt.")).toBeInTheDocument();
    expect(panel().getByText(hint)).toBeInTheDocument();
  });

  it("says which host is entered, never the address", async () => {
    stored = [entered()];
    await open();
    expect(input("Neue Adresse")).toHaveValue("");
    expect(helpOf("Neue Adresse")).toContain("widget.example ist eingetragen.");
    expect(document.querySelector("iframe")).toBeNull();
  });

  it("sends the address only when something is entered, and empties the field", async () => {
    stored = [entered()];
    await open();
    type("Name", "Neu");
    type("Neue Adresse", "   ");
    save();
    await waitFor(() => expect(puts()).toHaveLength(1));
    expect(puts()[0]).not.toHaveProperty("address");
    expect(await screen.findByText("Änderungen gespeichert.")).toBeInTheDocument();
    await waitFor(() => expect(input("Neue Adresse")).toHaveValue(""));

    type("Neue Adresse", `  ${ADDRESS}  `);
    save();
    await waitFor(() => expect(puts()).toHaveLength(2));
    expect(puts()[1]).toEqual({ address: ADDRESS, expected_revision: 4, expected_record_id: "record-a" });
    expect(await screen.findByText(savedText)).toBeInTheDocument();
    await waitFor(() => expect(input("Neue Adresse")).toHaveValue(""));
    expect(saveButton()).toBeDisabled();
    expect(document.body.innerHTML).not.toContain("geheimwort");
    expect(JSON.stringify(window.localStorage)).not.toContain("geheimwort");
    expect(window.location.href).not.toContain("geheimwort");
  });

  it("empties the field although another input came while saving", async () => {
    await open();
    let release!: () => void;
    held = new Promise<void>((done) => { release = done; });
    type("Adresse", ADDRESS);
    save();
    await waitFor(() => expect(puts()).toHaveLength(1));
    type("Name", "Unterwegs");
    release();
    await waitFor(() => expect(input("Neue Adresse")).toHaveValue(""));
    expect(input("Name")).toHaveValue("Unterwegs");

    held = null;
    save();
    await waitFor(() => expect(puts()).toHaveLength(2));
    expect(puts()[1]).toEqual({ name: "Unterwegs", expected_revision: 4, expected_record_id: "record-a" });
  });

  it("has nothing left to save once what was typed while saving is removed again", async () => {
    await open();
    let release!: () => void;
    held = new Promise<void>((done) => { release = done; });
    type("Adresse", ADDRESS);
    save();
    await waitFor(() => expect(puts()).toHaveLength(1));
    type("Adresse", "https://zweite.example/");
    release();
    await waitFor(() => expect(helpOf("Neue Adresse")).toContain("widget.example ist eingetragen."));
    expect(input("Neue Adresse")).toHaveValue("https://zweite.example/");
    expect(saveButton()).toBeEnabled();

    type("Neue Adresse", "");
    await waitFor(() => expect(saveButton()).toBeDisabled());
  });

  it("still sees an address change by somebody else after its own save", async () => {
    const { poll } = await open();
    let release!: () => void;
    held = new Promise<void>((done) => { release = done; });
    type("Adresse", ADDRESS);
    save();
    await waitFor(() => expect(puts()).toHaveLength(1));
    type("Adresse", "https://zweite.example/");
    release();
    await waitFor(() => expect(helpOf("Neue Adresse")).toContain("widget.example ist eingetragen."));
    held = null;
    stored = [entered({ revision: 5, address_revision: 5 })];
    await poll();
    save();

    await waitFor(() => expect(puts()).toHaveLength(2));
    expect(puts()[1]).toMatchObject({ expected_revision: 4 });
    expect(await screen.findByText(/wurde zwischenzeitlich geändert/u)).toBeInTheDocument();
    expect(input("Neue Adresse")).toHaveValue("https://zweite.example/");
  });

  it("names the new host after saving the first address", async () => {
    await open();
    type("Adresse", "https://neu.example:8443/a");
    save();
    await waitFor(() => expect(helpOf("Neue Adresse")).toContain("neu.example:8443 ist eingetragen."));
    expect(input("Neue Adresse")).toHaveValue("");
  });

  it("sends the size", async () => {
    await open();
    type("Breite in Pixeln", "400");
    save();
    await waitFor(() => expect(puts()).toEqual([{ settings: { w: 400, h: 600 }, expected_revision: 3, expected_record_id: "record-a" }]));
  });

  it.each([
    ["http://widget.example/", "Gib eine Adresse ein, die mit https:// beginnt."],
    [`https://widget.example/${"a".repeat(2048)}`, "Höchstens 2048 Zeichen."],
    ["https://wer:was@widget.example/", "Adressen mit Benutzername oder Passwort gehen nicht."],
    ["", ""]
  ])("checks %s before it sends anything", async (address, text) => {
    await open();
    type("Adresse", address);
    expect(alerts()).toBe(text);
    expect(saveButton()).toBeDisabled();
    expect(sent).toEqual([]);
  });

  it("refuses the own host", async () => {
    await open();
    type("Adresse", `https://${window.location.hostname}/settings`);
    expect(helpOf("Adresse")).toContain("Seiten von Alertwerk lassen sich nicht einbetten.");
    expect(saveButton()).toBeDisabled();
  });

  it.each(["99", "1921", "100,5", "abc", ""])("refuses the side %s", async (value) => {
    await open();
    type("Höhe in Pixeln", value);
    expect(alerts()).toBe("Eine ganze Zahl von 100 bis 1920.");
    expect(input("Höhe in Pixeln")).toHaveAttribute("aria-invalid", "true");
    expect(saveButton()).toBeDisabled();
  });

  it.each([
    ["url", "Gib eine Adresse ein, die mit https:// beginnt."],
    ["length", "Höchstens 2048 Zeichen."],
    ["credentials", "Adressen mit Benutzername oder Passwort gehen nicht."],
    ["own_host", "Seiten von Alertwerk lassen sich nicht einbetten."],
    ["topfi_origin", "Topfis Adresse geht hier nicht. Topfi richtest du unter „Topfi“ ein."]
  ])("shows the refusal %s of the server at the field and keeps the input", async (code, text) => {
    await open();
    type("Adresse", ADDRESS);
    refuse = () => Response.json({ error: "validation_failed", fields: [{ field: "address", code }] }, { status: 400 });
    save();
    await waitFor(() => expect(helpOf("Adresse")).toContain(text));
    expect(input("Adresse")).toHaveValue(ADDRESS);
    expect(input("Adresse")).toHaveAttribute("aria-invalid", "true");

    type("Adresse", `${ADDRESS}&a=1`);
    expect(helpOf("Adresse")).not.toContain(text);
  });

  it("names this kind when the eleventh is refused", async () => {
    stored = [page()];
    await open();
    refuse = () => Response.json({ error: "widget_kind_limit" }, { status: 409 });
    addPage();
    expect(await screen.findByText("Mehr als 10 Widgets „Fremde Seite“ gehen nicht.")).toBeInTheDocument();
  });

  it("locks the kind at ten", async () => {
    stored = Array.from({ length: 10 }, (_, index) => page({ id: index + 1, name: `Seite ${String(index)}` }));
    await open();
    expect(menu().getByRole("button", { name: /^Fremde Seite/u })).toBeDisabled();
    expect(menu().getByRole("button", { name: /^Text und Bild/u })).toBeEnabled();
  });
});

describe("changes by somebody else", () => {
  it("is a conflict when the address changed at the same host, and the input stays", async () => {
    stored = [entered()];
    const { poll } = await open();
    type("Neue Adresse", ADDRESS);
    stored = [entered({ revision: 4, address_revision: 4 })];
    await poll();
    save();

    await waitFor(() => expect(puts()).toHaveLength(1));
    expect(puts()[0]).toMatchObject({ expected_revision: 3 });
    expect(await screen.findByText(/wurde zwischenzeitlich geändert/u)).toBeInTheDocument();
    expect(input("Neue Adresse")).toHaveValue(ADDRESS);
  });

  it("saves when only the place changed", async () => {
    stored = [entered()];
    const { poll } = await open();
    type("Neue Adresse", ADDRESS);
    stored = [entered({ revision: 4, place: { x: 10, y: 10, sw: 20 } })];
    await poll();
    save();

    await waitFor(() => expect(puts()).toHaveLength(1));
    expect(puts()[0]).toMatchObject({ expected_revision: 4, address: ADDRESS });
    expect(await screen.findByText(savedText)).toBeInTheDocument();
  });
});

describe("the switch", () => {
  it("has the reason wherever a widget is shown, also in „Szenen“", () => {
    expect(showBlockedText(page())).toBe("Adresse fehlt.");
    expect(showBlockedText(entered())).toBeNull();
    expect(showBlockedText(page({ address_revision: 2 }))).toBe("Die eingetragene Adresse ist gesperrt.");
  });

  it("is locked without an address and says why", async () => {
    await open();
    expect(toggle()).toBeDisabled();
    expect(reason()).toHaveTextContent("Ausgeblendet · Adresse fehlt.");
  });

  it("is locked with a blocked address and says so, in the list and at the field", async () => {
    stored = [page({ address_revision: 2 })];
    await open();
    expect(toggle()).toBeDisabled();
    expect(reason()).toHaveTextContent("Ausgeblendet · Die eingetragene Adresse ist gesperrt.");
    expect(helpOf("Neue Adresse")).toContain("Die eingetragene Adresse ist gesperrt.");
  });

  it("still hides a shown page without an address", async () => {
    stored = [page({ live })];
    await open();
    expect(toggle()).toBeEnabled();
    fireEvent.click(toggle());
    await waitFor(() => expect(toggle()).toBeDisabled());
    expect(sent.map(({ path }) => path)).toEqual(["/widgets/7/hide"]);
  });

  it("opens with an address", async () => {
    stored = [entered()];
    await open();
    expect(toggle()).toBeEnabled();
  });

  it.each([
    ["overlay_denied", { overlay_denied: true }, [deniedText], [outdatedText]],
    ["overlay_outdated", { overlay_outdated: true }, [outdatedText], [deniedText]],
    ["both", { overlay_denied: true, overlay_outdated: true }, [deniedText, outdatedText], []]
  ])("says %s while shown, and locks nothing", async (_, patch, shown, absent) => {
    stored = [entered({ ...patch, live })];
    await open();
    for (const text of shown) expect(panel().getByText(text)).toBeInTheDocument();
    for (const text of absent) expect(panel().queryByText(text)).not.toBeInTheDocument();
    expect(toggle()).toBeEnabled();
  });

  it("says neither while hidden", async () => {
    stored = [entered({ overlay_denied: true, overlay_outdated: true })];
    await open();
    expect(panel().queryByText(deniedText)).not.toBeInTheDocument();
    expect(panel().queryByText(outdatedText)).not.toBeInTheDocument();
    expect(toggle()).toBeEnabled();
  });

  it("goes through the question while streaming when a shown page is saved", async () => {
    liveSince = Date.now() - 60_000;
    stored = [entered({ live })];
    await open();
    type("Neue Adresse", ADDRESS);
    save();
    const dialog = await screen.findByRole("dialog");
    expect(sent).toEqual([]);
    fireEvent.click(within(dialog).getByRole("button", { name: /^Trotzdem/u }));
    await waitFor(() => expect(puts()).toHaveLength(1));
    expect(document.querySelector("iframe")).toBeNull();
  });
});
