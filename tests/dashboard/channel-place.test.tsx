import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ChannelsPage } from "../../src/dashboard/channels/ChannelsPage";
import { ConnectionSection } from "../../src/dashboard/sections/ConnectionSection";
import { TeamSection } from "../../src/dashboard/sections/TeamSection";
import { channelError } from "../../src/dashboard/sections/channel-errors";
import { ApiError } from "../../src/dashboard/data/api";
import { Toasts } from "../../src/dashboard/shell/Toasts";
import { renderDashboard } from "./test-utils";

type Reply = (path: string, method: string, body: unknown) => Response | undefined;
function stub(reply: Reply) {
  const calls: Array<{ path: string; method: string; body: unknown }> = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), "https://alertwerk.test");
    const call = { path: url.pathname + url.search, method: init?.method ?? "GET",
      body: typeof init?.body === "string" ? JSON.parse(init.body) as unknown : undefined };
    calls.push(call);
    return reply(call.path, call.method, call.body) ?? Response.json({});
  }));
  return calls;
}
const fail = (error: string, status = 409, extra: object = {}) => Response.json({ error, ...extra }, { status });
const channel = (patch: object) => ({ channelId: "1", login: "a_channel", displayName: "A Channel", status: "active",
  role: "admin", ...patch });
const list = (channels: object[]) => Response.json({ user_id: "9", super_admin: true, channels });

afterEach(() => vi.unstubAllGlobals());

