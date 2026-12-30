import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LiveDesk } from "../../src/dashboard/live/LiveDesk";
import { LiveAsk } from "../../src/dashboard/shell/live-ask";
import { Toasts } from "../../src/dashboard/shell/Toasts";
import { WidgetsSection } from "../../src/dashboard/widgets/WidgetsSection";
import { defaultHotWordsSettings } from "../../src/shared/hot-words";
import type { OverlayInfo } from "../../src/shared/overlays";
import { DEFAULT_WIDGET_PLACE, type WidgetView } from "../../src/shared/widgets";
import { renderDashboard } from "./test-utils";

/* Szenen je Widget in „Widgets“ und Pult. */

const live = { shown_at: Date.UTC(2026, 0, 2, 20, 15), hide_at: Date.UTC(2026, 0, 3), notice: null };
const longName = "Ein sehr langer Name für eine Szene 0001";

function scene(key: string, name: string): OverlayInfo {
  return { key, record_id: key === "main" ? null : `record-${key}`, revision: key === "main" ? null : 1, name,
    w: 1920, h: 1080, url: null, alerts: 0, widgets: 0, topfi: false, connected: 0 };
}
const two = [scene("main", "Gaming"), scene("s1", "IRL")];

function widget(keys: string[], shown: string[] = [], patch: Partial<WidgetView> = {}): WidgetView {
  return {
    id: 7, record_id: "record-a", revision: 3, kind: "hot_words", name: "Hot Words", settings: { ...defaultHotWordsSettings() },
    place: DEFAULT_WIDGET_PLACE, live: shown.length > 0 ? live : null, chat: "ok", overlay_outdated: false, overlay_denied: false, address_host: null, address_revision: null,
    places: keys.map((overlay) => ({ overlay, place: DEFAULT_WIDGET_PLACE })), shown_in: shown, ...patch
  };
}

let stored: WidgetView[];
/** `null`: `GET /overlays` scheitert. */
let scenes: OverlayInfo[] | null;
let sent: Array<{ path: string; body: unknown }>;
let sceneReads: number;
let liveSince: number | null;
/** Was `POST …/show` antwortet; ohne Angabe gelingt es und zeigt das Widget überall. */
let respondShow: (() => Response) | null;

beforeEach(() => {
  stored = [widget(["main", "s1"])];
  scenes = two;
  sent = [];
  sceneReads = 0;
  liveSince = null;
  respondShow = null;
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const path = new URL(String(input), "https://alertwerk.test").pathname.replace(/^\/api\/c\/1234/u, "");
    const method = init.method ?? "GET";
    if (method === "GET" && path === "/widgets") return Response.json({ widgets: stored });
    if (method === "GET" && path === "/overlays") {
      sceneReads += 1;
      return scenes ? Response.json({ overlays: scenes }) : Response.json({ error: "link_signing_unavailable" }, { status: 503 });
    }
    if (method === "GET" && path === "/status") return Response.json({ configured: {}, unconfigured: [], live_since: liveSince });
    if (method === "GET" && path === "/events") return Response.json({ events: [] });
    if (method === "GET" && path === "/counters") return Response.json({ counters: [] });
    if (method === "GET" && path === "/rules") return Response.json({ rules: [] });
    if (method === "GET") return Response.json({});
    sent.push({ path, body: init.body ? JSON.parse(String(init.body)) : null });
    if (path.endsWith("/show")) {
      if (respondShow) return respondShow();
      stored = stored.map((item) => ({ ...item, live, shown_in: item.places.map(({ overlay }) => overlay) }));
    }
    return new Response(null, { status: 204 });
  }));
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const flush = () => act(() => new Promise<void>((done) => { setTimeout(done, 0); }));
const onJump = vi.fn();
const onPlace = vi.fn();

const places = [
  { place: "desk", view: () => <LiveDesk channelId="1234" active role="owner" onOpenEvent={vi.fn()} onOpenView={vi.fn()} onJump={onJump} /> },
  { place: "page", view: () => <WidgetsSection channelId="1234" active role="owner" onPlaceInScene={onPlace} /> }
];

