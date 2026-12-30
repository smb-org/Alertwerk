import { openView, viewLink, openScene } from "./navigation";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { keys } from "../../src/dashboard/data/keys";
import { getDraftSnapshot, hasDirtyDrafts } from "../../src/dashboard/shell/drafts";
import { releasePendingSettingsResponses, setup } from "./settings-test-utils";
import { resizeTo, stubMatchMedia } from "./test-utils";

type App = Awaited<ReturnType<typeof setup>>;

const at = Date.UTC(2026, 10, 30, 14, 32);
const readyLast = { at, ready: true, reason: null, busy: false, budget: { available: true } };
const status = (patch: Record<string, unknown> = {}) => ({ configured: true, enabled: true, ready: true, checking: false,
  last: readyLast, last_delegation: null, ...patch });
const delegation = (outcome: string) => ({ seq: 41, at, type: "channel.raid", outcome });

const find = (selector: string) => document.querySelector<HTMLElement>(selector);
const page = () => find('[data-panel="topfi"]')!;
const card = () => find("[data-topfi-delegation]")!;
const checkButton = () => find("[data-topfi-check]") as HTMLButtonElement;
const checkResult = () => find("[data-topfi-check-result]")!;
const chip = () => find("[data-topfi-status]")!;
const hint = () => find("[data-topfi-hint]")!;
const openTopfi = () => openView("Topfi");
const statusCalls = (app: App) => app.calls.filter((call) => call.path.endsWith("/topfi/status")).length;
const puts = (app: App) => app.calls.filter((call) => call.path.endsWith("/topfi") && call.method === "PUT");
const refetchStatus = (app: App) => act(() => app.client.refetchQueries({ queryKey: keys.topfiStatus("1234") }));

beforeEach(() => {
  stubMatchMedia();
  vi.setSystemTime(Date.UTC(2026, 10, 30, 15, 0));
});

afterEach(() => {
  cleanup();
  releasePendingSettingsResponses();
  resizeTo(1440);
  vi.useRealTimers();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(document, "visibilityState");
});

