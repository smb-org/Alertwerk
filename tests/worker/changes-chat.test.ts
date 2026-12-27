import { env, runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DirectoryObject } from "../../src/directory";
import { ChannelObject } from "../../src/channel";
import { EVENTSUB_RECONCILE_DELAYS } from "../../src/channel/constants";
import { addChannel, addManager, call, chat, check, directory, element, codes, identity, IGNORE, lastSeq, manageChannels, newAlert, newRule, play, remove,
  ruleBody, save, send, snapshot, sql, type Channel, type Json, type Person } from "./restore-fixtures";

manageChannels();

const CHAT = "channel.chat.message";
const HELLO = { weight_pct: 100, actions: [chat("Hallo")] };
type DirectoryMethod = "chatSlotState" | "reserveChatSlot" | "commitChatSlotReservation" | "syncChatSlot" | "chatSlotCommitted";

/** Twitch: no user token, but app token and subscriptions work. */
function twitch(): void {
  const subscriptions = new Map<string, Json>();
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const method = init.method ?? "GET";
    if (url.pathname.endsWith("/oauth2/token")) return Response.json({ access_token: "fixture-app-token", expires_in: 3600 });
    if (!url.pathname.endsWith("/eventsub/subscriptions")) return new Response(null, { status: 503 });
    if (method === "GET") return Response.json({ data: [...subscriptions.values()] });
    if (method === "DELETE") {
      subscriptions.delete(url.searchParams.get("id") ?? "");
      return new Response(null, { status: 204 });
    }
    const body = JSON.parse(String(init.body)) as Json;
    const subscription = { id: `sub-${String(body.type)}`, status: "enabled", ...body };
    subscriptions.set(subscription.id, subscription);
    return Response.json({ data: [subscription] }, { status: 202 });
  }));
}

beforeEach(twitch);
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const chatRule = (channel: Channel, values: Json = {}): Promise<Json> =>
  newRule(channel, [HELLO], { name: "Gruß", event_type: CHAT, cooldown_s: 5, ...values });
const stored = async (channel: Channel, rule: Json): Promise<Json> =>
  (await sql(channel, "SELECT * FROM rule WHERE record_id = ?", rule.record_id as string))[0]!;
/** The rule as the dashboard gets it. */
const shown = async (channel: Channel, rule: Json): Promise<Json> =>
  ((await call(channel, "GET", "/rules")).rules as Json[]).find((item) => item.record_id === rule.record_id)!;
const kv = async (channel: Channel, key: string): Promise<string | null> =>
  ((await sql(channel, "SELECT value FROM kv WHERE key = ?", key))[0]?.value ?? null) as string | null;
const retries = async (channel: Channel): Promise<Json[]> => JSON.parse(await kv(channel, "chat_activation_retry") ?? "[]") as Json[];
const systemEntries = (channel: Channel): Promise<Json[]> =>
  sql(channel, "SELECT * FROM change_entry WHERE actor_kind = 'system' ORDER BY seq");
const committed = (channel: Channel): Promise<boolean> => directory().chatSlotCommitted(channel.id);
const reserved = (channel: Channel): Promise<boolean> => directory().chatSlotReserved(channel.id);
const post = (channel: Channel, seqs: number[], planId: string, by?: Person): Promise<Response> =>
  send(channel, "POST", "/changes/restore", { seqs, plan_id: planId }, by);

async function restore(channel: Channel, ...seqs: number[]): Promise<Json> {
  const { plan_id: planId } = await check(channel, seqs);
  const response = await post(channel, seqs, planId as string);
  const body = await response.json() as Json;
  expect(response.status, JSON.stringify(body)).toBe(200);
  return body;
}

/** A deleted rule for chat whose slot is free again, as the alarm does it, which is off here. */
async function deleted(channel: Channel, values: Json = {}): Promise<{ rule: Json; seq: number }> {
  const rule = await chatRule(channel, values);
  const seq = await remove(channel, "/rules", rule);
  await directory().syncChatSlot(channel.id, false, Number(await kv(channel, "chat_rule_revision")));
  expect(await committed(channel)).toBe(false);
  return { rule, seq };
}

/** „Sonst“ for chat, once with an output and now silent; `seq` is what took the output away. */
async function silenced(channel: Channel): Promise<{ fallback: Json; seq: number }> {
  const fallback = (await sql(channel, "SELECT * FROM rule WHERE event_type = ? AND is_fallback = 1", CHAT))[0]!;
  const values = { name: "Sonst", event_type: CHAT, cooldown_s: 5 };
  const { seq } = await save(channel, await save(channel, fallback, [HELLO], values), [IGNORE], values);
  return { fallback, seq: seq as number };
}

/** Calls `before` and `after` around the real method, within the directory. */
function around(method: DirectoryMethod, hooks: { before?: (object: DirectoryObject) => void; after?: (object: DirectoryObject) => void },
  once = true): void {
  const real = DirectoryObject.prototype[method] as (...args: unknown[]) => unknown;
  let isDone = false;
  vi.spyOn(DirectoryObject.prototype, method).mockImplementation(function (this: DirectoryObject, ...args: unknown[]) {
    if (isDone && once) return real.apply(this, args) as never;
    isDone = true;
    hooks.before?.(this);
    const result = real.apply(this, args);
    hooks.after?.(this);
    return result as never;
  });
}
const abort = (): never => { throw new Error("abgebrochen"); };

/** One real alarm at `at`. */
async function tick(channel: Channel, at: number): Promise<void> {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(at);
  await channel.rpc.suppressAlarmsForTest!(false);
  await runInDurableObject(env.CHANNEL.getByName(channel.id), (instance: unknown) => (instance as { alarm(): Promise<void> }).alarm());
  await channel.rpc.drainBackgroundWorkForTest!();
}
const due = async (channel: Channel, index = 0): Promise<number> => (await retries(channel))[index]!.next_at as number;

/** Two other channels take both slots. */
async function occupy(): Promise<Channel[]> {
  const others = [await addChannel(), await addChannel()];
  for (const other of others) expect(await directory().syncChatSlot(other.id, true, 1)).toBe(true);
  return others;
}

