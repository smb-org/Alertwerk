import { onlineManager } from "@tanstack/react-query";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { topfiStatusState } from "../../src/dashboard/editor/topfi-status";
import { keys } from "../../src/dashboard/data/keys";
import { releasePendingSettingsResponses, setup } from "./settings-test-utils";
import { getDraftSnapshot, hasDirtyDrafts } from "../../src/dashboard/shell/drafts";
import { stubMatchMedia } from "./test-utils";

let clipboardDescriptor: PropertyDescriptor | undefined;

beforeEach(() => stubMatchMedia());

afterEach(() => {
  cleanup();
  releasePendingSettingsResponses();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  if (clipboardDescriptor) Object.defineProperty(navigator, "clipboard", clipboardDescriptor);
  else Reflect.deleteProperty(navigator, "clipboard");
  clipboardDescriptor = undefined;
  window.history.replaceState(null, "", "/");
  onlineManager.setOnline(true);
});

describe("Stimme, Topfi und Verbindung", () => {
  it("saves the configured Topfi preview image for the scene editor", async () => {
    const { calls } = await setup();
    fireEvent.click(screen.getByRole("tab", { name: "Topfi" }));

    const preview = await screen.findByRole("combobox", { name: /Vorschaubild für die Szene/u });
    await waitFor(() => expect(preview).toBeEnabled());
    fireEvent.change(preview, { target: { value: "8" } });
    const save = screen.getByRole("button", { name: "Speichern" });
    expect(save).toBeEnabled();
    fireEvent.click(save);

    await waitFor(() => expect(calls.some((call) => call.path.endsWith("/topfi") && call.method === "PUT")).toBe(true));
    expect(calls.find((call) => call.path.endsWith("/topfi") && call.method === "PUT")?.body)
      .toMatchObject({ preview_media_id: 8 });
    await waitFor(() => expect(save).toBeDisabled());
    await waitFor(() => expect(calls.filter((call) => call.path.endsWith("/media") && call.method === "GET").length)
      .toBeGreaterThan(1));
  });

  it("keeps Topfi controls usable when its settings response has no embed", async () => {
    await setup({ topfi: {} });
    fireEvent.click(screen.getByRole("tab", { name: "Topfi" }));
    expect(screen.getByLabelText("Untertitel")).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Delegation aktiv" })).not.toBeChecked();
    expect(document.querySelector("select[data-topfi-preview-image]")).toHaveValue("");
  });

  it("shows an unchecked Topfi connection as not checked yet in settings", async () => {
    await setup({ topfiStatus: { configured: true, enabled: true, ready: false, reason: null, busy: false,
      checking: false, budget: { available: false }, last: null } });
    fireEvent.click(screen.getByRole("tab", { name: "Topfi" }));

    const status = await screen.findByText("Noch nicht geprüft", { selector: "[data-topfi-status]" });
    expect(status).toHaveAttribute("data-state", "muted");
  });

  it("saves delegation state and exposes secret fields only to a super-admin role", async () => {
    const app = await setup({ role: "admin", topfiStatus: { configured: true, enabled: false, ready: true,
      last: { at: 1, ready: true, reason: null, busy: false, budget: { available: true } } } });
    fireEvent.click(screen.getByRole("tab", { name: "Topfi" }));
    const overlay_url = "https://topfi.example/widget#key=overlay-secret";
    const api_url = "https://topfi.example";
    const apiKey = crypto.randomUUID();
    const overlayInput = await screen.findByLabelText("Overlay-URL");
    expect(overlayInput).toHaveValue("");
    fireEvent.change(overlayInput, { target: { value: overlay_url } });
    fireEvent.change(screen.getByLabelText("API-URL"), { target: { value: api_url } });
    fireEvent.change(screen.getByLabelText("API-Key"), { target: { value: apiKey } });
    fireEvent.click(screen.getByRole("button", { name: "Zugangsdaten speichern" }));
    await waitFor(() => expect(app.calls.some((call) => call.path.endsWith("/topfi/secrets") && call.method === "PUT"))
      .toBe(true));
    expect(app.calls.find((call) => call.path.endsWith("/topfi/secrets"))?.body)
      .toEqual({ overlay_url, api_url, api_key: apiKey });
    await waitFor(() => expect(screen.getByLabelText("API-Key")).toHaveValue(""));
    expect(screen.getByLabelText("Overlay-URL")).toHaveAttribute("placeholder", "••••••••");
    expect(screen.getByLabelText("API-URL")).toHaveAttribute("placeholder", "••••••••");
    expect(screen.getByLabelText("API-Key")).toHaveAttribute("placeholder", "••••••••");

    const enabled = screen.getByRole("checkbox", { name: "Delegation aktiv" });
    expect(enabled).toBeEnabled();
    fireEvent.click(enabled);
    fireEvent.click(screen.getByRole("button", { name: "Speichern" }));
    await waitFor(() => expect(app.calls.some((call) => call.path.endsWith("/topfi") && call.method === "PUT" &&
      call.body?.enabled === true)).toBe(true));
  });

  it("explains a failed Topfi settings load and retries it with Erneut laden", async () => {
    const app = await setup({ topfiLoadFailure: true });
    fireEvent.click(screen.getByRole("tab", { name: "Topfi" }));
    const notice = await waitFor(() => document.querySelector("[data-topfi-load-error]")!);
    expect(notice).toHaveAttribute("role", "alert");
    expect(notice).toHaveTextContent("Topfi-Einstellungen konnten nicht geladen werden.");
    expect(screen.getByRole("checkbox", { name: "Delegation aktiv" })).toBeDisabled();
    expect(screen.getByRole("checkbox", { name: "Untertitel" })).toBeDisabled();

    app.failTopfiLoad(false);
    fireEvent.click(screen.getByRole("button", { name: "Erneut laden" }));
    await waitFor(() => expect(document.querySelector("[data-topfi-load-error]")).toBeNull());
    await waitFor(() => expect(screen.getByRole("checkbox", { name: "Untertitel" })).toBeEnabled());
  });

  it("keeps the load notice, its slot and the keyboard focus while Erneut laden retries", async () => {
    const app = await setup({ topfiLoadFailure: true, deferTopfi: true });
    fireEvent.click(screen.getByRole("tab", { name: "Topfi" }));
    const slot = document.querySelector("[data-topfi-load-state]")!;
    expect(slot).not.toBeNull();
    const retry = await screen.findByRole("button", { name: "Erneut laden" });
    retry.focus();
    app.failTopfiLoad(false);
    fireEvent.click(retry);
    const busy = await screen.findByRole("button", { name: "Lädt …" });
    expect(busy).toBe(retry);
    expect(busy).toHaveFocus();
    expect(busy).toHaveAttribute("aria-disabled", "true");
    expect(document.querySelector("[data-topfi-load-error]")).toBeVisible();
    const before = app.calls.filter((call) => call.path.endsWith("/topfi") && call.method === "GET").length;
    fireEvent.click(busy);
    expect(app.calls.filter((call) => call.path.endsWith("/topfi") && call.method === "GET").length).toBe(before);
    app.finishTopfiLoad();
    await waitFor(() => expect(document.querySelector("[data-topfi-load-error]")).toBeNull());
    expect(document.querySelector("[data-topfi-load-state]")).toBe(slot);
  });

  it("says that a paused Topfi load waits for the connection and blocks further clicks", async () => {
    const app = await setup({ topfiLoadFailure: true });
    // Der erste Abruf scheitert, der Wiederholungsversuch pausiert, weil der Browser offline ist.
    onlineManager.setOnline(false);
    fireEvent.click(screen.getByRole("tab", { name: "Topfi" }));
    const notice = await waitFor(() => document.querySelector("[data-topfi-load-error]")!);
    expect(notice).toHaveTextContent("Topfi-Einstellungen warten auf die Verbindung.");
    const button = within(notice as HTMLElement).getByRole("button", { name: "Lädt …" });
    expect(button).toHaveAttribute("aria-disabled", "true");
    const gets = () => app.calls.filter((call) => call.path.endsWith("/topfi") && call.method === "GET").length;
    const before = gets();
    fireEvent.click(button);
    expect(gets()).toBe(before);
  });

  it("shows a retry paused by going offline as waiting", async () => {
    const app = await setup({ topfiLoadFailure: true });
    fireEvent.click(screen.getByRole("tab", { name: "Topfi" }));
    const retry = await screen.findByRole("button", { name: "Erneut laden" });
    onlineManager.setOnline(false);
    app.failTopfiLoad(false);
    fireEvent.click(retry);
    await waitFor(() => expect(document.querySelector("[data-topfi-load-error]"))
      .toHaveTextContent("Topfi-Einstellungen warten auf die Verbindung."));
    expect(screen.getByRole("button", { name: "Lädt …" })).toHaveAttribute("aria-disabled", "true");
    act(() => onlineManager.setOnline(true));
    await waitFor(() => expect(document.querySelector("[data-topfi-load-error]")).toBeNull());
  });

  it("gives both labels of the retry button the same width", async () => {
    await setup({ topfiLoadFailure: true });
    fireEvent.click(screen.getByRole("tab", { name: "Topfi" }));
    const retry = await screen.findByRole("button", { name: "Erneut laden" });
    const texts = [...retry.querySelectorAll("[data-label]")].map((node) => node.textContent);
    expect(texts).toEqual(["Erneut laden", "Lädt …"]);
  });

  it("moves the focus to the first usable setting when Erneut laden succeeds", async () => {
    const app = await setup({ topfiLoadFailure: true });
    fireEvent.click(screen.getByRole("tab", { name: "Topfi" }));
    const retry = await screen.findByRole("button", { name: "Erneut laden" });
    retry.focus();
    app.failTopfiLoad(false);
    fireEvent.click(retry);
    await waitFor(() => expect(document.querySelector("[data-topfi-load-error]")).toBeNull());
    await waitFor(() => expect(screen.getByRole("checkbox", { name: "Untertitel" })).toBeEnabled());
    expect(document.activeElement?.closest("[data-topfi-load-state]")).toBeNull();
    expect(document.activeElement).not.toBe(document.body);
  });

  it("leaves the focus alone when the user moved on during the retry", async () => {
    const app = await setup({ topfiLoadFailure: true, deferTopfi: true });
    fireEvent.click(screen.getByRole("tab", { name: "Topfi" }));
    const retry = await screen.findByRole("button", { name: "Erneut laden" });
    retry.focus();
    app.failTopfiLoad(false);
    fireEvent.click(retry);
    const url = document.querySelector<HTMLInputElement>("[data-topfi-overlay-url]")!;
    url.focus();
    app.finishTopfiLoad();
    await waitFor(() => expect(document.querySelector("[data-topfi-load-error]")).toBeNull());
    expect(url).toHaveFocus();
  });

  it("allows disabling delegation when Topfi status retrieval fails", async () => {
    const app = await setup({ topfi: { enabled: true, preview_media_id: null,
      embed: { x: 100, foot: 200, size: 300, subtitles: true } }, topfiStatusFailure: true });
    fireEvent.click(screen.getByRole("tab", { name: "Topfi" }));
    await waitFor(() => expect(app.client.getQueryState(keys.topfiStatus("1234"))?.status).toBe("error"));

    const enabled = screen.getByRole("checkbox", { name: "Delegation aktiv" });
    expect(enabled).toBeChecked();
    expect(enabled).toBeEnabled();
    fireEvent.click(enabled);
    fireEvent.click(screen.getByRole("button", { name: "Speichern" }));

    await waitFor(() => expect(app.calls.some((call) => call.path.endsWith("/topfi") && call.method === "PUT" &&
      call.body?.enabled === false)).toBe(true));
  });

  it("shows a failed Topfi status refetch and blocks enabling from stale ready data", async () => {
    const app = await setup({ topfi: { enabled: false, preview_media_id: null,
      embed: { x: 100, foot: 200, size: 300, subtitles: true } },
    topfiStatus: { configured: true, enabled: false, ready: true, checking: false,
      last: { at: 1, ready: true, reason: null, busy: false, budget: { available: true } } } });
    fireEvent.click(screen.getByRole("tab", { name: "Topfi" }));
    await waitFor(() => expect(screen.getByText("Delegation ist aus", { selector: "[data-topfi-status]" }))
      .toHaveAttribute("data-state", "muted"));

    app.failTopfiStatus(true);
    await app.client.refetchQueries({ queryKey: keys.topfiStatus("1234"), type: "active" });
    await waitFor(() => expect(app.client.getQueryState(keys.topfiStatus("1234"))?.status).toBe("error"));

    expect(screen.getByText("Status nicht abrufbar", { selector: "[data-topfi-status]" }))
      .toHaveAttribute("data-state", "error");
    expect(screen.getByRole("checkbox", { name: "Delegation aktiv" })).toBeDisabled();
  });

  it("keeps a failed Topfi status in the error state when cached data is still checking", async () => {
    expect(topfiStatusState({ configured: true, enabled: false, ready: true, checking: true,
      last: { at: 1, ready: true, reason: null, busy: false, budget: { available: true } } },
    false, true, false)).toBe("error");
  });

  it("shows an unconfigured status response distinctly from a failed status fetch", async () => {
    await setup({ topfiNotConfigured: true, topfi: { enabled: false, preview_media_id: null,
      embed: { x: 100, foot: 200, size: 300, subtitles: true } } });
    fireEvent.click(screen.getByRole("tab", { name: "Topfi" }));

    await waitFor(() => expect(screen.getByText("Nicht eingerichtet", { selector: "[data-topfi-status]" }))
      .toHaveAttribute("data-state", "muted"));
    expect(screen.getByRole("checkbox", { name: "Delegation aktiv" })).toBeDisabled();
  });

  it("shows write-only Topfi credential fields to owners and managers", async () => {
    // Behavior changed (issue #83): owner and manager manage the credentials too.
    for (const role of ["owner", "manager"]) {
      const { unmount } = await setup({ role });
      fireEvent.click(screen.getByRole("tab", { name: "Topfi" }));
      expect(await screen.findByLabelText("Overlay-URL")).toHaveValue("");
      expect(screen.getByLabelText("API-URL")).toBeInTheDocument();
      expect(screen.getByLabelText("API-Key")).toHaveAttribute("type", "password");
      expect(screen.queryByText("Die Zugangsdaten können nur von Super-Admins verwaltet werden.")).not.toBeInTheDocument();
      unmount();
    }
  });

  it("shows a rate-limit explanation when a Topfi connection check is rejected", async () => {
    await setup({ topfiCheckFailure: "rate_limited" });
    fireEvent.click(screen.getByRole("tab", { name: "Topfi" }));
    fireEvent.click(await screen.findByRole("button", { name: "Verbindung prüfen" }));
    expect(await screen.findByText(/Zu viele Prüfungen/u)).toBeInTheDocument();
    expect(document.querySelector("[data-topfi-check-result]")).toHaveAttribute("role", "status");
  });

  it("reports when the Topfi connection check has not refreshed before timeout", async () => {
    await setup();
    fireEvent.click(screen.getByRole("tab", { name: "Topfi" }));
    const check = await screen.findByRole("button", { name: "Verbindung prüfen" });
    vi.useFakeTimers();
    try {
      await act(async () => {
        fireEvent.click(check);
        await vi.advanceTimersByTimeAsync(5_000);
      });

      expect(screen.getByText(/Verbindungsprüfung ist noch nicht abgeschlossen/u)).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it("clears the timeout feedback when a Topfi connection check completes later", async () => {
    const app = await setup();
    fireEvent.click(screen.getByRole("tab", { name: "Topfi" }));
    const check = await screen.findByRole("button", { name: "Verbindung prüfen" });
    vi.useFakeTimers();
    try {
      await act(async () => {
        fireEvent.click(check);
        await vi.advanceTimersByTimeAsync(5_000);
      });
      expect(screen.getByText(/Verbindungsprüfung ist noch nicht abgeschlossen/u)).toBeInTheDocument();

      app.completeTopfiCheck(Date.now() + 1);
      await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });

      expect(screen.getByText("Bereit", { selector: "[data-topfi-status]" })).toBeInTheDocument();
      expect(screen.queryByText(/Verbindungsprüfung ist noch nicht abgeschlossen/u)).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it("preserves a scene placement when saving another Topfi setting", async () => {
    const app = await setup();
    fireEvent.click(screen.getByRole("tab", { name: "Topfi" }));
    const subtitles = await screen.findByLabelText("Untertitel");
    fireEvent.click(subtitles);

    fireEvent.click(screen.getByRole("tab", { name: "Alerts" }));
    fireEvent.click(await screen.findByRole("tab", { name: "Szene" }));
    const topfiX = await screen.findByLabelText("Topfi X %");
    fireEvent.change(topfiX, { target: { value: "50" } });
    await waitFor(() => expect(app.calls.filter((call) => call.path.endsWith("/topfi") && call.method === "PUT")).toHaveLength(1));

    fireEvent.click(screen.getByRole("tab", { name: "Topfi" }));
    const save = screen.getByRole("button", { name: "Speichern" });
    expect(save).toBeEnabled();
    fireEvent.click(save);

    await waitFor(() => expect(app.calls.filter((call) => call.path.endsWith("/topfi") && call.method === "PUT")).toHaveLength(2));
    expect(app.calls.filter((call) => call.path.endsWith("/topfi") && call.method === "PUT")[1]?.body)
      .toEqual({ embed: { subtitles: false } });
    expect(app.latestTopfi.scene_place).toMatchObject({ x: 50 });

    fireEvent.click(screen.getByRole("tab", { name: "Alerts" }));
    fireEvent.click(await screen.findByRole("tab", { name: "Szene" }));
    expect(await screen.findByLabelText("Topfi X %")).toHaveValue(50);
  });

  it("keeps a scene placement when a Topfi draft receives a newer server snapshot", async () => {
    const app = await setup();
    fireEvent.click(screen.getByRole("tab", { name: "Topfi" }));
    fireEvent.click(await screen.findByLabelText("Untertitel"));

    fireEvent.click(screen.getByRole("tab", { name: "Alerts" }));
    fireEvent.click(await screen.findByRole("tab", { name: "Szene" }));
    fireEvent.change(await screen.findByLabelText("Topfi X %"), { target: { value: "50" } });
    await waitFor(() => expect(app.calls.filter((call) => call.path.endsWith("/topfi") && call.method === "PUT")).toHaveLength(1));

    fireEvent.click(screen.getByRole("tab", { name: "Topfi" }));
    fireEvent.click(screen.getByRole("button", { name: "Speichern" }));
    await waitFor(() => expect(app.calls.filter((call) => call.path.endsWith("/topfi") && call.method === "PUT")).toHaveLength(2));

    expect(app.latestTopfi.scene_place).toMatchObject({ x: 50 });
  });

  it("does not restore a locally moved Topfi frame after a newer server move", async () => {
    const app = await setup();
    fireEvent.click(screen.getByRole("tab", { name: "Topfi" }));
    fireEvent.click(await screen.findByLabelText("Untertitel"));

    fireEvent.click(screen.getByRole("tab", { name: "Alerts" }));
    fireEvent.click(await screen.findByRole("tab", { name: "Szene" }));
    fireEvent.change(await screen.findByLabelText("Topfi X %"), { target: { value: "50" } });
    await waitFor(() => expect(app.calls.filter((call) => call.path.endsWith("/topfi") && call.method === "PUT")).toHaveLength(1));

    app.remoteMoveTopfi({ ...app.latestTopfi,
      embed: { x: 1152, foot: 760, size: 450, subtitles: true },
      scene_place: { scene: { w: 1920, h: 1080 }, x: 60, y: 28.7, sw: 23.44 } });
    fireEvent.click(screen.getByRole("tab", { name: "Topfi" }));
    fireEvent.click(screen.getByRole("button", { name: "Speichern" }));
    await waitFor(() => expect(app.calls.filter((call) => call.path.endsWith("/topfi") && call.method === "PUT")).toHaveLength(2));

    expect(app.latestTopfi.scene_place).toMatchObject({ x: 60 });
  });

  it("sends only edited Topfi fields and leaves a concurrently moved scene in place", async () => {
    const app = await setup();
    fireEvent.click(screen.getByRole("tab", { name: "Topfi" }));
    fireEvent.click(await screen.findByLabelText("Untertitel"));

    app.refreshTopfi({ ...app.latestTopfi,
      embed: { x: 960, foot: 818, size: 510, subtitles: true },
      scene_place: { scene: { w: 1920, h: 1080 }, x: 50, y: 28.52, sw: 26.56 } });
    fireEvent.click(screen.getByRole("button", { name: "Speichern" }));

    await waitFor(() => expect(app.calls.filter((call) => call.path.endsWith("/topfi") && call.method === "PUT")).toHaveLength(1));
    const body = app.calls.find((call) => call.path.endsWith("/topfi") && call.method === "PUT")?.body;
    expect(body).toEqual({ embed: { subtitles: false } });
    expect(app.latestTopfi.scene_place).toMatchObject({ x: 50 });
  });

  it("omits scene placement guards when only Topfi subtitles are edited", async () => {
    const app = await setup();
    fireEvent.click(screen.getByRole("tab", { name: "Alerts" }));
    fireEvent.click(await screen.findByRole("tab", { name: "Szene" }));
    fireEvent.change(await screen.findByLabelText("Topfi X %"), { target: { value: "50" } });
    await waitFor(() => expect(app.calls.filter((call) => call.path.endsWith("/topfi") && call.method === "PUT")).toHaveLength(1));

    fireEvent.click(screen.getByRole("tab", { name: "Topfi" }));
    fireEvent.click(await screen.findByLabelText("Untertitel"));
    fireEvent.click(screen.getByRole("button", { name: "Speichern" }));
    await waitFor(() => expect(app.calls.filter((call) => call.path.endsWith("/topfi") && call.method === "PUT")).toHaveLength(2));
    expect(app.calls.filter((call) => call.path.endsWith("/topfi") && call.method === "PUT")[1]?.body)
      .toEqual({ embed: { subtitles: false } });
  });

  it("omits scene placement guards when only the Topfi preview image is edited", async () => {
    const app = await setup();
    fireEvent.click(screen.getByRole("tab", { name: "Alerts" }));
    fireEvent.click(await screen.findByRole("tab", { name: "Szene" }));
    fireEvent.change(await screen.findByLabelText("Topfi X %"), { target: { value: "50" } });
    await waitFor(() => expect(app.calls.filter((call) => call.path.endsWith("/topfi") && call.method === "PUT")).toHaveLength(1));

    fireEvent.click(screen.getByRole("tab", { name: "Topfi" }));
    fireEvent.change(await screen.findByRole("combobox", { name: /Vorschaubild für die Szene/u }), { target: { value: "8" } });
    fireEvent.click(screen.getByRole("button", { name: "Speichern" }));
    await waitFor(() => expect(app.calls.filter((call) => call.path.endsWith("/topfi") && call.method === "PUT")).toHaveLength(2));
    expect(app.calls.filter((call) => call.path.endsWith("/topfi") && call.method === "PUT")[1]?.body)
      .toEqual({ preview_media_id: 8 });
  });

  it("disables Topfi fields while a save is pending and resets to the server response", async () => {
    const app = await setup({ deferTopfiPut: true });
    fireEvent.click(screen.getByRole("tab", { name: "Topfi" }));
    const subtitles = await screen.findByLabelText("Untertitel");
    const enabled = screen.getByRole("checkbox", { name: "Delegation aktiv" });
    await waitFor(() => expect(enabled).toBeEnabled());
    fireEvent.click(subtitles);
    fireEvent.click(screen.getByRole("button", { name: "Speichern" }));
    await waitFor(() => expect(app.calls.filter((call) => call.path.endsWith("/topfi") && call.method === "PUT"))
      .toHaveLength(1));

    expect(enabled).toBeDisabled();
    expect(subtitles).toBeDisabled();
    expect(document.querySelector("select[data-topfi-preview-image]")).toBeDisabled();
    app.remoteMoveTopfi({ ...app.latestTopfi, preview_media_id: 8 });
    expect(screen.getByRole("button", { name: "Speichern" })).toBeDisabled();
    expect(app.calls.filter((call) => call.path.endsWith("/topfi") && call.method === "PUT")).toHaveLength(1);
    app.finishTopfiPut();
    await waitFor(() => expect(enabled).toBeEnabled());
    expect(document.querySelector("select[data-topfi-preview-image]")).toHaveValue("8");
    expect(subtitles).not.toBeChecked();
    expect(screen.getByRole("button", { name: "Speichern" })).toBeDisabled();
    expect(app.calls.filter((call) => call.path.endsWith("/topfi") && call.method === "PUT")).toHaveLength(1);
  });

  it("locks the Topfi fields until the settings are loaded and then saves only the edited field", async () => {
    const app = await setup({ deferTopfi: true, topfi: { enabled: true, preview_media_id: 8, embed: { subtitles: true } } });
    fireEvent.click(screen.getByRole("tab", { name: "Topfi" }));
    // Die anderen Abfragen sind da, nur die Einstellungen fehlen noch.
    await waitFor(() => expect(app.client.getQueryData(keys.topfiStatus("1234"))).toBeDefined());
    await waitFor(() => expect(app.client.getQueryData(keys.media("1234"))).toBeDefined());
    const subtitles = screen.getByLabelText("Untertitel");
    const enabled = screen.getByRole("checkbox", { name: "Delegation aktiv" });
    const image = document.querySelector("select[data-topfi-preview-image]");
    for (const field of [subtitles, enabled, image]) expect(field).toBeDisabled();

    app.finishTopfiLoad();
    await waitFor(() => expect(subtitles).toBeEnabled());
    expect(enabled).toBeChecked();
    expect(image).toHaveValue("8");
    fireEvent.click(subtitles);
    // Die Delegation bleibt an, sonst schaltete das Speichern sie nebenbei aus.
    expect(enabled).toBeChecked();
    fireEvent.click(screen.getByRole("button", { name: "Speichern" }));
    await waitFor(() => expect(app.calls.filter((call) => call.path.endsWith("/topfi") && call.method === "PUT")).toHaveLength(1));

    expect(app.calls.find((call) => call.path.endsWith("/topfi") && call.method === "PUT")?.body)
      .toEqual({ embed: { subtitles: false } });
  });

  it("changes the active tab and saves the chosen standard voice through the settings API", async () => {
    const { calls } = await setup();
    const voiceTab = screen.getByRole("tab", { name: "Stimme" });
    fireEvent.click(voiceTab);
    expect(voiceTab).toHaveAttribute("aria-selected", "true");
    const select = await screen.findByLabelText("Standardstimme");
    fireEvent.change(select, { target: { value: "de-DE-Neural2-A" } });
    const save = screen.getByRole("button", { name: "Speichern" });
    expect(save).toBeEnabled();
    fireEvent.click(save);
    await waitFor(() => expect(calls.some((call) => call.path.endsWith("/voices") && call.method === "PUT")).toBe(true));
    expect(calls.find((call) => call.path.endsWith("/voices") && call.method === "PUT")?.body)
      .toEqual({ voice: "de-DE-Neural2-A" });
  });

  it("loads broadcaster status from the global session route", async () => {
    const { calls } = await setup();
    await screen.findByText("Autorisierung");
    await waitFor(() => expect(calls.some((call) => call.path === "/auth/me")).toBe(true));
    expect(calls.some((call) => call.path === "/api/c/1234/auth/me")).toBe(false);
    await waitFor(() => expect(calls.filter((call) => call.path.endsWith("/subscriptions"))).toHaveLength(1));
    expect(calls.filter((call) => call.path === "/api/c/1234/status")).toHaveLength(1);
  });

  it("shows the EventSub result toast once and removes its query parameter", async () => {
    vi.setSystemTime(Date.UTC(2026, 10, 30, 9, 15));
    const replaceState = vi.spyOn(window.history, "replaceState");
    const { calls } = await setup({ path: "/settings/1234?eventsub=partial&keep=1",
      subscriptions: { subscriptions: { ids: [] }, sync: { status: "partial", updatedAt: Date.now() } } });
    expect(await screen.findByText(/einige EventSub-Abos/)).toBeInTheDocument();
    expect(calls.filter((call) => call.path === "/api/c/1234/subscriptions")).toHaveLength(1);
    expect(calls.filter((call) => call.path === "/auth/me")).toHaveLength(1);
    expect(document.querySelector("[data-toast]")).toHaveAttribute("data-kind", "error");
    expect(document.querySelector("[data-toast]")).toHaveAttribute("aria-live", "assertive");
    expect(replaceState).toHaveBeenCalledWith(null, "", "/settings/1234?keep=1");
    expect(window.location.search).toBe("?keep=1");
  });

  it.each([
    { name: "stored status does not match", status: "partial", age: "current", oauth: "authorized" },
    { name: "stored status is older than ten minutes", status: "ok", age: "stale",
      oauth: "authorized" },
    { name: "channel is not authorized", status: "ok", age: "current", oauth: "not_authorized" }
  ])("silently drops an EventSub result when $name", async ({ status, age, oauth }) => {
    vi.setSystemTime(Date.UTC(2026, 10, 30, 9, 15));
    const updatedAt = age === "stale" ? Date.now() - 10 * 60 * 1000 - 1 : Date.now();
    const replaceState = vi.spyOn(window.history, "replaceState");
    await setup({ path: "/settings/1234?eventsub=ok&keep=1",
      subscriptions: { subscriptions: { ids: [] }, sync: { status, updatedAt } },
      me: { channels: [{ channel_id: "1234", oauth: { status: oauth } }] } });

    expect(document.querySelector("[data-toast]")).toHaveAttribute("hidden");
    expect(replaceState).toHaveBeenCalledWith(null, "", "/settings/1234?keep=1");
    expect(window.location.search).toBe("?keep=1");
  });

  it("maps the reconcile failure result to the stored failed sync status", async () => {
    vi.setSystemTime(Date.UTC(2026, 10, 30, 9, 15));
    await setup({ path: "/settings/1234?eventsub=reconcile_failed",
      subscriptions: { subscriptions: { ids: [] }, sync: { status: "failed", updatedAt: Date.now() } } });
    expect(await screen.findByText(/Abos konnten nicht abgeglichen werden/)).toBeInTheDocument();
  });

  it("ignores unknown EventSub result values", async () => {
    await setup({ path: "/settings/1234?eventsub=unknown" });
    await screen.findByRole("tab", { name: "Verbindung und Status" });
    expect(window.location.search).toBe("?eventsub=unknown");
    expect(document.querySelector("[data-toast]")).toHaveAttribute("hidden");
  });

  it("renders each manager role as a localized chip", async () => {
    await setup({ members: [
      { userId: "owner-id", login: "fixture_channel", role: "owner" },
      { userId: "manager-id", login: "helper", role: "manager" }
    ] });
    expect(await screen.findByText("@fixture_channel")).toBeInTheDocument();
    expect(screen.getByText("Besitzer")).toBeInTheDocument();
    expect(screen.getByText("@helper")).toBeInTheDocument();
    expect(screen.getAllByText("Manager")).toHaveLength(2);
  });

  it("reports EventSub reconciliation independently and leaves unknown overlay socket status unclaimed", async () => {
    await setup({ status: { configured: { chat: false }, unconfigured: ["chat"] },
      subscriptions: { subscriptions: { ids: [] }, sync: { status: "ok" } } });
    expect(await screen.findByText("Aktuell")).toBeInTheDocument();
    expect(await screen.findByText("Overlay-Status nicht verfügbar")).toHaveAttribute("data-state", "muted");
  });

  it("renders overlay socket count, queue size, and the latest alert type and time", async () => {
    vi.setSystemTime(Date.UTC(2026, 10, 30, 12, 0));
    await setup({ status: { configured: {}, unconfigured: [], overlay_socket: { connected: true, count: 2, ready: true }, queue_size: 3,
      last_alert: { at: Date.UTC(2026, 10, 30, 9, 15), type: "channel.follow" } } });
    expect(await screen.findByText("Overlay verbunden · 2")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("tab", { name: "Verbindung und Status" }));
    expect(await screen.findByText("3")).toBeInTheDocument();
    expect(screen.getByText(/Neuer Follower · 09:15/)).toBeInTheDocument();
  });

  it("explains an outdated overlay at the overlay line, and only then", async () => {
    const hint = "Die Overlay-Seite in OBS ist älter als der Zuschnitt. Lade die Browserquelle in OBS neu, bis dahin laufen zugeschnittene Videos in voller Länge.";
    await setup({ status: { configured: {}, unconfigured: [], queue_size: 0,
      overlay_socket: { connected: true, count: 1, ready: true, trim_outdated: true } },
    links: { links: { overlay: "https://alertwerk.test/o?signed=o" } } });
    fireEvent.click(screen.getByRole("tab", { name: "Verbindung und Status" }));
    const overlayInput = await screen.findByLabelText("Overlay-Browserquellen-URL");
    expect(await screen.findByText(hint)).toBeInTheDocument();
    expect(overlayInput.closest(".connection-source-line")?.nextElementSibling).toHaveTextContent(hint);
  });

  it.each([
    ["only the order", false],
    ["both reasons", true]
  ])("explains a page without the order after the voice: %s", async (_name, trim) => {
    const order = "Die Overlay-Seite in OBS kennt den Ablauf nach der Sprachausgabe noch nicht. Lade die Browserquelle in OBS neu, bis dahin starten alle Ebenen mit dem Alert.";
    await setup({ status: { configured: {}, unconfigured: [], queue_size: 0,
      overlay_socket: { connected: true, count: 1, ready: true, trim_outdated: trim, order_outdated: true } },
    links: { links: { overlay: "https://alertwerk.test/o?signed=o" } } });
    fireEvent.click(screen.getByRole("tab", { name: "Verbindung und Status" }));
    const overlayInput = await screen.findByLabelText("Overlay-Browserquellen-URL");
    expect(await screen.findByText(order)).toBeInTheDocument();
    expect(screen.queryAllByText(/älter als der Zuschnitt/)).toHaveLength(trim ? 1 : 0);
    expect(overlayInput.closest(".connection-source-line")?.nextElementSibling).toHaveAttribute("data-overlay-outdated");
  });

  it("shows no outdated hint for an older worker or an up-to-date overlay", async () => {
    await setup({ status: { configured: {}, unconfigured: [], queue_size: 0,
      overlay_socket: { connected: true, count: 1, ready: true } },
    links: { links: { overlay: "https://alertwerk.test/o?signed=o" } } });
    fireEvent.click(screen.getByRole("tab", { name: "Verbindung und Status" }));
    await screen.findByLabelText("Overlay-Browserquellen-URL");
    expect(screen.queryByText(/älter als der Zuschnitt/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Ablauf nach der Sprachausgabe/)).not.toBeInTheDocument();
  });

  it("shows Goal and Overlay browser-source URLs without a separate Topfi source", async () => {
    const { calls } = await setup({ links: { links: {
      overlay: "https://alertwerk.test/o?signed=o", stage: "https://alertwerk.test/stage?signed=s",
      goal: "https://alertwerk.test/goal?signed=g"
    } } });
    const writeText = vi.fn(async () => undefined);
    clipboardDescriptor = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    expect(await screen.findByLabelText("Overlay-Browserquellen-URL")).toHaveValue("https://alertwerk.test/o?signed=o");
    expect(screen.getByLabelText("Goal-Browserquellen-URL")).toHaveValue("https://alertwerk.test/goal?signed=g");
    expect(screen.queryByLabelText("Stage-Browserquellen-URL")).not.toBeInTheDocument();
    expect(document.querySelector("[data-copy-stage-url]")).not.toBeInTheDocument();
    expect(calls.some((call) => call.path.endsWith("/links"))).toBe(true);
    fireEvent.click(document.querySelector("[data-copy-connection-overlay-url]")!);
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("https://alertwerk.test/o?signed=o"));
  });

  it("reports a rejected fallback copy of a browser-source URL as an error", async () => {
    await setup({ links: { links: { overlay: "https://alertwerk.test/o?signed=o" } } });
    clipboardDescriptor = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    Object.defineProperty(navigator, "clipboard", { value: undefined, configurable: true });
    const execCommandDescriptor = Object.getOwnPropertyDescriptor(document, "execCommand");
    const execCommand = vi.fn(() => false);
    Object.defineProperty(document, "execCommand", { value: execCommand, configurable: true });
    try {
      await screen.findByLabelText("Overlay-Browserquellen-URL");
      fireEvent.click(document.querySelector("[data-copy-connection-overlay-url]")!);
      await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("Die URL konnte nicht kopiert werden."));
      expect(execCommand).toHaveBeenCalledWith("copy");
      expect(screen.queryByText("Overlay-Browserquellen-URL kopiert.")).not.toBeInTheDocument();
      expect(document.querySelector("textarea[readonly]")).toBeNull();
    } finally {
      if (execCommandDescriptor) Object.defineProperty(document, "execCommand", execCommandDescriptor);
      else Reflect.deleteProperty(document, "execCommand");
    }
  });
});

describe("Stimme: Vorhören in der Spalte", () => {
  const find = (selector: string) => document.querySelector<HTMLElement>(selector)!;
  const preview = () => find("[data-voice-preview]") as HTMLButtonElement;
  const sentence = () => find("[data-voice-text]") as HTMLInputElement;
  const audio = () => find("[data-voice-audio]") as HTMLAudioElement;
  const openVoice = () => fireEvent.click(screen.getByRole("tab", { name: "Stimme" }));
  const chooseVoice = (voice: string) => fireEvent.change(screen.getByLabelText("Standardstimme"), { target: { value: voice } });
  const previewCalls = (app: { calls: Array<{ path: string }> }) => app.calls.filter((call) => call.path.endsWith("/voices/preview"));
  const toastHidden = () => expect(document.querySelector("[data-toast]")).toHaveAttribute("hidden");
  let play: ReturnType<typeof vi.spyOn>;
  let pause: ReturnType<typeof vi.spyOn>;
  let finishPlay: (error?: Error) => void;

  beforeEach(() => {
    play = vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(async () => undefined);
    pause = vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => undefined);
    finishPlay = () => undefined;
  });

  /** `play()` bleibt offen, bis der Test es beendet, wie bei einer Quelle, die noch lädt. */
  const holdPlay = () => play.mockImplementation(() => new Promise<void>((resolve, reject) => {
    finishPlay = (error) => { if (error) reject(error); else resolve(); };
  }));

  it("keeps the test sentence and the play button only in the column", async () => {
    await setup();
    openVoice();
    expect(find("[data-panel=voice] [data-voice-text]")).toBeNull();
    expect(find("[data-panel=voice] [data-voice-preview]")).toBeNull();
    expect(find("[data-aside-slot=voice] [data-voice-text]")).toBe(sentence());
    expect(preview()).toHaveTextContent("Vorhören");
  });

  it("plays the unsaved voice from the column", async () => {
    const app = await setup();
    openVoice();
    const select = await screen.findByLabelText("Standardstimme");
    await waitFor(() => expect(select).toHaveValue("de-DE-Neural2-B"));
    expect(find("[data-voice-unsaved]")).toBeNull();
    chooseVoice("de-DE-Neural2-A");
    expect(find("[data-voice-unsaved]")).toHaveTextContent("Ungespeicherte Stimme");
    fireEvent.change(sentence(), { target: { value: "Ein anderer Satz." } });
    fireEvent.click(preview());

    await waitFor(() => expect(preview()).toHaveTextContent("Anhalten"));
    expect(previewCalls(app)).toHaveLength(1);
    expect(previewCalls(app)[0]).toMatchObject({ method: "POST", body: { text: "Ein anderer Satz.", voice: "de-DE-Neural2-A" } });
    expect(play).toHaveBeenCalledTimes(1);
    expect(audio().getAttribute("src")).toBe("/audio/sample.mp3");
  });

  it("does not mark the draft dirty when the sentence changes", async () => {
    await setup();
    openVoice();
    await screen.findByLabelText("Standardstimme");
    fireEvent.change(sentence(), { target: { value: "Noch ein Satz." } });
    expect(hasDirtyDrafts(getDraftSnapshot())).toBe(false);
    expect(screen.getByRole("button", { name: "Speichern" })).toBeDisabled();
  });

  it("disables the play button for an empty sentence", async () => {
    await setup();
    openVoice();
    fireEvent.change(sentence(), { target: { value: "  " } });
    expect(preview()).toBeDisabled();
    fireEvent.change(sentence(), { target: { value: "Hallo" } });
    expect(preview()).toBeEnabled();
  });

  it("keeps the sentence and stops the sample on discard", async () => {
    await setup();
    openVoice();
    await screen.findByLabelText("Standardstimme");
    chooseVoice("de-DE-Neural2-A");
    fireEvent.change(sentence(), { target: { value: "Mein Satz." } });
    fireEvent.click(preview());
    await waitFor(() => expect(preview()).toHaveTextContent("Anhalten"));

    fireEvent.click(screen.getByRole("button", { name: "Verwerfen" }));

    expect(screen.getByLabelText("Standardstimme")).toHaveValue("de-DE-Neural2-B");
    expect(pause).toHaveBeenCalled();
    expect(preview()).toHaveTextContent("Vorhören");
    expect(sentence()).toHaveValue("Mein Satz.");
  });

  it("leaves a running sample alone when saving", async () => {
    const app = await setup();
    openVoice();
    await screen.findByLabelText("Standardstimme");
    chooseVoice("de-DE-Neural2-A");
    fireEvent.click(preview());
    await waitFor(() => expect(preview()).toHaveTextContent("Anhalten"));
    pause.mockClear();

    fireEvent.click(screen.getByRole("button", { name: "Speichern" }));
    await waitFor(() => expect(app.calls.some((call) => call.path.endsWith("/voices") && call.method === "PUT")).toBe(true));
    await waitFor(() => expect(screen.getByRole("button", { name: "Speichern" })).toBeDisabled());

    expect(pause).not.toHaveBeenCalled();
    expect(preview()).toHaveTextContent("Anhalten");
  });

  it.each([
    ["a changed voice", () => chooseVoice("de-DE-Neural2-C")],
    ["a discard", () => fireEvent.click(screen.getByRole("button", { name: "Verwerfen" }))],
    ["leaving the section", () => fireEvent.click(screen.getByRole("tab", { name: "Regeln" }))]
  ])("drops a late sample after %s", async (_name, act) => {
    const app = await setup({ deferVoicePreview: true });
    openVoice();
    await screen.findByLabelText("Standardstimme");
    chooseVoice("de-DE-Neural2-A");
    fireEvent.click(preview());
    await waitFor(() => expect(preview()).toHaveAttribute("aria-busy", "true"));

    act();
    openVoice();
    expect(preview()).toHaveAttribute("aria-busy", "false");
    app.finishVoicePreview();
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(play).not.toHaveBeenCalled();
    expect(preview()).toHaveTextContent("Vorhören");
    expect(preview()).toHaveAttribute("aria-busy", "false");
    toastHidden();
  });

  it.each([
    ["finishes", () => finishPlay()],
    ["is aborted", () => finishPlay(new DOMException("The play() request was interrupted", "AbortError"))]
  ])("stops a sample that was invalidated while play was pending and play() %s", async (_name, end) => {
    await setup();
    openVoice();
    await screen.findByLabelText("Standardstimme");
    holdPlay();
    chooseVoice("de-DE-Neural2-A");
    fireEvent.click(preview());
    await waitFor(() => expect(play).toHaveBeenCalledTimes(1));

    chooseVoice("de-DE-Neural2-B");
    expect(pause).toHaveBeenCalled();
    expect(preview()).toHaveTextContent("Vorhören");
    expect(preview()).toHaveAttribute("aria-busy", "false");

    await act(async () => { end(); await new Promise((resolve) => setTimeout(resolve, 0)); });
    expect(preview()).toHaveTextContent("Vorhören");
    expect(preview()).toHaveAttribute("aria-busy", "false");
    expect(screen.queryByRole("alert")).toBeNull();
    toastHidden();
  });

  it("does not let an old sample reset a new one", async () => {
    const app = await setup({ deferVoicePreview: true });
    openVoice();
    await screen.findByLabelText("Standardstimme");
    chooseVoice("de-DE-Neural2-A");
    fireEvent.click(preview());
    await waitFor(() => expect(previewCalls(app)).toHaveLength(1));
    chooseVoice("de-DE-Neural2-C");
    fireEvent.click(preview());
    await waitFor(() => expect(previewCalls(app)).toHaveLength(2));
    expect(preview()).toHaveAttribute("aria-busy", "true");

    app.finishVoicePreview();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(preview()).toHaveAttribute("aria-busy", "true");
    expect(play).not.toHaveBeenCalled();

    app.finishVoicePreview();
    await waitFor(() => expect(preview()).toHaveTextContent("Anhalten"));
    expect(play).toHaveBeenCalledTimes(1);
  });

  it("ignores a second click while a sample loads", async () => {
    const app = await setup({ deferVoicePreview: true });
    openVoice();
    fireEvent.click(preview());
    await waitFor(() => expect(preview()).toHaveAttribute("aria-busy", "true"));
    expect(preview()).toHaveAttribute("aria-disabled", "true");
    expect(preview()).not.toBeDisabled();
    fireEvent.click(preview());
    expect(previewCalls(app)).toHaveLength(1);
  });

  it("keeps focus on the play button", async () => {
    const app = await setup({ deferVoicePreview: true });
    openVoice();
    preview().focus();
    fireEvent.click(preview());
    await waitFor(() => expect(preview()).toHaveAttribute("aria-busy", "true"));
    expect(preview()).toHaveFocus();
    app.finishVoicePreview();
    await waitFor(() => expect(preview()).toHaveTextContent("Anhalten"));
    expect(preview()).toHaveFocus();
    fireEvent(audio(), new Event("ended"));
    await waitFor(() => expect(preview()).toHaveTextContent("Vorhören"));
    expect(preview()).toHaveFocus();
  });

  it("keeps focus on the play button after an error", async () => {
    await setup({ voicePreviewFailure: "voice_policy_rejected" });
    openVoice();
    preview().focus();
    fireEvent.click(preview());
    expect(await screen.findByRole("alert")).toHaveTextContent("Der Testsatz wurde von der Text-Richtlinie abgelehnt.");
    expect(preview()).toHaveFocus();
    expect(preview()).toHaveAttribute("aria-busy", "false");
  });

  it("lets a running sample be stopped after the sentence was cleared", async () => {
    await setup();
    openVoice();
    fireEvent.click(preview());
    await waitFor(() => expect(preview()).toHaveTextContent("Anhalten"));
    fireEvent.change(sentence(), { target: { value: "" } });
    expect(preview()).not.toBeDisabled();
    pause.mockClear();
    fireEvent.click(preview());
    expect(pause).toHaveBeenCalled();
    expect(preview()).toHaveTextContent("Vorhören");
    expect(preview()).toBeDisabled();
  });

  it("keeps a loading sample from stopping on a cleared sentence without losing focus", async () => {
    const app = await setup({ deferVoicePreview: true });
    openVoice();
    preview().focus();
    fireEvent.click(preview());
    await waitFor(() => expect(preview()).toHaveAttribute("aria-busy", "true"));
    fireEvent.change(sentence(), { target: { value: "" } });
    expect(preview()).toHaveFocus();
    fireEvent.click(preview());
    expect(previewCalls(app)).toHaveLength(1);
  });

  it("stops the sample when leaving the section", async () => {
    await setup();
    openVoice();
    fireEvent.change(sentence(), { target: { value: "Bleibt stehen." } });
    fireEvent.click(preview());
    await waitFor(() => expect(preview()).toHaveTextContent("Anhalten"));

    fireEvent.click(screen.getByRole("tab", { name: "Regeln" }));
    expect(pause).toHaveBeenCalled();
    openVoice();
    expect(preview()).toHaveTextContent("Vorhören");
    expect(sentence()).toHaveValue("Bleibt stehen.");
  });
});

describe("Verbindung: OBS-Hilfe und Status", () => {
  const openConnection = () => fireEvent.click(screen.getByRole("tab", { name: "Verbindung und Status" }));
  const help = () => document.querySelector<HTMLElement>("[data-obs-help]")!;
  const config = (box: Record<string, unknown>) => ({ config: { alert_box: box }, block_terms: [], revision: 1 });

  it.each([
    ["a 16:9 scene", { preset: "16:9", w: 1920, h: 1080 }, "Breite 1920 und Höhe 1080 eintragen."],
    ["a portrait scene", { preset: "9:16", w: 1080, h: 1920 }, "Breite 1080 und Höhe 1920 eintragen."],
    ["a custom size", { preset: "custom", w: 1000, h: 500 }, "Breite 1000 und Höhe 500 eintragen."]
  ])("shows the OBS size for %s", async (_name, box, text) => {
    await setup({ config: config(box) });
    openConnection();
    await waitFor(() => expect(help()).toHaveTextContent(text));
    expect(help()).toHaveTextContent("In OBS unter Quellen eine Browserquelle hinzufügen.");
  });

  it("points to the scene when the size is not known", async () => {
    await setup({ config: { config: {}, block_terms: [], revision: 1 } });
    openConnection();
    await waitFor(() => expect(help()).toHaveTextContent("Die Größe steht in der Szene."));
  });

  it("points to the URL field instead of repeating it", async () => {
    const url = "https://alertwerk.test/o?signed=o";
    await setup({ links: { links: { overlay: url, goal: "https://alertwerk.test/goal?signed=g" } } });
    openConnection();
    await screen.findByLabelText("Overlay-Browserquellen-URL");
    expect(screen.getAllByDisplayValue(url)).toHaveLength(1);
    expect(document.body.textContent).not.toContain(url);
    expect(help().querySelector("input")).toBeNull();

    const link = await within(help()).findByRole("button", { name: "Overlay-Browserquelle" });
    expect(help()).toHaveTextContent("Die URL aus dem Feld „Overlay-Browserquelle“ auf dieser Seite einfügen.");
    fireEvent.click(link);
    expect(document.querySelector("[data-copy-connection-overlay-url]")).toHaveFocus();
  });

  it("explains the missing URL of invited channels", async () => {
    await setup();
    openConnection();
    await waitFor(() => expect(help()).toHaveTextContent("Die URL erscheint hier nach der Freischaltung."));
    expect(within(help()).queryByRole("button")).toBeNull();
  });

  it("does not promise the URL when loading it failed", async () => {
    await setup({ linksFailure: true });
    openConnection();
    await waitFor(() => expect(help()).toHaveTextContent("Die URL konnte nicht geladen werden."));
    expect(help()).not.toHaveTextContent("nach der Freischaltung");
  });

  it("keeps the link to the URL field when only a later reload failed", async () => {
    const options = { links: { links: { overlay: "https://example.test/o/1" } }, linksFailure: false };
    const view = await setup(options);
    openConnection();
    await waitFor(() => expect(within(help()).getByRole("button", { name: "Overlay-Browserquelle" })).toBeVisible());
    options.linksFailure = true;
    await view.client.refetchQueries({ queryKey: keys.links("1234"), exact: true });
    await waitFor(() => expect(view.client.getQueryState(keys.links("1234"))?.status).toBe("error"), { timeout: 5000 });
    expect(help()).not.toHaveTextContent("konnte nicht geladen werden");
    expect(within(help()).getByRole("button", { name: "Overlay-Browserquelle" })).toBeVisible();
  });

  it("shows the EventSub count only in the Twitch card", async () => {
    await setup({ subscriptions: { subscriptions: { ids: ["a", "b", "c"] } } });
    openConnection();
    const details = await screen.findByText("EventSub-Abos");
    expect(details.parentElement).toHaveTextContent(/3 \/ \d+/u);
    const column = document.querySelector<HTMLElement>("[data-settings-aside]")!;
    expect(column).not.toHaveTextContent("EventSub");
    expect(document.querySelector("[data-aside-eventsub]")).toBeNull();
    expect(screen.getAllByText(/^3 \/ \d+$/u)).toHaveLength(1);
  });

  it("keeps the preview out of the connection column", async () => {
    await setup();
    openConnection();
    const headings = [...document.querySelectorAll("[data-settings-aside] h2")].filter((heading) => !heading.closest("[hidden]"))
      .map((heading) => heading.textContent);
    expect(headings).toEqual(["OBS einrichten", "Testen", "Status"]);
  });

  it("edits the queue and chat limits through the page save bar", async () => {
    const { calls } = await setup({ config: { config: { queue_max: 30 }, block_terms: [], revision: 4 } });
    fireEvent.click(screen.getByRole("tab", { name: "Verbindung und Status" }));
    const queue = await screen.findByRole("spinbutton", { name: /Warteschlange/u });
    const chat = screen.getByRole("spinbutton", { name: /Chat-Regeln/u });
    await waitFor(() => expect(queue).toBeEnabled());
    expect(queue).toHaveValue(30);
    expect(chat).toHaveValue(10);
    const save = screen.getByRole("button", { name: "Speichern" });
    expect(save).toBeDisabled();

    fireEvent.change(chat, { target: { value: "25" } });
    expect(save).toBeEnabled();
    fireEvent.click(save);
    await waitFor(() => expect(calls.some((call) => call.path.endsWith("/config") && call.method === "PUT")).toBe(true));
    expect(calls.find((call) => call.path.endsWith("/config") && call.method === "PUT")?.body)
      .toEqual({ expected_revision: 4, chat_global_cap_per_min: 25 });
  });

  it("blocks saving out-of-range limits and explains it in the fixed hint line", async () => {
    await setup({ config: { config: {}, block_terms: [], revision: 2 } });
    fireEvent.click(screen.getByRole("tab", { name: "Verbindung und Status" }));
    const queue = await screen.findByRole("spinbutton", { name: /Warteschlange/u });
    await waitFor(() => expect(queue).toBeEnabled());
    const hint = document.getElementById("queue-max-help")!;
    const save = screen.getByRole("button", { name: "Speichern" });
    for (const bad of ["0", "101", "2.5", ""]) {
      fireEvent.change(queue, { target: { value: bad } });
      expect(queue, bad).toHaveAttribute("aria-invalid", "true");
      expect(hint).toHaveTextContent("Nur ganze Zahlen von 1 bis 100.");
      expect(save, bad).toBeDisabled();
    }
    fireEvent.change(queue, { target: { value: "100" } });
    expect(queue).toHaveAttribute("aria-invalid", "false");
    expect(save).toBeEnabled();
  });
});