describe("channel list", () => {
  it("says since when a stream runs and claims nothing without a value", async () => {
    stub((path) => path === "/api/channels" ? list([channel({ liveSince: Date.now() }),
      channel({ channelId: "2", login: "quiet", displayName: "Quiet", liveSince: null })]) : undefined);
    renderDashboard(<ChannelsPage />);
    expect(await screen.findByText("Stream läuft")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Quiet" }).closest("article")!.textContent).not.toMatch(/Stream|offline/iu);
  });

  it("offers a search only for many channels", async () => {
    stub((path) => path === "/api/channels" ? list(Array.from({ length: 8 }, (_, index) =>
      channel({ channelId: String(index), login: `login_${index}`, displayName: `Name ${index}` }))) : undefined);
    renderDashboard(<ChannelsPage />);
    fireEvent.change(await screen.findByRole("searchbox"), { target: { value: "name 7" } });
    expect(screen.getAllByRole("listitem")).toHaveLength(1);
  });

  it("suspends only after the question and explains the channel limit", async () => {
    const calls = stub((path) => path === "/api/channels" ? list([channel({ status: "suspended" })])
      : path.endsWith("/suspend") ? fail("active_channel_limit") : undefined);
    const confirm = vi.fn(() => false);
    vi.stubGlobal("confirm", confirm);
    renderDashboard(<ChannelsPage />);
    const open = async () => fireEvent.click(await screen.findByRole("button", { name: "Verwaltung für A Channel" }));
    await open();
    fireEvent.click(screen.getByRole("button", { name: "Sperre aufheben" }));
    expect(calls.filter((call) => call.method === "POST")).toHaveLength(0);
    confirm.mockReturnValue(true);
    fireEvent.click(screen.getByRole("button", { name: "Sperre aufheben" }));
    await waitFor(() => expect(calls.find((call) => call.method === "POST")?.body).toEqual({ suspended: false }));
    expect(await screen.findByRole("alert")).toHaveTextContent(channelError(new ApiError(409, "active_channel_limit")));
  });

  it("names what an import replaces, shows missing media and imports anyway on request", async () => {
    const calls = stub((path) => path === "/api/channels" ? list([channel({})])
      : path.endsWith("/import") ? fail("missing_references", 409, { missing_media: [{ id: 3, name: "horn.mp3" }] })
      : path.includes("/import?") ? Response.json({ ok: true, imported: {}, missing_media: [] })
      : undefined);
    renderDashboard(<ChannelsPage />);
    fireEvent.click(await screen.findByRole("button", { name: "Verwaltung für A Channel" }));
    fireEvent.click(screen.getByRole("button", { name: "Konfiguration importieren" }));
    const dialog = within(document.querySelector("dialog")!);
    expect(dialog.getByText("Ersetzt:").closest("p")).toHaveTextContent("alle Regeln, Alerts, Listen");
    const file = new File(['{"rules":[{}]}'], "export.json", { type: "application/json" });
    fireEvent.change(document.querySelector("[data-import-file]")!, { target: { files: [file] } });
    expect(await dialog.findByText(/In der Datei: 1 Regeln/u)).toBeInTheDocument();
    fireEvent.click(document.querySelector("[data-import-run]")!);
    expect(await dialog.findByText(/In diesem Kanal fehlt: Medien: horn\.mp3/u)).toBeInTheDocument();
    expect(dialog.getByText(/diese Bilder in Widgets .* Ein Widget-Eintrag ohne Text entfällt ganz\./u)).toBeInTheDocument();
    fireEvent.click(dialog.getByRole("button", { name: "Trotzdem importieren" }));
    expect(await screen.findByText(/Konfiguration in A Channel importiert/u)).toBeInTheDocument();
    expect(calls.some((call) => call.path === "/admin/c/1/import?allow_missing=1&missing_media=3&missing_webhooks=")).toBe(true);
  });

  it.each([
    ['{"widgets":[{}]}', "1 Widgets"],
    ['{"overlays":[{}]}', "0 Widgets, 1 Szene"],
    ['{"rules":[]}', "0 Widgets"]
  ])("names widgets in what an import replaces and in the file %s", async (content, counted) => {
    stub((path) => path === "/api/channels" ? list([channel({})]) : undefined);
    renderDashboard(<ChannelsPage />);
    fireEvent.click(await screen.findByRole("button", { name: "Verwaltung für A Channel" }));
    fireEvent.click(screen.getByRole("button", { name: "Konfiguration importieren" }));
    const dialog = within(document.querySelector("dialog")!);
    expect(dialog.getByText("Ersetzt:").closest("p")).toHaveTextContent("Zähler, Widgets und die Einstellungen");
    const file = new File([content], "export.json", { type: "application/json" });
    fireEvent.change(document.querySelector("[data-import-file]")!, { target: { files: [file] } });
    expect(await dialog.findByText(new RegExp(`In der Datei: .*, 0 Zähler, ${counted}\\.`, "u"))).toBeInTheDocument();
  });
});

describe("scenes in an import", () => {
  const overlays = [{ key: "main", name: "Stream" }, { key: "k", name: "IRL", w: 800, h: 600 }];
  async function run(answer: Response): Promise<ReturnType<typeof within>> {
    stub((path) => path === "/api/channels" ? list([channel({})]) : path.endsWith("/import") ? answer : undefined);
    renderDashboard(<ChannelsPage />);
    fireEvent.click(await screen.findByRole("button", { name: "Verwaltung für A Channel" }));
    fireEvent.click(screen.getByRole("button", { name: "Konfiguration importieren" }));
    const dialog = within(document.querySelector("dialog")!);
    expect(dialog.getByText("Bleibt:").closest("p")).toHaveTextContent("Szenen, die nicht in der Datei stehen");
    const file = new File([JSON.stringify({ overlays })], "export.json", { type: "application/json" });
    fireEvent.change(document.querySelector("[data-import-file]")!, { target: { files: [file] } });
    expect(await dialog.findByText(/In der Datei: .*, 0 Widgets, 2 Szenen\./u)).toBeInTheDocument();
    fireEvent.click(document.querySelector("[data-import-run]")!);
    return dialog;
  }

  it("names what was left out, each only once and without codes", async () => {
    await run(Response.json({ ok: true, imported: {}, missing_media: [], skipped: { widgets: [{ name: "Umfrage", kind: "poll" }],
      places: [{ kind: "alert", name: "Tanz", overlay: "weg" }, { kind: "alert", name: "Tanz", overlay: "fort" },
        { kind: "widget", name: "Wörter", overlay: "weg" }] } }));
    expect(await screen.findByText(/importiert\./u)).toHaveTextContent("Weggelassen: Widgets unbekannter Art: Umfrage · " +
      "Plätze in unbekannten Szenen: Alert „Tanz“, Widget „Wörter“.");
  });

  it.each<[string, Array<{ field: string; code: string }>, string]>([
    ["a name twice", [{ field: "overlays[1].name", code: "duplicate" }],
      "ungültige Einträge (Szene „IRL“). Zwei Szenen können nicht gleich heißen. Nichts wurde geändert."],
    ["several mistakes", [{ field: "overlays[1].w", code: "range" }, { field: "overlays[1].h", code: "range" },
      { field: "overlays", code: "main_required" }, { field: "alerts[0].places[1].overlay", code: "text" }],
    "ungültige Einträge (Szene „IRL“, Szenen, alerts[0].places[1]). Nichts wurde geändert."]
  ])("says which scene is wrong: %s", async (_what, fields, text) => {
    const dialog = await run(fail("validation_failed", 400, { fields }));
    await waitFor(() => expect(dialog.getByRole("status")).toHaveTextContent(text));
  });

  it("explains too many scenes", async () => {
    const dialog = await run(fail("overlay_limit"));
    await waitFor(() => expect(dialog.getByRole("status")).toHaveTextContent("höchstens 20 Szenen haben. Nichts wurde geändert."));
  });
});

describe("team", () => {
  it("explains a rejected invitation and keeps the typed login", async () => {
    stub((path, method) => method === "POST" && path.endsWith("/members") ? fail("member_exists")
      : path.endsWith("/members") ? Response.json({ members: [] }) : undefined);
    renderDashboard(<><Toasts channel /><TeamSection channelId="1" role="owner" /></>);
    const input = screen.getByRole("textbox", { name: "Login einladen" });
    fireEvent.change(input, { target: { value: "helper" } });
    fireEvent.click(screen.getByRole("button", { name: "Einladen" }));
    await waitFor(() => expect(document.body).toHaveTextContent(channelError(new ApiError(409, "member_exists"))));
    expect(input).toHaveValue("helper");
  });

  it("shows a manager the team and the rights, without a way to change it", async () => {
    stub((path) => path.endsWith("/members")
      ? Response.json({ members: [{ login: "helper", role: "manager" }, { login: "caster", role: "owner" }] }) : undefined);
    renderDashboard(<TeamSection channelId="1" role="manager" />);
    expect(await screen.findByText("@helper")).toBeInTheDocument();
    expect(screen.getByText("@caster")).toBeInTheDocument();
    expect(screen.getByText("2 im Team")).toBeInTheDocument();
    expect(screen.getByText("Einladen und Entfernen liegt beim Besitzer.")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Manager dürfen" })).toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: "Login einladen" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });
});

describe("connection", () => {
  it("lets a manager see and reconcile the Twitch events, but not create new addresses", async () => {
    const calls = stub((path) => path.endsWith("/subscriptions")
      ? Response.json({ subscriptions: { ids: [] }, sync: { status: "ok" } })
      : path.endsWith("/links") ? Response.json({ links: { goal: "https://alertwerk.test/goal/fixture" } }) : undefined);
    renderDashboard(<ConnectionSection channelId="1" role="manager" />);
    expect(await screen.findByText("Kommen an")).toBeInTheDocument();
    expect(await screen.findByRole("textbox", { name: "Goal-Browserquellen-URL" })).toBeInTheDocument();
    expect(document.querySelector("[data-reconcile]")).toBeEnabled();
    expect(document.querySelector("[data-rotate]")).toBeNull();
    expect(calls.some((call) => call.path.endsWith("/subscriptions"))).toBe(true);
  });

  const summary = () => document.querySelector("[data-connection-summary]");

  it.each([
    { what: "nothing else is open", socket: true, text: "Abos nicht abrufbar" },
    { what: "something else is open", socket: false, text: "1 Punkt offen, Abos nicht abrufbar" }
  ])("names the failed subscriptions and keeps the rest when $what", async ({ socket, text }) => {
    stub((path) => path.endsWith("/subscriptions") ? fail("internal", 500)
      : path.endsWith("/status") ? Response.json({ configured: {}, overlay_socket: { connected: socket } }) : undefined);
    renderDashboard(<ConnectionSection channelId="1" role="manager" />);
    await waitFor(() => expect(summary()).toHaveTextContent(text));
    expect(track()).toHaveTextContent("Abos nicht abrufbar");
    expect(track()).toHaveTextContent(socket ? "Verbunden" : "Keine Szene verbunden");
  });

  it.each([
    { what: "in a foreign channel", foreign: true, sentences: 1 },
    { what: "in the own channel, which has the button", foreign: false, sentences: 0 }
  ])("says who has to authorize again $what", async ({ foreign, sentences }) => {
    stub((path) => path.endsWith("/subscriptions")
      ? Response.json({ subscriptions: { ids: [] }, sync: { status: "reauthorize" } }) : undefined);
    renderDashboard(<ConnectionSection channelId="1" role="manager" foreign={foreign} />);
    const station = () => within(track()).getByText("Ereignisse von Twitch").closest("li")!;
    await waitFor(() => expect(station()).toHaveTextContent("Neue Autorisierung nötig"));
    expect(within(track()).queryAllByText("Der Besitzer muss neu autorisieren.")).toHaveLength(sentences);
  });

  it("does not say twice who has to authorize again", async () => {
    stub((path) => path === "/auth/me"
      ? list([channel({ role: "manager", oauth: { status: "missing_scopes", scopes: [] } })])
      : path.endsWith("/subscriptions") ? Response.json({ subscriptions: { ids: [] }, sync: { status: "reauthorize" } })
      : undefined);
    renderDashboard(<ConnectionSection channelId="1" role="manager" foreign />);
    await waitFor(() => expect(track()).toHaveTextContent("Neue Autorisierung nötig"));
    await waitFor(() => expect(track()).toHaveTextContent("Autorisierung fehlt"));
    expect(within(track()).getAllByText("Der Besitzer muss neu autorisieren.")).toHaveLength(1);
  });

  const oauth = () => Response.json({ user_id: "1", channels: [
    channel({ role: "owner", oauth: { status: "authorized", scopes: [] } })] });
  const track = () => screen.getByRole("list", { name: "Weg eines Ereignisses" });
  const stations = () => [...track().querySelectorAll("li")].map((li) => li.dataset.station);
  const links = () => [...track().querySelectorAll("li")].slice(0, 3).map((li) => li.dataset.link);

  it.each([
    ["unknown", "unknown", ["unknown", "unknown"]],
    ["retrying", "unknown", ["unknown", "unknown"]],
    ["ok", "ok", ["ok", "ok"]],
    ["failed", "broken", ["broken", "broken"]]
  ])("draws four stations and claims nothing for sync %s", async (status, station, expected) => {
    stub((path) => path === "/auth/me" ? oauth() : path.endsWith("/subscriptions")
      ? Response.json({ subscriptions: [], sync: { status } }) : undefined);
    renderDashboard(<ConnectionSection channelId="1" role="owner" />);
    await screen.findByText("EventSub-Synchronisierung");
    await waitFor(() => expect(stations()[0]).toBe("ok"));
    expect(track().querySelectorAll("li[data-station]")).toHaveLength(4);
    expect(stations()[1]).toBe(station);
    expect(links().slice(0, 2)).toEqual(expected);
  });

  it("names the subscriptions for removed messages if they fail", async () => {
    stub((path) => path === "/auth/me" ? oauth() : path.endsWith("/subscriptions") ? Response.json({ subscriptions: [],
      sync: { status: "partial", failedTypes: ["channel.chat.message_delete", "channel.chat.clear_user_messages"] } }) : undefined);
    renderDashboard(<ConnectionSection channelId="1" role="owner" />);
    await waitFor(() => expect(track())
      .toHaveTextContent("Nicht eingerichtet: Gelöschte Chatnachrichten, Timeouts und Banns im Chat"));
  });

  it("shows two stations done and two open, in words too", async () => {
    stub((path) => path === "/auth/me" ? oauth()
      : path.endsWith("/subscriptions") ? Response.json({ subscriptions: [], sync: { status: "ok" } })
      : path.endsWith("/status") ? Response.json({ configured: { claude: false }, overlay_socket: { connected: false } })
      : undefined);
    renderDashboard(<ConnectionSection channelId="1" role="owner" />);
    await waitFor(() => expect(stations()).toEqual(["ok", "ok", "broken", "broken"]));
    expect(links()).toEqual(["ok", "broken", "broken"]);
    expect([...track().querySelectorAll("li .sr-only")].map((mark) => mark.textContent))
      .toEqual(["erledigt", "erledigt", "offen", "offen"]);
  });

  it("claims neither done nor open while loading", () => {
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(() => undefined)));
    renderDashboard(<ConnectionSection channelId="1" role="owner" />);
    expect(stations()).toEqual(["unknown", "unknown", "unknown", "unknown"]);
    expect(links()).toEqual(["unknown", "unknown", "unknown"]);
  });
});