/** Leaves the rule marked: the Worker stops before the directory has committed, and the reservation is gone. */
async function interrupted(channel: Channel, ...seqs: number[]): Promise<Json> {
  around("commitChatSlotReservation", { before: abort });
  const answer = await restore(channel, ...seqs);
  vi.restoreAllMocks();
  await directory().cancelChatSlotReservation(channel.id, await operation(channel, answer.seq as number));
  return answer;
}
/** What the history says about the rules of a restore. */
const told = async (channel: Channel, seq: number): Promise<Json[]> =>
  ((await call(channel, "GET", `/changes/${String(seq)}`)).elements as Json[]).map((item) => item.summary.chat_rule as Json);
const operation = async (channel: Channel, seq: number): Promise<string> =>
  (await sql(channel, "SELECT operation_id FROM change_entry WHERE seq = ?", seq))[0]!.operation_id as string;

describe("Chat-Platz beim Zurückholen", () => {
  it("bestätigter Platz: sofort aktiv", async () => {
    const channel = await addChannel();
    await chatRule(channel, { name: "Bleibt" });
    const rule = await chatRule(channel);
    const answer = await restore(channel, await remove(channel, "/rules", rule));
    expect(answer.chat_rules).toEqual([{ record_id: rule.record_id, name: "Gruß", state: "active" }]);
    expect(await shown(channel, rule)).toMatchObject({ enabled: true, activation: null });
    expect(await systemEntries(channel)).toEqual([]);
    expect([await retries(channel), await reserved(channel), await committed(channel)]).toEqual([[], false, true]);
  });

  it("freier Platz: in derselben Antwort aktiv, ein System-Eintrag, Revision erhöht", async () => {
    const channel = await addChannel();
    const { rule, seq } = await deleted(channel);
    const revisions: number[] = [];
    around("commitChatSlotReservation", { before: () => { revisions.push(1); } });
    const answer = await restore(channel, seq);
    expect(revisions).toHaveLength(1);
    expect(answer.chat_rules).toEqual([{ record_id: rule.record_id, name: "Gruß", state: "active" }]);
    const row = await stored(channel, rule);
    expect(row).toMatchObject({ enabled: 1, activation_state: null, activation_revision: null, activation_operation: null });
    expect(await systemEntries(channel)).toMatchObject([{ action: "update", reason: "chat_slot_confirmed" }]);
    expect([await retries(channel), await reserved(channel), await committed(channel)]).toEqual([[], false, true]);
    expect(await channel.rpc.eventSubTypes!()).toContain(CHAT);
    // The history says the same, and the restore can be taken back like any other.
    const [listed] = (await call(channel, "GET", `/changes/${String(answer.seq)}`)).elements as Json[];
    expect(listed!.summary.chat_rule).toEqual({ state: "active" });
    const system = (await systemEntries(channel))[0]!.seq as number;
    expect((await check(channel, [system])).applicable).toBe(false);
    const undo = await check(channel, [answer.seq as number]);
    expect(undo.elements).toMatchObject([{ key: rule.record_id }]);
  });

  it("kein Platz: ausgeschaltet mit failed, „Sonst“ für Chat nicht möglich", async () => {
    const channel = await addChannel();
    const { rule, seq } = await deleted(channel);
    const fallback = (await sql(channel, "SELECT * FROM rule WHERE event_type = ? AND is_fallback = 1", CHAT))[0]!;
    const saved = await save(channel, fallback, [HELLO], { name: "Sonst", event_type: CHAT, cooldown_s: 5 });
    const { seq: silent } = await save(channel, saved, [IGNORE], { name: "Sonst", event_type: CHAT, cooldown_s: 5 });
    await directory().releaseChatSlot(channel.id);
    await occupy();
    const plan = await check(channel, [seq, silent as number]);
    expect(element(plan, fallback.record_id as string).status).toBe("impossible");
    expect(codes(element(plan, fallback.record_id as string))).toEqual(["chat_slot_full"]);
    expect((await restore(channel, seq, silent as number)).chat_rules).toEqual([
      { record_id: rule.record_id, name: "Gruß", state: "off", reason: "chat_slot_full" }]);
    expect(await shown(channel, rule)).toMatchObject({ enabled: false, activation: "failed" });
    expect(await retries(channel)).toEqual([]);
    expect((await channel.rpc.chatRuleState!() as Json).enabled).toBe(false);
  });

  it("„Sonst“ ohne laufenden Bedarf: nicht möglich, auch wenn das Verzeichnis den Platz noch als bestätigt führt", async () => {
    const channel = await addChannel();
    const { fallback, seq } = await silenced(channel);
    expect(await directory().chatSlotState(channel.id)).toBe("committed");
    const plan = await check(channel, [seq]);
    expect(plan.applicable).toBe(false);
    expect(codes(element(plan, fallback.record_id as string))).toEqual(["chat_slot_full"]);
    const response = await post(channel, [seq], plan.plan_id as string);
    expect([response.status, await response.json()]).toEqual([409, { error: "restore_not_applicable" }]);
    // The slot that was on its way out goes, and nothing is on without one.
    await directory().syncChatSlot(channel.id, false, Number(await kv(channel, "chat_rule_revision")));
    expect([await committed(channel), await reserved(channel), await channel.rpc.eventSubTypes!()]).toEqual(
      [false, false, expect.not.arrayContaining([CHAT])]);
  });

  it("„Sonst“, solange eine andere Regel den Platz braucht: sofort aktiv, auch nach einem Abbruch", async () => {
    const channel = await addChannel();
    await chatRule(channel, { name: "Bleibt" });
    const { fallback, seq } = await silenced(channel);
    around("commitChatSlotReservation", { before: abort });
    expect((await restore(channel, seq)).chat_rules).toMatchObject([{ record_id: fallback.record_id, state: "active" }]);
    expect(await committed(channel)).toBe(true);
    await tick(channel, await due(channel));
    expect([await committed(channel), await retries(channel)]).toEqual([true, []]);
  });

  it("die letzte Chat-Regel fällt nach dem Prüfen des Platzes weg: neuer Plan statt „Sonst“ ohne Platz", async () => {
    const channel = await addChannel();
    const other = await chatRule(channel, { name: "Bleibt nicht" });
    const { fallback, seq } = await silenced(channel);
    const { plan_id: planId, applicable } = await check(channel, [seq]);
    expect(applicable).toBe(true);
    const real = ChannelObject.prototype.applyRestore;
    vi.spyOn(ChannelObject.prototype, "applyRestore").mockImplementationOnce(function (this: ChannelObject, input) {
      (this as unknown as Json).ctx.storage.sql.exec("DELETE FROM rule WHERE record_id = ?", other.record_id);
      return real.call(this, input);
    });
    const response = await post(channel, [seq], planId as string);
    const body = await response.json() as Json;
    expect([response.status, body.error]).toEqual([409, "plan_changed"]);
    expect(element(body.plan as Json, fallback.record_id as string).status).toBe("impossible");
    expect(await reserved(channel)).toBe(false);
  });

  it("ein Bedarf nur aus einem offenen Vermerk gilt nicht als bestätigt", async () => {
    const channel = await addChannel();
    const { seq: silent } = await silenced(channel);
    const [a, b] = [await deleted(channel, { name: "A" }), await deleted(channel, { name: "B" })];
    around("commitChatSlotReservation", { after: abort });
    await restore(channel, a.seq);
    vi.restoreAllMocks();
    expect([await committed(channel), (await stored(channel, a.rule)).activation_state]).toEqual([true, "pending"]);
    expect((await check(channel, [silent])).applicable).toBe(false);
    around("commitChatSlotReservation", { before: abort });
    expect((await restore(channel, b.seq)).chat_rules).toMatchObject([{ state: "pending" }]);
  });
});

