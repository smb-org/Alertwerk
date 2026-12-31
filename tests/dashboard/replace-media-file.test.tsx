import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { ReplaceMediaFile } from "../../src/dashboard/sections/ReplaceMediaFile";
import { sendUpload } from "../../src/dashboard/sections/media-upload";
import { measureUploaded } from "../../src/dashboard/loudness/after-upload";
import { Toasts } from "../../src/dashboard/shell/Toasts";
import { renderDashboard } from "./test-utils";

vi.mock("../../src/dashboard/sections/media-upload", () => ({
  acceptedTypes: "image/png,video/webm", readDuration: vi.fn(async () => 0), sendUpload: vi.fn()
}));

vi.mock("../../src/dashboard/loudness/after-upload", () => ({ measureUploaded: vi.fn() }));

beforeAll(() => {
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) { this.open = true; };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) { this.open = false; };
});
afterEach(() => { cleanup(); vi.mocked(sendUpload).mockReset(); });

function choose(): File {
  renderDashboard(<><ReplaceMediaFile channelId="1234" media={{ id: 7, name: "clip", kind: "image" }} className="x" /><Toasts /></>);
  const file = new File(["x"], "neu.png", { type: "image/png" });
  fireEvent.change(document.querySelector("[data-media-replace]")!, { target: { files: [file] } });
  return file;
}

describe("ReplaceMediaFile", () => {
  it("misst die neue Datei, sobald der Server sie bestätigt", async () => {
    const saved = { id: 7, kind: "image", url: "/media/neu", trim_start_ms: null, trim_end_ms: null };
    vi.mocked(sendUpload).mockResolvedValue(saved);
    const file = choose();
    await waitFor(() => expect(measureUploaded).toHaveBeenCalledWith(expect.anything(), "1234", saved, file));
  });

  it("bietet bei zu kurzer Datei beide Wege und ersetzt dieselbe Datei ohne Zuschnitt", async () => {
    vi.mocked(sendUpload).mockRejectedValueOnce(new Error("trim_exceeds_file")).mockResolvedValue(null);
    const file = choose();
    expect(await screen.findByRole("button", { name: "Andere Datei wählen" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Ohne Zuschnitt ersetzen" }));
    await waitFor(() => expect(sendUpload).toHaveBeenCalledTimes(2));
    expect(vi.mocked(sendUpload).mock.calls[1]).toEqual([
      "/api/c/1234/media/7/file", file, 0, undefined, { "x-aw-drop-trim": "1" }]);
    expect(document.querySelector("[data-media-trim-ask]")).toBeNull();
  });

  it("„Andere Datei wählen“ öffnet die Dateiwahl und lädt nichts", async () => {
    vi.mocked(sendUpload).mockRejectedValueOnce(new Error("trim_exceeds_file"));
    choose();
    const other = await screen.findByRole("button", { name: "Andere Datei wählen" });
    const click = vi.spyOn(HTMLInputElement.prototype, "click").mockImplementation(() => {});
    fireEvent.click(other);
    expect(click).toHaveBeenCalledOnce();
    expect(document.querySelector("[data-media-trim-ask]")).toBeNull();
    expect(sendUpload).toHaveBeenCalledOnce();
    click.mockRestore();
  });

  it.each([
    ["upload_timeout", /Das Hochladen hat zu lange gedauert\./u],
    ["forbidden", /Du darfst in diesem Kanal keine Medien hochladen\./u],
    ["authorization_unavailable", /Die Berechtigung ließ sich gerade nicht prüfen\./u]
  ])("nennt nach %s den Grund", async (code, expected) => {
    vi.mocked(sendUpload).mockRejectedValueOnce(new Error(code));
    choose();
    expect(await screen.findByText(expected)).toBeVisible();
  });
});
