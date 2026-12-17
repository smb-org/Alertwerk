import { screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readSceneSize, useSavedSceneSize } from "../../src/dashboard/data/scene-size";
import { renderDashboard } from "./test-utils";

afterEach(() => vi.unstubAllGlobals());

describe("readSceneSize", () => {
  it("reads portrait and custom scene sizes", () => {
    expect(readSceneSize({ alert_box: { w: 1080, h: 1920 } })).toEqual({ w: 1080, h: 1920 });
    expect(readSceneSize({ alert_box: { preset: "custom", w: 800, h: 300 } })).toEqual({ w: 800, h: 300 });
  });

  it("returns null for a missing or invalid scene size", () => {
    expect(readSceneSize(undefined)).toBeNull();
    expect(readSceneSize({})).toBeNull();
    expect(readSceneSize({ alert_box: { w: 800 } })).toBeNull();
    expect(readSceneSize({ alert_box: { w: "800", h: 300 } })).toBeNull();
    expect(readSceneSize({ alert_box: { w: 0, h: 300 } })).toBeNull();
    expect(readSceneSize({ alert_box: { w: 800, h: -1 } })).toBeNull();
    expect(readSceneSize({ alert_box: { w: 800.5, h: 300 } })).toBeNull();
  });
});

describe("useSavedSceneSize", () => {
  function Probe() {
    const size = useSavedSceneSize("c1");
    return <output data-testid="size">{size ? `${size.w}x${size.h}` : "none"}</output>;
  }

  it("returns the saved size from GET /config", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(
      JSON.stringify({ config: { alert_box: { w: 1080, h: 1920 } }, revision: 1 }),
      { status: 200, headers: { "content-type": "application/json" } })));
    renderDashboard(<Probe />);
    await waitFor(() => expect(screen.getByTestId("size")).toHaveTextContent("1080x1920"));
  });
});
