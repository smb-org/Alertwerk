import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { keys } from "../../src/dashboard/data/keys";
import { loadSceneContent, useScenes, useSceneWrites } from "../../src/dashboard/scenes/scene-data";
import { confirmLive } from "../../src/dashboard/shell/live-ask";
import { registerDraft } from "../../src/dashboard/shell/drafts";
import { Toasts } from "../../src/dashboard/shell/Toasts";
import type { OverlayInfo } from "../../src/shared/overlays";
import { renderDashboard, testClient } from "./test-utils";

vi.mock("../../src/dashboard/shell/live-ask", async (importOriginal) =>
  (await import("./live-ask-mock")).mockLiveAsk(await importOriginal()));

const scene = (patch: Partial<OverlayInfo> = {}): OverlayInfo => ({
  key: "main", record_id: null, revision: null, name: "Hauptszene", w: 1920, h: 1080, url: "https://x.test/o/alt",
  alerts: 0, widgets: 0, topfi: true, connected: 0, ...patch
});
const irl = (patch: Partial<OverlayInfo> = {}) => scene({ key: "rec-irl", record_id: "rec-irl", revision: 2, name: "IRL",
  url: "https://x.test/s/alt", topfi: false, ...patch });

let stored: OverlayInfo[];
let sent: Array<{ method: string; path: string; body: unknown }>;
let reads: number;
let answer: ((path: string, method: string) => Response | null) | null;
let isListFailing: boolean;

