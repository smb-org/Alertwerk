import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ChannelsPage } from "../../src/dashboard/channels/ChannelsPage";
import { renderDashboard } from "./test-utils";

const channel = (patch: Partial<Record<string, unknown>> = {}) => ({
  channelId: "1234",
  login: "fixture_channel",
  displayName: "Fixture Channel",
  role: "owner",
  status: "active",
  ...patch
});

afterEach(() => vi.unstubAllGlobals());

describe("channel picker", () => {
  it("renders channel roles and the active, invited, and suspended states", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      expect(String(input)).toBe("/api/channels");
      return Response.json({ user_id: "2222", channels: [
        channel({ channelId: "1111", role: "owner" }),
        channel({ channelId: "2222", login: "invited_owner", displayName: "Invited Owner", role: "admin", status: "invited" }),
        channel({ channelId: "3333", login: "invited_manager", displayName: "Invited Manager", role: "manager", status: "invited" }),
        channel({ channelId: "4444", login: "admin", displayName: "Admin Channel", role: "admin", status: "suspended" })
      ] });
    }));

    renderDashboard(<ChannelsPage />);

    expect(await screen.findByRole("heading", { name: "Fixture Channel" })).toBeInTheDocument();
    expect(screen.getByText("Alertwerk").previousElementSibling).toHaveClass("logo");
    expect(screen.getByText("@fixture_channel")).toBeInTheDocument();
    expect(screen.getByText("Besitzer")).toBeInTheDocument();
    // Super-admins may now open invited channels too (issue #84).
    expect(screen.getAllByRole("link", { name: "Einstellungen öffnen" }).map((link) => link.getAttribute("href")))
      // Der eigene Kanal (user_id) steht oben unter „Dein Kanal“.
      .toEqual(["/settings/2222", "/settings/1111", "/settings/3333"]);
    expect(screen.getByRole("heading", { name: "Invited Owner" }).closest("article")).toHaveTextContent("Noch nicht autorisiert");
    expect(screen.getByRole("link", { name: "Autorisieren" })).toHaveAttribute("href", "/auth/authorize?c=2222");
    expect(screen.getByRole("heading", { name: "Invited Manager" }).closest("article"))
      .toHaveTextContent("Vorbereiten möglich; Twitch-Funktionen erst nach Autorisierung.");
    expect(screen.getByText("Manager")).toBeInTheDocument();
    expect(screen.getAllByText("Super-Admin")).toHaveLength(2);
    expect(screen.getByText("Gesperrt")).toBeInTheDocument();
    expect(screen.getByText("Dieser Kanal ist gesperrt.")).toBeInTheDocument();
  });

  it("lets super-admins open invited channels they do not own", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ user_id: "9999", super_admin: true, channels: [
      channel({ channelId: "2222", login: "invited_other", displayName: "Invited Other", role: "admin", status: "invited" })
    ] })));

    renderDashboard(<ChannelsPage />);

    const card = (await screen.findByRole("heading", { name: "Invited Other" })).closest("article")!;
    expect(card).toHaveTextContent("Noch nicht autorisiert");
    expect(card).toHaveTextContent("Vorbereiten möglich; Twitch-Funktionen erst nach Autorisierung.");
    expect(screen.getByRole("link", { name: "Einstellungen öffnen" })).toHaveAttribute("href", "/settings/2222");
    expect(screen.queryByRole("link", { name: "Autorisieren" })).toBeNull();
  });

  it("lets managers open invited channels", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ user_id: "9999", channels: [
      channel({ channelId: "2222", login: "invited_other", displayName: "Invited Other", role: "manager", status: "invited" })
    ] })));

    renderDashboard(<ChannelsPage />);

    await screen.findByRole("heading", { name: "Invited Other" });
    expect(screen.getByRole("link", { name: "Einstellungen öffnen" })).toHaveAttribute("href", "/settings/2222");
    expect(screen.queryByRole("link", { name: "Autorisieren" })).toBeNull();
  });

  it("renders a hostile display name as text rather than markup", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({
      channels: [channel({ displayName: '<img src=x onerror="alert(1)">' })]
    })));

    renderDashboard(<ChannelsPage />);

    expect(await screen.findByRole("heading", { name: '<img src=x onerror="alert(1)">' })).toBeInTheDocument();
    expect(document.querySelector("img")).toBeNull();
  });

  it("renders the empty channel state", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ channels: [] })));

    renderDashboard(<ChannelsPage />);

    expect(await screen.findByRole("heading", { name: "Noch keine Kanäle" })).toBeInTheDocument();
    expect(screen.getByText("Für dein Twitch-Konto sind noch keine Kanäle eingerichtet.")).toBeInTheDocument();
  });

  it("shows the Twitch login screen when the channel list is unauthorized", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response('{"error":"unauthorized"}', {
      status: 401, headers: { "content-type": "application/json" }
    })));

    renderDashboard(<ChannelsPage />);

    expect(await screen.findByRole("heading", { name: "Anmelden" })).toBeInTheDocument();
    expect(screen.getByText("Melde dich mit Twitch an, um Alerts, Regeln und Overlay deines Kanals zu verwalten.")).toBeInTheDocument();
    expect(await screen.findByRole("link", { name: "Mit Twitch anmelden" })).toHaveAttribute("href", "/auth/login");
  });

  it("lets logout be retried after a failure without the toast intercepting clicks", async () => {
    const fetcher = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      void init;
      return String(input) === "/api/channels"
        ? Response.json({ channels: [] })
        : new Response(JSON.stringify({ error: "temporary_failure" }), { status: 503 });
    });
    vi.stubGlobal("fetch", fetcher);

    renderDashboard(<ChannelsPage />);
    const logout = await screen.findByRole("button", { name: "Abmelden" });
    fireEvent.click(logout);
    expect(await screen.findByText("Abmelden fehlgeschlagen. Bitte erneut versuchen.")).toBeInTheDocument();
    expect(document.querySelector("[data-channel-toast]")).toHaveStyle({ pointerEvents: "none" });
    fireEvent.click(logout);

    await waitFor(() => expect(fetcher.mock.calls.filter(([input]) => String(input) === "/auth/logout")).toHaveLength(2));
    expect(fetcher.mock.calls.filter(([input]) => String(input) === "/auth/logout")
      .every(([, init]) => init?.method === "POST")).toBe(true);
  });
});