describe("„Sonst“ für Chat, das nur ignoriert", () => {
  const values = { name: "Sonst", event_type: CHAT, cooldown_s: 5 };
  const COUNTED = { weight_pct: 100, actions: [{ type: "ignore", count_as: "tore" }] };

  async function withoutSlot(): Promise<{ channel: Channel; fallback: Json }> {
    const channel = await addChannel();
    await call(channel, "POST", "/counters", { label: "Tore" });
    await occupy();
    return { channel, fallback: (await sql(channel, "SELECT * FROM rule WHERE event_type = ? AND is_fallback = 1", CHAT))[0]! };
  }
  const put = (channel: Channel, rule: Json, choices: Json[], more: Json = {}): Promise<Response> =>
    send(channel, "PUT", `/rules/${String(rule.id)}`, { ...ruleBody(choices, { ...values, ...more }), ...identity(rule) });

  it("lässt sich mit Zähler ohne freien Platz speichern, mit einer Ausgabe nicht", async () => {
    const { channel, fallback } = await withoutSlot();
    const saved = await save(channel, fallback, [COUNTED], { ...values, always_actions: COUNTED.actions });
    expect([await reserved(channel), await committed(channel)]).toEqual([false, false]);
    expect(await channel.rpc.eventSubTypes!()).not.toContain(CHAT);
    const refused = await put(channel, saved, [HELLO], { always_actions: COUNTED.actions });
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ fields: [{ field: "choices[0].actions[0]", code: "chat_capacity" }] });
  });

  it("jede andere Regel mit Zähler braucht den Platz, auch wenn die Anfrage sie „Sonst“ nennt", async () => {
    const { channel } = await withoutSlot();
    const rule = await newRule(channel, [IGNORE], { ...values, name: "Zählt" });
    const refused = await put(channel, rule, [COUNTED], { name: "Zählt", is_fallback: true });
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ fields: [{ field: "choices[0].actions[0]", code: "chat_capacity" }] });
  });

  it("kommt mit Zähler ohne freien Platz zurück", async () => {
    const { channel, fallback } = await withoutSlot();
    // Past the route, so that only the restore is asked.
    await sql(channel, "UPDATE rule SET choices = ? WHERE id = ?", JSON.stringify([COUNTED]), fallback.id as number);
    const { seq } = await save(channel, fallback, [IGNORE], values);
    const plan = await check(channel, [seq as number]);
    expect(plan).toMatchObject({ applicable: true, needs_chat_slot: false, elements: [{ key: fallback.record_id, status: "full" }] });
    expect((await restore(channel, seq as number)).chat_rules).toMatchObject([{ record_id: fallback.record_id, state: "active" }]);
    expect(JSON.parse((await stored(channel, fallback)).choices as string)).toEqual([COUNTED]);
    expect([await reserved(channel), await retries(channel)]).toEqual([false, []]);
  });
});