describe.each(places)("scenes of a widget: $place", ({ place, view }) => {
  beforeEach(() => { onJump.mockClear(); onPlace.mockClear(); });

  async function open() {
    renderDashboard(<><Toasts /><LiveAsk channelId="1234" channelName="Fixture Channel" />{view()}</>);
    await waitFor(() => expect(document.querySelector(".wg-switch")).not.toBeNull());
    await waitFor(() => expect(sceneReads).toBeGreaterThan(0));
    await flush();
  }

  const stateText = () => document.querySelector(".wg-state p")!.textContent;
  const button = (name: string) => screen.getByRole("button", { name });
  const absent = (name: string | RegExp) => expect(screen.queryByRole("button", { name })).not.toBeInTheDocument();
  /** Wohin der Sprung führt, auf beiden Seiten gleich geschrieben. */
  const jumps = () => place === "desk" ? onJump.mock.calls.map(([target]) => [target.target, target.scene])
    : onPlace.mock.calls.map(([id, key]) => [`widget:${String(id)}`, key]);

  it("names the scenes while hidden", async () => {
    await open();
    expect(stateText()).toBe("Ausgeblendet · liegt in Gaming, IRL · Chat verbunden");
    expect(button("Einblenden: Hot Words")).toBeEnabled();
    absent(/Überall einblenden/u);
  });

  it("names the scenes while shown in all of them", async () => {
    stored = [widget(["main", "s1"], ["main", "s1"])];
    await open();
    expect(stateText()).toBe("Eingeblendet seit 20:15 in Gaming, IRL · Chat verbunden");
    expect(button("Ausblenden: Hot Words")).toBeEnabled();
    absent(/Überall einblenden/u);
  });

  it("offers to show everywhere when shown in a part, without naming a scene to the server", async () => {
    stored = [widget(["main", "s1"], ["main"])];
    await open();
    expect(stateText()).toBe("Eingeblendet seit 20:15 in 1 von 2 Szenen (Gaming) · Chat verbunden");
    expect(button("Ausblenden: Hot Words")).toBeEnabled();
    fireEvent.click(button("Überall einblenden: Hot Words"));
    await waitFor(() => expect(sent).toEqual([{ path: "/widgets/7/show", body: { expected_record_id: "record-a" } }]));
  });

  const everywhere = "Überall einblenden: Hot Words";
  const showEverywhere = () => {
    button(everywhere).focus();
    fireEvent.click(button(everywhere));
  };

  it("hands the focus to the switch only once the link is gone", async () => {
    stored = [widget(["main", "s1"], ["main"])];
    await open();
    showEverywhere();
    expect(document.activeElement).toBe(button(everywhere));
    await waitFor(() => expect(screen.queryByRole("button", { name: everywhere })).not.toBeInTheDocument());
    await flush();
    expect(document.activeElement).toBe(button("Ausblenden: Hot Words"));
  });

  it("keeps the focus on the link when the live question is cancelled", async () => {
    liveSince = Date.now();
    stored = [widget(["main", "s1"], ["main"])];
    await open();
    showEverywhere();
    fireEvent.click(await screen.findByRole("button", { name: "Abbrechen" }));
    await flush();
    expect(sent).toEqual([]);
    expect(document.activeElement).toBe(button(everywhere));
  });

  it("keeps the focus on the link when the server declines", async () => {
    respondShow = () => Response.json({ error: "chat_unavailable" }, { status: 409 });
    stored = [widget(["main", "s1"], ["main"])];
    await open();
    showEverywhere();
    await waitFor(() => expect(sent).toHaveLength(1));
    await flush();
    expect(document.activeElement).toBe(button(everywhere));
  });

  it("leaves the focus where the user has put it meanwhile", async () => {
    stored = [widget(["main", "s1"], ["main"])];
    await open();
    showEverywhere();
    const elsewhere = document.body.appendChild(document.createElement("button"));
    elsewhere.focus();
    await waitFor(() => expect(screen.queryByRole("button", { name: everywhere })).not.toBeInTheDocument());
    await flush();
    expect(document.activeElement).toBe(elsewhere);
    elsewhere.remove();
  });

  it("hides in all scenes", async () => {
    stored = [widget(["main", "s1"], ["s1"])];
    await open();
    fireEvent.click(button("Ausblenden: Hot Words"));
    await waitFor(() => expect(sent).toEqual([{ path: "/widgets/7/hide", body: { expected_record_id: "record-a" } }]));
  });

  it("locks showing everywhere for the same reason as showing", async () => {
    stored = [widget(["main", "s1"], ["main"], { chat: "error" })];
    await open();
    expect(button("Überall einblenden: Hot Words")).toBeDisabled();
    expect(button("Ausblenden: Hot Words")).toBeEnabled();
    expect(stateText()).toContain("Chat-Abo fehlgeschlagen.");
  });

  it.each([["two scenes", two], ["one scene", [two[0]!]], ["no list", null]])(
    "locks the switch of a widget in no scene and offers to place it, with %s", async (_, list) => {
    scenes = list;
    stored = [widget([])];
    await open();
    expect(stateText()).toBe("Liegt in keiner Szene.");
    expect(button("Einblenden: Hot Words")).toBeDisabled();
    // Die Seite stellt ab zwei Szenen jede zur Wahl, statt nur in den Editor zu führen.
    if (place === "page" && list?.length === 2) {
      absent(/platzieren/u);
      fireEvent.click(button("Zu IRL hinzufügen"));
      expect(onPlace.mock.calls).toEqual([[7, "s1", true]]);
      return;
    }
    expect(screen.getAllByRole("button", { name: /platzieren/u })).toHaveLength(1);
    fireEvent.click(button("In einer Szene platzieren"));
    expect(jumps()).toEqual([["widget:7", undefined]]);
  });

  it("stays as it is with a single scene", async () => {
    scenes = [two[0]!];
    stored = [widget(["main"], ["main"])];
    await open();
    expect(stateText()).toBe("Eingeblendet seit 20:15 · Chat verbunden");
    absent(/Überall|Gaming/u);
  });

  it("counts the scenes when the list cannot be read, and stays usable", async () => {
    scenes = null;
    stored = [widget(["main", "s1"], ["s1"])];
    await open();
    expect(stateText()).toBe("Eingeblendet seit 20:15 in 1 von 2 Szenen · Chat verbunden");
    expect(button("Ausblenden: Hot Words")).toBeEnabled();
    expect(button("Überall einblenden: Hot Words")).toBeEnabled();
  });

  it("says nothing about scenes without the list while it lies in the first only", async () => {
    scenes = null;
    stored = [widget(["main"])];
    await open();
    expect(stateText()).toBe("Ausgeblendet · Chat verbunden");
    expect(button("Einblenden: Hot Words")).toBeEnabled();
  });

  it("counts instead of guessing a name the list does not know yet", async () => {
    stored = [widget(["main", "s9"])];
    await open();
    expect(stateText()).toBe("Ausgeblendet · liegt in 2 Szenen · Chat verbunden");
  });

  it("keeps long names in full in the text and in the title", async () => {
    scenes = [scene("main", longName), scene("s1", `${longName} B`), scene("s2", `${longName} C`)];
    stored = [widget(["main", "s1", "s2"])];
    await open();
    const where = document.querySelector<HTMLElement>(".wg-where")!;
    expect(where.textContent).toBe(`Ausgeblendet · liegt in ${longName}, ${longName} B, ${longName} C`);
    expect(where.title).toBe(where.textContent);
  });

  it("reads the list once", async () => {
    await open();
    expect(sceneReads).toBe(1);
  });
});