describe("Topfi-Seite", () => {
  it("sends only subtitles from embed", async () => {
    const app = await setup();
    openTopfi();
    for (const label of ["Widget-X", "Widget-Fuß", "Widget-Größe"]) expect(screen.queryByLabelText(label)).toBeNull();
    expect(find("[data-panel=topfi] input[type=number]")).toBeNull();
    fireEvent.click(screen.getByLabelText("Untertitel"));
    fireEvent.click(screen.getByRole("button", { name: "Speichern" }));
    await waitFor(() => expect(puts(app)).toHaveLength(1));
    expect(puts(app)[0]?.body).toEqual({ embed: { subtitles: false } });
  });

  it("stays clean when the scene moves Topfi", async () => {
    const app = await setup();
    openTopfi();
    fireEvent.click(screen.getByLabelText("Untertitel"));
    expect(hasDirtyDrafts(getDraftSnapshot())).toBe(true);

    await act(async () => {
      app.refreshTopfi({ ...app.latestTopfi, embed: { x: 960, foot: 818, size: 510, subtitles: true },
        scene_place: { scene: { w: 1920, h: 1080 }, x: 50, y: 28.52, sw: 26.56 } });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    fireEvent.click(screen.getByLabelText("Untertitel"));

    expect(hasDirtyDrafts(getDraftSnapshot())).toBe(false);
    expect(screen.getByRole("button", { name: "Speichern" })).toBeDisabled();
  });

  it("shows an unconfigured Topfi as before", async () => {
    const app = await setup({ topfiNotConfigured: true });
    await waitFor(() => expect(chip()).toHaveTextContent("Nicht eingerichtet"));
    expect(chip()).toHaveAttribute("data-state", "muted");
    expect(find("[data-topfi-tile] .topfi-tile-hint")).toHaveTextContent("Topfi ist nicht eingerichtet");
    expect(app.client.getQueryState(keys.topfiStatus("1234"))).toMatchObject({ status: "success", data: { configured: false } });

    openTopfi();
    expect(screen.getByRole("checkbox", { name: "Delegation aktiv" })).toBeDisabled();
    expect(checkButton()).toBeDisabled();
    expect(checkResult()).toHaveTextContent("Zuerst die Zugangsdaten speichern.");
  });

  it("keeps the failed chip while later requests run without any answer", async () => {
    const options = { topfiStatusFailure: true, deferTopfiStatus: false };
    const app = await setup(options);
    await waitFor(() => expect(chip()).toHaveTextContent("Status nicht abrufbar"));
    const before = statusCalls(app);
    options.deferTopfiStatus = true;
    openTopfi();
    await waitFor(() => expect(statusCalls(app)).toBe(before + 1));
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(app.client.getQueryState(keys.topfiStatus("1234"))).toMatchObject({ status: "pending", fetchStatus: "fetching" });
    expect(chip()).toHaveTextContent("Status nicht abrufbar");
    expect(card()).toHaveTextContent("Nicht verfügbar.");
  });

  it("names an unknown status under the switch instead of claiming missing credentials", async () => {
    await setup({ topfiStatusFailure: true });
    openTopfi();
    await waitFor(() => expect(chip()).toHaveTextContent("Status nicht abrufbar"));
    expect(hint()).toHaveTextContent("Status nicht abrufbar. Ob Zugangsdaten gespeichert sind, ist unbekannt.");
    expect(hint()).not.toHaveTextContent("benötigt");
    expect(screen.getByRole("checkbox", { name: "Delegation aktiv" })).toBeDisabled();
  });

  it("keeps the hints of known states and reserves the room of the longest one", async () => {
    await setup({ topfiNotConfigured: true });
    openTopfi();
    await waitFor(() => expect(chip()).toHaveTextContent("Nicht eingerichtet"));
    expect(hint()).toHaveTextContent("Zugangsdaten werden für die Delegation benötigt.");
    cleanup();

    await setup();
    openTopfi();
    await waitFor(() => expect(chip()).toHaveTextContent("Bereit"));
    expect(hint()).toHaveTextContent("Topfi läuft im Alert-Overlay. Eine zusätzliche OBS-Quelle ist nicht erforderlich.");
    // Der Platz kommt vom längsten Text, nicht von einer festen Höhe: Er steht als Reserve im Rahmen.
    expect(hint().parentElement).toHaveAttribute("data-reserve", hint().textContent);
  });

  it("names the page preview in the hint under the preview image", async () => {
    await setup();
    openTopfi();
    expect(find(".topfi-preview-image-setting small")).toHaveTextContent("hier");
    expect(find(".topfi-preview-image-setting small")).toHaveTextContent("Szeneneditor");
  });
});

describe("Topfi-Zugangsdaten", () => {
  const values = { "Overlay-URL": "https://topfi.example/widget#key=overlay", "API-URL": "https://topfi.example",
    "API-Key": "fixture-api-key" };
  const fill = () => {
    for (const [label, value] of Object.entries(values)) fireEvent.change(screen.getByLabelText(label), { target: { value } });
  };
  const expectFilled = () => {
    for (const [label, value] of Object.entries(values)) expect(screen.getByLabelText(label)).toHaveValue(value);
  };
  const save = () => {
    const button = screen.getByRole("button", { name: "Zugangsdaten speichern" });
    button.focus();
    fireEvent.click(button);
    return button;
  };

  it.each([
    ["topfi_origin_not_allowed", "Diese Adresse ist für Topfi nicht freigegeben."],
    ["invalid_topfi_secret", "Die Zugangsdaten sind unvollständig oder ungültig."],
    ["forbidden", "Zugangsdaten konnten nicht gespeichert werden: Du darfst diese Änderung nicht vornehmen."]
  ])("keeps the secrets after the error %s and shows it as a toast", async (code, text) => {
    await setup({ topfiSecretsFailure: code });
    openTopfi();
    fill();
    const button = save();
    expect(await screen.findByRole("alert")).toHaveTextContent(text);
    expect(screen.getByRole("alert").textContent).not.toContain(values["API-Key"]);
    expectFilled();
    await waitFor(() => expect(button).toBeEnabled());
    expect(button).toHaveFocus();
  });

  it("clears the secrets after saving", async () => {
    const app = await setup({ deferTopfiSecrets: true });
    openTopfi();
    await waitFor(() => expect(checkButton()).toBeEnabled());
    expect(find("[data-topfi-secrets]")).toHaveTextContent(
      "Wird sofort und verschlüsselt gespeichert. Gespeicherte Werte sind nicht auslesbar.");
    fill();
    const button = save();
    expect(button).toBeDisabled();
    expect(button).toHaveTextContent("Wird gespeichert …");
    for (const label of Object.keys(values)) expect(screen.getByLabelText(label)).toBeDisabled();

    const before = statusCalls(app);
    app.finishTopfiSecrets();
    expect(await screen.findByText("Zugangsdaten gespeichert.")).toBeInTheDocument();
    for (const label of Object.keys(values)) {
      expect(screen.getByLabelText(label)).toHaveValue("");
      expect(screen.getByLabelText(label)).toBeEnabled();
    }
    expect(screen.getByRole("heading", { name: "Zugangsdaten" })).toHaveFocus();
    await waitFor(() => expect(statusCalls(app)).toBeGreaterThan(before));
    await waitFor(() => expect(checkResult()).toHaveTextContent("Noch nicht geprüft."));
  });

  it("does not pull the focus back after the user moved on", async () => {
    const app = await setup({ deferTopfiSecrets: true });
    openTopfi();
    fill();
    save();
    screen.getByLabelText("Untertitel").focus();
    app.finishTopfiSecrets();
    expect(await screen.findByText("Zugangsdaten gespeichert.")).toBeInTheDocument();
    expect(screen.getByLabelText("Untertitel")).toHaveFocus();
  });

  it("reports the saved secrets even when the status cannot be loaded", async () => {
    const app = await setup();
    openTopfi();
    fill();
    app.failTopfiStatus(true);
    save();
    expect(await screen.findByText("Zugangsdaten gespeichert.")).toBeInTheDocument();
    await waitFor(() => expect(chip()).toHaveTextContent("Status nicht abrufbar"));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("discarding keeps typed secrets", async () => {
    await setup();
    openTopfi();
    fill();
    expect(hasDirtyDrafts(getDraftSnapshot())).toBe(false);
    fireEvent.click(screen.getByLabelText("Untertitel"));
    fireEvent.click(screen.getByRole("button", { name: "Verwerfen" }));
    expect(screen.getByLabelText("Untertitel")).toBeChecked();
    expectFilled();
  });
});

describe("Topfi-Zugangsdaten entfernen", () => {
  const on = { enabled: true, preview_media_id: null, embed: { x: 100, foot: 200, size: 300, subtitles: true },
    scene_place: { x: 5.2, y: -9.26, sw: 15.625 } };
  const stubConfirm = (answer: boolean) => {
    const confirm = vi.fn<(message: string) => boolean>(() => answer);
    vi.stubGlobal("confirm", confirm);
    return confirm;
  };
  const removeButton = () => screen.findByRole("button", { name: "Zugangsdaten entfernen" });
  const queryRemove = () => screen.queryByRole("button", { name: "Zugangsdaten entfernen" });
  const deletes = (app: App) => app.calls.filter((call) => call.path.endsWith("/topfi/secrets") && call.method === "DELETE");
  const enabledBox = () => screen.getByRole("checkbox", { name: "Delegation aktiv" });

  it("offers the removal only with stored credentials", async () => {
    await setup({ topfiNotConfigured: true });
    openTopfi();
    await waitFor(() => expect(chip()).toHaveTextContent("Nicht eingerichtet"));
    expect(queryRemove()).toBeNull();
    cleanup();

    await setup({ topfiStatusFailure: true });
    openTopfi();
    await waitFor(() => expect(chip()).toHaveTextContent("Status nicht abrufbar"));
    expect(queryRemove()).toBeNull();
    cleanup();

    await setup();
    openTopfi();
    expect(await removeButton()).toBeEnabled();
  });

  it("removes stored credentials that are no longer usable", async () => {
    stubConfirm(true);
    const app = await setup({ topfiNotConfigured: true, topfiStatus: { configured: false, credentials_stored: true,
      enabled: false, checking: false, last: null, last_delegation: null } });
    openTopfi();
    const button = await removeButton();
    expect(chip()).toHaveTextContent("Nicht eingerichtet");
    expect(hint()).toHaveTextContent("Die gespeicherten Zugangsdaten sind nicht nutzbar. Bitte neu eintragen.");
    expect(hint().textContent!.length).toBeLessThan(hint().parentElement!.dataset.reserve!.length);
    fireEvent.click(button);
    expect(await screen.findByText("Zugangsdaten entfernt.")).toBeInTheDocument();
    expect(deletes(app)).toHaveLength(1);
    expect(queryRemove()).toBeNull();
    expect(hint()).toHaveTextContent("Zugangsdaten werden für die Delegation benötigt.");
  });

  it("asks first and keeps everything when cancelled", async () => {
    const confirm = stubConfirm(false);
    const app = await setup({ topfi: on });
    openTopfi();
    fireEvent.click(await removeButton());
    expect(confirm).toHaveBeenCalledExactlyOnceWith("Topfi-Zugangsdaten entfernen? Die Delegation wird ausgeschaltet, " +
      "und das Widget verschwindet aus dem Overlay.");
    expect(deletes(app)).toHaveLength(0);
    expect(await removeButton()).toBeEnabled();
    expect(enabledBox()).toBeChecked();
  });

  it("shows Topfi as not configured right after the removal", async () => {
    stubConfirm(true);
    const options = { topfi: on, deferTopfiSecrets: true, deferTopfiStatus: false };
    const app = await setup(options);
    openTopfi();
    fireEvent.change(screen.getByLabelText("API-URL"), { target: { value: "https://topfi.example" } });
    const button = await removeButton();
    button.focus();
    fireEvent.click(button);
    expect(button).toBeDisabled();
    expect(button).toHaveTextContent("Wird entfernt …");
    expect(enabledBox()).toBeDisabled();
    expect(screen.getByLabelText("API-URL")).toBeDisabled();
    // Die Anzeige wartet nicht auf die nächste Statusabfrage.
    options.deferTopfiStatus = true;
    app.finishTopfiSecrets();

    expect(await screen.findByText("Zugangsdaten entfernt.")).toBeInTheDocument();
    expect(deletes(app)).toHaveLength(1);
    expect(chip()).toHaveTextContent("Nicht eingerichtet");
    expect(chip()).toHaveAttribute("data-state", "muted");
    expect(checkResult()).toHaveTextContent("Zuerst die Zugangsdaten speichern.");
    expect(hint()).toHaveTextContent("Zugangsdaten werden für die Delegation benötigt.");
    expect(enabledBox()).not.toBeChecked();
    expect(enabledBox()).toBeDisabled();
    expect(queryRemove()).toBeNull();
    expect(screen.getByLabelText("API-URL")).toHaveAttribute("placeholder", "");
    expect(screen.getByLabelText("API-URL")).toHaveValue("https://topfi.example");
    expect(screen.getByRole("heading", { name: "Zugangsdaten" })).toHaveFocus();
    expect(hasDirtyDrafts(getDraftSnapshot())).toBe(false);
  });

  it("keeps the credentials and the focus when the removal fails", async () => {
    stubConfirm(true);
    await setup({ topfi: on, topfiSecretsFailure: "forbidden" });
    openTopfi();
    const button = await removeButton();
    button.focus();
    fireEvent.click(button);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Zugangsdaten konnten nicht entfernt werden: Du darfst diese Änderung nicht vornehmen.");
    await waitFor(() => expect(button).toBeEnabled());
    expect(button).toHaveFocus();
    expect(enabledBox()).toBeChecked();
  });

  it("keeps another unsaved setting and saves it without a conflict", async () => {
    stubConfirm(true);
    const app = await setup({ topfi: on });
    openTopfi();
    fireEvent.click(screen.getByLabelText("Untertitel"));
    fireEvent.click(await removeButton());
    expect(await screen.findByText("Zugangsdaten entfernt.")).toBeInTheDocument();
    expect(screen.getByLabelText("Untertitel")).not.toBeChecked();
    expect(enabledBox()).not.toBeChecked();
    expect(hasDirtyDrafts(getDraftSnapshot())).toBe(true);

    await waitFor(() => expect(screen.getByRole("button", { name: "Speichern" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Speichern" }));
    await waitFor(() => expect(puts(app)).toHaveLength(1));
    expect(puts(app)[0]?.body).toEqual({ embed: { subtitles: false } });
    await waitFor(() => expect(hasDirtyDrafts(getDraftSnapshot())).toBe(false));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it.each<[boolean, string]>([[true, "switched off"], [false, "switched on"]])(
    "drops an unsaved switch with the credentials (stored %s, %s in the draft)", async (enabled) => {
      stubConfirm(true);
      await setup({ topfi: { ...on, enabled } });
      openTopfi();
      const button = await removeButton();
      fireEvent.click(enabledBox());
      expect(hasDirtyDrafts(getDraftSnapshot())).toBe(true);
      fireEvent.click(button);
      expect(await screen.findByText("Zugangsdaten entfernt.")).toBeInTheDocument();
      expect(enabledBox()).not.toBeChecked();
      await waitFor(() => expect(hasDirtyDrafts(getDraftSnapshot())).toBe(false));
    });

  it("ends a running check without a complaint", async () => {
    stubConfirm(true);
    const app = await setup({ topfi: on });
    openTopfi();
    await waitFor(() => expect(checkButton()).toBeEnabled());
    vi.useFakeTimers({ now: Date.now() });
    fireEvent.click(checkButton());
    await act(() => vi.advanceTimersByTimeAsync(300));
    fireEvent.click(screen.getByRole("button", { name: "Zugangsdaten entfernen" }));
    await act(() => vi.advanceTimersByTimeAsync(6_000));
    expect(deletes(app)).toHaveLength(1);
    expect(chip()).toHaveTextContent("Nicht eingerichtet");
    expect(checkResult()).toHaveTextContent("Zuerst die Zugangsdaten speichern.");
  });

  it("can be set up again", async () => {
    stubConfirm(true);
    await setup({ topfi: on });
    openTopfi();
    fireEvent.click(await removeButton());
    await waitFor(() => expect(queryRemove()).toBeNull());
    for (const [label, value] of [["Overlay-URL", "https://topfi.example/widget"], ["API-URL", "https://topfi.example"],
      ["API-Key", "fixture-api-key"]] as const) fireEvent.change(screen.getByLabelText(label), { target: { value } });
    fireEvent.click(screen.getByRole("button", { name: "Zugangsdaten speichern" }));
    expect(await screen.findByText("Zugangsdaten gespeichert.")).toBeInTheDocument();
  });
});

describe("Topfi-Status und Delegation", () => {
  const noWidget = { ...readyLast, ready: false, reason: "no_widget" };

  it.each<[string, string, string, Record<string, unknown>]>([
    ["Delegation ist aus", "muted", "Letzter Verbindungsstatus: Topfi erreichbar, Delegation ist aus · 14:32",
      { enabled: false, last: noWidget }],
    ["Delegation ist aus", "muted", "Letzter Verbindungsstatus: Status nicht abrufbar · 14:32",
      { enabled: false, last: { ...noWidget, reason: "unavailable" } }],
    ["Delegation ist aus", "muted", "Noch nicht geprüft.", { enabled: false, last: null }],
    ["Kein Overlay mit Topfi verbunden", "warning",
      "Letzter Verbindungsstatus: Kein Overlay mit Topfi verbunden · 14:32", { last: noWidget }],
    ["Gerade nicht bereit", "warning", "Letzter Verbindungsstatus: Gerade nicht bereit · 14:32",
      { last: { ...noWidget, reason: null } }],
    ["Bereit", "ok", "Letzter Verbindungsstatus: Bereit · 14:32", { enabled: undefined }]
  ])("shows „%s“ (%s) with the line „%s“", async (text, state, line, patch) => {
    await setup({ topfi: { enabled: patch.enabled !== false, embed: { subtitles: true } }, topfiStatus: status(patch) });
    openTopfi();
    await waitFor(() => expect(chip()).toHaveTextContent(text));
    expect(chip()).toHaveAttribute("data-state", state);
    expect(checkResult().textContent).toBe(line);
  });

  it("says under the switch that the widget needs the delegation", async () => {
    await setup({ topfiStatus: status({ enabled: false }) });
    openTopfi();
    await waitFor(() => expect(hint()).toHaveTextContent(
      "Das Widget erscheint im Alert-Overlay, sobald die Delegation aktiv ist."));
    expect(hint().textContent!.length).toBeLessThan(hint().parentElement!.dataset.reserve!.length);
  });
});

describe("Topfi-Seite: Verbindung", () => {
  it("shows the check button once, on the Topfi page", async () => {
    await setup({ topfiCheckFailure: "rate_limited" });
    openTopfi();
    expect(find("[data-settings-aside]")).toBeNull();
    expect(document.querySelectorAll("[data-topfi-check]")).toHaveLength(1);
    expect(page().contains(checkButton())).toBe(true);
    await waitFor(() => expect(checkButton()).toBeEnabled());
    fireEvent.click(checkButton());
    await waitFor(() => expect(checkResult()).toHaveTextContent("Zu viele Prüfungen. Bitte warte eine Minute."));
    expect(chip()).toHaveTextContent("Bereit");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("shows a failed check as a toast when the page was left meanwhile", async () => {
    const app = await setup({ deferTopfiCheck: true });
    openTopfi();
    await waitFor(() => expect(checkButton()).toBeEnabled());
    fireEvent.click(checkButton());
    expect(checkResult()).toHaveTextContent("Verbindung wird geprüft …");
    expect(checkButton()).toBeDisabled();
    openView("Listen");
    app.finishTopfiCheck();
    expect(await screen.findByRole("alert")).toHaveTextContent("Zu viele Prüfungen. Bitte warte eine Minute.");
    openTopfi();
    expect(checkResult()).toHaveTextContent("Zu viele Prüfungen. Bitte warte eine Minute.");
  });

  it("drops a failed-check message once a newer status arrives, but not for the same one", async () => {
    const app = await setup({ topfiCheckFailure: "rate_limited" });
    openTopfi();
    await waitFor(() => expect(checkButton()).toBeEnabled());
    fireEvent.click(checkButton());
    await waitFor(() => expect(checkResult()).toHaveTextContent("Zu viele Prüfungen. Bitte warte eine Minute."));

    await refetchStatus(app);
    expect(checkResult()).toHaveTextContent("Zu viele Prüfungen. Bitte warte eine Minute.");

    app.setTopfiStatus(status({ last: { ...readyLast, at: readyLast.at + 60_000 } }));
    await refetchStatus(app);
    await waitFor(() => expect(checkResult()).toHaveTextContent("Letzter Verbindungsstatus: Bereit"));
    expect(checkResult()).not.toHaveTextContent("Zu viele Prüfungen");
  });

  it("labels the connection result as last known status", async () => {
    const expectResult = (text: string) => waitFor(() => expect(checkResult().textContent).toBe(text));
    const app = await setup({ topfiStatus: status({ last: null }) });
    openTopfi();
    await waitFor(() => expect(checkResult()).toHaveTextContent("Noch nicht geprüft."));
    expect(checkResult()).toHaveAttribute("role", "status");

    app.setTopfiStatus(status());
    await refetchStatus(app);
    await expectResult("Letzter Verbindungsstatus: Bereit · 14:32");
    expect(app.calls.some((call) => call.path.endsWith("/topfi/check"))).toBe(false);

    app.setTopfiStatus(status({ last: { ...readyLast, ready: false, reason: "busy", busy: true } }));
    await refetchStatus(app);
    await expectResult("Letzter Verbindungsstatus: Topfi ist beschäftigt · 14:32");

    app.setTopfiStatus(status({ last: { ...readyLast, at: at - 86_400_000 } }));
    await refetchStatus(app);
    await expectResult("Letzter Verbindungsstatus: Bereit · 29.11.2026, 14:32");
  });

  it("finishes a running check after new credentials", async () => {
    const app = await setup({ topfiStatus: status() });
    openTopfi();
    await waitFor(() => expect(checkButton()).toBeEnabled());
    vi.useFakeTimers({ now: Date.now() });
    fireEvent.click(checkButton());
    await act(() => vi.advanceTimersByTimeAsync(5_500));
    expect(checkResult()).toHaveTextContent(/noch nicht abgeschlossen/u);
    expect(checkButton()).toBeEnabled();

    for (const label of ["Overlay-URL", "API-URL", "API-Key"]) {
      fireEvent.change(screen.getByLabelText(label), { target: { value: "https://topfi.example" } });
    }
    fireEvent.click(screen.getByRole("button", { name: "Zugangsdaten speichern" }));
    await act(() => vi.advanceTimersByTimeAsync(100));
    expect(checkResult()).toHaveTextContent("Verbindung wird geprüft …");
    expect(checkButton()).toBeDisabled();

    app.completeTopfiCheck(Date.now());
    await act(() => vi.advanceTimersByTimeAsync(1_100));
    expect(checkResult()).toHaveTextContent("Letzter Verbindungsstatus: Bereit · 15:00");
    expect(checkButton()).toBeEnabled();
  });

  it("polls the Topfi status only on the Topfi page", async () => {
    const app = await setup({ topfiStatus: status() });
    await waitFor(() => expect(chip()).toHaveTextContent("Bereit"));
    vi.useFakeTimers({ now: Date.now() });
    let before = statusCalls(app);
    const passed = async (ms: number) => {
      await act(() => vi.advanceTimersByTimeAsync(ms));
      const count = statusCalls(app) - before;
      before = statusCalls(app);
      return count;
    };
    expect(await passed(60_000)).toBe(0);

    openTopfi();
    expect(await passed(100)).toBe(1);
    expect(await passed(45_000)).toBe(3);

    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    act(() => { document.dispatchEvent(new Event("visibilitychange", { bubbles: true })); });
    expect(await passed(60_000)).toBe(0);
    Reflect.deleteProperty(document, "visibilityState");
    act(() => { document.dispatchEvent(new Event("visibilitychange", { bubbles: true })); });
    expect(await passed(100)).toBe(1);

    openView("Listen");
    expect(await passed(60_000)).toBe(0);
  });
});

describe("Topfi-Seite: Vorschau", () => {
  const frame = () => find("[data-topfi-scene-preview]")!;
  const box = () => frame().querySelector<HTMLElement>("[data-topfi-scene-box]");

  it("previews unsaved subtitles and image", async () => {
    const app = await setup();
    openTopfi();
    expect(await within(page()).findByRole("img", { name: "Topfi in der Szene" })).toBeInTheDocument();
    expect(frame().style.aspectRatio).toBe("1920 / 1080");
    expect(box()!.style).toMatchObject({ left: "64.84%", top: "28.52%", width: "26.56%" });
    expect(box()!.querySelector("[data-topfi-preview-subtitles]")).toBeInTheDocument();
    expect(box()!.querySelector("[data-topfi-preview-avatar]")).toBeInTheDocument();

    fireEvent.click(screen.getByLabelText("Untertitel"));
    fireEvent.change(screen.getByRole("combobox", { name: /Vorschaubild für die Szene/u }), { target: { value: "8" } });
    expect(box()!.querySelector("[data-topfi-preview-subtitles]")).toBeNull();
    expect(box()!.querySelector("img")).toHaveAttribute("src", "/media/clouds");
    expect(puts(app)).toHaveLength(0);

    fireEvent.click(screen.getByRole("button", { name: "Verwerfen" }));
    expect(box()!.querySelector("[data-topfi-preview-subtitles]")).toBeInTheDocument();
    expect(box()!.querySelector("img")).toBeNull();
  });

  const sceneList = (...extra: Array<Record<string, unknown>>) => [
    { key: "main", name: "Szene", w: 1920, h: 1080, topfi: false }, ...extra
  ];
  const heading = () => within(page()).getByRole("heading", { name: /So erscheint Topfi/u });

  it("shows the ratio and name of the portrait scene that holds Topfi", async () => {
    await setup({ overlays: sceneList({ key: "irl", name: "IRL Hochkant", w: 1080, h: 1920, topfi: true }) });
    openTopfi();
    await waitFor(() => expect(frame().style.aspectRatio).toBe("1080 / 1920"));
    expect(heading()).toHaveTextContent("So erscheint Topfi in „IRL Hochkant“");
    expect(box()).not.toBeNull();
  });

  it("takes the saved size of the first scene while Topfi lies there, and names it from two scenes on", async () => {
    await setup({ overlays: [{ key: "main", name: "Gaming", w: 800, h: 600, topfi: true },
      { key: "irl", name: "IRL", w: 1080, h: 1920, topfi: false }] });
    openTopfi();
    await waitFor(() => expect(heading()).toHaveTextContent("in „Gaming“"));
    await waitFor(() => expect(frame().style.aspectRatio).toBe("1920 / 1080"));
  });

  it.each([
    ["a single scene", [{ key: "main", name: "Gaming", w: 1920, h: 1080, topfi: true }]],
    ["no loaded scenes", []]
  ])("names no scene with %s", async (_name, overlays) => {
    await setup({ overlays });
    openTopfi();
    await waitFor(() => expect(frame().style.aspectRatio).toBe("1920 / 1080"));
    expect(heading().textContent).toBe("So erscheint Topfi");
  });

  const overlayStation = () => page().querySelectorAll<HTMLElement>(".ch-track li")[3]!;
  const withStatus = (names: string[], open: boolean[]) => ({
    overlays: names.map((name, index) => ({ key: index === 0 ? "main" : `s${String(index)}`, name, w: 1920, h: 1080,
      topfi: index === names.length - 1, connected: 0 })),
    status: { configured: {}, unconfigured: [],
      overlay_socket: { connected: open.includes(true), count: open.filter(Boolean).length, ready: open.includes(true) },
      scenes: names.map((name, index) => ({ key: index === 0 ? "main" : `s${String(index)}`, name,
        connected: open[index]!, count: open[index] ? 1 : 0 })) }
  });

  it.each([
    ["a single open scene", ["Gaming"], [true], "Verbunden", "ok"],
    ["a single closed scene", ["Gaming"], [false], "Nicht verbunden", "broken"],
    ["the Topfi scene open", ["Gaming", "IRL"], [false, true], "Verbunden", "ok"],
    ["only another scene open", ["Gaming", "IRL"], [true, false], "„IRL“ ist nicht geöffnet", "broken"],
    ["no scene open", ["Gaming", "IRL"], [false, false], "Nicht verbunden", "broken"]
  ])("counts the Topfi scene at the Overlay station: %s", async (_name, names, open, text, state) => {
    await setup(withStatus(names, open));
    openTopfi();
    await waitFor(() => expect(overlayStation().querySelector("span")).toHaveTextContent(new RegExp(`^${text}$`, "u")));
    expect(overlayStation()).toHaveAttribute("data-station", state);
  });

  it("claims nothing at the Overlay station while the status is unknown", async () => {
    await setup({ overlays: withStatus(["Gaming", "IRL"], [true, false]).overlays, status: { error: "forbidden" },
      statusCode: 403 });
    openTopfi();
    await waitFor(() => expect(heading()).toHaveTextContent("in „IRL“"));
    expect(overlayStation().querySelector("span")).toHaveTextContent(/^Status unbekannt$/u);
    expect(overlayStation()).toHaveAttribute("data-station", "unknown");
  });

  it("shows no made-up placement without data", async () => {
    const app = await setup({ topfi: {} });
    openTopfi();
    await waitFor(() => expect(frame()).toHaveTextContent("Die Vorschau ist nicht verfügbar."));
    expect(box()).toBeNull();
    app.unmount();

    const other = await setup({ config: { config: {}, block_terms: [], revision: 1 } });
    openTopfi();
    await waitFor(() => expect(frame()).toHaveTextContent("Die Vorschau ist nicht verfügbar."));
    expect(box()).toBeNull();
    other.unmount();

    await setup({ deferConfig: true });
    openTopfi();
    expect(frame()).toHaveTextContent("Vorschau wird geladen …");
    expect(box()).toBeNull();
  });

  it("opens the scene for Topfi twice in a row", async () => {
    await setup();
    openScene();
    const sceneBox = () => find("[data-scene-topfi]");
    await waitFor(() => expect(sceneBox()).toHaveAttribute("aria-disabled", "false"));
    openTopfi();
    fireEvent.click(screen.getByLabelText("Untertitel"));
    for (let round = 0; round < 2; round++) {
      openTopfi();
      fireEvent.click(within(page()).getByRole("button", { name: "In der Szene platzieren" }));
      expect(viewLink("Szenen")).toHaveAttribute("aria-current", "page");
      expect(sceneBox()).toHaveClass("is-selected");
      expect(sceneBox()).toHaveFocus();
      sceneBox()!.blur();
    }
    openTopfi();
    expect(screen.getByLabelText("Untertitel")).not.toBeChecked();
  });
});

describe("Topfi-Seite: letzte Delegation", () => {
  it.each([
    ["running", "läuft"], ["played", "gespielt"], ["unconfirmed", "Ende nicht bestätigt"],
    ["fallback", "Ersatz-Alert"], ["failed", "fehlgeschlagen"], ["constructor", "unbekannt"]
  ])("shows the outcome %s", async (outcome, label) => {
    await setup({ topfiStatus: status({ last_delegation: delegation(outcome), enabled: false }) });
    openTopfi();
    await waitFor(() => expect(find("[data-topfi-delegation-outcome]")).toHaveTextContent(label));
    expect(card()).toHaveTextContent("Raid");
    expect(card()).toHaveTextContent("30.11.2026, 14:32");
    expect(within(card()).getByRole("link", { name: "Bei den Ereignissen ansehen" })).toBeInTheDocument();
    expect(card()).not.toHaveTextContent("Stand von");
  });

  it("shows every last delegation state without a value", async () => {
    const app = await setup({ topfiStatusFailure: true });
    openTopfi();
    await waitFor(() => expect(card()).toHaveTextContent("Nicht verfügbar."));
    expect(card()).not.toHaveTextContent("Stand von");
    app.unmount();

    const empty = await setup({ topfiStatus: status() });
    openTopfi();
    await waitFor(() => expect(card()).toHaveTextContent("Keine Delegation bei den Ereignissen."));
    expect(within(card()).queryByRole("link")).toBeNull();
    empty.unmount();

    await setup({ deferTopfiStatus: true });
    openTopfi();
    expect(card()).toHaveTextContent("Wird geladen …");
    expect(checkResult()).toHaveTextContent("Wird geladen …");
    expect(checkButton()).toBeDisabled();
  });

  it("keeps missing, empty and last known delegation apart", async () => {
    const app = await setup({ topfiNotConfigured: true,
      topfiStatus: { configured: false, enabled: false, checking: false, last: null, last_delegation: delegation("played") } });
    openTopfi();
    await waitFor(() => expect(find("[data-topfi-delegation-outcome]")).toHaveTextContent("gespielt"));
    expect(chip()).toHaveTextContent("Nicht eingerichtet");
    expect(card()).not.toHaveTextContent("Stand von");

    app.failTopfiStatus(true);
    await refetchStatus(app);
    await waitFor(() => expect(card()).toHaveTextContent("Stand von 15:00"));
    expect(find("[data-topfi-delegation-outcome]")).toHaveTextContent("gespielt");
    expect(chip()).toHaveTextContent("Status nicht abrufbar");

    app.failTopfiStatus(false);
    app.setTopfiStatus({ configured: true, enabled: true, ready: true, checking: false, last: readyLast });
    await refetchStatus(app);
    await waitFor(() => expect(card()).toHaveTextContent("Nicht verfügbar."));
    expect(card()).not.toHaveTextContent("Keine Delegation");

    app.setTopfiStatus({ configured: false, enabled: false, last: null, last_delegation: null }, false);
    await refetchStatus(app);
    await waitFor(() => expect(card()).toHaveTextContent("Keine Delegation bei den Ereignissen."));
  });

  it("opens the delegation in the event log twice in a row", async () => {
    await setup({ topfiStatus: status({ last_delegation: delegation("played") }) });
    for (let round = 0; round < 2; round++) {
      openTopfi();
      await waitFor(() => expect(find("[data-topfi-delegation-outcome]")).not.toBeNull());
      fireEvent.click(within(card()).getByRole("link", { name: "Bei den Ereignissen ansehen" }));
      expect(viewLink("Ereignisse")).toHaveAttribute("aria-current", "page");
      // Die Liste zeigt nur Ereignis 40, das gewählte steht trotzdem in den Details.
      expect(await screen.findByText("Raider 41")).toBeInTheDocument();
      await waitFor(() => expect(find('[data-event-seq="40"]')).toHaveAttribute("aria-pressed", "false"));
      expect(find("[data-event-log-detail-heading]")).toHaveFocus();
    }
  });

  it("always sends the test to Topfi, without a box to allow it", async () => {
    const app = await setup({ topfiStatus: status() });
    openTopfi();
    const button = screen.getByRole("button", { name: "Topfi testen" });
    await waitFor(() => expect(button).toBeEnabled());
    expect(within(page()).queryByRole("checkbox", { name: /senden/u })).toBeNull();
    fireEvent.click(button);
    await waitFor(() => expect(app.calls.filter((call) => call.path.endsWith("/topfi/test")).map((call) => call.body))
      .toEqual([{ run_fx: true }]));
  });
});
