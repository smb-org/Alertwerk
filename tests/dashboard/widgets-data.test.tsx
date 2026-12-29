import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, displayError } from "../../src/dashboard/data/api";
import { keys } from "../../src/dashboard/data/keys";
import { channelError } from "../../src/dashboard/sections/channel-errors";
import { confirmLive, LiveAsk } from "../../src/dashboard/shell/live-ask";
import { registerDraft } from "../../src/dashboard/shell/drafts";
import { SettingsPage } from "../../src/dashboard/shell/SettingsPage";
import { Toasts } from "../../src/dashboard/shell/Toasts";
import { places, viewFromHash } from "../../src/dashboard/shell/views";
import { useWidgets, useWidgetWrites } from "../../src/dashboard/widgets/widget-data";
import { chatStateText, widgetErrorText, widgetFieldText } from "../../src/dashboard/widgets/widget-texts";
import type { WidgetChatState } from "../../src/shared/widgets";
import { renderDashboard } from "./test-utils";

vi.mock("../../src/dashboard/shell/live-ask", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/dashboard/shell/live-ask")>();
  return { ...actual, confirmLive: vi.fn(actual.confirmLive) };
});

beforeEach(() => { vi.mocked(confirmLive).mockClear(); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("the place for widgets", () => {
  const stubApi = () => vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const path = new URL(String(input), "https://alertwerk.test").pathname;
    if (path === "/api/channels") return Response.json({ user_id: "1234", channels: [
      { channelId: "1234", login: "fixture_channel", displayName: "Fixture Channel", status: "active", role: "owner" }
    ] });
    if (path.endsWith("/rules")) return Response.json({ rules: [] });
    return Response.json({});
  }));
  const rail = () => screen.getByRole("navigation", { name: "Einstellungsbereiche" });

  it("has eight places and its own address", () => {
    expect(places.map((place) => place.label))
      .toEqual(["Live", "Regeln", "Alerts", "Widgets", "Szenen", "Material", "Kanal", "Änderungen"]);
    expect(viewFromHash("#widgets")).toBe("widgets");
  });

  it("opens the panel from the address", async () => {
    stubApi();
    window.history.replaceState(null, "", "#widgets");
    renderDashboard(<SettingsPage channelId="1234" />);

    expect(await screen.findByRole("heading", { name: "Widgets" })).toBeInTheDocument();
    expect(document.querySelector('[data-panel="widgets"]')).not.toHaveAttribute("hidden");
    expect(within(rail()).getByRole("link", { name: "Widgets" })).toHaveAttribute("aria-current", "page");
  });

  it("is one link without a menu, reached by the arrow keys like the others", async () => {
    stubApi();
    renderDashboard(<SettingsPage channelId="1234" />);
    await screen.findByRole("navigation", { name: "Einstellungsbereiche" });
    const link = (name: string) => within(rail()).getByRole("link", { name });

    expect(link("Widgets")).not.toHaveAttribute("aria-expanded");
    link("Alerts").focus();
    fireEvent.keyDown(link("Alerts"), { key: "ArrowDown" });
    expect(link("Widgets")).toHaveFocus();
    fireEvent.keyDown(link("Widgets"), { key: "ArrowRight" });
    expect(link("Szenen")).toHaveFocus();
    fireEvent.keyDown(link("Szenen"), { key: "ArrowUp" });
    expect(link("Widgets")).toHaveFocus();
  });
});

