import { openViewWhenReady, viewLink, openSceneWhenReady } from "./navigation";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { focusManager, onlineManager, type QueryClient } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createDashboardClient } from "../../src/dashboard/data/client";
import { keys } from "../../src/dashboard/data/keys";
import { adoptSceneUrl } from "../../src/dashboard/scenes/scene-data";
import { overlayState, useConnectionLinks, useConnectionStatus } from "../../src/dashboard/sections/connection-data";
import { HeaderOverlayStatus } from "../../src/dashboard/shell/OverlayStatus";
import { SettingsPage } from "../../src/dashboard/shell/SettingsPage";
import { Toasts } from "../../src/dashboard/shell/Toasts";
import { renderDashboard } from "./test-utils";

type Socket = { connected?: boolean; count?: number; ready?: boolean; trim_outdated?: boolean; order_outdated?: boolean; volume_outdated?: boolean } | undefined;
const ORDER_HINT = "Die Overlay-Seite in OBS kennt den eingestellten Ablauf der Sprachausgabe noch nicht. Lade die Browserquelle in OBS neu. Bis dahin spricht die Stimme am Anfang, und manche Ebenen erscheinen zu früh.";

interface Call { path: string; signal: AbortSignal | null | undefined }

let calls: Call[];
let statusSocket: Socket;
let statusMode: "ok" | "hang" | "fail" | "forbidden";
let linksHang: boolean;
let respondLinks: () => Response | Promise<Response>;
let respondConfig: () => Response;
let statusScenes: Array<{ key: string; name: string; connected: boolean; count: number }> | undefined;
let onOpenScenes: ReturnType<typeof vi.fn<() => boolean>>;

function setVisibility(state: "visible" | "hidden"): void {
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
  document.dispatchEvent(new Event("visibilitychange", { bubbles: true }));
}

function stubFetch(): void {
  vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL, init: RequestInit = {}) => {
    const path = new URL(String(input), "https://alertwerk.test").pathname;
    calls.push({ path, signal: init.signal });
    const hang = () => new Promise<Response>((_resolve, reject) => {
      init.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
    });
    if (path.endsWith("/links")) return linksHang ? hang() : Promise.resolve(respondLinks());
    if (path.endsWith("/config")) return Promise.resolve(respondConfig());
    if (statusMode === "hang") return hang();
    if (statusMode === "forbidden") return Promise.resolve(Response.json({ error: "forbidden" }, { status: 403 }));
    if (statusMode === "fail" || !onlineManager.isOnline()) return Promise.reject(new TypeError("Failed to fetch"));
    return Promise.resolve(Response.json({ overlay_socket: statusSocket, scenes: statusScenes, live_since: null }));
  }));
}

function Fixture() {
  useConnectionStatus("1234");
  useConnectionStatus("1234");
  useConnectionLinks("1234");
  return <HeaderOverlayStatus channelId="1234" onOpenConnection={() => true} onOpenScenes={onOpenScenes} />;
}

function mount() {
  return renderDashboard(<Fixture />, createDashboardClient());
}

const sceneConfig = (w: number, h: number) =>
  Response.json({ config: { alert_box: { preset: "custom", w, h } }, block_terms: [], revision: 1 });
const linkCalls = () => calls.filter((call) => call.path.endsWith("/links"));
const statusCalls = () => calls.filter((call) => call.path.endsWith("/status"));
const chip = () => document.querySelector("[data-shell-status]") as HTMLElement;
async function advance(ms: number): Promise<void> {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
}

beforeEach(() => {
  vi.useFakeTimers();
  calls = [];
  statusSocket = { connected: true, count: 1, ready: true };
  statusMode = "ok";
  linksHang = false;
  respondLinks = () => Response.json({ links: {} });
  respondConfig = () => sceneConfig(1920, 1080);
  statusScenes = undefined;
  onOpenScenes = vi.fn<() => boolean>(() => true);
  stubFetch();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(document, "visibilityState");
  focusManager.setFocused(undefined);
  onlineManager.setOnline(true);
});

describe("overlay state", () => {
  it.each([
    ["failed request", { connected: true, count: 1, ready: true }, true, "unknown"],
    ["ready true", { connected: true, count: 1, ready: true }, false, "ready"],
    ["ready false", { connected: true, count: 1, ready: false }, false, "unready"],
    ["ready false, count missing", { connected: true, ready: false }, false, "unready"],
    ["ready false, no socket", { connected: false, count: 0, ready: false }, false, "disconnected"],
    ["ready missing, socket open", { connected: true, count: 1 }, false, "unknown"],
    ["ready not a boolean, socket open", { connected: true, ready: "yes" as unknown as boolean }, false, "unknown"],
    ["ready missing, no socket", { connected: false, count: 0 }, false, "disconnected"],
    ["both missing", {}, false, "unknown"],
    ["overlay_socket missing", undefined, false, "unknown"]
  ] as Array<[string, Socket, boolean, string]>)("maps every overlay answer to a state: %s", (_name, socket, failed, expected) => {
    expect(overlayState(socket, failed)).toBe(expected);
  });
});