beforeEach(() => {
  stored = [scene(), irl()];
  sent = [];
  reads = 0;
  answer = null;
  isListFailing = false;
  vi.mocked(confirmLive).mockClear();
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const path = String(input).replace("/api/c/1234", "");
    const method = init.method ?? "GET";
    if (method === "GET") {
      if (path !== "/overlays") return Response.json({});
      reads += 1;
      return isListFailing ? Response.json({ error: "internal" }, { status: 500 }) : Response.json({ overlays: stored });
    }
    sent.push({ method, path, body: init.body === undefined ? undefined : JSON.parse(String(init.body)) as unknown });
    const special = answer?.(path, method);
    if (special) return special;
    if (path === "/overlays") return Response.json(irl({ key: "rec-new", record_id: "rec-new", revision: 1, name: "Neu" }), { status: 201 });
    if (path.endsWith("/rotate")) return Response.json({ url: "https://x.test/neu" });
    if (path === "/topfi/overlay") return Response.json({ overlay: "rec-irl" });
    if (method === "DELETE") return new Response(null, { status: 204 });
    return Response.json(irl({ revision: 3, name: "Draußen" }));
  }));
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("the scenes of a channel", () => {
  type Writes = ReturnType<typeof useSceneWrites>;
  let writes: Writes;
  let listed: ReturnType<typeof useScenes>;

  function Harness() {
    listed = useScenes("1234", { enabled: true });
    writes = useSceneWrites("1234");
    return <Toasts />;
  }

  async function setup() {
    const view = renderDashboard(<Harness />);
    await waitFor(() => expect(listed.data).toHaveLength(2));
    const invalidate = vi.spyOn(view.client, "invalidateQueries");
    const invalidated = () => invalidate.mock.calls.map(([filters]) => filters?.queryKey);
    return { ...view, invalidated };
  }

  const asked = () => vi.mocked(confirmLive).mock.calls.map(([kind]) => kind);
  const cached = (client: ReturnType<typeof testClient>) => client.getQueryData<OverlayInfo[]>(keys.overlays("1234"))!;
  const dependents = [keys.alerts("1234"), keys.widgets("1234"), keys.topfi("1234"), keys.links("1234"), keys.status("1234")];

  describe("reading the scenes", () => {
    it("lists them, the first one in front", async () => {
      await setup();
      expect(listed.data?.map(({ key }) => key)).toEqual(["main", "rec-irl"]);
    });

    it("reports a failure", async () => {
      isListFailing = true;
      renderDashboard(<Harness />);
      await waitFor(() => expect(listed.isError).toBe(true));
    });

    it("reads once more for each deviation of the keys in the status, without a loop", async () => {
      const { client } = await setup();
      const status = (...scenes: string[]) => act(() => {
        client.setQueryData(keys.status("1234"), { scenes: scenes.map((key) => ({ key, name: key, connected: false, count: 0 })) });
      });
      const before = reads;
      status("main", "rec-irl");
      await act(() => new Promise((done) => setTimeout(done, 10)));
      expect(reads).toBe(before);

      status("main", "rec-irl", "rec-more");
      await waitFor(() => expect(reads).toBe(before + 1));
      await act(() => new Promise((done) => setTimeout(done, 20)));
      status("main", "rec-irl", "rec-more");
      await act(() => new Promise((done) => setTimeout(done, 20)));
      expect(reads).toBe(before + 1);

      status("main");
      await waitFor(() => expect(reads).toBe(before + 2));
      await act(() => new Promise((done) => setTimeout(done, 20)));
      expect(reads).toBe(before + 2);
    });
  });

  describe("writing scenes", () => {
    it("creates without asking and has the new scene at once, even if reading fails", async () => {
      const { client, invalidated } = await setup();
      isListFailing = true;
      await act(() => writes.createScene.run({ name: "Neu", w: 1080, h: 1920, copy_of: "main" }));

      expect(sent).toEqual([{ method: "POST", path: "/overlays", body: { name: "Neu", w: 1080, h: 1920, copy_of: "main" } }]);
      expect(asked()).toEqual([]);
      expect(cached(client).map(({ key }) => key)).toEqual(["main", "rec-irl", "rec-new"]);
      for (const key of dependents) expect(invalidated()).toContainEqual(key);
    });

    it("renames without asking and sends what the draft was based on", async () => {
      const { client } = await setup();
      isListFailing = true;
      await act(() => writes.renameScene.run({ scene: irl(), name: "Draußen" }));

      expect(sent).toEqual([{ method: "PUT", path: "/overlays/rec-irl",
        body: { name: "Draußen", expected_revision: 2, expected_record_id: "rec-irl" } }]);
      expect(asked()).toEqual([]);
      expect(cached(client)[1]).toMatchObject({ name: "Draußen", revision: 3 });
    });

    it("sends only the name for the first scene", async () => {
      await setup();
      await act(() => writes.renameScene.run({ scene: scene(), name: "Gaming" }));
      expect(sent).toEqual([{ method: "PUT", path: "/overlays/main", body: { name: "Gaming" } }]);
      expect(asked()).toEqual([]);
    });

    it("offers to reload after a conflict and keeps the draft of the scene", async () => {
      const discard = vi.fn();
      const unregister = registerDraft("scene", { dirty: true, valid: true, save: async () => {}, discard });
      await setup();
      answer = () => Response.json({ error: "revision_conflict" }, { status: 409 });
      await act(() => writes.renameScene.run({ scene: irl(), name: "x" }).catch(() => undefined));

      expect(await screen.findByText(/Konflikt: Szene wurde zwischenzeitlich geändert\./u)).toBeInTheDocument();
      const before = reads;
      fireEvent.click(screen.getByRole("button", { name: "Neu laden" }));
      await waitFor(() => expect(reads).toBeGreaterThan(before));
      expect(discard).not.toHaveBeenCalled();
      unregister();
    });

    it("rotates without asking and keeps the new address in both caches for the first scene", async () => {
      const { client, invalidated } = await setup();
      client.setQueryData(keys.links("1234"), { links: { overlay: "https://x.test/o/alt", goal: "https://x.test/g" } });
      isListFailing = true;
      await act(() => writes.rotateScene.run({ key: "main" }));

      expect(sent).toEqual([{ method: "POST", path: "/overlays/main/rotate", body: {} }]);
      expect(asked()).toEqual([]);
      expect(cached(client)[0]?.url).toBe("https://x.test/neu");
      expect(client.getQueryData(keys.links("1234"))).toEqual({ links: { overlay: "https://x.test/neu", goal: "https://x.test/g" } });
      expect(invalidated()).toContainEqual(keys.links("1234"));
    });

    it("leaves the links alone when a further scene rotates", async () => {
      const { client } = await setup();
      client.setQueryData(keys.links("1234"), { links: { overlay: "https://x.test/o/alt" } });
      isListFailing = true;
      await act(() => writes.rotateScene.run({ key: "rec-irl" }));
      expect(cached(client)[1]?.url).toBe("https://x.test/neu");
      expect(client.getQueryData(keys.links("1234"))).toEqual({ links: { overlay: "https://x.test/o/alt" } });
    });

    it("deletes with what it expects and takes the scene out", async () => {
      const { client } = await setup();
      isListFailing = true;
      await act(() => writes.deleteScene.run({ scene: irl() }));
      expect(sent).toEqual([{ method: "DELETE", path: "/overlays/rec-irl",
        body: { expected_revision: 2, expected_record_id: "rec-irl" } }]);
      expect(asked()).toEqual([]);
      expect(cached(client).map(({ key }) => key)).toEqual(["main"]);
    });

    it("moves Topfi after asking and reloads scenes and Topfi", async () => {
      const { invalidated } = await setup();
      await act(() => writes.moveTopfi.run({ overlay: "rec-irl" }));
      expect(sent).toEqual([{ method: "PUT", path: "/topfi/overlay", body: { overlay: "rec-irl" } }]);
      expect(asked()).toEqual(["save"]);
      expect(invalidated()).toContainEqual(keys.overlays("1234"));
      expect(invalidated()).toContainEqual(keys.topfi("1234"));
    });

    it("says that a scene is gone and reads the list again", async () => {
      await setup();
      answer = () => Response.json({ error: "overlay_not_found" }, { status: 404 });
      stored = [scene()];
      await act(() => writes.rotateScene.run({ key: "rec-irl" }).catch(() => undefined));
      expect(await screen.findByText("Diese Szene gibt es nicht mehr.")).toBeInTheDocument();
      await waitFor(() => expect(listed.data).toHaveLength(1));
    });
  });

  describe("copying the address of a scene", () => {
    const written = vi.fn<(text: string) => Promise<void>>();
    beforeEach(() => {
      written.mockReset().mockResolvedValue(undefined);
      vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText: written } });
    });

    it.each([["main", 0], ["rec-irl", 1]])("copies the address as it is now after a rotation elsewhere (%s)", async (key, index) => {
      const { client } = await setup();
      stored = stored.map((item) => item.key === key ? { ...item, url: "https://x.test/andererTab" } : item);
      let result: unknown;
      await act(async () => { result = await writes.copySceneUrl(key); });

      expect(written).toHaveBeenCalledExactlyOnceWith("https://x.test/andererTab");
      expect(result).toEqual({ url: "https://x.test/andererTab", copied: true });
      expect(cached(client)[index]?.url).toBe("https://x.test/andererTab");
      expect(asked()).toEqual([]);
    });

    it("copies nothing when the address cannot be checked", async () => {
      await setup();
      isListFailing = true;
      let result: unknown;
      await act(async () => { result = await writes.copySceneUrl("main"); });
      expect(written).not.toHaveBeenCalled();
      expect(result).toBeNull();
      expect(await screen.findByText("Adresse konnte nicht geprüft werden. Versuch es noch einmal.")).toBeInTheDocument();
    });

    it("copies nothing for a deleted scene", async () => {
      await setup();
      stored = [scene()];
      let result: unknown;
      await act(async () => { result = await writes.copySceneUrl("rec-irl"); });
      expect(written).not.toHaveBeenCalled();
      expect(result).toBeNull();
      expect(await screen.findByText("Diese Szene gibt es nicht mehr.")).toBeInTheDocument();
    });

    it("hands the address over when the browser refuses to copy", async () => {
      await setup();
      written.mockRejectedValue(new DOMException("denied", "NotAllowedError"));
      let result: unknown;
      await act(async () => { result = await writes.copySceneUrl("main"); });
      expect(result).toEqual({ url: "https://x.test/o/alt", copied: false });
      expect(await screen.findByText("Kopieren ging nicht. Markiere die Adresse und kopiere sie selbst.")).toBeInTheDocument();
    });

    describe("when the browser takes text that comes later", () => {
      /** What reached the clipboard through `write`. */
      let later: string[];
      const write = vi.fn<(items: Array<{ data: Record<string, Promise<Blob>> }>) => Promise<void>>();
      beforeEach(() => {
        later = [];
        write.mockReset().mockImplementation(async ([item]) => { later.push(await (await item!.data["text/plain"]!).text()); });
        vi.stubGlobal("ClipboardItem", class { constructor(readonly data: Record<string, Promise<Blob>>) {} });
        vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText: written, write } });
      });

      it("starts to copy with the click and hands in the address as it is now", async () => {
        await setup();
        stored = [scene({ url: "https://x.test/andererTab" }), irl()];
        let copying!: Promise<unknown>;
        act(() => { copying = writes.copySceneUrl("main"); });
        // Safari allows it only during the click, not after the list has loaded.
        expect(write).toHaveBeenCalledOnce();
        expect(later).toEqual([]);
        await act(async () => { await copying; });
        expect(await copying).toEqual({ url: "https://x.test/andererTab", copied: true });
        expect(later).toEqual(["https://x.test/andererTab"]);
        expect(written).not.toHaveBeenCalled();
        expect(await screen.findByText("Browserquellen-Adresse kopiert.")).toBeInTheDocument();
      });

      it.each([["cannot be checked", () => { isListFailing = true; }, "Adresse konnte nicht geprüft werden. Versuch es noch einmal."],
        ["is gone", () => { stored = [scene()]; }, "Diese Szene gibt es nicht mehr."]])(
        "copies nothing when the address %s", async (_, change, message) => {
          await setup();
          change();
          let result: unknown;
          await act(async () => { result = await writes.copySceneUrl("rec-irl"); });
          expect(write).toHaveBeenCalledOnce();
          expect(result).toBeNull();
          expect(later).toEqual([]);
          expect(written).not.toHaveBeenCalled();
          expect(await screen.findByText(message)).toBeInTheDocument();
        });

      it("falls back to the loaded address when that way fails", async () => {
        await setup();
        write.mockRejectedValue(new DOMException("denied", "NotAllowedError"));
        let result: unknown;
        await act(async () => { result = await writes.copySceneUrl("main"); });
        expect(write).toHaveBeenCalledOnce();
        expect(written).toHaveBeenCalledExactlyOnceWith("https://x.test/o/alt");
        expect(result).toEqual({ url: "https://x.test/o/alt", copied: true });
      });
    });
  });
});

