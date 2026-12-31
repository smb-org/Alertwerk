import { useState } from "react";
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { trimRangeLabel, VideoTrimDialog, type TrimDialogMedia } from "../../src/dashboard/sections/VideoTrimDialog";
import { keys } from "../../src/dashboard/data/keys";
import { getToastSnapshot } from "../../src/dashboard/shell/toast";
import { renderDashboard, testClient } from "./test-utils";

interface VideoState { readyState: number; duration: number; currentTime: number; ended: boolean; paused: boolean }

const video = (values: Partial<TrimDialogMedia> = {}): TrimDialogMedia =>
  ({ id: 14, name: "Clip.webm", url: "/clip.webm", duration_ms: 18_000, trim_start_ms: null, trim_end_ms: null, ...values });

type Handler = (method: string, path: string, body: unknown) => Response | Promise<Response>;

function stubApi(handler: Handler) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const path = new URL(String(input), "https://alertwerk.test").pathname.replace("/api/c/fixture", "");
    return handler(init.method ?? "GET", path, typeof init.body === "string" ? JSON.parse(init.body) : undefined);
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

/** Answers a PATCH like the server: the stored trim, normalized only where the test needs it. */
function savingApi(onPatch: (body: Record<string, unknown>) => void = () => undefined): ReturnType<typeof stubApi> {
  return stubApi((method, _path, body) => {
    if (method === "PATCH") {
      onPatch(body as Record<string, unknown>);
      return Response.json({ id: 14, name: "Clip.webm", kind: "video", bytes: 100, duration_ms: 18_000, ...(body as object) });
    }
    return Response.json({ media: [] });
  });
}

function patches(fetchMock: ReturnType<typeof stubApi>): unknown[] {
  return fetchMock.mock.calls.filter(([, init]) => init?.method === "PATCH").map(([, init]) => JSON.parse(String(init!.body)));
}

/** happy-dom loads no video: the test plays the browser and reports the metadata. */
function loadVideo(initial: Partial<VideoState> = {}): { element: HTMLVideoElement; state: VideoState } {
  const element = document.querySelector<HTMLVideoElement>("dialog video")!;
  const state: VideoState = { readyState: 1, duration: 18, currentTime: 0, ended: false, paused: true, ...initial };
  for (const key of ["readyState", "duration", "ended", "paused"] as const) {
    Object.defineProperty(element, key, { configurable: true, get: () => state[key] });
  }
  Object.defineProperty(element, "currentTime", { configurable: true, get: () => state.currentTime,
    set: (value: number) => { state.currentTime = value; } });
  element.play = vi.fn(() => {
    state.paused = false;
    element.dispatchEvent(new Event("play"));
    return Promise.resolve();
  });
  element.pause = vi.fn(() => {
    state.paused = true;
    element.dispatchEvent(new Event("pause"));
  });
  act(() => { element.dispatchEvent(new Event("loadedmetadata")); });
  return { element, state };
}

const start = () => screen.getByRole("spinbutton", { name: "Start bei" });
const end = () => screen.getByRole("spinbutton", { name: "Ende bei" });
const save = () => screen.getByRole("button", { name: /^(Speichern|Speichert …)$/u });
const errorLine = () => document.querySelector<HTMLElement>("[data-trim-error-line]")!;
const type = (field: HTMLElement, value: string) => fireEvent.change(field, { target: { value } });

/** Opens the dialog from a button, like the media card, so the focus can go back to it. */
function Harness({ media, channelId = "fixture" }: { media: TrimDialogMedia; channelId?: string }) {
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" onClick={() => setOpen(true)}>Zuschneiden</button>
    {open && <VideoTrimDialog channelId={channelId} media={media} onClose={() => setOpen(false)} />}
  </>;
}

