import { fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { clearToast } from "../../src/dashboard/shell/toast";
import { renderSceneSection, sceneAlert } from "./scene-test-utils";

afterEach(() => { vi.unstubAllGlobals(); clearToast(); });

describe("Alert-Text und Sprechtext", () => {
  it("edits the main text, inserts a variable at the cursor, and previews sample values", async () => {
    renderSceneSection();
    fireEvent.click(await screen.findByRole("button", { name: "Raid öffnen" }));
    const text = document.querySelector<HTMLTextAreaElement>('[data-property="text"]')!;
    expect(text).toHaveValue("{name} ist da!");
    text.setSelectionRange(0, 0);
    fireEvent.click(document.querySelector('[data-editor-panel="layer"] [data-placeholder="name"]')!);
    expect(text).toHaveValue("{name}{name} ist da!");
    expect(document.querySelector("[data-alert-text]")).toHaveTextContent("{name}{name} ist da!");
    expect(document.querySelector("[data-alert-text-preview]")).toHaveTextContent("Raider42");

    fireEvent.click(document.querySelector<HTMLInputElement>('[data-property="ai.enabled"]')!);
    expect(document.querySelector("[data-alert-text]")?.parentElement).toHaveTextContent("Ersatztext");
    expect(document.querySelector("[data-alert-text-preview]")).toHaveTextContent("Mit KI (Beispiel)");
  });

  it("creates a main text layer when an alert has none", async () => {
    const alert = sceneAlert();
    const layer = alert.doc.layers[0];
    if (layer?.type === "text") layer.role = null;
    renderSceneSection(alert);
    fireEvent.click(await screen.findByRole("button", { name: "Raid öffnen" }));
    fireEvent.click(screen.getByRole("tab", { name: "Alert" }));
    fireEvent.click(screen.getByRole("button", { name: "Haupttext anlegen" }));
    expect(document.querySelector('[data-layer-list] [data-layer-id="main"]')).toBeInTheDocument();
    expect(document.querySelector('[data-alert-text]')).toBeInTheDocument();
  });

  it("shows optional spoken text only when TTS is on and removes a blank template", async () => {
    const app = renderSceneSection();
    fireEvent.click(await screen.findByRole("button", { name: "Raid öffnen" }));
    fireEvent.click(document.querySelector<HTMLInputElement>('[data-property="tts.enabled"]')!);
    const spoken = document.querySelector<HTMLTextAreaElement>('[data-property="tts.text"]')!;
    expect(spoken).toBeInTheDocument();
    expect(spoken.placeholder).toBe("Leer = der angezeigte Text wird vorgelesen");
    fireEvent.change(spoken, { target: { value: "   " } });
    fireEvent.blur(spoken);
    fireEvent.click(screen.getByRole("button", { name: "Speichern" }));
    expect((app.latestAlert.doc as { tts: { text?: string } }).tts.text).toBeUndefined();
  });

  it("shows subscription-upgrade variable chips and previews their German sample values", async () => {
    renderSceneSection();
    fireEvent.click(await screen.findByRole("button", { name: "Raid öffnen" }));
    fireEvent.change(document.querySelector("[data-preview-type]")!, { target: { value: "channel.subscribe" } });

    const chips = [...document.querySelectorAll<HTMLButtonElement>('[data-editor-panel="layer"] [data-placeholder]')]
      .map((button) => `{${button.dataset.placeholder!}}`);
    expect(chips).toEqual(expect.arrayContaining(["{previous_tier}", "{upgrade_kind}", "{duration_months}"]));
    expect(document.querySelector('[data-editor-panel="layer"] [data-placeholder="duration_months"]'))
      .toHaveTextContent("Gekaufte Monate");
    const text = document.querySelector<HTMLTextAreaElement>('[data-property="text"]')!;
    fireEvent.change(text, { target: { value: "{previous_tier} · {upgrade_kind} · {duration_months}" } });
    expect(document.querySelector("[data-alert-text-preview]")).toHaveTextContent("Stufe 1 · Höhere Stufe · 1");

    fireEvent.click(document.querySelector<HTMLInputElement>('[data-property="tts.enabled"]')!);
    expect([...document.querySelectorAll<HTMLButtonElement>("[data-tts-text-chips] button")]
      .map((button) => `{${button.dataset.placeholder!}}`)).toEqual(expect.arrayContaining([
      "{previous_tier}", "{upgrade_kind}", "{duration_months}"
    ]));
  });

  it("keeps speech-only TTS available when an alert has no main text layer", async () => {
    const alert = sceneAlert();
    const main = alert.doc.layers[0];
    if (main?.type === "text") main.role = null;
    alert.doc.tts = { enabled: true, provider: "google", voice: "de-DE-Neural2-B", read_user_text: false, text: "Willkommen {name}" };
    renderSceneSection(alert);
    fireEvent.click(await screen.findByRole("button", { name: "Raid öffnen" }));

    expect(document.querySelector('[data-property="tts.text"]')).toBeInTheDocument();
    expect(document.querySelector("[data-composition-warning-inline]")).toHaveTextContent("KI");
    expect(document.querySelector("[data-composition-warning-inline]")).not.toHaveTextContent("TTS");
  });

  it("warns when TTS has no main text and no spoken text", async () => {
    const alert = sceneAlert();
    const main = alert.doc.layers[0];
    if (main?.type === "text") main.role = null;
    alert.doc.tts = { enabled: true, provider: "google", voice: "de-DE-Neural2-B", read_user_text: false, text: "   " };
    renderSceneSection(alert);
    fireEvent.click(await screen.findByRole("button", { name: "Raid öffnen" }));

    expect(document.querySelector("[data-composition-warning-inline]")).toHaveTextContent("TTS");
  });
});
