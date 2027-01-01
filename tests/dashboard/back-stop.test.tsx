import { renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { registerBackStop } from "../../src/dashboard/shell/back-stop";
import { useViewHistory } from "../../src/dashboard/shell/useViewHistory";
import { hashOf } from "../../src/dashboard/shell/views";
import { fakeHistory } from "./fake-history";

afterEach(() => { vi.restoreAllMocks(); });

describe("Zurück, während ein Fenster offen ist", () => {
  it("schließt nur das Fenster, der nächste Schritt zurück verlässt die Ansicht", async () => {
    const history = fakeHistory(hashOf("desk"));
    const guard = vi.fn(() => true);
    const view = renderHook(() => useViewHistory(guard));
    await history.go(0);
    view.result.current.select("scene", "main");
    const stop = vi.fn(() => unregister());
    const unregister = registerBackStop(stop);

    await history.go(-1);
    expect(stop).toHaveBeenCalledOnce();
    expect(history.hash()).toBe(hashOf("scene", "main"));
    expect(view.result.current.view).toBe("scene");
    // Die Frage beim Verlassen kommt nicht, es wird ja nichts verlassen.
    expect(guard).toHaveBeenCalledOnce();

    await history.go(-1);
    expect(view.result.current.view).toBe("desk");
  });
});
