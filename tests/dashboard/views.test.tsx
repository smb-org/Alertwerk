import { act, fireEvent, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SettingsPage } from "../../src/dashboard/shell/SettingsPage";
import { registerDraft } from "../../src/dashboard/shell/drafts";
import { useViewHistory } from "../../src/dashboard/shell/useViewHistory";
import { addressFromHash, hashOf, places, viewFromHash, type ViewAddress } from "../../src/dashboard/shell/views";
import { fakeHistory } from "./fake-history";
import { openViewWhenReady, viewLink } from "./navigation";
import { answerLeave } from "./scene-test-utils";
import { renderDashboard } from "./test-utils";

const stubApi = () => vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
  const path = new URL(String(input), "https://alertwerk.test").pathname;
  if (path === "/api/channels") return Response.json({ user_id: "1234", channels: [
    { channelId: "1234", login: "fixture_channel", displayName: "Fixture Channel", status: "active", role: "owner" }
  ] });
  if (path.endsWith("/rules")) return Response.json({ rules: [] });
  return Response.json({});
}));

const shown = () => document.querySelector("[data-active-panel]")?.getAttribute("data-active-panel");
const back = (hash: string, state: unknown) => {
  window.history.replaceState(state, "", hash);
  window.dispatchEvent(new PopStateEvent("popstate", { state }));
};

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("addresses of the views", () => {
  it("has eight places in this order", () => {
    expect(places.map(({ label }) => label)).toEqual(
      ["Live", "Regeln", "Szenen", "Alerts", "Widgets", "Material", "Kanal", "Änderungen"]);
    expect(places.find(({ id }) => id === "alerts")!.views).toHaveLength(1);
  });

  it("names a scene behind the view and reads it back", () => {
    expect(hashOf("scene")).toBe("#szenen");
    expect(hashOf("scene", "irl")).toBe("#szenen/irl");
    expect(addressFromHash("#szenen")).toEqual({ view: "scene", detail: null });
    expect(addressFromHash("#szenen/")).toEqual({ view: "scene", detail: null });
    for (const detail of ["main", "irl", "ä b/c%"]) expect(addressFromHash(hashOf("scene", detail))).toEqual({ view: "scene", detail });
    expect(addressFromHash("#szenen/%")).toEqual({ view: "scene", detail: "%" });
    expect(addressFromHash("#alerts/szene")).toEqual({ view: "scene", detail: null });
    expect(addressFromHash("#regeln/irl")).toEqual({ view: "desk", detail: null });
  });

  it("gives every view its own address and reads it back", () => {
    const views = places.flatMap((place) => [...place.views]);
    expect(views).toHaveLength(15);
    for (const view of views) expect(viewFromHash(hashOf(view.id))).toBe(view.id);
    expect(viewFromHash("#material/zaehler")).toBe("counters");
    expect(viewFromHash("#material")).toBe("media");
    expect(viewFromHash("#kanal")).toBe("connection");
    expect(viewFromHash("#live")).toBe("desk");
    expect(viewFromHash("#live/ereignisse")).toBe("event-log");
  });

  it.each(["", "#", "#nirgends", "#material/nirgends", "#connection"])("leads %j to the start view", (hash) => {
    expect(viewFromHash(hash)).toBe("desk");
  });

  it("opens the view from the address and follows back and forward", async () => {
    stubApi();
    window.history.replaceState(null, "", "#material/zaehler");
    renderDashboard(<SettingsPage channelId="1234" />);
    await waitFor(() => expect(shown()).toBe("counters"));

    await openViewWhenReady("Listen");
    expect(window.location.hash).toBe("#material/listen");
    expect(window.history.state).toEqual({ view: 1 });

    back("#material/zaehler", { view: 0 });
    await waitFor(() => expect(shown()).toBe("counters"));
    expect(viewLink("Zähler")).toHaveAttribute("aria-current", "page");
  });

  it.each(["alerts", "scene"])("asks before back leaves unsaved changes in %s and steps forward again", async (section) => {
    stubApi();
    window.history.replaceState(null, "", "/");
    renderDashboard(<SettingsPage channelId="1234" />);
    await openViewWhenReady(section === "alerts" ? "Alerts" : "Szenen");
    const address = window.location.hash;
    const go = vi.spyOn(window.history, "go").mockImplementation(() => undefined);
    const unregister = registerDraft(section, { dirty: true, valid: true, save: async () => undefined, discard: () => undefined });
    // Die Szene fragt im eigenen Dialog, der Alert-Editor wie bisher im Browser.
    const confirm = vi.fn(() => false);
    vi.stubGlobal("confirm", confirm);
    const asked = () => section === "alerts" ? confirm.mock.calls.length : document.querySelectorAll("dialog[data-leave-ask][open]").length;

    act(() => back("/", { view: 0 }));

    expect(asked()).toBe(1);
    expect(go).toHaveBeenCalledWith(1);
    expect(shown()).toBe(section);
    // Das Zurückgehen meldet sich selbst noch einmal und fragt dann nicht wieder.
    act(() => back(address, { view: 1 }));
    expect(asked()).toBe(1);

    if (section === "alerts") {
      confirm.mockReturnValue(true);
      back("/", { view: 0 });
    } else {
      // „Verwerfen“ geht denselben Schritt im Verlauf noch einmal.
      await answerLeave("Verwerfen");
      expect(go).toHaveBeenLastCalledWith(-1);
      act(() => back("/", { view: 0 }));
    }
    await waitFor(() => expect(shown()).toBe("desk"));
    unregister();
  });

  it("asks only once when a hand-typed address would drop a draft", async () => {
    stubApi();
    window.history.replaceState(null, "", "#alerts");
    renderDashboard(<SettingsPage channelId="1234" />);
    await waitFor(() => expect(shown()).toBe("alerts"));
    const go = vi.spyOn(window.history, "go").mockImplementation(() => undefined);
    const unregister = registerDraft("alerts", { dirty: true, valid: true, save: async () => undefined, discard: () => undefined });
    vi.stubGlobal("confirm", vi.fn(() => false));

    back("#kanal/topfi", null);

    expect(go).toHaveBeenCalledWith(-1);
    expect(shown()).toBe("alerts");
    unregister();
    fireEvent.click(screen.getByRole("link", { name: "Regeln" }));
    expect(shown()).toBe("rules");
  });
});

