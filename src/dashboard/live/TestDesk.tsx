import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { topfiInRuleTest } from "../../shared/rule-test";
import { request } from "../data/api";
import { keys } from "../data/keys";
import { useWrite } from "../data/writes";
import { eventLine, Glyph } from "../event-log/icons";
import { eventLabels } from "../labels";
import { genericTestTypes } from "../sections/ConnectionSection";
import { channelError } from "../sections/channel-errors";
import { useRules } from "../sections/rule-usage";
import { sceneToShow } from "../scenes/scene-places";
import type { AlertsResponse } from "../scenes/use-scene-draft";
import { Icon } from "../shell/icons";
import { confirmLive } from "../shell/live-ask";
import { toast } from "../shell/toast";
import { RUN_ACTIONS_ASK, RunActionsCheck, TOPFI_FALLBACK_NOTE } from "./RunActionsCheck";
import { reportTest, type TestAccepted } from "./test-result";
import { testBodyFields } from "./test-values";
import { TestValuesButton } from "./TestValuesButton";
import { TestValuesDialog } from "./TestValuesDialog";
import { unseenAlerts } from "./unseen-alerts";

/** Die neun Kacheln, in der Reihenfolge der Tasten 1 bis 9. */
const tiles = [
  "channel.raid", "channel.follow", "channel.subscribe", "channel.subscription.gift", "channel.bits.use",
  "channel.channel_points_custom_reward_redemption.add", "channel.hype_train.begin", "channel.chat.message",
  "channel.shoutout.create"
] as const;

/** So lange nach einem Test zählt derselbe noch als derselbe Tipp (Doppelklick). */
const REPEAT_LOCK_MS = 600;
/** Mehr Warnungen schöben Zähler und Strom aus dem Bild. */
const UNSEEN_SHOWN = 2;
const BLOCKS_KEYS = "input,select,textarea,[contenteditable],dialog,[role=menu],[role=group].rail-menu,.rail-menu,.channel-menu,.overlay-popover";

type Values = Record<string, string>;

export function TestDesk({ channelId, active, onShowInScene, onOpenAlerts }: {
  channelId: string; active: boolean;
  /** Öffnet eine Szene mit diesem Alert. */
  onShowInScene: (alertId: number, scene: string) => void;
  onOpenAlerts: () => void;
}) {
  const queryClient = useQueryClient();
  const [type, setType] = useState<string>(genericTestTypes[0] ?? "alertwerk.test");
  const [runActions, setRunActions] = useState(false);
  const [values, setValues] = useState<Record<string, Values>>({});
  const [editing, setEditing] = useState<string | null>(null);
  const locked = useRef(new Set<string>());
  const rules = useRules(channelId, active);
  const alerts = useQuery({ queryKey: keys.alerts(channelId), enabled: active,
    queryFn: ({ signal }) => request<AlertsResponse>(`/api/c/${encodeURIComponent(channelId)}/alerts`, { signal }) }).data?.alerts;
  const unseen = unseenAlerts(rules ?? [], alerts ?? []);
  const playsTopfi = rules?.some((rule) => rule.enabled && topfiInRuleTest(rule, null) !== "never") ?? false;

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
      const ok = confirmLive("test", runActions ? RUN_ACTIONS_ASK : undefined);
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
        <TestValuesButton label={`Testwerte: ${eventLabels[tile]!}`} onClick={() => setEditing(tile)} />
      </li>)}
    </ul>
    <div className="lv-send">
      <select aria-label="Ereignistyp für den Test" data-desk-type value={type} onChange={(event) => setType(event.currentTarget.value)}>
        {genericTestTypes.map((entry) => <option key={entry} value={entry}>{eventLabels[entry] ?? "Ereignis"}</option>)}
      </select>
      <button type="button" className="btn-primary" data-desk-send onClick={() => { void send(type); }}>Test senden</button>
      <TestValuesButton label="Testwerte zur Auswahl" onClick={() => setEditing(type)} />
      <RunActionsCheck compact topfi={playsTopfi} data-desk-actions checked={runActions} onChange={setRunActions} />
      {playsTopfi && <small className="lv-send-note" data-desk-topfi>{TOPFI_FALLBACK_NOTE}</small>}
    </div>
    {unseen.length > 0 && <ul className="lv-unseen" aria-label="Alerts, die nirgends zu sehen sind" data-desk-unseen>
      {unseen.slice(0, UNSEEN_SHOWN).map(({ alert, reason }) => <li key={alert.id}>
        <Icon name="warning" size={16} />
        <span>„{alert.name}“: {reason}. <button type="button" className="lv-link" aria-label={`Zu den Szenen: ${alert.name}`}
          onClick={() => onShowInScene(alert.id, sceneToShow(alert))}>Zu den Szenen</button></span>
      </li>)}
      {unseen.length > UNSEEN_SHOWN && <li>
        <span>{unseen.length - UNSEEN_SHOWN === 1 ? "Ein weiterer Alert ist" : `${String(unseen.length - UNSEEN_SHOWN)} weitere Alerts sind`} nirgends zu sehen. <button
          type="button" className="lv-link" onClick={onOpenAlerts}>Zu den Alerts</button></span>
      </li>}
    </ul>}
    {editing && <TestValuesDialog type={editing} values={values[editing] ?? {}}
      onChange={(next) => setValues((current) => ({ ...current, [editing]: next }))}
      onClose={() => setEditing(null)}
      send={{ topfi: playsTopfi, runActions, onRunActions: setRunActions, onSend: (own) => { setEditing(null); void send(editing, own); } }} />}
  </section>;
}
