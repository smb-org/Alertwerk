import { fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SettingsPage } from "../../src/dashboard/shell/SettingsPage";
import { registerDraft } from "../../src/dashboard/shell/drafts";
import { hashOf, places, viewFromHash } from "../../src/dashboard/shell/views";
import { openViewWhenReady, viewLink } from "./navigation";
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
  it("gives every view its own address and reads it back", () => {
    const views = places.flatMap((place) => [...place.views]);
    expect(views).toHaveLength(12);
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
    await openViewWhenReady(section === "alerts" ? "Alerts" : "Szene");
    const address = window.location.hash;
    const go = vi.spyOn(window.history, "go").mockImplementation(() => undefined);
    const unregister = registerDraft(section, { dirty: true, valid: true, save: async () => undefined, discard: () => undefined });
    const confirm = vi.fn(() => false);
    vi.stubGlobal("confirm", confirm);

    back("/", { view: 0 });

    expect(confirm).toHaveBeenCalledOnce();
    expect(go).toHaveBeenCalledWith(1);
    expect(shown()).toBe(section);
    // Das Zurückgehen meldet sich selbst noch einmal und fragt dann nicht wieder.
    back(address, { view: 1 });
    expect(confirm).toHaveBeenCalledOnce();

    confirm.mockReturnValue(true);
    back("/", { view: 0 });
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
