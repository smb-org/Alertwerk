import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { renderSceneSection, sceneAlert } from "./scene-test-utils";

const row = (id: number): HTMLElement => document.querySelector<HTMLElement>(`.scene-list-row[data-target-id="${String(id)}"]`)!;
const openRow = (id: number): void => { fireEvent.click(row(id).querySelector("[data-scene-open]")!); };
/** Name im Editor, solange er offen ist. */
const editorName = (): string | undefined =>
  document.querySelector<HTMLInputElement>("[data-editor-workspace]:not([hidden]) [data-alert-name]")?.value;
const sceneTab = (): HTMLElement => screen.getByRole("tab", { name: "Szene" });

/** Alert 41 ruht nach einem Tastendruck, sein Schreiben bleibt offen. */
async function moved(options: Parameters<typeof renderSceneSection>[1] = {}) {
  const app = renderSceneSection(undefined, { deferAlertPlacementWrite: true, ...options });
  await screen.findByRole("button", { name: "Raid öffnen" });
  app.addAlert(sceneAlert({ id: 42, record_id: "other-record", name: "Other" }));
  fireEvent.click(sceneTab());
  await waitFor(() => expect(row(42)).not.toBeNull());
  await waitFor(() => expect(screen.getByLabelText("Raid X %")).toBeEnabled());
  fireEvent.click(row(41));
  fireEvent.keyDown(row(41), { key: "ArrowRight" });
  return app;
}
const release = async (app: ReturnType<typeof renderSceneSection>): Promise<void> => {
  await act(async () => { app.finishAlertPlacementWrite(); await new Promise((resolve) => setTimeout(resolve, 20)); });
};

describe("Öffnen während einer Verschiebung", () => {
  it("öffnet nur den zuletzt verlangten Alert", async () => {
    const app = await moved();
    openRow(41);
    openRow(42);
    expect(editorName()).toBe("Other");
    await release(app);
    expect(editorName()).toBe("Other");
  });

  it.each([
    ["eine spätere Auswahl", () => { fireEvent.click(row(42)); }],
    ["eine Navigation", () => { fireEvent.click(screen.getByRole("tab", { name: "Alerts" })); }]
  ])("verwirft den wartenden Auftrag durch %s", async (_, later) => {
    const app = await moved();
    openRow(41);
    later();
    await release(app);
    expect(editorName()).not.toBe("Raid");
  });

  it("öffnet aus der Schnellsuche nach dem Schreiben", async () => {
    const app = await moved();
    fireEvent.click(document.querySelector("[data-test-jump]")!);
    expect(editorName()).not.toBe("Raid");
    await release(app);
    await waitFor(() => expect(editorName()).toBe("Raid"));
  });

  it("bleibt in der Szene, wenn das Schreiben vor dem Sprung scheitert", async () => {
    vi.stubGlobal("confirm", () => true);
    const app = await moved({ sceneAlertConflict: true });
    fireEvent.click(document.querySelector("[data-test-jump]")!);
    await release(app);
    await waitFor(() => expect(sceneTab()).toHaveAttribute("aria-selected", "true"));
    expect(editorName()).not.toBe("Raid");
    expect(await screen.findByText(/inzwischen geändert/u)).toBeInTheDocument();
  });
});
