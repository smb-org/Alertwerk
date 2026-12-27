import { env, runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSessionCookie } from "../../src/crypto";
import { activateChannel, handleRequest, type WorkerEnvironment } from "../../src/index";
import type { ChangeActor } from "../../src/shared/changes";
import { uniqueTwitchId } from "./test-ids";
import { cleanupWorkerTestEnvironment, type ChannelAlarmStub } from "./test-lifecycle";

// Rollenänderungen im Verlauf: nur ein Protokolleintrag, die Mitgliedschaft selbst gehört dem DirectoryObject.

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
type Rpc = Record<string, (...args: unknown[]) => Promise<unknown>>;

interface DirectoryRpc {
  touchUser(userId: string, login: string): Promise<{ epoch: number }>;
  storeIdentityToken(userId: string, accessToken: string, validatedAt?: number): Promise<boolean>;
  addChannel(input: { broadcasterId: string; login: string; displayName: string; createdBy: string }): Promise<{ ok: boolean }>;
  setStatus(channelId: string, status: "suspended"): Promise<{ ok: boolean }>;
  allChannels(): Promise<Array<{ channelId: string; status: string }>>;
}

interface Person { id: string; login: string; cookie: string }
interface Channel extends Person { rpc: Rpc }

const testEnv = env as unknown as WorkerEnvironment;
const stubs = new Set<ChannelAlarmStub>();
const directory = (): DirectoryRpc => env.DIRECTORY.getByName("directory") as unknown as DirectoryRpc;
let sequence = 0;

async function person(id: string, login: string): Promise<Person> {
  const { epoch } = await directory().touchUser(id, login);
  await directory().storeIdentityToken(id, "fixture-identity-token", Date.now());
  const now = Math.floor(Date.now() / 1_000);
  const cookie = (await createSessionCookie(testEnv.SESSION_KEY!, { uid: id, login, epoch, exp: now + 86_400 }, now))
    .split(";")[0]!;
  return { id, login, cookie };
}

async function addChannel(): Promise<Channel> {
  const id = uniqueTwitchId();
  sequence += 1;
  const login = `rollen_${String(sequence)}`;
  const owner = await person(id, login);
  await directory().addChannel({ broadcasterId: id, login, displayName: login, createdBy: id });
  const activated = await activateChannel(testEnv, id);
  if (!activated.ok) throw new Error(`activation_failed:${activated.error}`);
  const rpc = env.CHANNEL.getByName(id) as unknown as ChannelAlarmStub & Rpc;
  stubs.add(rpc);
  await rpc.suppressAlarmsForTest!(true);
  return { ...owner, rpc };
}

function send(channel: Channel, method: string, path: string, body?: Json, by: Person = channel): Promise<Response> {
  return handleRequest(new Request(`https://alertwerk.test/api/c/${channel.id}${path}`, { method,
    headers: { cookie: by.cookie, origin: "https://alertwerk.test", "content-type": "application/json" },
    ...(method === "GET" ? {} : { body: JSON.stringify(body ?? {}) }) }), testEnv);
}

async function call(channel: Channel, method: string, path: string, body?: Json, by: Person = channel): Promise<Json> {
  const response = await send(channel, method, path, body, by);
  const text = await response.text();
  expect(response.ok, `${method} ${path}: ${text}`).toBe(true);
  return text ? JSON.parse(text) as Json : {};
}

const sql = (channel: Channel, query: string, ...bindings: SqlStorageValue[]): Promise<Json[]> =>
  runInDurableObject(env.CHANNEL.getByName(channel.id), (_instance: unknown, state: DurableObjectState) =>
    state.storage.sql.exec(query, ...bindings).toArray());

const memberEntries = (channel: Channel): Promise<Json[]> => sql(channel,
  `SELECT entry.seq, entry.action, entry.actor_kind, entry.actor_id, entry.actor_login, entry.actor_role,
     element.element_key, element.element_name, element.summary, element.before, element.after_print
   FROM change_entry AS entry JOIN change_element AS element ON element.seq = entry.seq
   WHERE element.element_kind = 'member' ORDER BY entry.seq`);

const actorOf = (by: Person, role: "owner" | "manager" | "admin" = "owner"): ChangeActor =>
  ({ kind: "user", id: by.id, login: by.login, role });

async function suspendActiveChannels(): Promise<void> {
  for (const channel of await directory().allChannels()) {
    if (channel.status === "active") await directory().setStatus(channel.channelId, "suspended");
  }
}

