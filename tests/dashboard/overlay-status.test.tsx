import { act } from "@testing-library/react";
import { focusManager, onlineManager } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createDashboardClient } from "../../src/dashboard/data/client";
import { overlayState, useConnectionLinks, useConnectionStatus } from "../../src/dashboard/sections/connection-data";
import { HeaderOverlayStatus } from "../../src/dashboard/shell/OverlayStatus";
import { renderDashboard } from "./test-utils";

type Socket = { connected?: boolean; count?: number; ready?: boolean } | undefined;

interface Call { path: string; signal: AbortSignal | null | undefined }

let calls: Call[];
let statusSocket: Socket;
let statusMode: "ok" | "hang" | "fail";
let linksHang: boolean;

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
    if (path.endsWith("/links")) return linksHang ? hang() : Promise.resolve(Response.json({ links: {} }));
    if (statusMode === "hang") return hang();
    if (statusMode === "fail" || !onlineManager.isOnline()) return Promise.reject(new TypeError("Failed to fetch"));
    return Promise.resolve(Response.json({ overlay_socket: statusSocket, live_since: null }));
  }));
}

function Fixture() {
  useConnectionStatus("1234");
  useConnectionStatus("1234");
  useConnectionLinks("1234");
  return <HeaderOverlayStatus channelId="1234" />;
}

function mount() {
  return renderDashboard(<Fixture />, createDashboardClient());
}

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
    ["ready false", { connected: true, count: 1, ready: false }, false, "disconnected"],
    ["ready missing, socket open", { connected: true, count: 1 }, false, "unknown"],
    ["ready not a boolean, socket open", { connected: true, ready: "yes" as unknown as boolean }, false, "unknown"],
    ["ready missing, no socket", { connected: false, count: 0 }, false, "disconnected"],
    ["both missing", {}, false, "unknown"],
    ["overlay_socket missing", undefined, false, "unknown"]
  ] as Array<[string, Socket, boolean, string]>)("maps every overlay answer to a state: %s", (_name, socket, failed, expected) => {
    expect(overlayState(socket, failed)).toBe(expected);
  });
});

describe("header overlay status", () => {
  it("warns when a socket is open but no overlay can play", async () => {
    statusSocket = { connected: true, count: 1, ready: false };
    mount();
    await advance(0);
    expect(chip()).toHaveTextContent("Overlay getrennt");
    expect(chip()).toHaveAttribute("data-state", "error");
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
    expect(chip()).toHaveTextContent("Overlay getrennt");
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

  it("applies the deadline to the status request only", async () => {
    linksHang = true;
    mount();
    await advance(30_000);
    const links = calls.filter((call) => call.path.endsWith("/links"));
    expect(links).toHaveLength(1);
    expect(links[0]?.signal?.aborted).toBe(false);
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