function openDialog(media: TrimDialogMedia, client = testClient()) {
  const view = renderDashboard(<Harness media={media} />, client);
  const trigger = screen.getByRole("button", { name: "Zuschneiden" });
  trigger.focus();
  fireEvent.click(trigger);
  return { ...view, trigger };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("VideoTrimDialog", () => {
  it("opens with the stored trim and focuses Start bei", () => {
    savingApi();
    const { trigger } = openDialog(video({ trim_start_ms: 2_000, trim_end_ms: 8_000 }));
    const dialog = screen.getByRole("dialog", { name: "Zuschnitt und Ton" });
    expect(dialog.parentElement).toBe(document.body);
    expect(dialog).toHaveAttribute("open");
    expect(dialog).toHaveTextContent("Clip.webm");
    expect(start()).toHaveValue(2);
    expect(end()).toHaveValue(8);
    expect(start()).toHaveFocus();
    expect(start()).toHaveAttribute("step", "0.1");
    expect(start()).toHaveAttribute("placeholder", "0,0");
    expect(end()).toHaveAttribute("placeholder", "Ende");
    const player = screen.getByLabelText("Clip.webm", { selector: "video" }) as HTMLVideoElement;
    // Not muted: the video plays with the volume of the slider.
    expect(player.muted).toBe(false);
    expect(player.volume).toBe(1);
    expect(player).toHaveAttribute("controls");
    expect(dialog).toHaveTextContent("Video: 18,0 s");
    expect(dialog).toHaveTextContent("Ausschnitt: 6,0 s");
    expect(dialog).toHaveTextContent("Gilt in allen Alerts, die dieses Video zeigen. Die Datei bleibt unverändert.");
    expect(save()).toBeDisabled();
    expect(errorLine()).toHaveAttribute("role", "alert");
    expect(errorLine()).toBeEmptyDOMElement();

    fireEvent.click(screen.getByRole("button", { name: "Abbrechen" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(trigger).toHaveFocus();
  });

  it.each([
    ["a known length", video(), "Video: 18,0 s"],
    ["a capped length", video({ duration_ms: 60_000 }), "Video: mindestens 60,0 s"],
    ["an unknown length", video({ duration_ms: null }), "Länge des Videos unbekannt"]
  ])("names the length of the file for %s until the video tells it", (_name, media, text) => {
    savingApi();
    openDialog(media);
    expect(screen.getByRole("dialog")).toHaveTextContent(text);
    loadVideo({ duration: 90 });
    expect(screen.getByRole("dialog")).toHaveTextContent("Video: 90,0 s");
  });

  it("takes the current position with Start hier and Ende hier", () => {
    savingApi();
    openDialog(video());
    const { state } = loadVideo();
    state.currentTime = 3.04;
    fireEvent.click(screen.getByRole("button", { name: "Aktuelle Stelle als Start übernehmen" }));
    expect(start()).toHaveValue(3);
    state.currentTime = 7.96;
    fireEvent.click(screen.getByRole("button", { name: "Aktuelle Stelle als Ende übernehmen" }));
    expect(end()).toHaveValue(8);
    expect(screen.getByRole("dialog")).toHaveTextContent("Ausschnitt: 5,0 s");
    state.currentTime = 18;
    state.ended = true;
    fireEvent.click(screen.getByRole("button", { name: "Aktuelle Stelle als Ende übernehmen" }));
    expect(end()).toHaveValue(null);
  });

  it("locks the position buttons and the preview without metadata but keeps the fields", () => {
    savingApi();
    openDialog(video({ duration_ms: 60_000 }));
    for (const name of ["Aktuelle Stelle als Start übernehmen", "Aktuelle Stelle als Ende übernehmen", "Ausschnitt abspielen"]) {
      expect(screen.getByRole("button", { name })).toBeDisabled();
    }
    type(start(), "10");
    type(end(), "75");
    expect(start()).toHaveValue(10);
    expect(end()).toHaveValue(75);
    // Only the stored length is known: at least 60 s, so the clip is at most 65 s long.
    expect(screen.getByRole("dialog")).toHaveTextContent("Ausschnitt: höchstens 65,0 s");
    expect(save()).toBeEnabled();
    // A video that fails to load keeps the buttons locked.
    act(() => { document.querySelector("dialog video")!.dispatchEvent(new Event("error")); });
    expect(screen.getByRole("button", { name: "Ausschnitt abspielen" })).toBeDisabled();
  });

  it("plays the clip from start to end", () => {
    savingApi();
    openDialog(video());
    const { element, state } = loadVideo();
    type(start(), "2");
    type(end(), "8");
    fireEvent.click(screen.getByRole("button", { name: "Ausschnitt abspielen" }));
    expect(state.currentTime).toBe(2);
    expect(element.play).toHaveBeenCalledTimes(1);
    const stop = screen.getByRole("button", { name: "Anhalten" });
    state.currentTime = 5;
    act(() => { element.dispatchEvent(new Event("timeupdate")); });
    expect(element.pause).not.toHaveBeenCalled();
    state.currentTime = 8.02;
    act(() => { element.dispatchEvent(new Event("timeupdate")); });
    expect(element.pause).toHaveBeenCalledTimes(1);
    expect(stop).toHaveAccessibleName("Ausschnitt abspielen");

    // An open end plays to the end of the file; "Anhalten" stops at once.
    type(end(), "");
    fireEvent.click(screen.getByRole("button", { name: "Ausschnitt abspielen" }));
    expect(state.currentTime).toBe(2);
    state.currentTime = 17;
    act(() => { element.dispatchEvent(new Event("timeupdate")); });
    expect(element.pause).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Anhalten" }));
    expect(element.pause).toHaveBeenCalledTimes(2);
    expect(screen.getByRole("button", { name: "Ausschnitt abspielen" })).toBeEnabled();
  });

  it("shows the error in words and blocks saving", () => {
    savingApi();
    openDialog(video());
    const cases: Array<[string, string, string, "start" | "end"]> = [
      ["3", "2", "„Ende bei“ muss nach „Start bei“ liegen.", "end"],
      ["2", "2.5", "Der Ausschnitt muss mindestens 1 Sekunde lang sein.", "end"],
      ["", "0", "„Ende bei“ muss nach „Start bei“ liegen.", "end"],
      ["-1", "", "Gib eine Zahl ab 0 ein.", "start"],
      ["20", "", "„Start bei“ liegt hinter dem Ende des Videos.", "start"],
      ["", "19", "„Ende bei“ liegt hinter dem Ende des Videos.", "end"],
      ["17.5", "", "Der Ausschnitt muss mindestens 1 Sekunde lang sein.", "start"]
    ];
    for (const [from, to, message, field] of cases) {
      type(start(), from);
      type(end(), to);
      expect(errorLine()).toHaveTextContent(message);
      const [invalid, valid] = field === "start" ? [start(), end()] : [end(), start()];
      expect(invalid).toHaveAttribute("aria-invalid", "true");
      expect(invalid).toHaveAttribute("aria-describedby", errorLine().id);
      expect(valid).not.toHaveAttribute("aria-invalid", "true");
      expect(save()).toBeDisabled();
      expect(screen.getByRole("button", { name: "Ausschnitt abspielen" })).toBeDisabled();
    }
    type(start(), "2");
    type(end(), "8");
    expect(errorLine()).toBeEmptyDOMElement();
    expect(save()).toBeEnabled();
  });

  it("validates against the real length when the stored one is capped", () => {
    savingApi();
    openDialog(video({ duration_ms: 60_000 }));
    loadVideo({ duration: 90 });
    type(end(), "95");
    expect(errorLine()).toHaveTextContent("„Ende bei“ liegt hinter dem Ende des Videos.");
    type(end(), "");
    type(start(), "95");
    expect(errorLine()).toHaveTextContent("„Start bei“ liegt hinter dem Ende des Videos.");
    type(start(), "70");
    type(end(), "80");
    expect(errorLine()).toBeEmptyDOMElement();
    expect(save()).toBeEnabled();
  });

  it("stores the real end for long videos with an open end", async () => {
    const long = savingApi();
    openDialog(video({ duration_ms: 60_000 }));
    loadVideo({ duration: 90.04 });
    type(start(), "45");
    expect(screen.getByRole("dialog")).toHaveTextContent("Ausschnitt: 45,0 s");
    fireEvent.click(save());
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(patches(long)).toEqual([{ trim_start_ms: 45_000, trim_end_ms: 90_000 }]);
  });

  it("keeps the end open where the stored length is the end of the file", async () => {
    const known = savingApi();
    openDialog(video());
    loadVideo({ duration: 18 });
    type(start(), "2");
    fireEvent.click(save());
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(patches(known)).toEqual([{ trim_start_ms: 2_000, trim_end_ms: null }]);
  });

  it("asks for an end without metadata and sends nothing", () => {
    const capped = savingApi();
    openDialog(video({ duration_ms: 60_000 }));
    type(start(), "45");
    expect(errorLine()).toHaveTextContent("Bei diesem Video braucht der Ausschnitt ein „Ende bei“.");
    expect(end()).toHaveAttribute("aria-invalid", "true");
    expect(save()).toBeDisabled();
    fireEvent.submit(start().closest("form")!);
    expect(patches(capped)).toEqual([]);
  });

  it("saves both fields, updates the list and closes", async () => {
    let answer: (() => void) | undefined;
    const fetchMock = stubApi(async (method, _path, body) => {
      if (method === "PATCH") {
        await new Promise<void>((resolve) => { answer = resolve; });
        return Response.json({ id: 14, name: "Clip.webm", kind: "video", bytes: 100, duration_ms: 18_000, ...(body as object) });
      }
      return Response.json({ media: [{ ...video(), kind: "video", trim_start_ms: 2_000, trim_end_ms: 8_500 }] });
    });
    const client = testClient();
    // Without an observer the cached list would be collected at once.
    client.setDefaultOptions({ queries: { retry: false, gcTime: Number.POSITIVE_INFINITY } });
    client.setQueryData(keys.media("fixture"), { media: [{ ...video(), kind: "video" }, { ...video({ id: 15, name: "Anderes.webm" }), kind: "video" }] });
    const invalidate = vi.spyOn(client, "invalidateQueries");
    openDialog(video(), client);
    type(start(), "2");
    type(end(), "8.46");
    fireEvent.keyDown(end(), { key: "Enter" });
    fireEvent.submit(end().closest("form")!);
    await waitFor(() => expect(save()).toHaveTextContent("Speichert …"));
    expect(save()).toBeDisabled();
    expect(start()).toHaveAttribute("readonly");
    fireEvent.keyDown(start(), { key: "Escape" });
    expect(screen.getByRole("dialog")).toBeInTheDocument();

    answer!();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(patches(fetchMock)).toEqual([{ trim_start_ms: 2_000, trim_end_ms: 8_500 }]);
    const cached = client.getQueryData<{ media: TrimDialogMedia[] }>(keys.media("fixture"))!;
    expect(cached.media.find((item) => item.id === 14)).toMatchObject({ trim_start_ms: 2_000, trim_end_ms: 8_500 });
    expect(cached.media.find((item) => item.id === 15)).toMatchObject({ trim_start_ms: null, trim_end_ms: null });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: keys.status("fixture") });
    expect(getToastSnapshot()?.content).toBe("Zuschnitt gespeichert.");
    expect(screen.getByRole("button", { name: "Zuschneiden" })).toHaveFocus();
  });

  it("explains a refused save in the dialog and stays open", async () => {
    let status = 404;
    stubApi((method) => method === "PATCH"
      ? Response.json(status === 404 ? { error: "media_not_found" }
        : { error: "validation_failed", fields: [{ field: "trim_end_ms", code: "end_required" }] }, { status })
      : Response.json({ media: [] }));
    openDialog(video());
    type(start(), "2");
    fireEvent.click(save());
    await waitFor(() => expect(errorLine()).toHaveTextContent("Das Video gibt es nicht mehr."));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(getToastSnapshot()).toBeNull();

    status = 400;
    type(start(), "3");
    expect(errorLine()).toBeEmptyDOMElement();
    fireEvent.click(save());
    await waitFor(() => expect(errorLine()).toHaveTextContent("Bei diesem Video braucht der Ausschnitt ein „Ende bei“."));
    expect(end()).toHaveAttribute("aria-invalid", "true");
  });

  it("resets to the full video", async () => {
    const fetchMock = savingApi();
    openDialog(video({ trim_start_ms: 2_000, trim_end_ms: 8_000 }));
    const reset = screen.getByRole("button", { name: "Zuschnitt zurücksetzen" });
    fireEvent.click(reset);
    expect(start()).toHaveValue(null);
    expect(end()).toHaveValue(null);
    expect(screen.getByRole("dialog")).toHaveTextContent("Ausschnitt: ganzes Video");
    expect(reset).toBeDisabled();
    // Only the fields are empty; nothing is stored before "Speichern".
    expect(patches(fetchMock)).toEqual([]);
    fireEvent.click(save());
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(patches(fetchMock)).toEqual([{ trim_start_ms: null, trim_end_ms: null }]);
    expect(getToastSnapshot()?.content).toBe("Zuschnitt entfernt.");
  });

  it("cancels with Escape and keeps Ctrl+Z from bubbling", () => {
    const fetchMock = savingApi();
    const outside = vi.fn();
    const onWindow = vi.fn();
    window.addEventListener("keydown", onWindow);
    try {
      const onClose = vi.fn();
      renderDashboard(<div onKeyDown={outside}>
        <VideoTrimDialog channelId="fixture" media={video({ trim_start_ms: 2_000, trim_end_ms: 8_000 })} onClose={onClose} />
      </div>);
      type(start(), "4");
      fireEvent.keyDown(start(), { key: "z", ctrlKey: true });
      fireEvent.keyDown(screen.getByRole("dialog"), { key: "z", metaKey: true, shiftKey: true });
      expect(outside).not.toHaveBeenCalled();
      expect(onWindow).not.toHaveBeenCalled();
      expect(onClose).not.toHaveBeenCalled();

      const escape = fireEvent.keyDown(start(), { key: "Escape" });
      expect(escape).toBe(false);
      expect(onClose).toHaveBeenCalledTimes(1);
      expect(outside).not.toHaveBeenCalled();
      expect(patches(fetchMock)).toEqual([]);

      // The browser's own cancel (Escape on a modal dialog) closes the same way and does not close it natively.
      const cancel = new Event("cancel", { cancelable: true });
      act(() => { screen.getByRole("dialog").dispatchEvent(cancel); });
      expect(cancel.defaultPrevented).toBe(true);
      expect(onClose).toHaveBeenCalledTimes(2);
    } finally {
      window.removeEventListener("keydown", onWindow);
    }
  });

  it("formats the range label", () => {
    expect(trimRangeLabel({ start_ms: 2_000, end_ms: 8_000 })).toBe("0:02–0:08 · zugeschnitten");
    expect(trimRangeLabel({ start_ms: 2_500, end_ms: null })).toBe("0:02,5–Ende · zugeschnitten");
    expect(trimRangeLabel({ start_ms: 0, end_ms: 8_000 })).toBe("0:00–0:08 · zugeschnitten");
    expect(trimRangeLabel({ start_ms: 62_000, end_ms: 75_300 })).toBe("1:02–1:15,3 · zugeschnitten");
    expect(trimRangeLabel({ start_ms: 599_950, end_ms: 3_600_000 })).toBe("10:00–60:00 · zugeschnitten");
  });
});

describe("Lautstärke je Video", () => {
  const slider = () => screen.getByRole("slider", { name: "Lautstärke" });

  it("spielt sofort mit der eingestellten Lautstärke und speichert nur sie", async () => {
    const api = savingApi();
    openDialog(video({ volume: 0.8, trim_start_ms: 1_000 }));
    const { element } = loadVideo();
    expect(slider()).toHaveValue("80");
    expect(element.volume).toBe(0.8);
    expect(save()).toBeDisabled();

    type(slider(), "50");
    expect(element.volume).toBe(0.5);
    expect(slider()).toHaveAttribute("aria-valuetext", "50 %");
    fireEvent.click(save());
    await waitFor(() => expect(getToastSnapshot()?.content).toBe("Lautstärke gespeichert."));
    expect(patches(api)).toEqual([{ volume: 0.5 }]);
  });

  it("schickt 100 % als null und 0 % als 0", async () => {
    for (const [percent, volume] of [["100", null], ["0", 0]] as const) {
      const api = savingApi();
      openDialog(video({ volume: 0.4 }));
      loadVideo();
      type(slider(), percent);
      fireEvent.click(save());
      await waitFor(() => expect(patches(api)).toEqual([{ volume }]));
      cleanup();
    }
  });

  it("schickt Zuschnitt und Lautstärke zusammen, wenn beides geändert ist", async () => {
    const api = savingApi();
    openDialog(video());
    loadVideo();
    type(start(), "2");
    type(slider(), "30");
    fireEvent.click(save());
    await waitFor(() => expect(getToastSnapshot()?.content).toBe("Zuschnitt und Ton gespeichert."));
    expect(patches(api)).toEqual([{ trim_start_ms: 2_000, trim_end_ms: null, volume: 0.3 }]);
  });

  it.each([
    // The stored length is unknown; only the metadata say that the stored end is behind the file.
    [{ duration_ms: null, trim_start_ms: 2_000, trim_end_ms: 30_000 }],
    [{ duration_ms: null, trim_start_ms: 19_000, trim_end_ms: null }]
  ])("speichert die Lautstärke trotz eines ungültig gewordenen Zuschnitts %o", async (trim) => {
    const api = savingApi();
    openDialog(video(trim));
    loadVideo();
    expect(errorLine()).toHaveTextContent("hinter dem Ende");
    expect(save()).toBeDisabled();
    type(slider(), "40");
    expect(save()).toBeEnabled();
    fireEvent.click(save());
    await waitFor(() => expect(patches(api)).toEqual([{ volume: 0.4 }]));
    await waitFor(() => expect(getToastSnapshot()?.content).toBe("Lautstärke gespeichert."));
  });

  it("sperrt weiter, wenn ein geändertes Zuschnittfeld ungültig ist", () => {
    savingApi();
    openDialog(video({ duration_ms: null, trim_start_ms: 2_000, trim_end_ms: 30_000 }));
    loadVideo();
    type(slider(), "40");
    type(end(), "25");
    expect(save()).toBeDisabled();
  });

  it("lässt die Lautstärke beim Zurücksetzen des Zuschnitts stehen", async () => {
    const api = savingApi();
    openDialog(video({ volume: 0.5, trim_start_ms: 2_000 }));
    loadVideo();
    fireEvent.click(screen.getByRole("button", { name: "Zuschnitt zurücksetzen" }));
    expect(slider()).toHaveValue("50");
    fireEvent.click(save());
    await waitFor(() => expect(patches(api)).toEqual([{ trim_start_ms: null, trim_end_ms: null }]));
  });
});
