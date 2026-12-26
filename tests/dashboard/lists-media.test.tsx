import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { QueryClient, keepPreviousData, useQuery } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { releasePendingAbortableGates, waitForAbortableGate } from "../abort-aware-gate";
import { ListsSection } from "../../src/dashboard/sections/ListsSection";
import { MediaSection } from "../../src/dashboard/sections/MediaSection";
import { keys } from "../../src/dashboard/data/keys";
import { invalidateWriteDependents } from "../../src/dashboard/data/writes";
import { Toasts } from "../../src/dashboard/shell/Toasts";
import { SaveBar } from "../../src/dashboard/shell/SaveBar";
import { renderDashboard, testClient } from "./test-utils";

const fixtureLists = [
  { id: 1, record_id: "list-a", name: "List A", system: false, revision: 1 },
  { id: 2, record_id: "list-b", name: "List B", system: false, revision: 1 }
];

function apiPath(path: string): string {
  return `/api/c/fixture${path}`;
}

afterEach(() => {
  cleanup();
  releasePendingAbortableGates();
  vi.unstubAllGlobals();
});

describe("Listen section", () => {
  it("does not show removable members from the previous list while the next list loads", async () => {
    let finishSecondMembers!: (response: Response) => void;
    const secondMembers = new Promise<Response>((resolve) => { finishSecondMembers = resolve; });
    const client = new QueryClient({ defaultOptions: { queries: {
      retry: false, gcTime: 0, placeholderData: keepPreviousData
    } } });
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input), "https://alertwerk.test");
      if (url.pathname === apiPath("/lists")) return Response.json({ lists: fixtureLists });
      if (url.pathname === apiPath("/lists/1/members")) return Response.json({ members: [
        { user_id: "shared-user", login: "shared_viewer", display_name: "Shared Viewer" }
      ], total: 1, next_cursor: null });
      if (url.pathname === apiPath("/lists/2/members")) return waitForAbortableGate(secondMembers, init.signal);
      return Response.json({ config: {}, block_terms: [], revision: 1 });
    }));

    renderDashboard(<><Toasts /><ListsSection channelId="fixture" /></>, client);
    await screen.findByRole("button", { name: "Shared Viewer entfernen" });
    fireEvent.click(screen.getByRole("button", { name: "List B" }));

    expect(await screen.findByRole("heading", { name: "List B" })).toBeInTheDocument();
    expect(document.querySelector("[data-member-items]")).toHaveAttribute("aria-busy", "true");
    expect(document.querySelectorAll("[data-member-items] .member-row-placeholder")).toHaveLength(1);
    expect(document.querySelector("[data-member-items]")).toHaveTextContent("Mitglieder werden geladen …");
    expect(screen.queryByRole("button", { name: "Shared Viewer entfernen" })).not.toBeInTheDocument();
    finishSecondMembers(Response.json({ members: [
      { user_id: "shared-user", login: "shared_viewer", display_name: "Shared Viewer" }
    ], total: 1, next_cursor: null }));
    expect(await screen.findByRole("button", { name: "Shared Viewer entfernen" })).toBeInTheDocument();
  });

  it("saves block terms with the revision their draft was based on", async () => {
    let configRevision = 3;
    let configReads = 0;
    let saveBody: Record<string, unknown> | undefined;
    const client = testClient();
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input), "https://alertwerk.test");
      if (url.pathname === apiPath("/lists")) return Response.json({ lists: [
        { id: 1, record_id: "block", name: "Blocklist", system: true, revision: 1 }
      ] });
      if (url.pathname.endsWith("/members")) return Response.json({ members: [], total: 0, next_cursor: null });
      if (url.pathname === apiPath("/config") && init.method === "PUT") {
        saveBody = JSON.parse(String(init.body)) as Record<string, unknown>;
        return Number(saveBody.expected_revision) === configRevision
          ? Response.json({ block_terms: saveBody.block_terms, revision: configRevision + 1 })
          : Response.json({ error: "revision_conflict" }, { status: 409 });
      }
      if (url.pathname === apiPath("/config")) {
        configReads += 1;
        return Response.json({ config: {}, block_terms: configRevision === 3 ? ["baseline"] : ["baseline", "remote"], revision: configRevision });
      }
      return Response.json({});
    }));

    renderDashboard(<><Toasts /><ListsSection channelId="fixture" /><SaveBar activeSection="lists" /></>, client);
    fireEvent.click(await screen.findByRole("button", { name: "Sperrliste" }));
    await screen.findByPlaceholderText("Begriff eingeben");
    fireEvent.change(screen.getByPlaceholderText("Begriff eingeben"), { target: { value: "mine" } });
    fireEvent.click(document.querySelector<HTMLButtonElement>("[data-block-term-add]")!);
    configRevision = 4;
    await client.invalidateQueries({ queryKey: keys.config("fixture") });
    await waitFor(() => expect(configReads).toBe(2));

    fireEvent.click(screen.getByRole("button", { name: "Speichern" }));
    await waitFor(() => expect(saveBody).toBeDefined());
    expect(saveBody).toEqual({ expected_revision: 3, block_terms: ["baseline", "mine"] });
    expect(await screen.findByRole("button", { name: "Neu laden" })).toBeInTheDocument();
    expect(screen.getByText("mine")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Neu laden" }));
    await waitFor(() => expect(screen.getByText("remote")).toBeInTheDocument());
    expect(screen.queryByText("mine")).not.toBeInTheDocument();
  });

  describe("Geschenk-Filter", () => {
    const openGifts = () => fireEvent.click(screen.getByRole("button", { name: "Geschenke" }));

    function stubConfig(config: Record<string, unknown>, onPut: (body: Record<string, unknown>) => Response) {
      vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
        const url = new URL(String(input), "https://alertwerk.test");
        if (url.pathname === apiPath("/lists")) return Response.json({ lists: [] });
        if (url.pathname === apiPath("/config") && init.method === "PUT") {
          return onPut(JSON.parse(String(init.body)) as Record<string, unknown>);
        }
        if (url.pathname === apiPath("/config")) return Response.json({ config, block_terms: [], revision: 5 });
        return Response.json({});
      }));
    }

    it("loads both settings from the config", async () => {
      stubConfig({ platform_gift_user_id: "4711", suppress_anonymous_gifts: true }, () => Response.json({}));
      renderDashboard(<ListsSection channelId="fixture" />);
      openGifts();
      await waitFor(() => expect(screen.getByLabelText(/Nutzer-ID des Twitch-Absenders/u)).toHaveValue("4711"));
      expect(screen.getByRole("checkbox", { name: "Anonyme Geschenke nicht anzeigen" })).toBeChecked();
    });

    it("saves only the changed gift settings with the config revision", async () => {
      let body: Record<string, unknown> | undefined;
      stubConfig({ platform_gift_user_id: "12", suppress_anonymous_gifts: false }, (sent) => {
        body = sent;
        return Response.json({ config: { platform_gift_user_id: "4711", suppress_anonymous_gifts: true },
          block_terms: [], revision: 6 });
      });
      renderDashboard(<><Toasts /><ListsSection channelId="fixture" /><SaveBar activeSection="lists" /></>);
      openGifts();
      const input = await screen.findByLabelText(/Nutzer-ID des Twitch-Absenders/u);
      await waitFor(() => expect(input).toHaveValue("12"));
      fireEvent.change(input, { target: { value: "4711" } });
      fireEvent.click(screen.getByRole("checkbox", { name: "Anonyme Geschenke nicht anzeigen" }));
      fireEvent.click(screen.getByRole("button", { name: "Speichern" }));
      await waitFor(() => expect(body).toBeDefined());
      expect(body).toEqual({ expected_revision: 5, block_terms: [], platform_gift_user_id: "4711",
        suppress_anonymous_gifts: true });
      expect(await screen.findByText("Änderungen gespeichert.")).toBeInTheDocument();
      expect(input).toHaveValue("4711");
    });

    it("keeps the fields locked until the config with its revision has loaded", async () => {
      let release!: () => void;
      const gate = new Promise<void>((resolve) => { release = resolve; });
      let body: Record<string, unknown> | undefined;
      vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
        const url = new URL(String(input), "https://alertwerk.test");
        if (url.pathname === apiPath("/lists")) return Response.json({ lists: [] });
        if (url.pathname === apiPath("/config") && init.method === "PUT") {
          body = JSON.parse(String(init.body)) as Record<string, unknown>;
          return Response.json({ config: { platform_gift_user_id: "4711", suppress_anonymous_gifts: false },
            block_terms: [], revision: 8 });
        }
        if (url.pathname === apiPath("/config")) {
          await gate;
          return Response.json({ config: { platform_gift_user_id: null, suppress_anonymous_gifts: false },
            block_terms: [], revision: 7 });
        }
        return Response.json({});
      }));
      renderDashboard(<><Toasts /><ListsSection channelId="fixture" /><SaveBar activeSection="lists" /></>);
      expect(screen.getByPlaceholderText("Begriff eingeben")).toBeDisabled();
      openGifts();
      const input = await screen.findByLabelText(/Nutzer-ID des Twitch-Absenders/u);
      expect(input).toBeDisabled();
      expect(screen.getByRole("checkbox", { name: "Anonyme Geschenke nicht anzeigen" })).toBeDisabled();
      release();
      await waitFor(() => expect(input).toBeEnabled());
      fireEvent.change(input, { target: { value: "4711" } });
      fireEvent.click(screen.getByRole("button", { name: "Speichern" }));
      await waitFor(() => expect(body).toBeDefined());
      expect(body).toEqual({ expected_revision: 7, block_terms: [], platform_gift_user_id: "4711" });
    });

    it("keeps the fields locked when the config fails to load", async () => {
      vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
        const url = new URL(String(input), "https://alertwerk.test");
        if (url.pathname === apiPath("/config")) return Response.json({ error: "internal" }, { status: 500 });
        if (url.pathname === apiPath("/lists")) return Response.json({ lists: [] });
        return Response.json({});
      }));
      renderDashboard(<ListsSection channelId="fixture" />);
      openGifts();
      const input = await screen.findByLabelText(/Nutzer-ID des Twitch-Absenders/u);
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(input).toBeDisabled();
    });

    it("sends null when the sender ID is cleared", async () => {
      let body: Record<string, unknown> | undefined;
      stubConfig({ platform_gift_user_id: "4711", suppress_anonymous_gifts: false }, (sent) => {
        body = sent;
        return Response.json({ config: { platform_gift_user_id: null, suppress_anonymous_gifts: false },
          block_terms: [], revision: 6 });
      });
      renderDashboard(<><Toasts /><ListsSection channelId="fixture" /><SaveBar activeSection="lists" /></>);
      openGifts();
      const input = await screen.findByLabelText(/Nutzer-ID des Twitch-Absenders/u);
      await waitFor(() => expect(input).toHaveValue("4711"));
      fireEvent.change(input, { target: { value: "" } });
      fireEvent.click(screen.getByRole("button", { name: "Speichern" }));
      await waitFor(() => expect(body).toBeDefined());
      expect(body).toEqual({ expected_revision: 5, block_terms: [], platform_gift_user_id: null });
    });

    it("blocks saving a non-numeric sender ID", async () => {
      stubConfig({}, () => Response.json({}));
      renderDashboard(<><ListsSection channelId="fixture" /><SaveBar activeSection="lists" /></>);
      openGifts();
      const input = await screen.findByLabelText(/Nutzer-ID des Twitch-Absenders/u);
      fireEvent.change(input, { target: { value: "abc" } });
      expect(input).toHaveAttribute("aria-invalid", "true");
      expect(screen.getByText("Die Nutzer-ID darf nur aus Ziffern bestehen (höchstens 25).")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Speichern" })).toBeDisabled();
    });

    it("shows the API error and keeps the entered values", async () => {
      stubConfig({}, () => Response.json({ error: "validation_failed",
        fields: [{ field: "platform_gift_user_id", code: "twitch_id" }] }, { status: 400 }));
      renderDashboard(<><Toasts /><ListsSection channelId="fixture" /><SaveBar activeSection="lists" /></>);
      openGifts();
      const input = await screen.findByLabelText(/Nutzer-ID des Twitch-Absenders/u);
      fireEvent.change(input, { target: { value: "4711" } });
      fireEvent.click(screen.getByRole("button", { name: "Speichern" }));
      expect(await screen.findByText("Die Twitch-Nutzer-ID darf nur aus Ziffern bestehen.")).toBeInTheDocument();
      expect(input).toHaveValue("4711");
    });
  });

  it("keeps block-term edits when a list conflict is reloaded", async () => {
    const listReads: string[] = [];
    vi.stubGlobal("prompt", () => "Renamed list");
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input), "https://alertwerk.test");
      if (url.pathname === apiPath("/lists")) {
        listReads.push(init.method ?? "GET");
        if (init.method === "PUT") return Response.json({ error: "revision_conflict" }, { status: 409 });
        return Response.json({ lists: [
          { id: 1, record_id: "block", name: "Blocklist", system: true, revision: 1 },
          { id: 2, record_id: "list-a", name: "List A", system: false, revision: 1 }
        ] });
      }
      if (url.pathname.endsWith("/members")) return Response.json({ members: [], total: 0, next_cursor: null });
      if (url.pathname === apiPath("/lists/2")) return Response.json({ error: "revision_conflict" }, { status: 409 });
      if (url.pathname === apiPath("/config")) return Response.json({ config: {}, block_terms: ["baseline"], revision: 1 });
      return Response.json({});
    }));

    renderDashboard(<><Toasts /><ListsSection channelId="fixture" /><SaveBar activeSection="lists" /></>);
    fireEvent.click(await screen.findByRole("button", { name: "Sperrliste" }));
    fireEvent.change(screen.getByPlaceholderText("Begriff eingeben"), { target: { value: "mine" } });
    fireEvent.click(document.querySelector<HTMLButtonElement>("[data-block-term-add]")!);
    fireEvent.click(screen.getByRole("button", { name: "List A" }));
    fireEvent.click(screen.getByRole("button", { name: "Umbenennen" }));
    await screen.findByRole("button", { name: "Neu laden" });
    fireEvent.click(screen.getByRole("button", { name: "Neu laden" }));

    await waitFor(() => expect(listReads.filter((method) => method === "GET")).toHaveLength(2));
    fireEvent.click(screen.getByRole("button", { name: "Sperrliste" }));
    expect(screen.getByText("mine")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Speichern" })).toBeEnabled();
  });

  it("updates the captured list revision after a member write finishes on another list", async () => {
    let finishWrite!: (response: Response) => void;
    let writeStarted!: () => void;
    const gate = new Promise<Response>((resolve) => { finishWrite = resolve; });
    const started = new Promise<void>((resolve) => { writeStarted = resolve; });
    const calls: Array<{ path: string; method: string; body?: Record<string, unknown> }> = [];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input), "https://alertwerk.test");
      const call = { path: url.pathname, method: init.method ?? "GET",
        ...(init.body ? { body: JSON.parse(String(init.body)) as Record<string, unknown> } : {}) };
      calls.push(call);
      if (url.pathname === apiPath("/lists") && call.method === "GET") return Response.json({ lists: fixtureLists });
      if (url.pathname.endsWith("/members") && call.method === "GET") return Response.json({ members: [], total: 0, next_cursor: null });
      if (url.pathname === apiPath("/lists/1/members") && call.method === "POST") {
        writeStarted();
        return waitForAbortableGate(gate, init.signal).then((response) => response.clone());
      }
      return Response.json({ added: 1, revision: 2 });
    }));

    renderDashboard(<><Toasts /><ListsSection channelId="fixture" /></>);
    await screen.findByRole("button", { name: "List A" });
    fireEvent.change(screen.getByLabelText("Logins hinzufügen"), { target: { value: "first_viewer" } });
    fireEvent.click(screen.getByRole("button", { name: "Hinzufügen" }));
    await started;
    fireEvent.click(screen.getByRole("button", { name: "List B" }));
    finishWrite(Response.json({ added: 1, revision: 7 }));
    await screen.findByText("1 hinzugefügt.");

    fireEvent.click(screen.getByRole("button", { name: "List A" }));
    fireEvent.change(screen.getByLabelText("Logins hinzufügen"), { target: { value: "second_viewer" } });
    fireEvent.click(screen.getByRole("button", { name: "Hinzufügen" }));
    await waitFor(() => expect(calls.filter((call) => call.path === apiPath("/lists/1/members") && call.method === "POST"))
      .toHaveLength(2));

    expect(calls.filter((call) => call.path === apiPath("/lists/1/members") && call.method === "POST")[1]?.body?.expected_revision)
      .toBe(7);
  });

  it("applies a removal revision to its captured list after switching away", async () => {
    let finishRemoval!: (response: Response) => void;
    let removalStarted!: () => void;
    const gate = new Promise<Response>((resolve) => { finishRemoval = resolve; });
    const started = new Promise<void>((resolve) => { removalStarted = resolve; });
    const calls: Array<{ path: string; method: string; body?: Record<string, unknown> }> = [];
    vi.stubGlobal("confirm", () => true);
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input), "https://alertwerk.test");
      const call = { path: url.pathname, method: init.method ?? "GET",
        ...(init.body ? { body: JSON.parse(String(init.body)) as Record<string, unknown> } : {}) };
      calls.push(call);
      if (url.pathname === apiPath("/lists")) return Response.json({ lists: fixtureLists });
      if (url.pathname.endsWith("/lists/1/members") && call.method === "GET") return Response.json({ members: [
        { user_id: "user-one", login: "first_viewer", display_name: "First Viewer" }
      ], total: 1, next_cursor: null });
      if (url.pathname.includes("/lists/1/members/") && call.method === "DELETE") {
        removalStarted();
        return waitForAbortableGate(gate, init.signal).then((response) => response.clone());
      }
      if (url.pathname === apiPath("/lists/1/members") && call.method === "POST") return Response.json({ added: 1, revision: 10 });
      return Response.json({ revision: 9 });
    }));

    renderDashboard(<><Toasts /><ListsSection channelId="fixture" /></>);
    await screen.findByRole("button", { name: "List A" });
    fireEvent.click(await screen.findByRole("button", { name: "First Viewer entfernen" }));
    await started;
    fireEvent.click(screen.getByRole("button", { name: "List B" }));
    finishRemoval(Response.json({ revision: 9 }));
    await screen.findByText("Mitglied entfernt.");

    fireEvent.click(screen.getByRole("button", { name: "List A" }));
    fireEvent.change(screen.getByLabelText("Logins hinzufügen"), { target: { value: "second_viewer" } });
    fireEvent.click(screen.getByRole("button", { name: "Hinzufügen" }));
    await waitFor(() => expect(calls.some((call) => call.path === apiPath("/lists/1/members") && call.method === "POST" &&
      call.body?.expected_revision === 9)).toBe(true));
  });
});

