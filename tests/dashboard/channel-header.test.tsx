import { fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SettingsPage } from "../../src/dashboard/shell/SettingsPage";
import { releasePendingSettingsResponses, setup } from "./settings-test-utils";
import { renderDashboard } from "./test-utils";

interface Row { channelId: string; login: string; displayName: string; status: string; role: string }

const target: Row = { channelId: "1234", login: "beispielkanal", displayName: "Beispielkanal", status: "active", role: "manager" };
const own: Row = { channelId: "42", login: "deinkanal", displayName: "DeinKanal", status: "active", role: "owner" };
const banner = /^Noch nicht autorisiert: Twitch-Funktionen/u;

const header = () => document.querySelector<HTMLElement>("header.global-header")!;
const identity = () => header().querySelector<HTMLElement>("[data-channel-identity]")!;
const backLink = () => screen.queryByRole("link", { name: "Zurück zu deinem Kanal" });
const isForeign = () => document.querySelector(".app-shell")!.hasAttribute("data-foreign");

function mount(channels: Row[], userId: string | undefined = "42", channelId = "1234") {
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const path = new URL(String(input), "https://alertwerk.test").pathname;
    if (path === "/api/channels") return Response.json({ user_id: userId, channels });
    if (path.endsWith("/rules")) return Response.json({ rules: [] });
    return Response.json({});
  }));
  return renderDashboard(<SettingsPage channelId={channelId} />);
}

beforeEach(() => { document.title = "Alertwerk"; });
afterEach(() => { vi.unstubAllGlobals(); });

describe("channel in the header", () => {
  it("names the own channel without colour or way back", async () => {
    const view = mount([own, target], "42", "42");
    expect(await screen.findByText("Dein Kanal")).toBeInTheDocument();
    expect(identity()).toHaveTextContent("DeinKanal");
    expect(isForeign()).toBe(false);
    expect(screen.queryByText(/Fremder Kanal/u)).toBeNull();
    expect(backLink()).toBeNull();
    expect(document.title).toBe("DeinKanal · Alertwerk");
    view.unmount();
    expect(document.title).toBe("Alertwerk");
  });

  it("marks a foreign channel with name, role and the way back", async () => {
    mount([own, target]);
    expect(await screen.findByText(/Fremder Kanal/u)).toBeInTheDocument();
    expect(identity()).toHaveTextContent("Fremder Kanal · du bist Manager");
    expect(within(identity()).getByText("Beispielkanal")).toHaveAttribute("title", "Beispielkanal");
    expect(isForeign()).toBe(true);
    expect(backLink()).toHaveAttribute("href", "/settings/42");
    expect(screen.getByRole("link", { name: "Kanäle" })).toHaveAttribute("href", "/channels");
    expect(document.title).toBe("Fremd: Beispielkanal · Alertwerk");
  });

  it("keeps every visible wording of the way back in its accessible name", async () => {
    mount([own, target]);
    await screen.findByText(/Fremder Kanal/u);
    const name = backLink()!.getAttribute("aria-label")!.toLowerCase();
    // Je nach Breite ist nur eine der beiden Fassungen zu sehen.
    const wordings = [...backLink()!.querySelectorAll("span")].map((item) => item.textContent);
    expect(wordings).toEqual(["Zu deinem Kanal", "Zurück"]);
    for (const wording of wordings) expect(name).toContain(wording.toLowerCase());
  });

  it("falls back to the login when the display name is empty", async () => {
    mount([own, { ...target, displayName: "" }]);
    expect(await screen.findByText("beispielkanal")).toBeInTheDocument();
    expect(document.title).toBe("Fremd: beispielkanal · Alertwerk");
  });

  it("goes by the account, not by the role, for a super-admin", async () => {
    const channels = [{ ...own, role: "admin" }, { ...target, role: "admin" }];
    const view = mount(channels, "42", "42");
    expect(await screen.findByText("Dein Kanal")).toBeInTheDocument();
    expect(isForeign()).toBe(false);
    view.unmount();
    mount(channels);
    expect(await screen.findByText(/Fremder Kanal/u)).toBeInTheDocument();
    expect(identity()).toHaveTextContent("du bist Super-Admin");
    expect(isForeign()).toBe(true);
  });

  it.each([
    ["is missing", [target]],
    ["is not authorized yet", [{ ...own, status: "invited" }, target]],
    ["is suspended", [{ ...own, status: "suspended", role: "admin" }, { ...target, role: "admin" }]]
  ])("offers no way back when the own channel %s", async (_case, channels) => {
    mount(channels);
    expect(await screen.findByText(/Fremder Kanal/u)).toBeInTheDocument();
    expect(backLink()).toBeNull();
    expect(screen.getByRole("link", { name: "Kanäle" })).toBeInTheDocument();
  });

  it("offers the way back to an own invited channel that a super-admin may open", async () => {
    mount([{ ...own, status: "invited", role: "admin" }, { ...target, role: "admin" }]);
    await screen.findByText(/Fremder Kanal/u);
    expect(backLink()).toHaveAttribute("href", "/settings/42");
  });

  it("keeps the authorization notice in an invited foreign channel", async () => {
    mount([own, { ...target, status: "invited" }]);
    expect(await screen.findByText(banner)).toBeInTheDocument();
    expect(isForeign()).toBe(true);
    expect(identity()).toHaveTextContent("Fremder Kanal · du bist Manager");
  });

  it("claims nothing while the channels are loading", async () => {
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(() => undefined)));
    renderDashboard(<SettingsPage channelId="1234" />);
    expect(document.querySelector("main")).toHaveAttribute("aria-busy", "true");
    expect(screen.queryByText(/Dein Kanal|Fremder Kanal/u)).toBeNull();
    expect(document.title).toBe("Alertwerk");
  });

  it("stays neutral when the account is unknown", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => String(input).endsWith("/api/channels")
      ? Response.json({ channels: [own, target] }) : Response.json({ rules: [] })));
    renderDashboard(<SettingsPage channelId="1234" />);
    expect(await screen.findByText("Beispielkanal")).toBeInTheDocument();
    expect(screen.queryByText(/Dein Kanal|Fremder Kanal/u)).toBeNull();
    expect(isForeign()).toBe(false);
    expect(document.title).toBe("Beispielkanal · Alertwerk");
  });
});