describe("loading everything a scene shows", () => {
  /** Beantwortet jeden Leseaufruf erst, wenn der Test es sagt, und dann mit dem Stand beim Aufruf. */
  function holdReads() {
    const open: Array<{ path: string; answer: () => void }> = [];
    const stand: Record<string, unknown> = { "/overlays": { overlays: [] }, "/widgets": { widgets: [] }, "/alerts": { alerts: ["alt"] },
      "/topfi": {}, "/config": { revision: 1 } };
    vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL) => new Promise((resolve) => {
      const path = String(input).replace("/api/c/1234", "");
      const body = stand[path] ?? null;
      open.push({ path, answer: () => resolve(Response.json(body)) });
    })));
    const answer = async (path: string): Promise<void> => {
      await vi.waitFor(() => expect(open.some((item) => item.path === path)).toBe(true));
      open.splice(open.findIndex((item) => item.path === path), 1)[0]!.answer();
      await new Promise((done) => setTimeout(done));
    };
    return { stand, answer, waiting: () => open.map(({ path }) => path) };
  }
  const rest = ["/overlays", "/widgets", "/topfi", "/config"];
  const client = () => {
    const result = testClient();
    result.setDefaultOptions({ queries: { retry: false, gcTime: Infinity } });
    result.setQueryData(keys.alerts("1234"), { alerts: ["davor"] });
    return result;
  };

  it("reads again what was written while it was loading", async () => {
    const cache = client();
    const { stand, answer, waiting } = holdReads();
    const loading = loadSceneContent(cache, "1234", "main");
    await answer("/alerts");
    // Ein Alert wird gespeichert, während „/config“ noch aussteht.
    stand["/alerts"] = { alerts: ["neu"] };
    cache.setQueryData(keys.alerts("1234"), { alerts: ["neu, Rest von davor"] });
    for (const path of rest) await answer(path);
    expect(cache.getQueryData(keys.alerts("1234"))).toEqual({ alerts: ["neu, Rest von davor"] });
    expect(waiting()).toEqual(["/alerts"]);
    await answer("/alerts");
    await loading;
    expect(cache.getQueryData(keys.alerts("1234"))).toEqual({ alerts: ["neu"] });
    expect(cache.getQueryData(keys.config("1234"))).toEqual({ revision: 1 });
  });

  it("lets a query that began later win, and drops one that began before", async () => {
    const cache = client();
    const { answer, waiting } = holdReads();
    const query = (label: string) => cache.fetchQuery({ queryKey: keys.alerts("1234"), staleTime: 0,
      queryFn: async () => { await fetch(`/api/c/1234/${label}`); return { alerts: [label] }; } }).catch(() => undefined);
    void query("früher");
    await vi.waitFor(() => expect(waiting()).toEqual(["/früher"]));
    const loading = loadSceneContent(cache, "1234", "main");
    await answer("/alerts");
    await answer("/früher");
    void query("später");
    for (const path of rest) await answer(path);
    await loading;
    expect(cache.getQueryData(keys.alerts("1234"))).toEqual({ alerts: ["alt"] });
    await answer("/später");
    expect(cache.getQueryData(keys.alerts("1234"))).toEqual({ alerts: ["später"] });
  });
});