const scenesWith = (...connected: boolean[]) => connected.map((isOpen, index) =>
  ({ key: index === 0 ? "main" : `s${String(index)}`, name: `Szene ${String(index)}`, connected: isOpen, count: isOpen ? 1 : 0 }));

describe("header overlay status with scenes", () => {
  it("keeps the count of pages with a single scene", async () => {
    statusScenes = scenesWith(true);
    mount();
    await advance(0);
    expect(chip()).toHaveTextContent("Overlay verbunden · 1");
  });

  it.each([
    ["all", [true, true, true], "3 von 3 Szenen verbunden"],
    ["one", [false, true, false], "1 von 3 Szenen verbunden"]
  ])("counts the connected scenes without a warning: %s", async (_name, connected, text) => {
    statusScenes = scenesWith(...connected);
    mount();
    await advance(0);
    expect(chip()).toHaveTextContent(text);
    expect(chip()).toHaveAttribute("data-state", "ok");
    expect(chip().tagName).toBe("SPAN");
  });

  it("warns only when no scene is connected and leads to the scenes", async () => {
    statusScenes = scenesWith(false, false, false);
    statusSocket = { connected: false, count: 0, ready: false };
    mount();
    await advance(0);
    expect(chip()).toHaveTextContent("Keine Szene verbunden");
    // Die Testseite liest die Links selbst; das Aufklappfeld fragt nichts dazu.
    const before = linkCalls().length;
    fireEvent.click(chip());
    const popover = document.querySelector("[data-overlay-popover]") as HTMLElement;
    expect(popover).toHaveAccessibleName("Szene in OBS verbinden");
    expect(popover).not.toHaveTextContent("Overlay-URL");
    expect(popover).not.toHaveTextContent("Breite");
    expect(linkCalls()).toHaveLength(before);
    const link = within(popover).getByRole("link", { name: "Zu den Szenen" });
    expect(link).toHaveAttribute("href", "#szenen");
    fireEvent.click(link);
    expect(onOpenScenes).toHaveBeenCalledTimes(1);
    expect(document.querySelector("[data-overlay-popover]")).toBeNull();
  });

  it("copies the new address after a rotation in this tab", async () => {
    statusScenes = scenesWith(false);
    statusSocket = { connected: false, count: 0, ready: false };
    const writeText = vi.fn(async () => {});
    const descriptor = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    let url = "https://alertwerk.test/o?signed=old";
    respondLinks = () => Response.json({ links: { overlay: url } });
    const { client } = mount();
    await advance(0);
    url = "https://alertwerk.test/o?signed=new";
    await act(() => adoptSceneUrl(client, "1234", "main", url));
    fireEvent.click(chip());
    await advance(0);
    fireEvent.click(document.querySelector<HTMLButtonElement>("[data-overlay-popover] button.btn-small")!);
    await advance(0);
    expect(writeText.mock.calls).toEqual([[url]]);
    if (descriptor) Object.defineProperty(navigator, "clipboard", descriptor);
    else Reflect.deleteProperty(navigator, "clipboard");
  });

  it("keeps URL and size in the popover with a single scene", async () => {
    statusScenes = scenesWith(false);
    statusSocket = { connected: false, count: 0, ready: false };
    respondLinks = () => Response.json({ links: { overlay: "https://alertwerk.test/o?signed=o" } });
    mount();
    await advance(0);
    fireEvent.click(chip());
    await advance(0);
    const popover = document.querySelector("[data-overlay-popover]") as HTMLElement;
    expect(popover).toHaveAccessibleName("Szene in OBS verbinden");
    expect(within(popover).getByRole("button", { name: "Overlay-URL kopieren" })).toBeEnabled();
    expect(popover).toHaveTextContent("1920 × 1080 px");
    expect(within(popover).queryByRole("link", { name: "Zu den Szenen" })).toBeNull();
  });
});

