import { env, runInDurableObject } from "cloudflare:test";
import { afterEach, describe, expect, it } from "vitest";
import { createSessionCookie } from "../../src/crypto";
import { activateChannel, handleRequest, type WorkerEnvironment } from "../../src/index";
import { DEFAULT_WIDGET_PLACE } from "../../src/shared/widgets";
import { uniqueTwitchId } from "./test-ids";
import { cleanupWorkerTestEnvironment, type ChannelAlarmStub } from "./test-lifecycle";
import { hotWordsUnavailable, SETTINGS } from "./widget-fixtures";

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

interface DirectoryRpc {
  touchUser(userId: string, login: string): Promise<{ epoch: number }>;
  storeIdentityToken(userId: string, accessToken: string, validatedAt?: number): Promise<boolean>;
  addChannel(input: { broadcasterId: string; login: string; displayName: string; createdBy: string }): Promise<{ ok: boolean }>;
  addMember(channelId: string, userId: string, login: string, role: "manager", addedBy: string): Promise<boolean>;
  setStatus(channelId: string, status: "suspended"): Promise<{ ok: boolean }>;
  syncChatSlot(channelId: string, enabled: boolean, revision: number): Promise<boolean>;
  chatSlotCommitted(channelId: string): Promise<boolean>;
  chatSlotReserved(channelId: string): Promise<boolean>;
}

interface ChannelRpc extends ChannelAlarmStub {
  suppressAlarmsForTest(suppress: boolean): Promise<void>;
  setActionEnvironmentForTest(patch: Record<string, string>): Promise<void>;
  chatRuleState(): Promise<{ enabled: boolean }>;
}

const SUPER_ADMIN_ID = "9001";
const testEnv = env as unknown as WorkerEnvironment;
const stubs = new Set<ChannelAlarmStub>();
const channels: string[] = [];
const directory = (): DirectoryRpc => env.DIRECTORY.getByName("directory") as unknown as DirectoryRpc;
const channelRpc = (id: string): ChannelRpc => env.CHANNEL.getByName(id) as unknown as ChannelRpc;
let sequence = 0;

afterEach(async () => {
  for (const id of channels.splice(0)) await directory().setStatus(id, "suspended");
  await cleanupWorkerTestEnvironment(stubs, new Set(), new Set());
});

async function signIn(id: string, login: string): Promise<string> {
  const { epoch } = await directory().touchUser(id, login);
  await directory().storeIdentityToken(id, "fixture-identity-token", Date.now());
  const now = Math.floor(Date.now() / 1_000);
  return (await createSessionCookie(testEnv.SESSION_KEY!, { uid: id, login, epoch, exp: now + 86_400 }, now)).split(";")[0]!;
}

/** An active channel and the sessions of its owner, a manager, a super admin and somebody without a role. */
async function addChannel(): Promise<{ id: string } & Record<"owner" | "manager" | "admin" | "nobody", string>> {
  const [id, managerId] = [uniqueTwitchId(), uniqueTwitchId()];
  sequence += 1;
  const login = `widget_${String(sequence)}`;
  await directory().touchUser(id, login);
  await directory().addChannel({ broadcasterId: id, login, displayName: login, createdBy: id });
  const activated = await activateChannel(testEnv, id);
  if (!activated.ok) throw new Error(`activation_failed:${activated.error}`);
  channels.push(id);
  stubs.add(channelRpc(id));
  await channelRpc(id).suppressAlarmsForTest(true);
  await directory().addMember(id, managerId, `${login}_mod`, "manager", id);
  return { id, owner: await signIn(id, login), manager: await signIn(managerId, `${login}_mod`),
    admin: await signIn(SUPER_ADMIN_ID, "super_admin"), nobody: await signIn(uniqueTwitchId(), `${login}_fremd`) };
}

async function send(channelId: string, cookie: string | null, method: string, path: string, body?: unknown,
  headers: Record<string, string> = {}): Promise<{ status: number; body: Json | null }> {
  const response = await handleRequest(new Request(`https://alertwerk.test/api/c/${channelId}${path}`, { method,
    headers: { origin: "https://alertwerk.test", "content-type": "application/json", ...(cookie ? { cookie } : {}), ...headers },
    ...(method === "GET" ? {} : { body: JSON.stringify(body ?? {}) }) }), testEnv);
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) as Json : null };
}

