import { describe, expect, it } from "vitest";
import { addChannel, call, identity, IGNORE, manageChannels, newAlert, newRule, play, save, send } from "./restore-fixtures";

manageChannels();

// Abnahmefälle aus docs/designs/ui-konzept-stellwerk.md.
describe("Abnahmefälle", () => {
  it("eine stumme Regel ändern lässt alle anderen Regeln gleich", async () => {
    const channel = await addChannel();
    const alert = await newAlert(channel, "Tanz");
    const silent = await newRule(channel, [IGNORE], { name: "Stumm" });
    await newRule(channel, [play(alert)], { name: "Laut", cooldown_s: 7 });
    await newRule(channel, [IGNORE], { name: "Auch stumm", event_type: "channel.raid" });
    const others = async (): Promise<unknown[]> =>
      ((await call(channel, "GET", "/rules")).rules as { id: number }[]).filter((rule) => rule.id !== silent.id);
    const before = await others();
    expect(before).toEqual(expect.arrayContaining(["Laut", "Auch stumm"].map((name) => expect.objectContaining({ name }))));
    await save(channel, silent, [play(alert)], { name: "Nicht mehr stumm" });
    expect(await others()).toEqual(before);
  });

  it("eine Liste, die nur noch die gespeicherte Regel benutzt, lässt sich nicht löschen", async () => {
    const channel = await addChannel();
    const list = await call(channel, "POST", "/lists", { name: "Gäste", expected_revision: 0 });
    const rule = await newRule(channel, [IGNORE], { name: "Nur Gäste",
      conditions: { v: 1, all: [{ field: "twitch.user_id", op: "in_list", value: { list_id: list.id } }] } });
    const refused = await send(channel, "DELETE", `/lists/${String(list.id)}`, identity(list));
    expect(refused.status).toBe(409);
    expect(await refused.json()).toEqual({ error: "in_use", used_by: [{ kind: "rule", id: rule.id, name: "Nur Gäste" }] });
    expect((await send(channel, "GET", `/lists/${String(list.id)}`)).status).toBe(200);
  });
});