describe("texts", () => {
  const retryText = "Erneut versuchen kann nur der Besitzer.";
  const noSlot = "Kein Chat-Platz frei. Höchstens zwei Kanäle nutzen den Chat.";
  const failed = "Chat-Abo fehlgeschlagen. Einzelheiten unter „Verbindung“.";

  it.each<[WidgetChatState, boolean, string, "retry" | null, boolean]>([
    ["not_needed", true, "", null, false],
    ["ok", true, "Chat verbunden", null, false],
    ["local", true, "Ohne Twitch-Abo (lokal)", null, false],
    ["pending", true, "Chat wird eingerichtet …", null, true],
    ["unauthorized", true, "Kanal ist nicht autorisiert", null, true],
    ["no_slot", true, noSlot, "retry", true],
    ["no_slot", false, `${noSlot} ${retryText}`, null, true],
    ["error", true, failed, "retry", true],
    ["error", false, `${failed} ${retryText}`, null, true]
  ])("says what %s means (retry allowed: %s)", (state, canRetry, text, action, blocksShow) => {
    expect(chatStateText(state, canRetry)).toEqual({ text, action, blocksShow });
  });

  it.each([
    ["chat_capacity", "Hot Words liest den Chat mit. Dafür ist gerade kein Chat-Platz frei: Höchstens zwei Kanäle nutzen den Chat."],
    ["widget_kind_taken", "Hot Words gibt es in diesem Kanal schon."],
    ["widget_kind_limit", "Mehr als 10 Widgets „Text und Bild“ gehen nicht."],
    ["widget_empty", "Das Widget hat noch keinen Eintrag."],
    ["widget_limit", "Mehr als 20 Widgets gehen nicht."],
    ["widget_kind_unknown", "Diese Art lässt sich hier nicht anlegen."],
    ["widget_kind_unavailable", "Diese Art lässt sich hier nicht anlegen."],
    ["widget_not_found", "Das Widget gibt es nicht mehr."],
    ["widget_not_placed", "Das Widget liegt nicht in dieser Szene."],
    ["widget_place_limit", "Ein Widget kann höchstens in 20 Szenen liegen."],
    ["overlay_not_found", "Diese Szene gibt es nicht mehr."],
    ["chat_unavailable", "Der Chat ist gerade nicht verbunden."]
  ])("has a text for %s", (code, text) => {
    expect(widgetErrorText(new ApiError(409, code))).toBe(text);
  });

  it.each(["authorization_unavailable", "channel_suspended", "change_history_full", "change_log_failed", "something_new"])(
    "leaves %s to the general texts", (code) => {
      const error = new ApiError(409, code);
      expect(widgetErrorText(error)).toBe(displayError(error));
    });

  it("names the field the server refused", () => {
    expect(widgetErrorText(new ApiError(400, "validation_failed",
      { fields: [{ field: "name", code: "duplicate" }] }))).toBe("Ein anderes Widget heißt schon so.");
    expect(widgetErrorText(new ApiError(400, "validation_failed",
      { fields: [{ field: "items[9].text", code: "required" }] }))).toBe("Eintrag 10: Gib einen Text ein oder wähle ein Bild.");
    const bare = new ApiError(400, "validation_failed");
    expect(widgetErrorText(bare)).toBe(displayError(bare));
  });

  const rejected = "Dieser Wert wurde abgelehnt. Lade die Seite neu.";

  it.each([
    ["name", "text", "Gib einen Namen mit 1 bis 40 Zeichen ein."],
    ["name", "duplicate", "Ein anderes Widget heißt schon so."],
    ["entries", "range", "Eine ganze Zahl von 3 bis 10."],
    ["min_persons", "range", "Eine ganze Zahl von 1 bis 10."],
    ["auto_hide_min", "range", "Eine ganze Zahl von 1 bis 120, oder leer."],
    ["extra_fillers", "text",
      "Nur ein einzelnes Wort bis 25 Zeichen, kein Link und kein Smiley. Etwas anderes zählt im Chat nie."],
    ["extra_fillers", "limit_reached", "Höchstens 100 Füllwörter."],
    ["ignored_logins", "text", "Kein gültiger Login: nur Buchstaben, Ziffern und _, höchstens 25 Zeichen."],
    ["ignored_logins", "limit_reached", "Höchstens 50 Logins."],
    ["rotate_s", "range", "Eine ganze Zahl von 3 bis 600."],
    ["schedule.every_min", "range", "Der Abstand ist eine ganze Zahl von 1 bis 240 Minuten."],
    ["schedule.for_s", "range", "Die Dauer ist eine ganze Zahl von 5 bis 3600 Sekunden und kürzer als der Abstand."],
    ["items", "limit_reached", "Höchstens 10 Einträge."],
    ["items[2].text", "text_length", "Höchstens 120 Zeichen."],
    ["items[2].media_id", "media_missing", "Das Bild gibt es nicht mehr. Wähle ein anderes."],
    ["items[2].text", "something_new", rejected],
    ["place", "range", "Der Platz liegt außerhalb des erlaubten Bereichs."],
    ["operators", "enum", rejected],
    ["extra_fillers", "array_required", rejected],
    ["settings", "object_required", rejected],
    ["colour", "unknown", rejected],
    ["colour", "unknown_key", rejected],
    ["entries", "something_new", rejected],
    ["something_new", "range", rejected],
    ["constructor", "text", rejected]
  ])("has a text for %s with %s", (field, code, text) => {
    expect(widgetFieldText(field, code)).toBe(text);
  });
});