describe("Wettlauf mit dem Abgleich", () => {
  it("committed beim Prüfen, dann freigegeben und vergeben: nichts geändert, neuer Plan", async () => {
    const channel = await addChannel();
    const rule = await chatRule(channel);
    const seq = await remove(channel, "/rules", rule);
    const others = [await addChannel(), await addChannel()];
    const revision = Number(await kv(channel, "chat_rule_revision"));
    expect(await directory().chatSlotState(channel.id)).toBe("committed");
    const { plan_id: planId } = await check(channel, [seq]);
    const before = await snapshot(channel);
    around("chatSlotState", { after: (object) => {
      object.syncChatSlot(channel.id, false, revision);
      for (const other of others) expect(object.syncChatSlot(other.id, true, 1)).toBe(true);
    } });
    const response = await post(channel, [seq], planId as string);
    expect(response.status).toBe(409);
    const body = await response.json() as Json;
    expect(body.error).toBe("plan_changed");
    expect(codes(element(body.plan as Json, rule.record_id as string))).toEqual(["chat_slot_full"]);
    expect(await snapshot(channel)).toEqual(before);
    expect(await reserved(channel)).toBe(false);
  });

  it("committed, erst nach dem Reservieren freigegeben: der Platz bleibt, die Regel ist mit Platz aktiv", async () => {
    const channel = await addChannel();
    const rule = await chatRule(channel);
    const seq = await remove(channel, "/rules", rule);
    const others = [await addChannel(), await addChannel()];
    const revision = Number(await kv(channel, "chat_rule_revision"));
    const taken: boolean[] = [];
    around("reserveChatSlot", { after: (object) => {
      object.syncChatSlot(channel.id, false, revision);
      for (const other of others) taken.push(object.syncChatSlot(other.id, true, 1));
    } });
    expect((await restore(channel, seq)).chat_rules).toMatchObject([{ state: "active" }]);
    expect(taken).toEqual([true, false]);
    expect([(await stored(channel, rule)).enabled, await committed(channel)]).toEqual([1, true]);
    // The release arrives once more, late.
    await directory().syncChatSlot(channel.id, false, revision);
    expect(await committed(channel)).toBe(true);
  });

  it("committed, aber der Worker bricht vor dem Festschreiben ab: nicht aktiv, bis der Tick den Platz hat", async () => {
    const channel = await addChannel();
    const rule = await chatRule(channel);
    const seq = await remove(channel, "/rules", rule);
    expect(await committed(channel)).toBe(true);
    const answer = await interrupted(channel, seq);
    expect(answer.chat_rules).toMatchObject([{ state: "pending" }]);
    expect((await stored(channel, rule)).enabled).toBe(0);
    await tick(channel, await due(channel));
    expect([(await stored(channel, rule)).enabled, await committed(channel)]).toEqual([1, true]);
  });
});

describe("Regel gelöscht, bevor ihr Platz festgeschrieben ist", () => {
  /** Restored with a reservation, read by the Worker, then deleted. The commit is still to come. */
  async function overtaken(channel: Channel): Promise<{ operationId: string; revision: number }> {
    const { rule, seq } = await deleted(channel);
    const { plan_id: planId } = await check(channel, [seq]);
    const { epoch } = await directory().touchUser(channel.id, channel.login);
    const operationId = crypto.randomUUID();
    await directory().reserveChatSlot(channel.id, operationId);
    expect(await channel.rpc.applyRestore!({ request: { seqs: [seq] }, planId, chat: "available", operationId, slotReserved: true,
      session: { uid: channel.id, epoch }, actor: { kind: "user", id: channel.id, login: channel.login, role: "owner" } })).toMatchObject({ status: 200 });
    const { revision } = await channel.rpc.chatRuleState!() as { revision: number };
    await remove(channel, "/rules", await stored(channel, rule));
    await sql(channel, "UPDATE kv SET value = json_set(value, '$.nextAt', 1) WHERE key = 'eventsub_reconcile_retry'");
    return { operationId, revision };
  }

  it("der Abgleich kommt zuerst: das späte Festschreiben belegt nichts mehr", async () => {
    const channel = await addChannel();
    const { operationId, revision } = await overtaken(channel);
    await tick(channel, Date.now());
    expect(await directory().commitChatSlotReservation(channel.id, operationId, revision)).toBe(false);
    expect(await committed(channel)).toBe(false);
  });

  it("das Festschreiben fällt mitten in den Abgleich: der Platz wird wieder frei", async () => {
    const channel = await addChannel();
    const { operationId, revision } = await overtaken(channel);
    const late: boolean[] = [];
    around("chatSlotCommitted", { after: (object) => { late.push(object.commitChatSlotReservation(channel.id, operationId, revision)); } });
    await tick(channel, Date.now());
    expect(late).toEqual([true]);
    expect([await committed(channel), await reserved(channel)]).toEqual([false, false]);
  });
});

describe("Reservierung wird frei", () => {
  /** A restore of a rule for chat that does not come about. */
  async function attempt(prepare: (channel: Channel, seq: number) => Promise<{ status: number; error: string; seqs?: number[]; by?: Person;
    planId?: string }>): Promise<void> {
    const channel = await addChannel();
    const { rule, seq } = await deleted(channel);
    const { plan_id: planId } = await check(channel, [seq]);
    const reserve = vi.fn();
    const expected = await prepare(channel, seq);
    around("reserveChatSlot", { after: reserve }, false);
    const response = await post(channel, expected.seqs ?? [seq], expected.planId ?? planId as string, expected.by);
    expect([response.status, (await response.json() as Json).error]).toEqual([expected.status, expected.error]);
    expect(reserve).toHaveBeenCalledTimes(1);
    expect([await reserved(channel), await committed(channel)]).toEqual([false, false]);
    expect(await stored(channel, rule)).toBeUndefined();
    expect(await retries(channel)).toEqual([]);
  }

  it("403", () => attempt(async (channel) => {
    const manager = await addManager(channel);
    around("chatSlotState", { after: (object) => { object.removeMember(channel.id, manager.id); } });
    return { status: 403, error: "forbidden", by: manager };
  }));

  it("409 plan_changed", () => attempt(async () => ({ status: 409, error: "plan_changed", planId: "veraltet" })));

  it("503", () => attempt(async (channel) => {
    await runInDurableObject(env.CHANNEL.getByName(channel.id), (instance: unknown) => {
      const object = instance as { env: Json };
      object.env = { ...object.env, DIRECTORY: { getByName: () => ({ authorize: async () => { throw new Error("unreachable"); } }) } };
    });
    return { status: 503, error: "authorization_unavailable" };
  }));

  it("409 restore_not_applicable: die Regel kam inzwischen zurück", async () => {
    const channel = await addChannel();
    const { seq } = await deleted(channel);
    await restore(channel, seq);
    const { plan_id: planId } = await check(channel, [seq]);
    const response = await post(channel, [seq], planId as string);
    expect([response.status, await response.json()]).toEqual([409, { error: "restore_not_applicable" }]);
    expect(await reserved(channel)).toBe(false);
  });

  it("Ausnahme beim Anwenden", async () => {
    const channel = await addChannel();
    const { rule, seq } = await deleted(channel);
    const { plan_id: planId } = await check(channel, [seq]);
    await sql(channel, "CREATE TRIGGER abbruch BEFORE INSERT ON rule BEGIN SELECT RAISE(ABORT, 'abbruch'); END");
    const response = await post(channel, [seq], planId as string).catch(() => null);
    if (response) expect(response.status).toBe(500);
    await response?.arrayBuffer();
    await sql(channel, "DROP TRIGGER abbruch");
    expect([await stored(channel, rule), await reserved(channel), await retries(channel)]).toEqual([undefined, false, []]);
  });

  it("Reservieren scheitert mit Ausnahme: 503, nichts geändert, nichts belegt", async () => {
    const channel = await addChannel();
    const { seq } = await deleted(channel);
    const { plan_id: planId } = await check(channel, [seq]);
    const before = await snapshot(channel);
    around("reserveChatSlot", { after: abort });
    const response = await post(channel, [seq], planId as string);
    expect([response.status, await response.json()]).toEqual([503, { error: "authorization_unavailable" }]);
    expect(await snapshot(channel)).toEqual(before);
    expect(await reserved(channel)).toBe(false);
  });

  it("Plan braucht keinen Platz: nie reserviert", async () => {
    const channel = await addChannel();
    const rule = await chatRule(channel, { enabled: false });
    const seq = await remove(channel, "/rules", rule);
    const reserve = vi.spyOn(DirectoryObject.prototype, "reserveChatSlot");
    expect((await restore(channel, seq)).chat_rules).toMatchObject([{ state: "off" }]);
    expect(reserve).not.toHaveBeenCalled();
    expect((await shown(channel, rule)).activation).toBeNull();
  });

  it("die Regel ist beim Festschreiben schon wieder weg", async () => {
    const channel = await addChannel();
    const { rule, seq } = await deleted(channel);
    const real = ChannelObject.prototype.chatRuleState;
    vi.spyOn(ChannelObject.prototype, "chatRuleState").mockImplementationOnce(function (this: ChannelObject) {
      (this as unknown as Json).ctx.storage.sql.exec("DELETE FROM rule WHERE record_id = ?", rule.record_id);
      return real.call(this);
    });
    await restore(channel, seq);
    expect([await reserved(channel), await committed(channel)]).toEqual([false, false]);
  });
});