describe("add channel form", () => {
  const list = (superAdmin: boolean, channels: unknown[] = []) => Response.json({ user_id: "1", super_admin: superAdmin, channels });
  const fill = async (value = "new_channel") => {
    fireEvent.change(await screen.findByLabelText("Twitch-Login"), { target: { value } });
    fireEvent.click(screen.getByRole("button", { name: "Kanal hinzufügen" }));
  };
  const created = () => Response.json({ channel_id: "5555", login: "new_channel", display_name: "New Channel",
    status: "invited", settings_url: "/settings/5555" }, { status: 201 });

  it("hides the form from non-super-admins", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => list(false, [channel()])));
    renderDashboard(<ChannelsPage />);
    await screen.findByRole("heading", { name: "Fixture Channel" });
    expect(screen.queryByLabelText("Twitch-Login")).toBeNull();
  });

  it("shows the absolute invitation link and the new list entry after success", async () => {
    let done = false;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === "/admin/channels") {
        expect(JSON.parse(String(init?.body))).toEqual({ login: "new_channel" });
        done = true;
        return created();
      }
      return list(true, done ? [channel({ channelId: "5555", login: "new_channel", displayName: "New Channel",
        role: "admin", status: "invited" })] : []);
    }));
    renderDashboard(<ChannelsPage />);
    await fill();
    expect(await screen.findByText(`${window.location.origin}/settings/5555`)).toBeInTheDocument();
    expect(await screen.findByRole("heading", { name: "New Channel" })).toBeInTheDocument();
  });

  it("copies the link and then shows Kopiert", async () => {
    const writeText = vi.fn(async () => undefined);
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => String(input) === "/admin/channels" ? created() : list(true)));
    renderDashboard(<ChannelsPage />);
    await fill();
    fireEvent.click(await screen.findByRole("button", { name: "Link kopieren" }));
    expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/settings/5555`);
    expect(await screen.findByRole("button", { name: "Kopiert" })).toBeInTheDocument();
  });

  it.each([
    ["invalid_login", 400, "Ungültiger Login."],
    ["channel_not_found", 404, "Diesen Twitch-Kanal gibt es nicht."],
    ["channel_exists", 409, "Der Kanal ist schon angelegt."],
    ["helix_unavailable", 502, "Twitch ist gerade nicht erreichbar. Versuch es gleich noch einmal."],
    ["invalid_helix_response", 502, "Twitch ist gerade nicht erreichbar. Versuch es gleich noch einmal."]
  ])("shows the text for %s in the result area", async (code, status, text) => {
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => String(input) === "/admin/channels"
      ? new Response(JSON.stringify({ error: code }), { status, headers: { "content-type": "application/json" } })
      : list(true)));
    renderDashboard(<ChannelsPage />);
    await fill();
    expect((await screen.findByText(text)).closest(".add-channel-result")).not.toBeNull();
  });

  it("blocks a second submit while the request runs", async () => {
    let release: (response: Response) => void = () => undefined;
    const fetchMock = vi.fn((input: RequestInfo | URL) => String(input) === "/admin/channels"
      ? new Promise<Response>((resolve) => { release = resolve; })
      : Promise.resolve(list(true)));
    vi.stubGlobal("fetch", fetchMock);
    renderDashboard(<ChannelsPage />);
    await fill();
    const button = await screen.findByRole("button", { name: "Wird angelegt …" });
    expect(button).toBeDisabled();
    fireEvent.click(button);
    fireEvent.submit(screen.getByLabelText("Twitch-Login").closest("form") as HTMLFormElement);
    expect(fetchMock.mock.calls.filter(([url]) => String(url) === "/admin/channels")).toHaveLength(1);
    release(created());
    await screen.findByText(/\/settings\/5555/u);
  });

  it("shows the profile picture of a channel and falls back to the letter when it fails to load", async () => {
    const src = "https://static-cdn.jtvnw.net/jtv_user_pictures/fixture-300x300.png";
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ user_id: "1111", channels: [
      channel({ channelId: "1111", profileImageUrl: src }),
      channel({ channelId: "2222", login: "no_image", displayName: "No Image", profileImageUrl: null })
    ] })));

    const view = renderDashboard(<ChannelsPage />);
    await screen.findByRole("heading", { name: "Fixture Channel" });

    const images = view.container.querySelectorAll("img");
    expect(images).toHaveLength(1);
    expect(images[0]).toHaveAttribute("src", src);
    expect(images[0]).toHaveAttribute("alt", "");
    expect(images[0]).toHaveAttribute("loading", "lazy");
    const circles = view.container.querySelectorAll(".channel-initial");
    expect([...circles].map((circle) => circle.textContent)).toEqual(["F", "N"]);
    fireEvent.error(images[0]!);
    expect(view.container.querySelectorAll("img")).toHaveLength(0);
    expect(view.container.querySelectorAll(".channel-initial")[0]).toHaveTextContent("F");
  });
});

describe("channel admin while the target stream runs", () => {
  it("adds the stream sentence to the existing lock question and import dialog", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ user_id: "2222", super_admin: true,
      channels: [channel({ role: "admin", liveSince: Date.now() - 60_000 })] })));
    const confirm = vi.fn<(message?: string) => boolean>(() => false);
    vi.stubGlobal("confirm", confirm);
    renderDashboard(<ChannelsPage />);
    const menu = await screen.findByRole("button", { name: "Verwaltung für Fixture Channel" });

    fireEvent.click(menu);
    fireEvent.click(screen.getByRole("button", { name: "Kanal sperren" }));
    expect(confirm).toHaveBeenCalledOnce();
    expect(confirm.mock.calls[0]?.[0]).toContain("Der Stream läuft gerade (seit ");

    // Die abgelehnte Frage lässt das Menü offen.
    fireEvent.click(screen.getByRole("button", { name: "Konfiguration importieren" }));
    expect(document.querySelector("[data-live-hint]")).toHaveTextContent("Der Import wirkt sofort im Stream.");
    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveTextContent("Der ersetzte Stand wird im Änderungsverlauf gesichert.");
    expect(within(dialog).getByText("Bleibt:").parentElement).toHaveTextContent("Weitere Szenen werden nach dem Namen " +
      "zugeordnet: Eine umbenannte wird neu angelegt und bekommt eine neue Adresse. Nimmst du den Import zurück, bleiben " +
      "neu angelegte Szenen stehen.");
    expect(dialog).toHaveTextContent("Ungespeicherte Änderungen in offenen Fenstern dieses Kanals lassen sich danach nicht mehr speichern.");
  });
});

describe("Import dialog", () => {
  it("nennt schon vor der Wahl der Datei, dass Adressen fremder Seiten verloren gehen", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ user_id: "2222", super_admin: true,
      channels: [channel({ role: "admin" })] })));
    renderDashboard(<ChannelsPage />);
    fireEvent.click(await screen.findByRole("button", { name: "Verwaltung für Fixture Channel" }));
    fireEvent.click(screen.getByRole("button", { name: "Konfiguration importieren" }));

    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText("Adressen fremder Seiten gehen dabei verloren. Sie stehen weder in der Datei noch im " +
      "Änderungsverlauf. Trage sie danach neu ein.")).toBeInTheDocument();
    expect(within(dialog).getByText("Bleibt:").parentElement)
      .toHaveTextContent("Medien, Zugangsdaten, Team, Links der Szenen, Ereignisse und Szenen");
    expect(dialog.querySelector("[data-import-run]")).toBeDisabled();
  });
});
