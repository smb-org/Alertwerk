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
const column = () => find("[data-settings-aside]")!;
const card = () => find("[data-topfi-delegation]")!;
const checkButton = () => find("[data-topfi-check]") as HTMLButtonElement;
const checkResult = () => find("[data-topfi-check-result]")!;
const chip = () => find("[data-topfi-status]")!;
const hint = () => find("[data-topfi-hint]")!;
const openTopfi = () => fireEvent.click(screen.getByRole("tab", { name: "Topfi" }));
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

  it("names the column preview in the hint under the preview image", async () => {
    await setup();
    openTopfi();
    expect(find(".topfi-preview-image-setting small")).toHaveTextContent("Seitenspalte");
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

describe("Topfi-Spalte: Verbindung", () => {
  it("shows the check button only in the column", async () => {
    await setup({ topfiCheckFailure: "rate_limited" });
    expect(checkButton()).toBeNull();
    openTopfi();
    expect(column().hidden).toBe(false);
    expect(document.querySelectorAll("[data-topfi-check]")).toHaveLength(1);
    expect(column().contains(checkButton())).toBe(true);
    const topfiCard = screen.getByRole("checkbox", { name: "Delegation aktiv" }).closest(".card");
    expect(topfiCard?.contains(chip())).toBe(true);
    await waitFor(() => expect(checkButton()).toBeEnabled());
    fireEvent.click(checkButton());
    await waitFor(() => expect(checkResult()).toHaveTextContent("Zu viele Prüfungen. Bitte warte eine Minute."));
    expect(chip()).toHaveTextContent("Bereit");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it.each(["closed", "left"])("shows a failed check as a toast when the column was %s meanwhile", async (how) => {
    resizeTo(1024);
    const app = await setup({ deferTopfiCheck: true });
    openTopfi();
    const details = column().querySelector("details")!;
    expect(details.open).toBe(false);
    fireEvent.click(details.querySelector("summary")!);
    expect(details.open).toBe(true);
    await waitFor(() => expect(checkButton()).toBeEnabled());
    fireEvent.click(checkButton());
    expect(checkResult()).toHaveTextContent("Verbindung wird geprüft …");
    expect(checkButton()).toBeDisabled();
    if (how === "closed") fireEvent.click(details.querySelector("summary")!);
    else fireEvent.click(screen.getByRole("tab", { name: "Listen" }));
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

    fireEvent.click(screen.getByRole("tab", { name: "Listen" }));
    expect(await passed(60_000)).toBe(0);
  });
});

describe("Topfi-Spalte: Vorschau", () => {
  const frame = () => find("[data-topfi-scene-preview]")!;
  const box = () => frame().querySelector<HTMLElement>("[data-topfi-scene-box]");

  it("previews unsaved subtitles and image", async () => {
    const app = await setup();
    openTopfi();
    expect(await within(column()).findByRole("img", { name: "Topfi in der Szene" })).toBeInTheDocument();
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
    fireEvent.click(screen.getByRole("tab", { name: "Szene" }));
    const sceneBox = () => find("[data-scene-topfi]");
    await waitFor(() => expect(sceneBox()).toHaveAttribute("aria-disabled", "false"));
    openTopfi();
    fireEvent.click(screen.getByLabelText("Untertitel"));
    for (let round = 0; round < 2; round++) {
      openTopfi();
      fireEvent.click(within(column()).getByRole("button", { name: "In der Szene platzieren" }));
      expect(screen.getByRole("tab", { name: "Szene" })).toHaveAttribute("aria-selected", "true");
      expect(sceneBox()).toHaveClass("is-selected");
      expect(sceneBox()).toHaveFocus();
      sceneBox()!.blur();
    }
    openTopfi();
    expect(screen.getByLabelText("Untertitel")).not.toBeChecked();
  });
});

describe("Topfi-Spalte: letzte Delegation", () => {
  it.each([
    ["running", "läuft"], ["played", "gespielt"], ["unconfirmed", "Ende nicht bestätigt"],
    ["fallback", "Ersatz-Alert"], ["failed", "fehlgeschlagen"], ["constructor", "unbekannt"]
  ])("shows the outcome %s", async (outcome, label) => {
    await setup({ topfiStatus: status({ last_delegation: delegation(outcome), enabled: false }) });
    openTopfi();
    await waitFor(() => expect(find("[data-topfi-delegation-outcome]")).toHaveTextContent(label));
    expect(card()).toHaveTextContent("Raid");
    expect(card()).toHaveTextContent("30.11.2026, 14:32");
    expect(within(card()).getByRole("link", { name: "Im Event-Log ansehen" })).toBeInTheDocument();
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
    await waitFor(() => expect(card()).toHaveTextContent("Keine Delegation im Event-Log."));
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
    await waitFor(() => expect(card()).toHaveTextContent("Keine Delegation im Event-Log."));
  });

  it("opens the delegation in the event log twice in a row", async () => {
    await setup({ topfiStatus: status({ last_delegation: delegation("played") }) });
    for (let round = 0; round < 2; round++) {
      openTopfi();
      await waitFor(() => expect(find("[data-topfi-delegation-outcome]")).not.toBeNull());
      fireEvent.click(within(card()).getByRole("link", { name: "Im Event-Log ansehen" }));
      expect(screen.getByRole("tab", { name: "Event-Log" })).toHaveAttribute("aria-selected", "true");
      // Die Liste zeigt nur Ereignis 40, das gewählte steht trotzdem in den Details.
      expect(await screen.findByText("Raider 41")).toBeInTheDocument();
      await waitFor(() => expect(find('[data-event-seq="40"]')).toHaveAttribute("aria-pressed", "false"));
      expect(find("[data-event-log-detail-heading]")).toHaveFocus();
    }
  });
});