describe("Medien section", () => {
  it("refreshes media references after alerts change and when opening Media", async () => {
    const calls: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), "https://alertwerk.test");
      calls.push(`${url.pathname}${url.search}`);
      if (url.pathname === apiPath("/media")) return Response.json({ media: [] });
      return Response.json({});
    }));
    const client = testClient();
    client.setQueryData(keys.alerts("fixture"), []);
    const view = renderDashboard(<><AlertsQueryObserver /><MediaSection channelId="fixture" active={false} /></>, client);
    const mediaReads = () => calls.filter((path) => path === apiPath("/media")).length;
    await waitFor(() => expect(mediaReads()).toBe(1));
    view.rerender(<><AlertsQueryObserver /><MediaSection channelId="fixture" active /></>);
    await waitFor(() => expect(mediaReads()).toBe(2));
    await invalidateWriteDependents(client, "fixture", "alerts");
    await waitFor(() => expect(mediaReads()).toBe(3));
  });

  it("shows a media-delete retry action after prior status feedback hid its slot", async () => {
    const calls: string[] = [];
    const confirm = vi.fn(() => true);
    vi.stubGlobal("confirm", confirm);
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input), "https://alertwerk.test");
      calls.push(`${init.method ?? "GET"} ${url.pathname}`);
      if (url.pathname === apiPath("/media")) return Response.json({ media: [
        { id: 14, name: "Clip.mp4", kind: "video", mime: "video/mp4", bytes: 100,
          duration_ms: 1000, url: "/clip", used_by: [] }
      ] });
      if (url.pathname === apiPath("/media/14") && init.method === "DELETE") {
        return Response.json({ error: "change_log_failed" }, { status: 500 });
      }
      return Response.json({});
    }));

    renderDashboard(<MediaSection channelId="fixture" active />);
    const status = document.querySelector<HTMLElement>("[data-media-status]")!;
    fireEvent.click(await screen.findByRole("button", { name: "Clip.mp4" }));
    status.hidden = true;
    fireEvent.click(screen.getByRole("button", { name: "Medium Clip.mp4 löschen" }));
    const retry = await screen.findByRole("button", { name: "Erneut versuchen" });
    expect(status.hidden).toBe(false);
    expect(status).toHaveTextContent("Medium konnte nicht gelöscht werden.");

    fireEvent.click(retry);
    await waitFor(() => expect(calls.filter((call) => call === `DELETE ${apiPath("/media/14")}`)).toHaveLength(2));
    expect(confirm).toHaveBeenCalledTimes(1);
  });

  it("offers no retry when the history is full", async () => {
    vi.stubGlobal("confirm", vi.fn(() => true));
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input), "https://alertwerk.test");
      if (url.pathname === apiPath("/media")) return Response.json({ media: [
        { id: 14, name: "Clip.mp4", kind: "video", mime: "video/mp4", bytes: 100,
          duration_ms: 1000, url: "/clip", used_by: [] }
      ] });
      if (init.method === "DELETE") return Response.json({ error: "change_history_full" }, { status: 409 });
      return Response.json({});
    }));

    renderDashboard(<MediaSection channelId="fixture" active />);
    fireEvent.click(await screen.findByRole("button", { name: "Clip.mp4" }));
    fireEvent.click(screen.getByRole("button", { name: "Medium Clip.mp4 löschen" }));
    const status = document.querySelector<HTMLElement>("[data-media-status]")!;
    await waitFor(() => expect(status).toHaveTextContent("Der Änderungsverlauf ist voll"));
    expect(screen.queryByRole("button", { name: "Erneut versuchen" })).toBeNull();
  });

  it("serializes uploads through the media write queue", async () => {
    type PendingUpload = { onload: (() => void) | null; status: number; responseText: string; url: string };
    const requests: PendingUpload[] = [];
    class FakeXhr {
      upload = { onprogress: null as ((event: ProgressEvent) => void) | null };
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      status = 0;
      responseText = "";
      url = "";
      open(_method: string, url: string): void { this.url = url; }
      setRequestHeader(): void {}
      send(): void { requests.push(this); }
    }
    vi.stubGlobal("XMLHttpRequest", FakeXhr);
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), "https://alertwerk.test");
      return url.pathname === apiPath("/media") ? Response.json({ media: [] }) : Response.json({});
    }));

    renderDashboard(<MediaSection channelId="fixture" active />);
    const input = document.querySelector<HTMLInputElement>("[data-media-upload]")!;
    const first = new File(["first"], "first.png", { type: "image/png" });
    const second = new File(["second"], "second.png", { type: "image/png" });
    fireEvent.change(input, { target: { files: [first, second] } });

    await waitFor(() => expect(requests).toHaveLength(1));
    expect(requests[0]?.url).toBe(apiPath("/media"));
    requests[0]!.status = 201;
    requests[0]!.onload?.();
    await waitFor(() => expect(requests).toHaveLength(2));
    requests[1]!.status = 201;
    requests[1]!.onload?.();
    await waitFor(() => expect(document.querySelector("[data-upload-progress]")).toHaveAttribute("hidden"));
  });
});