beforeEach(suspendActiveChannels);

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await suspendActiveChannels();
  await cleanupWorkerTestEnvironment(stubs, new Set(), new Set());
});

describe("Eintrag im ChannelObject", () => {
  const change = { action: "create", userId: "71", login: "beispiel_mod", role: "manager" } as const;

  it("nennt Person, Rolle, Zeit und Name, ohne Stand", async () => {
    const channel = await addChannel();
    const before = Date.now();
    expect(await channel.rpc.recordMemberChange!(change, actorOf(channel))).toEqual({ ok: true });
    expect(await memberEntries(channel)).toMatchObject([{ action: "create", actor_kind: "user", actor_id: channel.id,
      actor_login: channel.login, actor_role: "owner", element_key: "71", element_name: "beispiel_mod",
      summary: JSON.stringify({ role: "manager" }), before: null, after_print: null }]);
    const [entry] = (await call(channel, "GET", "/changes?kind=member")).entries as Json[];
    expect(entry!.at).toBeGreaterThanOrEqual(before);
    expect(entry).toMatchObject({ action: "create", restorable: false, state_lost: false,
      actor: actorOf(channel), elements: [{ kind: "member", key: "71", name: "beispiel_mod",
        summary: { role: "manager" } }] });
  });

  it("schreibt ohne gültigen actor nichts", async () => {
    const channel = await addChannel();
    for (const actor of [undefined, { kind: "user", id: null, login: null, role: null }]) {
      expect(await channel.rpc.recordMemberChange!(change, actor)).toEqual({ ok: false, error: "actor_missing" });
    }
    expect(await memberEntries(channel)).toEqual([]);
  });

  it("ist über Art und Login zu finden und fehlt unter gelöschten", async () => {
    const channel = await addChannel();
    await channel.rpc.recordMemberChange!({ ...change, action: "delete" }, actorOf(channel));
    const seqs = async (query: string): Promise<number[]> =>
      ((await call(channel, "GET", `/changes${query}`)).entries as Json[]).map((entry) => entry.seq as number);
    const [{ seq }] = await memberEntries(channel) as [Json];
    expect(await seqs("?kind=member")).toEqual([seq]);
    expect(await seqs("?q=Beispiel_MOD")).toEqual([seq]);
    expect(await seqs("?deleted=1")).toEqual([]);
    expect(await seqs("?deleted=1&kind=member")).toEqual([]);
    expect((await call(channel, "GET", `/changes/${String(seq)}`)).elements).toMatchObject(
      [{ kind: "member", before: null, after: null, available: true }]);
  });

  it("lässt sich nicht zurückholen, auch nicht zusammen mit anderem", async () => {
    const channel = await addChannel();
    await channel.rpc.recordMemberChange!({ ...change, action: "delete" }, actorOf(channel));
    const [{ seq }] = await memberEntries(channel) as [Json];
    const alone = await call(channel, "POST", "/changes/restore/plan", { seqs: [seq] });
    expect(alone).toMatchObject({ applicable: false,
      elements: [{ kind: "member", status: "impossible", issues: [{ code: "not_restorable" }] }] });

    const list = await call(channel, "POST", "/lists", { name: "Gäste", expected_revision: 0 });
    await call(channel, "DELETE", `/lists/${String(list.id)}`, { expected_revision: list.revision,
      expected_record_id: list.record_id });
    const [{ deleted }] = await sql(channel, "SELECT MAX(seq) AS deleted FROM change_entry") as [Json];
    const seqs = [seq as number, deleted as number];
    const mixed = await call(channel, "POST", "/changes/restore/plan", { seqs });
    expect(mixed.applicable).toBe(true);
    expect((mixed.elements as Json[]).map((element) => [element.kind, element.status])).toEqual(
      expect.arrayContaining([["member", "impossible"], ["list", "full"]]));

    const members = async (): Promise<unknown> => (await call(channel, "GET", "/members")).members;
    const before = await members();
    expect(await call(channel, "POST", "/changes/restore", { seqs, plan_id: mixed.plan_id }))
      .toMatchObject({ restored: 1 });
    expect(((await call(channel, "GET", "/lists")).lists as Json[]).map((item) => item.name)).toContain("Gäste");
    expect(await members()).toEqual(before);
    expect(await memberEntries(channel)).toHaveLength(1);
  });
});
