import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { request } from "../data/api";
import { keys } from "../data/keys";
import { useWrite } from "../data/writes";
import { eventLine, Glyph } from "../event-log/icons";
import { eventLabels } from "../labels";
import { genericTestTypes } from "../sections/ConnectionSection";
import { channelError } from "../sections/channel-errors";
import { confirmLive } from "../shell/live-ask";
import { toast } from "../shell/toast";
import { reportTest, type TestAccepted } from "./test-result";
import { testBodyFields } from "./test-values";
import { TestValuesDialog } from "./TestValuesDialog";

/** Die neun Kacheln, in der Reihenfolge der Tasten 1 bis 9. */
const tiles = [
  "channel.raid", "channel.follow", "channel.subscribe", "channel.subscription.gift", "channel.bits.use",
  "channel.channel_points_custom_reward_redemption.add", "channel.hype_train.begin", "channel.chat.message",
  "channel.shoutout.create"
] as const;

/** So lange nach einem Test zählt derselbe noch als derselbe Tipp (Doppelklick). */
const REPEAT_LOCK_MS = 600;
const BLOCKS_KEYS = "input,select,textarea,[contenteditable],dialog,[role=menu],[role=group].rail-menu,.rail-menu,.channel-menu,.overlay-popover";

type Values = Record<string, string>;

export function TestDesk({ channelId, active }: { channelId: string; active: boolean }) {
  const queryClient = useQueryClient();
  const [type, setType] = useState<string>(genericTestTypes[0] ?? "alertwerk.test");
  const [runActions, setRunActions] = useState(false);
  const [values, setValues] = useState<Record<string, Values>>({});
  const [editing, setEditing] = useState<string | null>(null);
  const locked = useRef(new Set<string>());

  const testWrite = useWrite<{ type: string; run_fx: boolean; fields?: Record<string, unknown> }, TestAccepted>({
    ask: false,
    channelId,
    resource: "test",
    queue: true,
    fn: (body) => request<TestAccepted>(`/api/c/${encodeURIComponent(channelId)}/test`, { method: "POST", body }),
    onSaved: (sent) => {
      toast("Test gesendet.");
      void reportTest(channelId, sent);
      void queryClient.invalidateQueries({ queryKey: keys.channel(channelId, "events") });
    },
    onError: (error) => toast(`Test konnte nicht gesendet werden: ${channelError(error)}`, "error")
  });

  async function send(eventType: string, own: Values = {}): Promise<void> {
    if (locked.current.has(eventType)) return;
    locked.current.add(eventType);
    try {
      const ok = confirmLive("test", runActions ? "Die Aktionen können echte Nebenwirkungen auslösen. Test senden?" : undefined);
      if (ok !== true && !(await ok)) return;
      const fields = testBodyFields(eventType, own);
      await testWrite.run({ type: eventType, run_fx: runActions, ...(fields ? { fields } : {}) }, true);
    } catch { /* The write hook reports the error. */ }
    finally { window.setTimeout(() => locked.current.delete(eventType), REPEAT_LOCK_MS); }
  }

  const sendRef = useRef(send);
  useEffect(() => { sendRef.current = send; });
  useEffect(() => {
    if (!active) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.repeat || event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
      const tile = /^[1-9]$/u.test(event.key) ? tiles[Number(event.key) - 1] : undefined;
      if (!tile || (event.target instanceof Element && event.target.closest(BLOCKS_KEYS)) ||
          document.querySelector("dialog[open]")) return;
      event.preventDefault();
      void sendRef.current(tile);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [active]);

  return <section className="lv-desk" aria-labelledby="lv-desk-title">
    <h2 id="lv-desk-title">Testpult</h2>
    <ul className="lv-pads">
      {tiles.map((tile, index) => <li key={tile} data-ev={eventLine(tile)}>
        <button type="button" className="lv-pad" data-test-pad={tile} aria-keyshortcuts={String(index + 1)}
          onClick={() => { void send(tile); }}>
          <Glyph name={eventLine(tile)} />
          <span>{eventLabels[tile]}</span>
          <kbd aria-hidden="true">{index + 1}</kbd>
        </button>
        <button type="button" className="lv-tune" aria-label={`Testwerte: ${eventLabels[tile]!}`} aria-haspopup="dialog"
          onClick={() => setEditing(tile)}><Tune /></button>
      </li>)}
    </ul>
    <div className="lv-send">
      <select aria-label="Ereignistyp für den Test" data-desk-type value={type} onChange={(event) => setType(event.currentTarget.value)}>
        {genericTestTypes.map((entry) => <option key={entry} value={entry}>{eventLabels[entry] ?? "Ereignis"}</option>)}
      </select>
      <button type="button" className="btn-primary" data-desk-send onClick={() => { void send(type); }}>Test senden</button>
      <button type="button" className="lv-tune" aria-label="Testwerte zur Auswahl" aria-haspopup="dialog"
        onClick={() => setEditing(type)}><Tune /></button>
      <label><input type="checkbox" data-desk-actions checked={runActions}
        onChange={(event) => setRunActions(event.currentTarget.checked)} />Aktionen ausführen</label>
    </div>
    {editing && <TestValuesDialog type={editing} values={values[editing] ?? {}}
      runActions={runActions} onRunActions={setRunActions}
      onChange={(next) => setValues((current) => ({ ...current, [editing]: next }))}
      onClose={() => setEditing(null)} onSend={(own) => { setEditing(null); void send(editing, own); }} />}
  </section>;
}

function Tune() {
  return <svg className="icon" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor"
    strokeWidth="1.75" strokeLinecap="round" aria-hidden="true" focusable="false">
    <path d="M4 8h9M19 8h1M4 16h1M11 16h9" /><circle cx="16" cy="8" r="2.5" /><circle cx="8" cy="16" r="2.5" />
  </svg>;
}