describe("Bestätigung und Tick", () => {
  it("verspätete Bestätigung: schaltet keine Regel eines anderen Vorgangs und keine ohne Platz ein", async () => {
    const channel = await addChannel();
    const [a, b] = [await deleted(channel, { name: "A" }), await deleted(channel, { name: "B" })];
    const first = await operation(channel, (await interrupted(channel, a.seq)).seq as number);
    await directory().releaseChatSlot(channel.id);
    const second = await operation(channel, (await interrupted(channel, b.seq)).seq as number);
    await channel.rpc.confirmRestoredChatRules!(first);
    expect([(await stored(channel, a.rule)).enabled, (await stored(channel, b.rule)).enabled]).toEqual([0, 0]);

    await directory().syncChatSlot(channel.id, true, Number(await kv(channel, "chat_rule_revision")));
    await channel.rpc.confirmRestoredChatRules!(first);
    expect([(await stored(channel, a.rule)).enabled, (await stored(channel, b.rule)).enabled]).toEqual([1, 0]);
    expect((await retries(channel)).map((row) => row.operation_id)).toEqual([second]);
    // Repeated and unknown ones change nothing.
    const before = await snapshot(channel);
    await channel.rpc.confirmRestoredChatRules!(first);
    expect(await channel.rpc.confirmRestoredChatRules!(crypto.randomUUID())).toBeNull();
    expect(await snapshot(channel)).toEqual(before);
  });

  it("zwei offene Vorgänge haben getrennte Wiederholungen", async () => {
    const channel = await addChannel();
    const [a, b] = [await deleted(channel, { name: "A" }), await deleted(channel, { name: "B" })];
    await occupy();
    vi.spyOn(DirectoryObject.prototype, "chatSlotState").mockReturnValue("available");
    vi.spyOn(DirectoryObject.prototype, "reserveChatSlot").mockReturnValue(true);
    const start = Date.now();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(start);
    const first = await operation(channel, (await restore(channel, a.seq)).seq as number);
    vi.setSystemTime(start + 3_000);
    const second = await operation(channel, (await restore(channel, b.seq)).seq as number);
    expect(await retries(channel)).toEqual([{ operation_id: first, attempt: 0, next_at: start + 5_000 },
      { operation_id: second, attempt: 0, next_at: start + 8_000 }]);
    await tick(channel, start + 5_000);
    expect(await retries(channel)).toEqual([{ operation_id: first, attempt: 1, next_at: start + 35_000 },
      { operation_id: second, attempt: 0, next_at: start + 8_000 }]);
    expect(await channel.rpc.getAlarmForTest!()).toBeLessThanOrEqual(start + 8_000);
  });

  for (const moment of ["before", "after"] as const) it(`Abbruch ${moment === "before" ? "vor" : "nach"} dem Festschreiben: nie aktiv ohne Platz, der Tick bringt es zu Ende`, async () => {
    const channel = await addChannel();
    const { rule, seq } = await deleted(channel);
    around("commitChatSlotReservation", { [moment]: abort });
    const answer = await restore(channel, seq);
    expect(answer.chat_rules).toEqual([{ record_id: rule.record_id, name: "Gruß", state: "pending" }]);
    expect(await shown(channel, rule)).toMatchObject({ enabled: false, activation: "pending" });
    expect(await committed(channel)).toBe(moment === "after");
    const { revision } = await stored(channel, rule);
    await tick(channel, await due(channel));
    expect(await shown(channel, rule)).toMatchObject({ enabled: true, activation: null, revision: (revision as number) + 1 });
    expect([await committed(channel), await retries(channel)]).toEqual([true, []]);
    expect(await systemEntries(channel)).toHaveLength(1);
    const [listed] = (await call(channel, "GET", `/changes/${String(answer.seq)}`)).elements as Json[];
    expect(listed!.summary.chat_rule).toEqual({ state: "active" });
  });

  it("solange der Vermerk steht, gibt der EventSub-Abgleich den Platz nicht frei", async () => {
    const channel = await addChannel();
    const { rule, seq } = await deleted(channel);
    around("commitChatSlotReservation", { after: abort });
    await restore(channel, seq);
    expect(await channel.rpc.chatRuleState!()).toMatchObject({ enabled: true });
    expect(await channel.rpc.eventSubTypes!()).not.toContain(CHAT);
    await channel.rpc.queueEventSubReconcileForTest!();
    await sql(channel, "UPDATE kv SET value = json_set(value, '$.nextAt', 1) WHERE key = 'eventsub_reconcile_retry'");
    await tick(channel, Date.now());
    expect((await channel.rpc.getEventSubSyncStatus!() as Json).status).not.toBe("partial");
    expect([await committed(channel), (await stored(channel, rule)).activation_state]).toEqual([true, "pending"]);

    // Deleting the rule ends the demand, although its type was never subscribed.
    await remove(channel, "/rules", await stored(channel, rule));
    expect(await channel.rpc.chatRuleState!()).toMatchObject({ enabled: false });
    expect(await channel.rpc.eventSubRetryForTest!()).not.toBeNull();
    await sql(channel, "UPDATE kv SET value = json_set(value, '$.nextAt', 1) WHERE key = 'eventsub_reconcile_retry'");
    await tick(channel, Date.now());
    expect(await committed(channel)).toBe(false);
  });

  it("nach 5 s, 30 s, 2 min, 10 min, 1 h ohne Erfolg: aus, sichtbar begründet, ein System-Eintrag", async () => {
    const channel = await addChannel();
    const { rule, seq } = await deleted(channel);
    const answer = await interrupted(channel, seq);
    await occupy();
    let last = (await sql(channel, "SELECT at FROM change_entry WHERE seq = ?", answer.seq as number))[0]!.at as number;
    for (const delay of EVENTSUB_RECONCILE_DELAYS) {
      expect(await shown(channel, rule)).toMatchObject({ enabled: false, activation: "pending" });
      expect(await due(channel)).toBe(last + delay);
      last += delay;
      await tick(channel, last - 1);
      expect(await retries(channel)).toHaveLength(1);
      await tick(channel, last);
    }
    expect(await stored(channel, rule)).toMatchObject({ enabled: 0, activation_state: "failed" });
    vi.useRealTimers(); // The session has run out by then.
    expect(await shown(channel, rule)).toMatchObject({ enabled: false, activation: "failed" });
    expect(await systemEntries(channel)).toMatchObject([{ action: "update", reason: "chat_slot_missing" }]);
    expect([await retries(channel), await committed(channel)]).toEqual([[], false]);
    expect(await channel.rpc.chatRuleState!()).toMatchObject({ enabled: false });
    const [summary] = await sql(channel, "SELECT summary FROM change_element WHERE seq = ?", answer.seq as number);
    expect(JSON.parse(summary!.summary as string).chat_rule).toEqual({ state: "off", reason: "chat_slot_missing" });
  });

  it("Verzeichnis dauerhaft nicht erreichbar: endet ebenso", async () => {
    const channel = await addChannel();
    const { rule, seq } = await deleted(channel);
    await interrupted(channel, seq);
    vi.spyOn(DirectoryObject.prototype, "syncChatSlot").mockImplementation(abort);
    for (const delay of EVENTSUB_RECONCILE_DELAYS) {
      expect(delay).toBeGreaterThan(0);
      await tick(channel, await due(channel));
    }
    expect(await stored(channel, rule)).toMatchObject({ enabled: 0, activation_state: "failed" });
    expect(await retries(channel)).toEqual([]);
  });

  it("von Hand gespeichert: Der alte Vermerk schaltet nichts mehr ein", async () => {
    const channel = await addChannel();
    const { rule, seq } = await deleted(channel);
    const restored = (await interrupted(channel, seq)).seq as number;
    const id = await operation(channel, restored);
    expect(await told(channel, restored)).toEqual([{ state: "pending" }]);
    const now = await shown(channel, rule);
    // As the dashboard sends it when a rule is switched: everything it got, without what it knows to be the server's.
    const body: Json = { ...now, enabled: false, name: "Von Hand", ...identity(now) };
    for (const key of ["id", "record_id", "position", "is_fallback", "is_legacy_fallback", "needs_remote", "updated_at", "revision"]) delete body[key];
    expect(body.activation).toBe("pending");
    const saved = await call(channel, "PUT", `/rules/${String(now.id)}`, body);
    expect(saved).toMatchObject({ name: "Von Hand", enabled: false, activation: null });
    expect(await channel.rpc.chatRuleState!()).toMatchObject({ enabled: false });
    await directory().syncChatSlot(channel.id, true, 99);
    await channel.rpc.confirmRestoredChatRules!(id);
    expect((await stored(channel, rule)).enabled).toBe(0);
    await sql(channel, "INSERT OR REPLACE INTO kv (key, value) VALUES ('chat_activation_retry', ?)",
      JSON.stringify([{ operation_id: id, attempt: 0, next_at: 1 }]));
    await tick(channel, Date.now());
    expect((await stored(channel, rule)).enabled).toBe(0);
    expect([await retries(channel), await systemEntries(channel)]).toEqual([[], []]);
    expect(await told(channel, restored)).toEqual([{ state: "off" }]);
  });

  it("eine von zwei Regeln vorher gelöscht: Der Vorgang schaltet die andere ein und schließt beide ab", async () => {
    const channel = await addChannel();
    const [a, b] = [await deleted(channel, { name: "A" }), await deleted(channel, { name: "B" })];
    const restored = (await interrupted(channel, a.seq, b.seq)).seq as number;
    await remove(channel, "/rules", await stored(channel, a.rule));
    await tick(channel, await due(channel));
    expect((await stored(channel, b.rule)).enabled).toBe(1);
    const { elements } = await call(channel, "GET", `/changes/${String(restored)}`);
    const state = (rule: Json): Json => (elements as Json[]).find((item) => item.key === rule.record_id)!.summary.chat_rule as Json;
    expect([state(a.rule), state(b.rule)]).toEqual([{ state: "off" }, { state: "active" }]);
  });

  it("Umsortieren nimmt den Vermerk mit", async () => {
    const channel = await addChannel();
    const { rule, seq } = await deleted(channel);
    await chatRule(channel, { name: "Aus", enabled: false });
    await interrupted(channel, seq);
    const rows = await sql(channel, "SELECT * FROM rule WHERE event_type = ? ORDER BY position", CHAT);
    await call(channel, "POST", "/rules/reorder", { event_type: CHAT, ids: rows.filter((item) => item.is_fallback === 0).map((item) => item.id).reverse(),
      expected_revisions: Object.fromEntries(rows.map((item) => [item.id, item.revision])),
      expected_record_ids: Object.fromEntries(rows.map((item) => [item.id, item.record_id])) });
    expect((await shown(channel, rule)).activation).toBe("pending");
    await tick(channel, await due(channel));
    expect(await shown(channel, rule)).toMatchObject({ enabled: true, activation: null });
  });

  it("eine wartende Regel, die ein anderes Zurückholen ändert, wartet weiter, jetzt für diesen Vorgang", async () => {
    const channel = await addChannel();
    const alert = await newAlert(channel, "Tanz");
    const rule = await newRule(channel, [play(alert, 50), { weight_pct: 50, actions: [chat("Hallo")] }], { name: "Gruß", event_type: CHAT, cooldown_s: 5 });
    await save(channel, rule, [HELLO], { name: "Gruß", event_type: CHAT, cooldown_s: 5 });
    const gone = await remove(channel, "/alerts", alert);
    const seq = await remove(channel, "/rules", await stored(channel, rule));
    await directory().releaseChatSlot(channel.id);
    const first = (await interrupted(channel, seq)).seq as number;
    expect((await stored(channel, rule)).activation_state).toBe("pending");
    const request = { seqs: [gone], rules: [{ record_id: rule.record_id, mode: "insert" }] };
    const { plan_id: planId } = await call(channel, "POST", "/changes/restore/plan", request);
    const answer = await call(channel, "POST", "/changes/restore", { ...request, plan_id: planId });
    expect(answer.chat_rules).toMatchObject([{ state: "active" }]);
    expect(JSON.parse((await stored(channel, rule)).choices as string)).toHaveLength(2);
    await tick(channel, Date.now() + 60_000);
    expect([await retries(channel), await committed(channel), (await stored(channel, rule)).enabled]).toEqual([[], true, 1]);
    expect(await told(channel, first)).toEqual([{ state: "off" }]);
  });

  it("noch einmal zurückgenommen und wieder zurückgeholt: der neue Vorgang zählt", async () => {
    const channel = await addChannel();
    const { rule, seq } = await deleted(channel);
    const first = await operation(channel, (await interrupted(channel, seq)).seq as number);
    const again = await remove(channel, "/rules", await stored(channel, rule));
    expect(again).toBe(await lastSeq(channel));
    // It was deleted while it waited, so it comes back as a rule that is meant to be on.
    expect((await restore(channel, again)).chat_rules).toMatchObject([{ state: "active" }]);
    const before = await stored(channel, rule);
    await channel.rpc.confirmRestoredChatRules!(first);
    await tick(channel, Date.now() + 60_000);
    expect(await stored(channel, rule)).toEqual(before);
    expect([await retries(channel), await systemEntries(channel)]).toEqual([[], [expect.anything()]]);
  });

  it("dieselbe operationId noch einmal: folgenlos, dieselbe Antwort", async () => {
    const channel = await addChannel();
    const { seq } = await deleted(channel);
    const { plan_id: planId } = await check(channel, [seq]);
    const { epoch } = await directory().touchUser(channel.id, channel.login);
    const operationId = crypto.randomUUID();
    const input = { request: { seqs: [seq] }, planId, chat: "available", operationId, slotReserved: true, session: { uid: channel.id, epoch },
      actor: { kind: "user", id: channel.id, login: channel.login, role: "owner" } };
    // Without a reservation nothing may be written that relies on it.
    expect(await channel.rpc.applyRestore!({ ...input, slotReserved: false })).toMatchObject({ status: 409 });
    expect(await directory().reserveChatSlot(channel.id, operationId)).toBe(true);
    await channel.rpc.applyRestore!(input);
    const { revision } = await channel.rpc.chatRuleState!() as Json;
    expect(await directory().commitChatSlotReservation(channel.id, operationId, revision as number)).toBe(true);
    const confirmed = await channel.rpc.confirmRestoredChatRules!(operationId);
    const before = await snapshot(channel);
    expect(await channel.rpc.applyRestore!(input)).toEqual({ status: 200, json: confirmed });
    expect(await channel.rpc.confirmRestoredChatRules!(operationId)).toBe(confirmed);
    expect(await snapshot(channel)).toEqual(before);
  });
});