describe("Topfi secrets in a foreign channel", () => {
  afterEach(() => releasePendingSettingsResponses());

  const fill = () => {
    fireEvent.click(screen.getByRole("tab", { name: "Topfi" }));
    for (const [label, value] of [["Overlay-URL", "https://topfi.example/widget"], ["API-URL", "https://topfi.example"],
      ["API-Key", "fixture-api-key"]] as const) fireEvent.change(screen.getByLabelText(label), { target: { value } });
  };

  it("names the channel on the button and in the confirmation", async () => {
    await setup({ userId: "42", role: "manager" });
    fill();
    fireEvent.click(screen.getByRole("button", { name: "Zugangsdaten für Fixture Channel speichern" }));
    expect(await screen.findByText("Zugangsdaten für Fixture Channel gespeichert.")).toBeInTheDocument();
  });

  it.each([
    ["forbidden", "Du darfst diese Änderung nicht vornehmen."],
    ["topfi_origin_not_allowed", "Diese Adresse ist für Topfi nicht freigegeben."],
    ["invalid_topfi_secret", "Die Zugangsdaten sind unvollständig oder ungültig."]
  ])("names the channel and the reason when saving fails with %s", async (code, reason) => {
    await setup({ userId: "42", role: "manager", topfiSecretsFailure: code });
    fill();
    fireEvent.click(screen.getByRole("button", { name: "Zugangsdaten für Fixture Channel speichern" }));
    expect((await screen.findByRole("alert")).textContent).toBe(
      `Zugangsdaten für Fixture Channel konnten nicht gespeichert werden: ${reason}`);
  });

  it("names the channel when the secrets are removed", async () => {
    const confirm = vi.fn<(message: string) => boolean>(() => true);
    vi.stubGlobal("confirm", confirm);
    await setup({ userId: "42", role: "manager" });
    fireEvent.click(screen.getByRole("tab", { name: "Topfi" }));
    fireEvent.click(await screen.findByRole("button", { name: "Zugangsdaten für Fixture Channel entfernen" }));
    expect(confirm.mock.calls[0]?.[0]).toMatch(/^Topfi-Zugangsdaten für Fixture Channel entfernen\? /u);
    expect(await screen.findByText("Zugangsdaten für Fixture Channel entfernt.")).toBeInTheDocument();
  });

  it("names the channel and the reason when removing fails", async () => {
    vi.stubGlobal("confirm", () => true);
    await setup({ userId: "42", role: "manager", topfiSecretsFailure: "forbidden" });
    fireEvent.click(screen.getByRole("tab", { name: "Topfi" }));
    fireEvent.click(await screen.findByRole("button", { name: "Zugangsdaten für Fixture Channel entfernen" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Zugangsdaten für Fixture Channel konnten nicht " +
      "entfernt werden: Du darfst diese Änderung nicht vornehmen.");
  });

  it("keeps the short wording in the own channel", async () => {
    await setup({ userId: "1234" });
    fill();
    fireEvent.click(screen.getByRole("button", { name: "Zugangsdaten speichern" }));
    expect(await screen.findByText("Zugangsdaten gespeichert.")).toBeInTheDocument();
  });
});

describe("profile picture in the header", () => {
  const src = "https://static-cdn.jtvnw.net/jtv_user_pictures/fixture-300x300.png";

  it("shows the picture in the circle of the initial and returns to the letter if it breaks", async () => {
    mount([{ ...own, profileImageUrl: src } as Row, target], "42", "42");
    await screen.findByText("Dein Kanal");
    const circle = identity().querySelector<HTMLElement>(".channel-initial")!;
    const image = circle.querySelector("img")!;
    expect(image).toHaveAttribute("src", src);
    expect(image).toHaveAttribute("alt", "");
    expect(circle).toHaveAttribute("aria-hidden", "true");
    fireEvent.error(image);
    expect(identity().querySelector(".channel-initial img")).toBeNull();
    expect(identity().querySelector(".channel-initial")).toHaveTextContent("D");
  });

  it("keeps the letter when the channel has no picture", async () => {
    mount([own, target], "42", "42");
    await screen.findByText("Dein Kanal");
    expect(identity().querySelector("img")).toBeNull();
    expect(identity().querySelector(".channel-initial")).toHaveTextContent("D");
  });
});