describe("header overlay status", () => {
  it.each([["one scene", scenesWith(true)], ["several scenes", scenesWith(true, false)]])(
    "warns when a socket is open but no overlay can play, and says what helps: %s", async (_name, scenes) => {
    statusScenes = scenes;
    statusSocket = { connected: true, count: 1, ready: false };
    mount();
    await advance(0);
    expect(chip()).toHaveTextContent(/^Overlay nicht bereit$/u);
    expect(chip()).toHaveAttribute("data-state", "error");
    fireEvent.click(chip());
    const popover = document.querySelector("[data-overlay-popover]") as HTMLElement;
    expect(popover).toHaveAccessibleName("Overlay nicht bereit");
    expect(popover).toHaveTextContent("Lade die Browserquelle in OBS neu.");
    // Die Adresse stimmt schon: kein Weg, sie noch einmal einzutragen.
    expect(within(popover).queryByRole("button", { name: /Overlay-URL/u })).toBeNull();
    expect(within(popover).queryByRole("link", { name: "Zu den Szenen" })).toBeNull();
    expect(within(popover).getByRole("link", { name: "Verbindung und Status" })).toBeInTheDocument();
  });

  it("calls a connected overlay outdated only when the worker says so", async () => {
    statusSocket = { connected: true, count: 1, ready: true, trim_outdated: true };
    mount();
    await advance(0);
    expect(chip()).toHaveTextContent("Overlay veraltet");
    expect(chip()).toHaveAttribute("data-state", "warning");
    expect(chip().tagName).toBe("BUTTON");

    statusSocket = { connected: true, count: 1, ready: true, trim_outdated: false };
    await advance(15_100);
    expect(chip()).toHaveTextContent("Overlay verbunden · 1");
    expect(chip()).toHaveAttribute("data-state", "ok");
  });

  it("does not mark an older worker without the field or a disconnected overlay as outdated", async () => {
    statusSocket = { connected: true, count: 1, ready: true };
    mount();
    await advance(0);
    expect(chip()).toHaveTextContent("Overlay verbunden · 1");
    statusSocket = { connected: true, count: 1, ready: false, trim_outdated: true };
    await advance(15_100);
    expect(chip()).toHaveTextContent("Overlay nicht bereit");
    expect(chip()).toHaveAttribute("data-state", "error");
  });

  it("explains the outdated overlay in a popover that leads to the connection view", async () => {
    statusSocket = { connected: true, count: 1, ready: true, trim_outdated: true };
    mount();
    await advance(0);
    fireEvent.click(chip());
    const popover = document.querySelector("[data-overlay-popover]") as HTMLElement;
    expect(popover).toHaveTextContent("bis dahin laufen zugeschnittene Videos in voller Länge");
    expect(within(popover).getByRole("link", { name: "Verbindung und Status" })).toBeInTheDocument();
  });

  it("explains the missing order after the voice", async () => {
    statusSocket = { connected: true, count: 1, ready: true, trim_outdated: false, order_outdated: true };
    mount();
    await advance(0);
    expect(chip()).toHaveTextContent("Overlay veraltet");
    fireEvent.click(chip());
    const popover = document.querySelector("[data-overlay-popover]") as HTMLElement;
    expect(within(popover).getByText(ORDER_HINT)).toBeInTheDocument();
    expect(popover).not.toHaveTextContent("älter als der Zuschnitt");
  });

  it("explains an overlay that does not know the volume of single videos", async () => {
    statusSocket = { connected: true, count: 1, ready: true, volume_outdated: true };
    mount();
    await advance(0);
    expect(chip()).toHaveTextContent("Overlay veraltet");
    fireEvent.click(chip());
    const popover = document.querySelector("[data-overlay-popover]") as HTMLElement;
    expect(popover).toHaveTextContent("leiser oder stumm gestellte Videos in der Lautstärke des Alerts");
    expect(popover).not.toHaveTextContent("älter als der Zuschnitt");
  });

  it("shows both texts when both reasons apply", async () => {
    statusSocket = { connected: true, count: 1, ready: true, trim_outdated: true, order_outdated: true };
    mount();
    await advance(0);
    fireEvent.click(chip());
    const popover = document.querySelector("[data-overlay-popover]") as HTMLElement;
    expect(within(popover).getByText(ORDER_HINT)).toBeInTheDocument();
    expect(popover).toHaveTextContent("älter als der Zuschnitt");
  });

  it("stays undecided while an older worker omits ready", async () => {
    statusSocket = { connected: true, count: 1 };
    mount();
    await advance(0);
    expect(chip()).toHaveTextContent("Overlay-Status nicht verfügbar");
    statusSocket = { connected: true, count: 1, ready: true };
    await advance(15_100);
    expect(chip()).toHaveTextContent("Overlay verbunden · 1");
    statusSocket = { connected: true, count: 1, ready: false };
    await advance(15_100);
    expect(chip()).toHaveTextContent("Overlay nicht bereit");
  });

  it("shows the status as unavailable after a failed refresh", async () => {
    mount();
    await advance(0);
    expect(chip()).toHaveTextContent("Overlay verbunden · 1");
    statusMode = "fail";
    await advance(15_000 + 1_200);
    expect(chip()).toHaveTextContent("Overlay-Status nicht verfügbar");
    statusMode = "ok";
    await advance(15_100);
    expect(chip()).toHaveTextContent("Overlay verbunden · 1");
  });

  it("gives up on a hanging status request", async () => {
    statusMode = "hang";
    mount();
    await advance(20_900);
    expect(chip()).toHaveTextContent("Verbindung wird geprüft");
    await advance(200);
    expect(chip()).toHaveTextContent("Overlay-Status nicht verfügbar");
    expect(statusCalls()).toHaveLength(2);
    expect(statusCalls().every((call) => call.signal?.aborted)).toBe(true);
  });

  it("reports the status as unavailable while offline", async () => {
    mount();
    await advance(0);
    expect(chip()).toHaveTextContent("Overlay verbunden · 1");
    onlineManager.setOnline(false);
    await advance(15_100);
    expect(chip()).toHaveTextContent("Overlay verbunden · 1");
    await advance(1_100);
    expect(chip()).toHaveTextContent("Overlay-Status nicht verfügbar");
  });

  it("recovers after a hanging or offline request", async () => {
    mount();
    await advance(0);
    onlineManager.setOnline(false);
    await advance(16_100);
    expect(chip()).toHaveTextContent("Overlay-Status nicht verfügbar");
    onlineManager.setOnline(true);
    await advance(0);
    expect(chip()).toHaveTextContent("Overlay verbunden · 1");
    statusMode = "hang";
    await advance(15_000 + 21_100);
    expect(chip()).toHaveTextContent("Overlay-Status nicht verfügbar");
    statusMode = "ok";
    await advance(15_100);
    expect(chip()).toHaveTextContent("Overlay verbunden · 1");
  });

  it("does not fall back to checking after a failed first load", async () => {
    statusMode = "fail";
    mount();
    await advance(1_100);
    expect(chip()).toHaveTextContent("Overlay-Status nicht verfügbar");
    statusMode = "hang";
    await advance(15_000 + 5_000);
    expect(statusCalls().length).toBeGreaterThan(2);
    expect(chip()).toHaveTextContent("Overlay-Status nicht verfügbar");
  });

  it("gives up on a hanging links request after one retry", async () => {
    linksHang = true;
    mount();
    await advance(10_100);
    expect(linkCalls()).toHaveLength(1);
    expect(linkCalls()[0]?.signal?.aborted).toBe(true);
    await advance(1_000 + 10_100);
    expect(linkCalls()).toHaveLength(2);
    expect(linkCalls().every((call) => call.signal?.aborted)).toBe(true);
    await advance(30_000);
    expect(linkCalls()).toHaveLength(2);
  });

  it("does not retry a refused status request", async () => {
    statusMode = "forbidden";
    mount();
    await advance(5_000);
    expect(statusCalls()).toHaveLength(1);
  });

  it("does not retry a refused links request", async () => {
    respondLinks = () => Response.json({ error: "forbidden" }, { status: 403 });
    mount();
    await advance(5_000);
    expect(linkCalls()).toHaveLength(1);
  });

  it("aborts a hanging status request when the last observer leaves", async () => {
    statusMode = "hang";
    const view = mount();
    await advance(100);
    expect(statusCalls()).toHaveLength(1);
    expect(statusCalls()[0]?.signal?.aborted).toBe(false);
    view.unmount();
    expect(statusCalls()[0]?.signal?.aborted).toBe(true);
  });

  it("refreshes the status every 15 seconds while the tab is visible", async () => {
    mount();
    await advance(0);
    expect(statusCalls()).toHaveLength(1);
    await advance(14_900);
    expect(statusCalls()).toHaveLength(1);
    await advance(200);
    expect(statusCalls()).toHaveLength(2);
  });

  it("pauses while the tab is hidden and refreshes on return", async () => {
    mount();
    await advance(0);
    setVisibility("hidden");
    await advance(20_000);
    expect(statusCalls()).toHaveLength(1);
    setVisibility("visible");
    await advance(0);
    expect(statusCalls()).toHaveLength(2);
  });
});