describe("scenes of a widget: the jumps of the page", () => {
  beforeEach(() => { onPlace.mockClear(); });
  const open = async () => {
    renderDashboard(<WidgetsSection channelId="1234" active role="owner" onPlaceInScene={onPlace} />);
    await screen.findByRole("button", { name: /platzieren/u });
    await waitFor(() => expect(sceneReads).toBe(1));
    await flush();
  };
  const jumpNames = () => screen.getAllByRole("button", { name: /platzieren/u })
    .map((item) => item.getAttribute("aria-label") ?? item.textContent);

  it("offers one line with a jump per scene and none in the head", async () => {
    scenes = [...two, scene("s2", "Pause")];
    stored = [widget(["s1", "s2"])];
    await open();
    const list = screen.getByRole("list", { name: "Platzieren in" });
    expect(screen.getByText("Platzieren in")).toBeVisible();
    expect(within(list).getAllByRole("button").map((item) => item.textContent)).toEqual(["IRL", "Pause"]);
    expect(jumpNames()).toEqual(["In IRL platzieren", "In Pause platzieren"]);
    fireEvent.click(screen.getByRole("button", { name: "In Pause platzieren" }));
    expect(onPlace.mock.calls).toEqual([[7, "s2"]]);
  });

  it("lists the other scenes apart under „Hinzufügen zu“", async () => {
    scenes = [...two, scene("s2", "Pause")];
    stored = [widget(["s1"])];
    await open();
    const buttons = within(screen.getByRole("list", { name: "Hinzufügen zu" })).getAllByRole("button");
    expect(buttons.map((item) => item.textContent)).toEqual(["Gaming", "Pause"]);
    expect(buttons.map((item) => item.getAttribute("aria-label"))).toEqual(["Zu Gaming hinzufügen", "Zu Pause hinzufügen"]);
    expect(jumpNames()).toEqual(["In IRL platzieren"]);
    fireEvent.click(screen.getByRole("button", { name: "Zu Pause hinzufügen" }));
    expect(onPlace.mock.calls).toEqual([[7, "s2", true]]);
  });

  it("offers nothing to add while the widget lies everywhere", async () => {
    stored = [widget(["main", "s1"])];
    await open();
    expect(screen.queryByRole("list", { name: "Hinzufügen zu" })).not.toBeInTheDocument();
  });

  it("offers a single jump without a scene while the names are missing", async () => {
    scenes = null;
    stored = [widget(["main", "s1"])];
    await open();
    expect(screen.queryByText("Platzieren in")).not.toBeInTheDocument();
    expect(jumpNames()).toEqual(["In einer Szene platzieren"]);
    fireEvent.click(screen.getByRole("button", { name: "In einer Szene platzieren" }));
    expect(onPlace.mock.calls).toEqual([[7]]);
  });

  it("stays as it is with a single scene", async () => {
    scenes = [two[0]!];
    stored = [widget(["main"])];
    await open();
    expect(jumpNames()).toEqual(["In der Szene platzieren"]);
    expect(screen.queryByText("Platzieren in")).not.toBeInTheDocument();
    expect(screen.queryByText("Hinzufügen zu")).not.toBeInTheDocument();
  });
});
