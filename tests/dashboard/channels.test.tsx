import { fireEvent, screen, waitFor } from "@testing-library/react";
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
    expect(screen.getByText("@fixture_channel")).toBeInTheDocument();
    expect(screen.getByText("Besitzer")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Einstellungen öffnen" })).toHaveAttribute("href", "/settings/1111");
    expect(screen.getByRole("heading", { name: "Invited Owner" }).parentElement).toHaveTextContent("Noch nicht autorisiert");
    expect(screen.getByRole("link", { name: "Autorisieren" })).toHaveAttribute("href", "/auth/authorize?c=2222");
    expect(screen.getByRole("heading", { name: "Invited Manager" }).parentElement?.parentElement)
      .toHaveTextContent("Der Besitzer muss diesen Kanal bei Twitch autorisieren.");
    expect(screen.getByText("Manager")).toBeInTheDocument();
    expect(screen.getAllByText("Super-Admin")).toHaveLength(2);
    expect(screen.getByText("Gesperrt")).toBeInTheDocument();
    expect(screen.getByText("Dieser Kanal ist gesperrt.")).toBeInTheDocument();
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