const overlayUrl = "https://alertwerk.test/overlay/current";
const popover = () => document.querySelector<HTMLElement>("[data-overlay-popover]");
// Nur im Popover suchen: Die Szene hat ebenfalls einen Knopf "Overlay-URL kopieren".
const popoverButton = (name: string) => {
  const element = popover();
  return element && within(element).queryByRole("button", { name });
};
const copyButton = () => popoverButton("Overlay-URL kopieren");
const retryButton = () => popoverButton("Erneut versuchen");

describe("overlay popover", () => {
  let writeText: ReturnType<typeof vi.fn>;

  function PopoverFixture() {
    return <>
      <Toasts />
      <header className="global-header" tabIndex={-1}>
        <HeaderOverlayStatus channelId="1234" onOpenConnection={() => true} onOpenScenes={() => true} />
      </header>
      <button type="button" data-alert-back>← Alerts</button>
      <input aria-label="Feld" />
    </>;
  }

  async function mountDisconnected(options: { client?: QueryClient } = {}): Promise<QueryClient> {
    const client = options.client ?? createDashboardClient();
    renderDashboard(<PopoverFixture />, client);
    await advance(0);
    return client;
  }

  it("stays open when Safari gives the header the focus on tap", async () => {
    await mountDisconnected();
    const header = chip().parentElement as HTMLElement;
    header.tabIndex = -1;
    act(() => header.focus());
    fireEvent.click(chip());
    await advance(100);
    expect(document.querySelector("[data-overlay-popover]")).not.toBeNull();
  });

  async function toggle(): Promise<void> {
    act(() => chip().focus());
    fireEvent.pointerDown(chip());
    fireEvent.click(chip());
    await advance(20);
  }

  async function connect(): Promise<void> {
    statusSocket = { connected: true, count: 1, ready: true };
    await advance(15_100);
    expect(chip()).toHaveTextContent("Overlay verbunden · 1");
  }

  beforeEach(() => {
    statusSocket = { connected: false, count: 0, ready: false };
    respondLinks = () => Response.json({ links: { overlay: overlayUrl } });
    writeText = vi.fn(async () => undefined);
    vi.stubGlobal("navigator", Object.create(window.navigator, { clipboard: { value: { writeText } } }) as Navigator);
  });

  it("opens the popover only while disconnected", async () => {
    await mountDisconnected();
    expect(chip().tagName).toBe("BUTTON");
    expect(chip()).toHaveAttribute("data-overlay-warning");
    expect(popover()).toBeNull();
    await toggle();
    expect(popover()).toHaveAccessibleName("Szene in OBS verbinden");
    await connect();
    expect(chip().tagName).toBe("SPAN");
    expect(chip()).not.toHaveAttribute("data-overlay-warning");
    expect(popover()).toBeNull();
    statusMode = "fail";
    await advance(16_200);
    expect(chip()).toHaveTextContent("Overlay-Status nicht verfügbar");
    expect(chip().tagName).toBe("SPAN");
  });

  it("exposes the expanded state and the controlled popover", async () => {
    await mountDisconnected();
    expect(chip()).toHaveAttribute("aria-expanded", "false");
    await toggle();
    expect(chip()).toHaveAttribute("aria-expanded", "true");
    expect(chip().getAttribute("aria-controls")).toBe(popover()!.id);
    expect(chip().nextElementSibling).toBe(popover());
    expect(chip()).toHaveFocus();
    await toggle();
    expect(chip()).toHaveAttribute("aria-expanded", "false");
    expect(popover()).toBeNull();
    expect(chip()).toHaveFocus();
  });

  it("copies the overlay URL from the popover and keeps it open", async () => {
    await mountDisconnected();
    await toggle();
    act(() => copyButton()!.focus());
    fireEvent.click(copyButton()!);
    await advance(20);
    expect(writeText.mock.calls).toEqual([[overlayUrl]]);
    expect(document.querySelector("[data-toast]")).toHaveTextContent("Overlay-URL kopiert.");
    expect(popover()).not.toBeNull();
    expect(copyButton()).toHaveFocus();
  });

  it("shows the saved portrait size and follows a saved change", async () => {
    respondConfig = () => sceneConfig(1080, 1920);
    const client = await mountDisconnected();
    await toggle();
    expect(popover()).toHaveTextContent("In OBS als Browserquelle einfügen, Breite × Höhe: 1080 × 1920 px.");
    act(() => { client.setQueryData(keys.config("1234"), { config: { alert_box: { preset: "custom", w: 800, h: 300 } } }); });
    await advance(0);
    expect(popover()).toHaveTextContent("Breite × Höhe: 800 × 300 px.");
  });

  it("points to the scene when the size is not loaded", async () => {
    respondConfig = () => Response.json({ error: "forbidden" }, { status: 403 });
    await mountDisconnected();
    await toggle();
    expect(popover()).toHaveTextContent("In OBS als Browserquelle einfügen. Die Größe steht in der Szene.");
    expect(popover()).not.toHaveTextContent("Breite × Höhe");
  });

  it("ignores a cached URL until the reload answers", async () => {
    const client = createDashboardClient();
    client.setQueryData(keys.links("1234"), { links: { overlay: "https://alertwerk.test/overlay/rotated" } });
    let answer!: (response: Response) => void;
    respondLinks = () => new Promise<Response>((resolve) => { answer = resolve; });
    await mountDisconnected({ client });
    await toggle();
    expect(copyButton()).toBeDisabled();
    answer(Response.json({ links: { overlay: overlayUrl } }));
    await advance(0);
    expect(copyButton()).toBeEnabled();
    fireEvent.click(copyButton()!);
    await advance(0);
    expect(writeText.mock.calls).toEqual([[overlayUrl]]);
  });

  it("never offers a cached URL after a failed reload", async () => {
    const client = createDashboardClient();
    client.setQueryData(keys.links("1234"), { links: { overlay: "https://alertwerk.test/overlay/rotated" } });
    respondLinks = () => Response.json({ error: "forbidden" }, { status: 403 });
    await mountDisconnected({ client });
    await toggle();
    expect(popover()).toHaveTextContent("Die Overlay-URL konnte nicht geladen werden.");
    expect(copyButton()).toBeNull();
    expect(retryButton()).toBeEnabled();
  });

  it("reloads the URL on every opening", async () => {
    await mountDisconnected();
    expect(linkCalls()).toHaveLength(0);
    await toggle();
    expect(linkCalls()).toHaveLength(1);
    await toggle();
    await toggle();
    expect(linkCalls()).toHaveLength(2);
  });

  it("offers a retry when the URL cannot be loaded", async () => {
    respondLinks = () => Response.json({ links: {} });
    await mountDisconnected();
    await toggle();
    expect(popover()).toHaveTextContent("Die Overlay-URL konnte nicht geladen werden.");
    let answer!: (response: Response) => void;
    respondLinks = () => new Promise<Response>((resolve) => { answer = resolve; });
    act(() => retryButton()!.focus());
    fireEvent.click(retryButton()!);
    await advance(20);
    expect(copyButton()).toBeDisabled();
    expect(popover()).toHaveFocus();
    answer(Response.json({ links: { overlay: overlayUrl } }));
    await advance(20);
    expect(copyButton()).toBeEnabled();
    expect(popover()).toHaveFocus();
  });

  it("falls back to the retry and keeps the focus when a later reload fails", async () => {
    const client = await mountDisconnected();
    await toggle();
    act(() => copyButton()!.focus());
    respondLinks = () => Response.json({ error: "forbidden" }, { status: 403 });
    await act(async () => { await client.invalidateQueries({ queryKey: keys.links("1234") }); });
    await advance(20);
    expect(copyButton()).toBeNull();
    expect(retryButton()).toBeEnabled();
    expect(popover()).toHaveFocus();
  });

  // Gilt auch für eingeladene Kanäle: Der Server liefert ihnen die URL, ein 409 ist ein echter Ladefehler.
  it("offers a retry for a 409", async () => {
    respondLinks = () => Response.json({ error: "channel_not_active" }, { status: 409 });
    await mountDisconnected();
    await toggle();
    expect(retryButton()).toBeEnabled();
  });

  it("offers a retry after a hanging links request within about 21 seconds", async () => {
    linksHang = true;
    await mountDisconnected();
    await toggle();
    expect(copyButton()).toBeDisabled();
    await advance(20_500);
    expect(retryButton()).toBeNull();
    await advance(1_000);
    expect(popover()).toHaveTextContent("Die Overlay-URL konnte nicht geladen werden.");
    expect(retryButton()).toBeEnabled();
    expect(linkCalls()).toHaveLength(2);
  });

  it("removes its listeners and the observer once the overlay is connected", async () => {
    const disconnect = vi.fn();
    vi.stubGlobal("ResizeObserver", class { observe = vi.fn(); disconnect = disconnect; unobserve = vi.fn(); });
    const removed = vi.spyOn(document, "removeEventListener");
    await mountDisconnected();
    await toggle();
    await connect();
    expect(popover()).toBeNull();
    const types = removed.mock.calls.map(([type]) => type);
    expect(types).toContain("focusin");
    expect(types).toContain("pointerdown");
    expect(disconnect).toHaveBeenCalled();
    removed.mockRestore();
  });

  it("closes on an outside press without moving the focus", async () => {
    await mountDisconnected();
    await toggle();
    act(() => copyButton()!.focus());
    fireEvent.pointerDown(popover()!);
    expect(popover()).not.toBeNull();
    fireEvent.pointerDown(document.body);
    await advance(20);
    expect(popover()).toBeNull();
    expect(chip()).not.toHaveFocus();
  });

  it("closes when the focus moves on", async () => {
    await mountDisconnected();
    await toggle();
    act(() => copyButton()!.focus());
    await advance(20);
    expect(popover()).not.toBeNull();
    const field = screen.getByLabelText("Feld");
    act(() => field.focus());
    await advance(20);
    expect(popover()).toBeNull();
    expect(field).toHaveFocus();
  });

  it("stays open when the focus returns within the same frame", async () => {
    await mountDisconnected();
    await toggle();
    act(() => copyButton()!.focus());
    act(() => { screen.getByLabelText("Feld").focus(); copyButton()!.focus(); });
    await advance(20);
    expect(popover()).not.toBeNull();
  });

  it.each([["popover", copyButton], ["chip", chip]] as const)(
    "moves the focus to the page header when the overlay connects: focus in the %s", async (_name, target) => {
      await mountDisconnected();
      await toggle();
      act(() => target()!.focus());
      await connect();
      expect(popover()).toBeNull();
      expect(document.querySelector(".global-header")).toHaveFocus();
    });

  it("leaves the focus alone when it is elsewhere", async () => {
    await mountDisconnected();
    await toggle();
    expect(popover()).not.toBeNull();
    const field = screen.getByLabelText("Feld");
    act(() => field.focus());
    await advance(20);
    // React stellt den Fokus nach einem Commit selbst wieder her, deshalb zusätzlich der Aufruf.
    const headerFocus = vi.spyOn(document.querySelector<HTMLElement>(".global-header")!, "focus");
    await connect();
    expect(headerFocus).not.toHaveBeenCalled();
    expect(field).toHaveFocus();
  });

  it("leaves the focus alone after a press next to the popover", async () => {
    await mountDisconnected();
    await toggle();
    expect(popover()).not.toBeNull();
    fireEvent.pointerDown(document.body);
    act(() => chip().blur());
    const headerFocus = vi.spyOn(document.querySelector<HTMLElement>(".global-header")!, "focus");
    await connect();
    expect(headerFocus).not.toHaveBeenCalled();
    expect(document.body).toHaveFocus();
  });

  it("starts closed after a second disconnect", async () => {
    await mountDisconnected();
    await toggle();
    await connect();
    statusSocket = { connected: true, count: 1, ready: false };
    await advance(15_100);
    expect(chip()).toHaveTextContent("Overlay nicht bereit");
    expect(chip()).toHaveAttribute("aria-expanded", "false");
    expect(popover()).toBeNull();
  });

  describe("when the editor hides the chip", () => {
    let resize: (width: number, height: number) => void;

    beforeEach(() => {
      let notify: ResizeObserverCallback = () => undefined;
      let observed: Element | null = null;
      vi.stubGlobal("ResizeObserver", class {
        constructor(callback: ResizeObserverCallback) { notify = callback; }
        observe(element: Element) { observed = element; }
        unobserve() { observed = null; }
        disconnect() { observed = null; }
      });
      resize = (width, height) => {
        expect(observed).toBe(chip());
        act(() => notify([{ contentRect: { width, height } } as ResizeObserverEntry], {} as ResizeObserver));
      };
    });

    it("closes and hands the focus to the editor", async () => {
      await mountDisconnected();
      await toggle();
      resize(1200, 40);
      expect(popover()).not.toBeNull();
      resize(0, 0);
      expect(popover()).toBeNull();
      expect(document.querySelector("[data-alert-back]")).toHaveFocus();
      const onKeyDown = vi.fn();
      document.addEventListener("keydown", onKeyDown);
      fireEvent.keyDown(document.activeElement!, { key: "Escape" });
      document.removeEventListener("keydown", onKeyDown);
      expect(onKeyDown).toHaveBeenCalledOnce();
      resize(1440, 40);
      expect(popover()).toBeNull();
    });

    it("closes without touching a focus that is elsewhere", async () => {
      await mountDisconnected();
      await toggle();
      const field = screen.getByLabelText("Feld");
      act(() => field.focus());
      resize(0, 0);
      expect(popover()).toBeNull();
      expect(field).toHaveFocus();
    });
  });
});