const count = (channelId: string): Promise<number> =>
  runInDurableObject(env.CHANNEL.getByName(channelId), (_instance: unknown, state: DurableObjectState) =>
    state.storage.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM widget").one().n);

const identity = (widget: Json): Json => ({ expected_revision: widget.revision, expected_record_id: widget.record_id });

/** A widget as content of a scene that moves it to `place`, from where it is in the scene `from`. */
function moved(widget: Json, from: string, place: Record<string, number>): Json {
  const now = (widget.places as Json[]).find(({ overlay }) => overlay === from)!.place as Record<string, number>;
  return { id: widget.id, record_id: widget.record_id,
    ...Object.fromEntries(Object.entries(place).map(([field, to]) => [field, { from: now[field], to }])) };
}

describe("routes for widgets", () => {
  for (const role of ["owner", "manager", "admin"] as const) {
    it(`answer the ${role}`, async () => {
      const channel = await addChannel();
      expect(await send(channel.id, channel[role], "GET", "/widgets")).toEqual({ status: 200, body: { widgets: [] } });

      const made = await send(channel.id, channel[role], "POST", "/widgets", { kind: "hot_words", name: "Wörter" });
      expect(made).toEqual({ status: 201, body: { id: 1, record_id: expect.any(String), revision: expect.any(Number),
        kind: "hot_words", name: "Wörter", settings: SETTINGS, place: DEFAULT_WIDGET_PLACE,
        places: [{ overlay: "main", place: DEFAULT_WIDGET_PLACE }], shown_in: [], live: null, chat: "pending",
        overlay_outdated: false, overlay_denied: false, address_host: null, address_revision: null } });
      expect(await send(channel.id, channel[role], "GET", "/widgets")).toEqual({ status: 200, body: { widgets: [made.body] } });

      const place = { x: 1, y: 2, sw: 30 };
      const renamed = await send(channel.id, channel[role], "PUT", "/widgets/1", { name: "Neu", settings: SETTINGS,
        ...identity(made.body!) });
      expect(renamed).toEqual({ status: 200, body: { ...made.body, name: "Neu", revision: made.body!.revision + 1 } });
      expect(await send(channel.id, channel[role], "PUT", "/overlays/main/content",
        { widgets: [moved(made.body!, "main", place)] })).toEqual({ status: 204, body: null });
      const changed = (await send(channel.id, channel[role], "GET", "/widgets")).body!.widgets[0] as Json;
      expect(changed).toEqual({ ...renamed.body, place, places: [{ overlay: "main", place }],
        revision: made.body!.revision + 2 });

      expect(await send(channel.id, channel[role], "DELETE", "/widgets/1", identity(changed))).toEqual({ status: 204, body: null });
      expect(await send(channel.id, channel[role], "GET", "/widgets")).toEqual({ status: 200, body: { widgets: [] } });
    });
  }

  it("answer like the routes for alerts without a role, a session, an allowed origin or JSON", async () => {
    const channel = await addChannel();
    const { body: widget } = await send(channel.id, channel.owner, "POST", "/widgets", { kind: "hot_words", name: "Wörter" });
    const requests = [["GET", "", undefined], ["POST", "", { kind: "hot_words", name: "Neu" }],
      ["PUT", "/1", { name: "Neu", ...identity(widget!) }], ["DELETE", "/1", identity(widget!)]] as const;
    for (const [method, id, body] of requests) {
      const both = async (cookie: string | null, headers?: Record<string, string>) => [
        await send(channel.id, cookie, method, `/widgets${id}`, body, headers),
        await send(channel.id, cookie, method, `/alerts${id}`, body, headers)] as const;
      for (const [cookie, status] of [[channel.nobody, 404], [null, 401]] as const) {
        const [forWidgets, forAlerts] = await both(cookie);
        expect(forWidgets, method).toEqual(forAlerts);
        expect(forWidgets.status, method).toBe(status);
      }
      if (method === "GET") continue;
      for (const [header, value] of [["origin", "https://fremd.example"], ["content-type", "text/plain"]] as const) {
        const [forWidgets, forAlerts] = await both(channel.owner, { [header]: value });
        expect(forWidgets, method).toEqual(forAlerts);
        expect(forWidgets).toEqual({ status: 403, body: { error: "invalid_request" } });
      }
    }
    expect(await send(channel.id, channel.owner, "GET", "/widgets")).toEqual({ status: 200, body: { widgets: [widget] } });
  });

  it("place a widget in a scene made through the API and take it out again", async () => {
    const channel = await addChannel();
    const { body: scene } = await send(channel.id, channel.owner, "POST", "/overlays", { name: "IRL", w: 1080, h: 1920 });
    const { body: widget } = await send(channel.id, channel.manager, "POST", "/widgets", { kind: "hot_words", name: "Wörter" });
    const place = { x: 1, y: 2, sw: 30 };
    const save = (wanted: Json) => send(channel.id, channel.manager, "PUT", `/overlays/${String(scene!.key)}/content`,
      { widgets: [{ id: widget!.id, record_id: widget!.record_id, ...wanted }] });
    const listed = async (): Promise<Json> => (await send(channel.id, channel.manager, "GET", "/widgets")).body!.widgets[0] as Json;
    expect(await save({ placed: true, ...moved(widget!, "main", place) })).toEqual({ status: 204, body: null });
    expect(await listed()).toMatchObject({ place: DEFAULT_WIDGET_PLACE,
      places: [{ overlay: "main", place: DEFAULT_WIDGET_PLACE }, { overlay: scene!.key, place }] });
    expect(await save({ placed: false })).toEqual({ status: 204, body: null });
    expect(await listed()).toMatchObject({ places: [{ overlay: "main" }] });
  });

  it("take no place with a change of a widget any more", async () => {
    const channel = await addChannel();
    const { body: widget } = await send(channel.id, channel.owner, "POST", "/widgets", { kind: "hot_words", name: "Wörter" });
    for (const [field, value] of [["place", { x: 1, y: 2, sw: 30 }], ["place", null], ["overlay", "main"]] as const) {
      expect(await send(channel.id, channel.owner, "PUT", "/widgets/1", { name: "Neu", [field]: value, ...identity(widget!) }))
        .toEqual({ status: 400, body: { error: "validation_failed", fields: [{ field, code: "unknown_key" }] } });
    }
    expect(await send(channel.id, channel.owner, "GET", "/widgets")).toEqual({ status: 200, body: { widgets: [widget] } });
  });

  it("pass on why something was refused", async () => {
    const channel = await addChannel();
    const post = (body: Json) => send(channel.id, channel.owner, "POST", "/widgets", body);
    const failed = (field: string, code: string) =>
      ({ status: 400, body: { error: "validation_failed", fields: [{ field, code }] } });
    expect(await post({ name: "Neu" })).toEqual({ status: 400, body: { error: "widget_kind_unknown" } });
    expect(await post({ kind: "hot_words" })).toEqual(failed("name", "text"));
    expect(await post({ kind: "hot_words", name: "Neu", place: DEFAULT_WIDGET_PLACE })).toEqual(failed("place", "unknown_key"));
    expect(await count(channel.id)).toBe(0);

    const { body: widget } = await post({ kind: "hot_words", name: "Wörter" });
    const { revision, record_id } = widget!;
    expect(await post({ kind: "hot_words", name: "Neu" })).toEqual({ status: 409, body: { error: "widget_kind_taken" } });
    const put = (body: Json, id = 1) => send(channel.id, channel.owner, "PUT", `/widgets/${String(id)}`, body);
    expect(await put({ name: "Neu" })).toEqual({ status: 400, body: { error: "invalid_expected_revision" } });
    expect(await put({ name: "Neu", expected_revision: revision + 1, expected_record_id: record_id }))
      .toEqual({ status: 409, body: { error: "revision_conflict", revision } });
    expect(await put({ name: "Neu", expected_revision: revision }))
      .toEqual({ status: 409, body: { error: "record_identity_conflict", revision, record_id } });
    expect(await put({ name: 5, ...identity(widget!) })).toEqual(failed("name", "text"));
    expect(await put({ kind: "hot_words", ...identity(widget!) })).toEqual(failed("kind", "unknown_key"));
    expect(await put({ name: "Neu", ...identity(widget!) }, 2)).toEqual({ status: 404, body: { error: "widget_not_found" } });
    expect(await send(channel.id, channel.owner, "DELETE", "/widgets/1", { expected_revision: revision }))
      .toEqual({ status: 409, body: { error: "record_identity_conflict", revision, record_id } });
    expect((await send(channel.id, channel.owner, "GET", "/widgets/1")).status).toBe(404);
    expect(await send(channel.id, channel.owner, "GET", "/widgets")).toEqual({ status: 200, body: { widgets: [widget] } });
  });

  it("create hot_words outside of test mode", async () => {
    const channel = await addChannel();
    await channelRpc(channel.id).setActionEnvironmentForTest({ TEST_MODE: "0" });
    expect(await send(channel.id, channel.owner, "POST", "/widgets", { kind: "hot_words", name: "Wörter" }))
      .toMatchObject({ status: 201, body: { kind: "hot_words", name: "Wörter" } });
    expect(await count(channel.id)).toBe(1);
  });

  it("create no kind that is not available yet outside of test mode", async () => {
    const channel = await addChannel();
    hotWordsUnavailable();
    await channelRpc(channel.id).setActionEnvironmentForTest({ TEST_MODE: "0" });
    expect(await send(channel.id, channel.owner, "POST", "/widgets", { kind: "hot_words", name: "Wörter" }))
      .toEqual({ status: 409, body: { error: "widget_kind_unavailable" } });
    expect(await count(channel.id)).toBe(0);
  });

  it("show the change in the history, with settings and places before and after", async () => {
    const channel = await addChannel();
    const { body: widget } = await send(channel.id, channel.manager, "POST", "/widgets", { kind: "hot_words", name: "Wörter" });
    await send(channel.id, channel.manager, "PUT", "/overlays/main/content",
      { widgets: [moved(widget!, "main", { x: 1, y: 2, sw: 30 })] });
    const list = async (query: string): Promise<Json> => (await send(channel.id, channel.owner, "GET", `/changes${query}`)).body!;
    const { entries } = await list("?kind=widget");
    expect(entries).toMatchObject([{ action: "update", elements: [{ kind: "widget", key: widget!.record_id, name: "Wörter",
      summary: { fields: ["places"] } }] },
      { action: "create" }]);
    expect((await list(`/${String(entries[0].seq)}`)).elements).toMatchObject([{ available: true,
      before: { settings: { ...SETTINGS, v: 1 }, places: [["main", 3, 5, 29]] }, after: { settings: { ...SETTINGS, v: 1 }, places: [["main", 1, 2, 30]] } }]);

    const [current] = (await send(channel.id, channel.manager, "GET", "/widgets")).body!.widgets as Json[];
    await send(channel.id, channel.manager, "DELETE", "/widgets/1", identity(current!));
    expect(await list("?kind=widget&deleted=1")).toMatchObject({ deleted_count: 1, entries: [{ action: "delete" }] });
  });
});

describe("the slot for chat of a channel that already needs it", () => {
  const TOKEN = { authorization: `Bearer ${testEnv.ADMIN_TOKEN!}` };
  const create = (channel: { id: string; owner: string }, name = "Wörter") =>
    send(channel.id, channel.owner, "POST", "/widgets", { kind: "hot_words", name });
  const slot = async (id: string) =>
    ({ committed: await directory().chatSlotCommitted(id), reserved: await directory().chatSlotReserved(id) });

  /** A channel with a rule for chat. It came with an import, which asks nobody for a slot. */
  async function withImportedRule() {
    const channel = await addChannel();
    const path = `https://alertwerk.test/admin/c/${channel.id}`;
    const file = await (await handleRequest(new Request(`${path}/export`, { headers: TOKEN }), testEnv)).json() as Json;
    const rule = { event_type: "channel.chat.message", name: "Gruß", enabled: true, priority: 0, conditions: { v: 1, all: [] },
      text_override: null, cooldown_s: 5, cooldown_scope: "rule", tts_user_text: null, always_actions: [],
      choices: [{ weight_pct: 100, actions: [{ type: "chat_reply", mode: "fixed", text: "Hallo" }] }] };
    const response = await handleRequest(new Request(`${path}/import`, { method: "POST",
      headers: { ...TOKEN, origin: "https://alertwerk.test", "content-type": "application/json" },
      body: JSON.stringify({ ...file, rules: [...file.rules as Json[], rule] }) }), testEnv);
    expect(response.status, await response.text()).toBe(200);
    expect(await channelRpc(channel.id).chatRuleState()).toMatchObject({ enabled: true });
    expect(await slot(channel.id)).toEqual({ committed: false, reserved: false });
    return channel;
  }

  /** So many other channels hold a slot. */
  async function occupy(count: number): Promise<void> {
    for (let index = 0; index < count; index += 1) {
      expect(await directory().syncChatSlot((await addChannel()).id, true, 1)).toBe(true);
    }
  }

  it("refuses a widget if the need has no slot and others hold both", async () => {
    const channel = await withImportedRule();
    await occupy(2);
    expect(await create(channel)).toEqual({ status: 409, body: { error: "chat_capacity" } });
    expect(await send(channel.id, channel.owner, "GET", "/widgets")).toEqual({ status: 200, body: { widgets: [] } });
    expect(await slot(channel.id)).toEqual({ committed: false, reserved: false });
  });

  it("commits the free one for a need that has none", async () => {
    const channel = await withImportedRule();
    await occupy(1);
    expect((await create(channel)).status).toBe(201);
    expect(await slot(channel.id)).toEqual({ committed: true, reserved: false });
  });

  it("takes no second one if the channel has one of the two, and keeps it when a widget is refused", async () => {
    const channel = await withImportedRule();
    expect(await directory().syncChatSlot(channel.id, true, 1)).toBe(true);
    await occupy(1);
    expect((await create(channel)).status).toBe(201);
    expect(await slot(channel.id)).toEqual({ committed: true, reserved: false });

    expect(await create(channel, "Zweites")).toEqual({ status: 409, body: { error: "widget_kind_taken" } });
    expect(await slot(channel.id)).toEqual({ committed: true, reserved: false });
  });
});
