import { env, evictDurableObject } from "cloudflare:test";
import { describe, expect, it, vi } from "vitest";
import { KNOWN_OVERLAY_CAPS } from "../../src/channel/overlay-caps";
import { DEFAULT_WIDGET_PLACE } from "../../src/shared/widgets";
import { addChannel, call, identity, manageChannels, openOverlay, sql } from "./restore-fixtures";
import { placeWidget, widgets, withoutReconciliation } from "./widget-fixtures";

// Schema 23 as a later version will leave it, laid out by hand: this state has no migration 23.
// The kind of widget and the ninth capability are made up, so that no later version knows them.

manageChannels();
withoutReconciliation();

describe("Rückfall von Schema 23", () => {
  it("startet ohne Migration, nimmt neun Fähigkeiten an und lässt das unbekannte Widget ausblenden und löschen", async () => {
    const channel = await addChannel();
    await sql(channel, `INSERT INTO widget (id, record_id, kind, name, settings, updated_at)
      VALUES (7, 'r', 'future_kind', 'Neu', '{"v":1}', 1)`);
    const [widget] = await widgets(channel);
    await placeWidget(channel, widget!, "main", DEFAULT_WIDGET_PLACE);
    await sql(channel, "INSERT INTO widget_live (widget_id, shown_at, hide_at, saved_at) VALUES (7, 1, ?, 1)", Date.now() + 60_000);
    await sql(channel, "CREATE TABLE subathon_run (id INTEGER PRIMARY KEY)");
    await sql(channel, "CREATE TABLE subathon_entry (id INTEGER PRIMARY KEY)");
    await sql(channel, "INSERT INTO subathon_run (id) VALUES (1)");
    await sql(channel, "UPDATE kv SET value = '23' WHERE key = 'schema_version'");
    await evictDurableObject(env.CHANNEL.getByName(channel.id));

    const overlay = await openOverlay(channel);
    const caps = [...KNOWN_OVERLAY_CAPS.filter((cap) => cap !== "web_page_denied"), "future_kind"];
    expect(caps).toHaveLength(9);
    overlay.socket.send(JSON.stringify({ t: "hello", v: 1, w: 1920, h: 1080, caps }));
    await vi.waitFor(() => expect(overlay.messages.find((message) => message.t === "widgets")).toMatchObject({ items: [] }));

    await call(channel, "POST", "/widgets/7/hide");
    expect(await sql(channel, "SELECT * FROM widget_live")).toEqual([]);
    const [hidden] = await widgets(channel);
    await call(channel, "DELETE", "/widgets/7", identity(hidden!));
    expect(await widgets(channel)).toEqual([]);

    expect(await sql(channel, "SELECT value FROM kv WHERE key = 'schema_version'")).toEqual([{ value: "23" }]);
    expect(await sql(channel, "SELECT id FROM subathon_run")).toEqual([{ id: 1 }]);
    expect(await sql(channel, "SELECT id FROM subathon_entry")).toEqual([]);
  });
});