describe("overlay popover on the settings page", () => {
  beforeEach(() => {
    vi.useRealTimers();
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const path = new URL(String(input), "https://alertwerk.test").pathname;
      if (path === "/api/channels") return Response.json({ user_id: "42", channels: [
        { channelId: "1234", login: "fixture_channel", displayName: "Fixture Channel", status: "active", role: "owner" }
      ] });
      if (path.endsWith("/alerts")) return Response.json({ alerts: [{ id: 41, record_id: "scene-alert", name: "Raid", revision: 1,
        doc: { v: 2, volume: 0.8, sound_media_id: null, ai: { enabled: false, prompt: "" },
          tts: { enabled: false, provider: "google", voice: "de-DE-Neural2-B", read_user_text: false },
          duration: { mode: "fixed", min_ms: 4_000, max_ms: 4_000 }, layers: [],
          frame: { w: 1920, h: 1080, x: 0, y: 0, sw: 100 } } }] });
      if (path.endsWith("/media")) return Response.json({ media: [] });
      if (path.endsWith("/config")) return sceneConfig(1920, 1080);
      if (path.endsWith("/voices")) return Response.json({ voice: "de-DE-Neural2-B" });
      if (path.endsWith("/links")) return Response.json({ links: { overlay: overlayUrl } });
      if (path.endsWith("/rules/counts")) return Response.json({ counts: {} });
      if (path.endsWith("/rules")) return Response.json({ rules: [] });
      if (path.endsWith("/topfi/status")) return Response.json({ ready: false });
      if (path.endsWith("/topfi")) return Response.json({ enabled: false, embed: {}, scene_place: {
        scene: { w: 1920, h: 1080 }, x: 64, y: 28, sw: 27
      } });
      if (path.endsWith("/status")) return Response.json({ configured: {}, unconfigured: [],
        overlay_socket: { connected: false, count: 0, ready: false }, queue_size: 0 });
      if (path.endsWith("/lists")) return Response.json({ lists: [] });
      if (path.endsWith("/subscriptions")) return Response.json({ subscriptions: { ids: [] } });
      return Response.json({});
    }));
  });

  async function openPopover(): Promise<HTMLElement> {
    const button = await screen.findByRole("button", { name: "Keine Szene verbunden" });
    act(() => button.focus());
    fireEvent.click(button);
    await waitFor(() => expect(copyButton()).toBeEnabled());
    return popover()!;
  }

  const openTab = async (name: string) => await openViewWhenReady(name);

  it("closes on Escape, focuses the chip and leaves the page untouched", async () => {
    renderDashboard(<SettingsPage channelId="1234" />);
    await screen.findByRole("button", { name: "Keine Szene verbunden" });
    // Vorlagen gibt es auf einer Linie, die Seite beginnt auf dem Linienplan.
    fireEvent.click(document.querySelector<HTMLButtonElement>('[data-open-line="channel.raid"]')!);
    const template = await waitFor(() => {
      const button = document.querySelector<HTMLButtonElement>("[data-rule-template]");
      expect(button).not.toBeNull();
      return button!;
    });
    fireEvent.click(template);
    expect(template).toHaveAttribute("aria-expanded", "true");
    await openPopover();
    act(() => copyButton()!.focus());
    fireEvent.keyDown(copyButton()!, { key: "Escape" });
    expect(popover()).toBeNull();
    expect(chip()).toHaveFocus();
    expect(template).toHaveAttribute("aria-expanded", "true");
    fireEvent.keyDown(chip(), { key: "Escape" });
    expect(template).toHaveAttribute("aria-expanded", "false");
  });

  it("does not show an unsaved scene size", async () => {
    renderDashboard(<SettingsPage channelId="1234" />);
    await openSceneWhenReady();
    await screen.findByLabelText("Raid in der Szene");
    fireEvent.change(document.querySelector("[data-box-preset]")!, { target: { value: "9:16" } });
    expect(document.querySelector("[data-obs-size]")).toHaveTextContent("1080 × 1920");
    expect(await openPopover()).toHaveTextContent("Breite × Höhe: 1920 × 1080 px.");
  });

  it("opens the connection section from the link", async () => {
    renderDashboard(<SettingsPage channelId="1234" />);
    const link = within(await openPopover()).getByRole("link", { name: "Verbindung und Status" });
    expect(link).toHaveAttribute("href", "#kanal/verbindung");
    act(() => link.focus());
    fireEvent.click(link);
    expect(popover()).toBeNull();
    const tab = viewLink("Verbindung und Status");
    expect(tab).toHaveAttribute("aria-current", "page");
    await waitFor(() => expect(tab).toHaveFocus());
    expect(window.location.hash).toBe("#kanal/verbindung");
  });

  it("stays open when leaving the editor is declined", async () => {
    renderDashboard(<SettingsPage channelId="1234" />);
    await openTab("Alerts");
    fireEvent.click(await screen.findByRole("button", { name: "Raid öffnen" }));
    fireEvent.change(await waitFor(() => {
      const name = document.querySelector("[data-alert-name]");
      expect(name).not.toBeNull();
      return name!;
    }), { target: { value: "Raid neu" } });
    const confirm = vi.fn().mockReturnValue(false);
    vi.stubGlobal("confirm", confirm);
    const link = within(await openPopover()).getByRole("link", { name: "Verbindung und Status" });
    act(() => link.focus());
    fireEvent.click(link);
    expect(confirm).toHaveBeenCalledWith("Im Alert-Editor gibt es ungespeicherte Änderungen. Trotzdem den Bereich wechseln?");
    expect(popover()).not.toBeNull();
    expect(link).toHaveFocus();
    expect(viewLink("Alerts")).toHaveAttribute("aria-current", "page");
  });

  it("gives the page header a programmatic focus target", async () => {
    renderDashboard(<SettingsPage channelId="1234" />);
    await screen.findByRole("button", { name: "Keine Szene verbunden" });
    expect(document.querySelector("header.global-header")).toHaveAttribute("tabindex", "-1");
  });
});
