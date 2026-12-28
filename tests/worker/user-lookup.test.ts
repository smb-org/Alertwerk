import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSessionCookie } from "../../src/crypto";
import { activateChannel, handleRequest, type WorkerEnvironment } from "../../src/index";
import { cleanupWorkerTestEnvironment, type ChannelAlarmStub } from "./test-lifecycle";
import { uniqueTwitchId } from "./test-ids";

interface DirectoryRpc {
  touchUser(userId: string, login: string): Promise<unknown>;
  addChannel(input: { broadcasterId: string; login: string; displayName: string; createdBy: string }): Promise<unknown>;
  addMember(channelId: string, userId: string, login: string, role: "manager", addedBy: string): Promise<boolean>;
  storeIdentityToken(userId: string, accessToken: string, validatedAt: number): Promise<boolean>;
  setStatus(channelId: string, status: "suspended"): Promise<unknown>;
  allChannels(): Promise<Array<{ channelId: string; status: string }>>;
}

const testEnv = env as unknown as WorkerEnvironment;
const stubs = new Set<ChannelAlarmStub>();
const directory = () => env.DIRECTORY.getByName("directory") as unknown as DirectoryRpc;

/** Die Konten, die das nachgestellte Twitch kennt. */
const ACCOUNTS = [
  { id: "1001", login: "person_a", display_name: "Person_A" },
  { id: "1002", login: "person_b", display_name: "Person_B" }
];

async function suspendAll(): Promise<void> {
  for (const channel of await directory().allChannels()) {
    if (channel.status === "active") await directory().setStatus(channel.channelId, "suspended");
  }
}
beforeEach(suspendAll);
afterEach(async () => {
  await suspendAll();
  await cleanupWorkerTestEnvironment(stubs, new Set(), new Set());
  vi.unstubAllGlobals();
});

/** Stellt Twitch nach und merkt sich jede Anfrage, auch die nach dem App-Token. */
function stubTwitch(answer: (url: URL) => Response = (url) => Response.json({ data: ACCOUNTS.filter((account) =>
  url.searchParams.getAll("login").includes(account.login) || url.searchParams.getAll("id").includes(account.id))
  // Twitch hält die Reihenfolge der Frage nicht ein.
  .reverse() })): URL[] {
  const calls: URL[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    calls.push(url);
    if (url.pathname.endsWith("/oauth2/token")) {
      return Response.json({ access_token: "fixture-app-token", expires_in: 3600 });
    }
    return answer(url);
  }));
  return calls;
}

async function session(userId: string, login: string): Promise<string> {
  await directory().storeIdentityToken(userId, "fixture-identity-token", Date.now());
  const now = Math.floor(Date.now() / 1_000);
  return (await createSessionCookie(testEnv.SESSION_KEY!, { uid: userId, login, epoch: 0, exp: now + 86_400 }, now))
    .split(";")[0]!;
}

async function setup() {
  const channelId = uniqueTwitchId();
  const login = "owner_lookup_test";
  await directory().touchUser(channelId, login);
  await directory().addChannel({ broadcasterId: channelId, login, displayName: login, createdBy: channelId });
  const cookie = await session(channelId, login);
  expect(await activateChannel(testEnv, channelId)).toEqual({ ok: true });
  stubs.add(env.CHANNEL.getByName(channelId) as unknown as ChannelAlarmStub);
  const get = (path: string, as: string | null = cookie, channel = channelId) => handleRequest(
    new Request(`https://alertwerk.test/api/c/${channel}${path}`, { headers: as ? { cookie: as } : {} }), env);
  return { channelId, get };
}

const lookups = (calls: URL[]): URL[] => calls.filter((url) => url.pathname.endsWith("/users"));