describe("Kanal gesperrt oder inaktiv, während ein Vermerk offen ist", () => {
  for (const [name, key, value, reason] of [["gesperrt", "admin", '{"suspended":true}', "channel_suspended"],
    ["inaktiv", "channel_active", "false", "channel_inactive"]] as const) it(`${name}: kein Einschalten, der Vermerk endet mit Grund`, async () => {
    const channel = await addChannel();
    const { rule, seq } = await deleted(channel);
    const id = await operation(channel, (await interrupted(channel, seq)).seq as number);
    await directory().syncChatSlot(channel.id, true, 99);
    await sql(channel, "INSERT OR REPLACE INTO kv (key, value) VALUES (?, ?)", key, value);
    await channel.rpc.confirmRestoredChatRules!(id);
    expect((await stored(channel, rule)).enabled).toBe(0);
    const at = await due(channel);
    await channel.rpc.suppressAlarmsForTest!(false);
    await channel.rpc.nextWakeForTest!(Date.now());
    expect(await channel.rpc.getAlarmForTest!()).toBeLessThanOrEqual(at);
    await tick(channel, at);
    expect(await stored(channel, rule)).toMatchObject({ enabled: 0, activation_state: "failed" });
    expect((await systemEntries(channel)).map((entry) => entry.reason)).toEqual([reason]);
    expect(await retries(channel)).toEqual([]);
  });

  it("gesperrt, während die Antwort des Verzeichnisses unterwegs ist: kein Einschalten", async () => {
    const channel = await addChannel();
    const { rule, seq } = await deleted(channel);
    const id = await operation(channel, (await interrupted(channel, seq)).seq as number);
    await directory().syncChatSlot(channel.id, true, 99);
    const asked = vi.fn();
    await runInDurableObject(env.CHANNEL.getByName(channel.id), (instance: unknown) => {
      const object = instance as Json;
      object.env = { ...object.env, DIRECTORY: { getByName: () => ({ chatSlotCommitted: async () => {
        asked();
        object.writeKv("admin", '{"suspended":true}');
        return true;
      } }) } };
    });
    await channel.rpc.confirmRestoredChatRules!(id);
    expect(asked).toHaveBeenCalledTimes(1);
    expect((await stored(channel, rule)).enabled).toBe(0);
  });
});