function AlertsQueryObserver() {
  useQuery({ queryKey: keys.alerts("fixture"), queryFn: async () => [] });
  return null;
}

describe("Sperrbegriffe und Mitglieder", () => {
  const render = (terms: string[], post: (body: unknown) => Response = () => Response.json({ added: 1, revision: 2 })): void => {
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input), "https://alertwerk.test");
      if (url.pathname === apiPath("/lists")) return Response.json({ lists: [
        { id: 3, record_id: "list-block", name: "blocklist", system: true, revision: 1 }
      ] });
      if (url.pathname === apiPath("/lists/3/members")) return init.method === "POST"
        ? post(JSON.parse(String(init.body))) : Response.json({ members: [], total: 0, next_cursor: null });
      return Response.json({ config: {}, block_terms: terms, revision: 1 });
    }));
    renderDashboard(<><Toasts /><ListsSection channelId="fixture" /></>);
  };
  const terms = (count: number): string[] => Array.from({ length: count }, (_, index) => `wort-${String(index)}`);
  const count = (): string => document.querySelector("[data-block-term-count]")!.textContent;
  const field = (): HTMLInputElement => screen.getByLabelText<HTMLInputElement>("Sperrbegriff");
  const add = (value: string): void => {
    fireEvent.change(field(), { target: { value } });
    fireEvent.keyDown(field(), { key: "Enter" });
  };

  it("counts block terms and takes a pasted batch completely or not at all", async () => {
    render(terms(98));
    await waitFor(() => expect(count()).toBe("98 von 100"));

    const paste = (text: string): void => { fireEvent.paste(field(), { clipboardData: { getData: () => text } }); };
    paste("eins\nzwei\ndrei\n");
    expect(count()).toBe("98 von 100");
    expect(screen.getByRole("alert", { name: "" })).toHaveTextContent("3 neue Begriffe, Platz für 2. Nichts hinzugefügt.");

    add("eins, zwei");
    expect(count()).toBe("99 von 100");
    expect(screen.getByText("eins, zwei")).toBeInTheDocument();
    paste("drei\n");
    expect(count()).toBe("99 von 100");
    add("drei");

    expect(count()).toBe("100 von 100");
    expect(field()).toBeDisabled();
    expect(document.querySelector("[data-block-term-add]")).toBeDisabled();
    expect(document.querySelector("#block-term-help")).toHaveTextContent("Voll: höchstens 100 Begriffe.");
  });

  it("adds members by user ID and reports unknown ones like logins", async () => {
    const bodies: unknown[] = [];
    render([], (body) => {
      bodies.push(body);
      return Response.json({ added: 1, revision: 2, not_found: { values: ["222"] } });
    });
    await screen.findByRole("group", { name: "Hinzufügen nach" });
    fireEvent.click(screen.getByRole("button", { name: "Nutzer-ID" }));
    const input = screen.getByLabelText("Nutzer-IDs hinzufügen");
    const submit = (value: string): void => {
      fireEvent.change(input, { target: { value } });
      fireEvent.submit(input.closest("form")!);
    };

    submit("viewer");
    expect(document.querySelector("[data-member-state]")).toHaveTextContent("besteht nur aus Ziffern");
    expect(bodies).toEqual([]);

    submit("111, 222 111");
    await screen.findByText("1 hinzugefügt. Nicht gefunden: 222.");
    expect(bodies).toEqual([{ user_ids: ["111", "222"], expected_revision: 1, expected_record_id: "list-block" }]);
  });
});