describe("GET /users/lookup", () => {
  it("findet ein Konto zum Namen, auch in Großschreibung", async () => {
    const { get } = await setup();
    const calls = stubTwitch();
    for (const name of ["person_a", "Person_A"]) {
      const response = await get(`/users/lookup?login=${name}`);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        users: [{ user_id: "1001", login: "person_a", display_name: "Person_A" }], not_found: []
      });
    }
    expect(lookups(calls).map((url) => url.searchParams.getAll("login"))).toEqual([["person_a"], ["person_a"]]);
  });

  it("nennt einen unbekannten Namen klein geschrieben in not_found", async () => {
    const { get } = await setup();
    stubTwitch();
    const response = await get("/users/lookup?login=Nobody_Here");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ users: [], not_found: ["nobody_here"] });
  });

  it("antwortet auf ids in der Reihenfolge der Frage und nennt unbekannte", async () => {
    const { get } = await setup();
    const calls = stubTwitch();
    const response = await get("/users/lookup?ids=1001,1003,1002");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ users: [
      { user_id: "1001", login: "person_a", display_name: "Person_A" },
      { user_id: "1002", login: "person_b", display_name: "Person_B" }
    ], not_found: ["1003"] });
    expect(lookups(calls).map((url) => url.searchParams.getAll("id"))).toEqual([["1001", "1003", "1002"]]);
  });

  it("nimmt 100 IDs an", async () => {
    const { get } = await setup();
    stubTwitch();
    const ids = Array.from({ length: 100 }, (_, index) => String(1001 + index));
    const response = await get(`/users/lookup?ids=${ids.join(",")}`);
    expect(response.status).toBe(200);
    expect((await response.json() as { not_found: string[] }).not_found).toEqual(ids.slice(2));
  });

  it("übergeht Einträge von Twitch in falscher Form", async () => {
    const { get } = await setup();
    stubTwitch(() => Response.json({ data: [
      { id: "1001", login: "person_a", display_name: "" },
      { id: "abc", login: "person_b", display_name: "Person_B" }, null
    ] }));
    expect(await (await get("/users/lookup?ids=1001,1002")).json())
      .toEqual({ users: [], not_found: ["1001", "1002"] });
    expect(await (await get("/users/lookup?login=person_a")).json())
      .toEqual({ users: [], not_found: ["person_a"] });
  });

  it("lehnt eine falsche Form ab, ohne Twitch zu fragen", async () => {
    const { get } = await setup();
    const calls = stubTwitch();
    const ids = Array.from({ length: 101 }, (_, index) => String(1001 + index)).join(",");
    const cases: Array<[string, string, string]> = [
      ["login=person_a&ids=1001", "login", "ambiguous_shape"],
      ["", "login", "ambiguous_shape"],
      [`ids=${ids}`, "ids", "members"],
      ["ids=1001,1001", "ids", "members"],
      ["ids=1001,abc", "ids", "members"],
      ["ids=", "ids", "members"],
      ["ids=1001&ids=1002", "ids", "members"],
      [`login=${"a".repeat(26)}`, "login", "member"],
      ["login=", "login", "member"],
      ["login=person_a&login=person_b", "login", "member"]
    ];
    for (const [query, field, code] of cases) {
      const response = await get(`/users/lookup?${query}`);
      expect(response.status, query).toBe(400);
      expect(await response.json(), query).toEqual({ error: "validation_failed", fields: [{ field, code }] });
    }
    expect(calls).toEqual([]);
  });

  it("meldet helix_unavailable, wenn Twitch mit einem Fehler antwortet", async () => {
    const { get } = await setup();
    stubTwitch(() => new Response(null, { status: 500 }));
    for (const query of ["login=person_a", "ids=1001"]) {
      const response = await get(`/users/lookup?${query}`);
      expect(response.status, query).toBe(502);
      expect(await response.json(), query).toEqual({ error: "helix_unavailable" });
    }
  });

  it("verlangt eine Session und eine Rolle im Kanal, jede Rolle genügt", async () => {
    const { channelId, get } = await setup();
    const calls = stubTwitch();
    expect((await get("/users/lookup?login=person_a", null)).status).toBe(401);
    expect((await get("/users/lookup?login=person_a", undefined, uniqueTwitchId())).status).toBe(404);
    expect(calls).toEqual([]);
    const managerId = uniqueTwitchId();
    await directory().touchUser(managerId, "manager_lookup_test");
    expect(await directory().addMember(channelId, managerId, "manager_lookup_test", "manager", channelId)).toBe(true);
    const manager = await session(managerId, "manager_lookup_test");
    expect((await get("/users/lookup?login=person_a", manager)).status).toBe(200);
  });

  it("schreibt keinen Eintrag im Verlauf", async () => {
    const { get } = await setup();
    stubTwitch();
    const before = await (await get("/changes")).json();
    expect((await get("/users/lookup?login=person_a")).status).toBe(200);
    expect((await get("/users/lookup?ids=1001")).status).toBe(200);
    expect(await (await get("/changes")).json()).toEqual(before);
  });
});