describe("reading and writing", () => {
  type Writes = ReturnType<typeof useWidgetWrites>;
  let writes: Writes;
  let listed: ReturnType<typeof useWidgets>;
  let options: Parameters<typeof useWidgetWrites>[1];

  function Harness() {
    listed = useWidgets("1234");
    writes = useWidgetWrites("1234", options);
    return <Toasts />;
  }

  const sent: Array<{ method: string; path: string; body: unknown }> = [];
  let reads = 0;
  let answer: (path: string) => Response | Promise<Response>;

  beforeEach(() => {
    sent.length = 0;
    reads = 0;
    options = undefined;
    answer = () => new Response(null, { status: 204 });
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      const method = init?.method ?? "GET";
      if (method === "GET") { reads += 1; return Response.json({}); }
      sent.push({ method, path, body: init?.body === undefined ? undefined : JSON.parse(String(init.body)) as unknown });
      return answer(path);
    }));
  });

  async function setup() {
    const view = renderDashboard(<Harness />);
    await waitFor(() => expect(listed.data).toEqual([]));
    const invalidate = vi.spyOn(view.client, "invalidateQueries");
    const invalidated = () => invalidate.mock.calls.map(([filters]) => filters?.queryKey);
    return { ...view, invalidated };
  }

  const widget = { id: 7, record_id: "record-a" };
  const expected = { expected_revision: 3, expected_record_id: "record-a" };
  const cases: Array<[string, () => Promise<unknown>, { method: string; path: string; body: unknown }, string | null]> = [
    ["createWidget", () => writes.createWidget.run({ kind: "hot_words" }),
      { method: "POST", path: "/api/c/1234/widgets", body: { kind: "hot_words", name: "Hot Words" } }, null],
    ["saveWidget", () => writes.saveWidget.run({ id: 7, name: "Neu", ...expected }),
      { method: "PUT", path: "/api/c/1234/widgets/7", body: { name: "Neu", ...expected } }, "save"],
    ["deleteWidget", () => writes.deleteWidget.run({ id: 7, ...expected }),
      { method: "DELETE", path: "/api/c/1234/widgets/7", body: expected }, "delete"],
    ["showWidget", () => writes.showWidget.run({ widget }),
      { method: "POST", path: "/api/c/1234/widgets/7/show", body: { expected_record_id: "record-a" } }, "show"],
    ["showWidget", () => writes.showWidget.run({ widget, overlay: "irl" }),
      { method: "POST", path: "/api/c/1234/widgets/7/show", body: { expected_record_id: "record-a", overlay: "irl" } }, "show"],
    ["hideWidget", () => writes.hideWidget.run({ widget }),
      { method: "POST", path: "/api/c/1234/widgets/7/hide", body: { expected_record_id: "record-a" } }, null],
    ["hideWidget", () => writes.hideWidget.run({ widget, overlay: "irl" }),
      { method: "POST", path: "/api/c/1234/widgets/7/hide", body: { expected_record_id: "record-a", overlay: "irl" } }, null],
    ["saveWidget", () => writes.saveWidget.run({ id: 7, overlay: "irl", place: null, ...expected }),
      { method: "PUT", path: "/api/c/1234/widgets/7", body: { overlay: "irl", place: null, ...expected } }, "save"],
    ["retryChat", () => writes.retryChat.run(),
      { method: "POST", path: "/api/c/1234/subscriptions/reconcile", body: {} }, "save"]
  ];

  it.each(cases)("%s sends its request, asks as it should and reloads the widgets", async (name, run, request, ask) => {
    const { invalidated } = await setup();

    await run();

    expect(sent).toEqual([request]);
    expect(vi.mocked(confirmLive).mock.calls.map(([kind]) => kind)).toEqual(ask === null ? [] : [ask]);
    expect(invalidated()).toContainEqual(keys.widgets("1234"));
    if (name === "retryChat") expect(invalidated()).toContainEqual(keys.subscriptions("1234"));
    else expect(invalidated()).not.toContainEqual(keys.subscriptions("1234"));
  });

  it("shows in a second scene although the widget is shown elsewhere", async () => {
    await setup();
    const before = reads;

    await writes.showWidget.run({ widget, overlay: "irl" });

    expect(sent.map(({ path }) => path)).toEqual(["/api/c/1234/widgets/7/show"]);
    // Kein Nachsehen vorweg, nur das Nachladen danach.
    expect(reads).toBe(before + 1);
  });

  it.each(["showWidget", "hideWidget"] as const)("%s says that the widget is gone when its number means another one", async (name) => {
    await setup();
    answer = () => Response.json({ error: "record_identity_conflict" }, { status: 409 });
    const before = reads;

    await expect(writes[name].run({ widget })).rejects.toThrow("record_identity_conflict");

    expect(await screen.findByText("Dieses Widget gibt es nicht mehr. Die Liste ist neu geladen.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Neu laden" })).not.toBeInTheDocument();
    await waitFor(() => expect(reads).toBeGreaterThan(before));
  });

  it.each(["widget_not_found", "chat_unavailable", "widget_not_placed", "overlay_not_found"])("says %s and reads the widgets again", async (code) => {
    await setup();
    answer = () => Response.json({ error: code }, { status: 409 });
    const before = reads;

    await expect(writes.showWidget.run({ widget })).rejects.toThrow(code);

    expect(await screen.findByText(widgetErrorText(new ApiError(409, code)))).toBeInTheDocument();
    await waitFor(() => expect(reads).toBeGreaterThan(before));
  });

  it("offers to reload after a conflict", async () => {
    await setup();
    answer = () => Response.json({ error: "revision_conflict" }, { status: 409 });

    await expect(writes.saveWidget.run({ id: 7, name: "Neu", ...expected })).rejects.toThrow();

    expect(await screen.findByText(/Konflikt: Das Widget wurde zwischenzeitlich geändert\./u)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Neu laden" })).toBeInTheDocument();
  });

  const conflictAnswer = () => Response.json({ error: "revision_conflict" }, { status: 409 });
  const registerSpyDraft = (section: string) => {
    const discard = vi.fn();
    const unregister = registerDraft(section, { dirty: true, valid: true, save: async () => {}, discard });
    return { discard, unregister };
  };

  it("discards only the draft of the widgets page on reload", async () => {
    const page = registerSpyDraft("widgets");
    const scene = registerSpyDraft("scene");
    await setup();
    answer = conflictAnswer;

    await expect(writes.saveWidget.run({ id: 7, name: "Neu", ...expected })).rejects.toThrow();
    fireEvent.click(await screen.findByRole("button", { name: "Neu laden" }));

    await waitFor(() => expect(page.discard).toHaveBeenCalled());
    expect(scene.discard).not.toHaveBeenCalled();
    page.unregister();
    scene.unregister();
  });

  it("leaves a failed save to a caller that handles it, without reload offer or discarded draft", async () => {
    const onSaveError = vi.fn();
    options = { onSaveError };
    const page = registerSpyDraft("widgets");
    const scene = registerSpyDraft("scene");
    await setup();
    answer = conflictAnswer;

    await expect(writes.saveWidget.run({ id: 7, name: "Neu", ...expected })).rejects.toThrow("revision_conflict");

    expect(onSaveError).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ code: "revision_conflict" }),
      { id: 7, name: "Neu", ...expected });
    expect(screen.queryByRole("button", { name: "Neu laden" })).not.toBeInTheDocument();
    expect(screen.queryByText(/Konflikt/u)).not.toBeInTheDocument();
    expect(page.discard).not.toHaveBeenCalled();
    expect(scene.discard).not.toHaveBeenCalled();
    page.unregister();
    scene.unregister();
  });

  it("hides while a reconciliation is still running", async () => {
    await setup();
    let finish!: (response: Response) => void;
    answer = (path) => path.endsWith("/reconcile")
      ? new Promise<Response>((resolve) => { finish = resolve; })
      : new Response(null, { status: 204 });
    const retried = writes.retryChat.run();
    await waitFor(() => expect(sent).toHaveLength(1));

    const hidden = writes.hideWidget.run({ widget });

    await waitFor(() => expect(sent.map(({ path }) => path)).toContain("/api/c/1234/widgets/7/hide"));
    await hidden;
    finish(new Response(null, { status: 204 }));
    await retried;
  });

  it("explains a failed reconciliation like the connection page", async () => {
    const { invalidated } = await setup();
    answer = () => Response.json({ error: "eventsub_reconcile_failed" }, { status: 502 });

    await expect(writes.retryChat.run()).rejects.toThrow();

    expect(await screen.findByText(channelError(new ApiError(502, "eventsub_reconcile_failed")))).toBeInTheDocument();
    expect(invalidated()).toContainEqual(keys.subscriptions("1234"));
    // Der Server speichert auch beim Scheitern einen neuen Stand, aus dem `chat` folgt.
    expect(invalidated()).toContainEqual(keys.widgets("1234"));
  });
});

describe("asking before showing during a stream", () => {
  it("names the effect and offers to show anyway", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ live_since: Date.now() - 60_000 })));
    renderDashboard(<LiveAsk channelId="1234" channelName="Fixture Channel" />);
    await waitFor(() => expect(fetch).toHaveBeenCalled());

    const asked = confirmLive("show");

    expect(await screen.findByText("Das Einblenden wirkt sofort im Stream von Fixture Channel."))
      .toBeInTheDocument();
    fireEvent.click(await screen.findByRole("button", { name: "Trotzdem einblenden" }));
    await expect(Promise.resolve(asked)).resolves.toBe(true);
  });
});