describe("history of the views", () => {
  function setup(start: string) {
    const browser = fakeHistory(start);
    const canLeave = vi.fn<(from: ViewAddress, to: ViewAddress) => boolean>(() => true);
    const { result } = renderHook(() => useViewHistory(canLeave));
    const at = () => ({ view: result.current.view, detail: result.current.detail });
    return { browser, canLeave, at, select: (...to: Parameters<typeof result.current.select>) => act(() => { result.current.select(...to); }) };
  }

  it("goes back and forward between list and scenes", async () => {
    const { browser, at, select } = setup("#szenen");
    select("scene", "irl");
    select("scene", "main");
    select("desk");
    expect(browser.hashes()).toEqual(["#szenen", "#szenen/irl", "#szenen/main", "#live"]);
    await browser.go(-2);
    expect(at()).toEqual({ view: "scene", detail: "irl" });
    await browser.go(-1);
    expect(at()).toEqual({ view: "scene", detail: null });
    await browser.go(2);
    expect(at()).toEqual({ view: "scene", detail: "main" });
    expect(browser.hashes()).toHaveLength(4);
  });

  it("does not add an entry for the address already shown", () => {
    const { browser, select } = setup("#szenen/irl");
    select("scene", "irl");
    expect(browser.hashes()).toEqual(["#szenen/irl"]);
  });

  it.each(["at the start", "typed in"])("replaces the former address of the scene %s, and back does not return to it", async (how) => {
    const { browser, at } = setup(how === "typed in" ? "#live" : "#alerts/szene");
    if (how === "typed in") {
      await browser.type("#alerts/szene");
      expect(browser.hashes()).toEqual(["#live", "#szenen"]);
      await browser.go(-1);
      expect(at()).toEqual({ view: "desk", detail: null });
      expect(browser.hash()).toBe("#live");
      await browser.go(1);
    } else expect(browser.hashes()).toEqual(["#szenen"]);
    expect(at()).toEqual({ view: "scene", detail: null });
    expect(browser.hash()).toBe("#szenen");
  });

  it("stays on scene and address when leaving is refused, however the scene was reached", async () => {
    const { browser, canLeave, at } = setup("#live");
    await browser.type("#szenen");
    await browser.type("#szenen/irl");
    await browser.type("#szenen/main");
    await browser.go(-1);
    canLeave.mockClear().mockReturnValue(false);
    for (const step of [-1, 1, -2, -1]) {
      await browser.go(step);
      expect(canLeave.mock.lastCall![0]).toEqual({ view: "scene", detail: "irl" });
      expect(at()).toEqual({ view: "scene", detail: "irl" });
      expect(browser.hash()).toBe("#szenen/irl");
    }
    await browser.type("#szenen");
    expect(at()).toEqual({ view: "scene", detail: "irl" });
    expect(browser.hash()).toBe("#szenen/irl");
    expect(canLeave).toHaveBeenCalledTimes(5);
    canLeave.mockReturnValue(true);
    await browser.go(-1);
    expect(at()).toEqual({ view: "scene", detail: null });
    await browser.go(-1);
    expect(at()).toEqual({ view: "desk", detail: null });
  });

  it("keeps count when the same address is entered again", async () => {
    const { browser, canLeave, at, select } = setup("#szenen");
    select("scene", "irl");
    await browser.type("#szenen/irl");
    canLeave.mockReturnValue(false);
    await browser.go(-1);
    expect(at()).toEqual({ view: "scene", detail: "irl" });
    expect(browser.hash()).toBe("#szenen/irl");
  });

  it("keeps the place in the history over a reload", async () => {
    const first = setup("#live");
    first.select("scene");
    first.select("scene", "irl");
    const { result } = renderHook(() => useViewHistory(() => false));
    expect(result.current).toMatchObject({ view: "scene", detail: "irl" });
    expect(window.history.state).toEqual({ view: 2 });
  });
});