describe("wartende Regel mit Listenfilter, gelöscht und zurückgeholt", () => {
  /** `answer` is the one of the restore; with `isHeld` another rule needs the slot all the time. */
  async function again(isHeld: boolean, list: "da" | "gelöscht" | "endgültig weg" | "abgewählt"):Promise<{ channel: Channel; rule: Json; answer: Json }> {
    const channel = await addChannel();
    const guests = await call(channel, "POST", "/lists", { name: "Gäste", expected_revision: 0 });
    const { rule, seq } = await deleted(channel, {
      conditions: { v: 1, all: [{ field: "twitch.chatter_user_id", op: "in_list", value: { list_id: guests.id } }] } });
    await interrupted(channel, seq);
    expect(await stored(channel, rule)).toMatchObject({ enabled: 0, activation_state: "pending" });
    if (isHeld) await chatRule(channel, { name: "Bleibt" });
    const seqs = [await remove(channel, "/rules", await stored(channel, rule))];
    const request: Json = { seqs };
    if (list !== "da") {
      const gone = await remove(channel, "/lists", guests);
      // Its entry has expired, so nothing can bring it along any more.
      if (list === "endgültig weg") for (const table of ["change_element", "change_entry"]) await sql(channel, `DELETE FROM ${table} WHERE seq = ?`, gone);
      if (list === "abgewählt") {
        seqs.push(gone);
        request.exclude = [{ seq: gone, kind: "list", key: guests.record_id }];
      }
    }
    const { plan_id: planId } = await call(channel, "POST", "/changes/restore/plan", request);
    return { channel, rule, answer: await call(channel, "POST", "/changes/restore", { ...request, plan_id: planId }) };
  }

  for (const isHeld of [true, false]) {
    const slot = isHeld ? "bestätigter Platz" : "freier Platz";
    for (const list of ["endgültig weg", "abgewählt"] as const) it(`${slot}, Liste ${list}: aus und bleibt aus`, async () => {
      const { channel, rule, answer } = await again(isHeld, list);
      expect(answer.chat_rules).toEqual([{ record_id: rule.record_id, name: "Gruß", state: "off", reason: "list_missing" }]);
      const row = await stored(channel, rule);
      expect(row).toMatchObject({ enabled: 0, activation_state: null });
      expect(JSON.parse(row.conditions as string).all).toEqual([]);
      await directory().syncChatSlot(channel.id, true, 99);
      await channel.rpc.confirmRestoredChatRules!(await operation(channel, answer.seq as number));
      await tick(channel, Date.now() + 60_000);
      expect(await stored(channel, rule)).toEqual(row);
    });

    // A list that is only deleted comes along.
    for (const list of ["da", "gelöscht"] as const) it(`${slot}, Liste ${list}: wieder an, mit ihrem Filter`, async () => {
      const { channel, rule, answer } = await again(isHeld, list);
      expect(answer.chat_rules).toMatchObject([{ state: "active" }]);
      const row = await stored(channel, rule);
      expect([row.enabled, JSON.parse(row.conditions as string).all]).toMatchObject([1, [{ op: "in_list" }]]);
    });
  }
});

it("Prüfen, während das Verzeichnis nicht antwortet: 503", async () => {
  const channel = await addChannel();
  const { seq } = await deleted(channel);
  around("chatSlotState", { before: abort });
  const response = await send(channel, "POST", "/changes/restore/plan", { seqs: [seq] });
  expect([response.status, await response.json()]).toEqual([503, { error: "authorization_unavailable" }]);
});

it("Regeln, die ein Import ersetzt hat, laufen durch denselben Weg", async () => {
  const channel = await addChannel();
  const { json } = await channel.rpc.exportConfig!() as { json: string };
  const rule = await chatRule(channel);
  await channel.rpc.importConfig!(JSON.parse(json), false, { kind: "admin_token", id: null, login: null, role: null });
  const seq = await lastSeq(channel);
  await directory().releaseChatSlot(channel.id);
  const request = { seqs: [seq], remove_imported: [{ seq }] };
  const { plan_id: planId } = await call(channel, "POST", "/changes/restore/plan", request);
  around("commitChatSlotReservation", { before: abort });
  const answer = await call(channel, "POST", "/changes/restore", { ...request, plan_id: planId });
  expect((answer.chat_rules as Json[]).find((item) => item.record_id === rule.record_id)).toMatchObject({ state: "pending" });
  await tick(channel, await due(channel));
  expect(await shown(channel, rule)).toMatchObject({ enabled: true, activation: null });
  expect(await committed(channel)).toBe(true);
});

it("eine neue Regel mit zurückgeschicktem activation wird angenommen, aber nicht vermerkt", async () => {
  const channel = await addChannel();
  const created = await call(channel, "POST", "/rules", { ...ruleBody([IGNORE]), activation: "pending", expected_revision: 0 });
  expect(created.activation).toBeNull();
});
