import { useEffect, useId, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { OverlayInfo } from "../../shared/overlays";
import type { CanvasSize, ResolvedScene, ScenePlace } from "../../shared/types";
import { request } from "../data/api";
import { keys } from "../data/keys";
import { useWrite } from "../data/writes";
import { eventClockTime, eventTypeLabel, replayErrorMessage } from "../event-log/codes";
import { eventLine, Glyph } from "../event-log/icons";
import { replayQuestion, useScenes } from "../scenes/scene-data";
import { MAIN_SCENE } from "../scenes/scene-places";
import { useStaticScene } from "../sections/AlertPreview";
import { overlayState, useConnectionStatus } from "../sections/connection-data";
import { toast } from "../shell/toast";
import { RECENT_LIMIT, useRecentEvents, type EventItem } from "./events";

/** So viele Ereignisse werden höchstens einzeln nach einer gespeicherten Szene durchsucht. */
const SCENE_CANDIDATES = 6;

interface Target { key: string; state?: string; place?: Pick<ScenePlace, "x" | "y" | "sw"> | null }
interface EventDetail { playback?: { scene?: ResolvedScene | null; tts_text?: string | null; overlays?: Target[] } }

/**
 * Ob ein Ereignis in einer Szene lief. Ist es vorbei, zählt ein Ziel nicht, das nur `sent` ist: Dort begann es nie.
 * Alte Ereignisse nennen keine Szenen (in den Einzelheiten eine leere Liste): Sie zählen zur ersten.
 */
const ranIn = (item: EventItem, targets: Target[] | undefined, scene: string): boolean => targets?.length
  ? targets.some(({ key, state }) => key === scene && (isRunning(item) || state !== "sent")) : scene === MAIN_SCENE;
/** Aus der Liste; ein älterer Worker und alte Ereignisse nennen dort nichts. */
const listedTargets = (item: EventItem): Target[] | undefined => item.overlays as Target[] | undefined;
/** `still_playing`: fertig, aber eine andere Szene hält die Bühne noch. */
const isRunning = (item: EventItem): boolean => item.status === "playing" || item.still_playing === true;

/** Die Wahl gilt für diesen Tab je Kanal. */
function useStageScene(channelId: string): [string, (scene: string) => void] {
  const key = `alertwerk.deskScene.${channelId}`;
  const read = (): string => {
    try { return window.sessionStorage.getItem(key) ?? MAIN_SCENE; } catch { return MAIN_SCENE; }
  };
  const [stored, setStored] = useState(() => ({ key, scene: read() }));
  if (stored.key !== key) setStored({ key, scene: read() });
  return [stored.scene, (scene) => {
    setStored({ key, scene });
    try { window.sessionStorage.setItem(key, scene); } catch { /* Dann gilt die Wahl, bis die Seite neu lädt. */ }
  }];
}

/**
 * In der ersten Szene gilt die gespeicherte Szene, in jeder anderen ihre Größe und der Platz aus dem Ereignis.
 * `null`: Dieser Platz ist nicht lesbar, der der ersten Szene wäre falsch.
 */
function sceneIn(scene: ResolvedScene, targets: Target[] | undefined, key: string | null,
  size: CanvasSize): ResolvedScene | null {
  if (key === null || key === MAIN_SCENE) return scene;
  const place = targets?.find((target) => target.key === key)?.place;
  return place ? { ...scene, place: { scene: size, x: place.x, y: place.y, sw: place.sw } } : null;
}

/** Die Fläche einer Szene mittig im Rahmen, der immer 16:9 bleibt. */
function areaStyle({ w, h }: CanvasSize): { width: string; height: string } {
  const ratio = w / h / (16 / 9);
  return { width: `${String(Math.min(100, ratio * 100))}%`, height: `${String(Math.min(100, 100 / ratio))}%` };
}

export function Stage({ channelId, active, onOpenConnection }: {
  channelId: string; active: boolean; onOpenConnection: () => void;
}) {
  const queryClient = useQueryClient();
  const events = useRecentEvents(channelId, active);
  const list = events.data?.events ?? [];
  const playing = list.find(isRunning);
  const queued = list.filter((item) => item.status === "queued").reverse();
  const played = [...(playing ? [playing] : []),
    ...list.filter((item) => item !== playing && (item.status === "done" || item.status === "failed"))];

  // Scheitert die Liste der Szenen, verhält sich das Pult wie mit einer.
  const scenesQuery = useScenes(channelId, { enabled: active });
  const scenes: OverlayInfo[] = scenesQuery.data ?? [];
  const many = scenes.length > 1;
  const [stored, choose] = useStageScene(channelId);
  const chosen = many ? scenes.find((scene) => scene.key === stored) ?? scenes[0]! : null;
  const sceneKey = chosen?.key ?? null;
  // Erst die Szene, dann die Grenze: Sonst verdeckten viele Ereignisse einer Szene das letzte einer anderen.
  const candidates = played.filter((item) => sceneKey === null || ranIn(item, listedTargets(item), sceneKey))
    .slice(0, SCENE_CANDIDATES);

  // Die Liste sagt nicht, welches Ereignis einen Alert hatte: erst die Einzelheiten haben die Szene.
  const shown = useQuery({
    // Status und Phase gehören dazu: Die Szene wird erst beim Senden gespeichert, die Nummern ändern sich dabei nicht.
    queryKey: keys.channel(channelId, "desk-stage",
      candidates.map((item) => `${String(item.seq)}:${String(item.status)}:${String(item.phase)}:${String(item.still_playing)}`).join(),
      sceneKey ?? ""),
    queryFn: async () => {
      for (const item of candidates) {
        const detail = await queryClient.fetchQuery({
          // Je Stand ein eigener Schlüssel: Eine noch laufende Antwort von vorher wird nicht übernommen.
          queryKey: [...keys.event(channelId, item.seq), item.status, item.phase],
          queryFn: ({ signal }) => request<EventDetail>(
            `/api/c/${encodeURIComponent(channelId)}/events/${String(item.seq)}`, { signal }),
          // Ohne Szene kann sie inzwischen da sein.
          staleTime: (query) => query.state.data?.playback?.scene ? 30_000 : 0
        });
        const { scene, overlays, tts_text: text } = detail.playback ?? {};
        if (scene && (sceneKey === null || ranIn(item, listedTargets(item) ?? overlays, sceneKey))) {
          return { scene: sceneKey, hit: { item, scene, targets: overlays, speaks: Boolean(text) } };
        }
      }
      return { scene: sceneKey, hit: null };
    },
    // Erst mit den Szenen: Sonst stünde kurz ein Ereignis da, das in der gewählten gar nicht lief.
    enabled: active && events.isSuccess && (!scenesQuery.isPending || scenesQuery.failureCount > 0),
    // Beim Wechsel der Szene nie das Bild der anderen.
    placeholderData: (previous) => previous?.scene === sceneKey ? previous : undefined
  });
  const current = shown.data?.hit ?? null;
  const drawn = useMemo(() => current && sceneIn(current.scene, current.targets, sceneKey,
    { w: chosen?.w ?? 0, h: chosen?.h ?? 0 }), [current, sceneKey, chosen?.w, chosen?.h]);
  const canvasRef = useStaticScene(drawn, current?.speaks ?? false);

  // Liest nur mit: abgefragt wird der Status vom Kopf.
  const status = useConnectionStatus(channelId, { enabled: false });
  const overlay = status.data && overlayState(status.data.overlay_socket, status.isError);
  const offline = overlay === "disconnected" ? "Keine Szene verbunden" : overlay === "unready" ? "Overlay nicht bereit" : null;
  const closed = offline === null && !status.isError &&
    status.data?.scenes?.find((scene) => scene.key === sceneKey)?.connected === false;
  const reachId = useId();

  const replayWrite = useWrite<number, unknown>({
    ask: () => replayQuestion(scenesQuery.data, status.data),
    channelId,
    resource: "event-replay",
    fn: (seq) => request(`/api/c/${encodeURIComponent(channelId)}/events/${String(seq)}/replay`, { method: "POST", body: {} }),
    onSaved: () => {
      toast("Wiedergabe wurde eingereiht.");
      void queryClient.invalidateQueries({ queryKey: keys.channel(channelId, "events") });
    },
    onError: (error) => toast(replayErrorMessage(error), "error")
  });

  const loading = events.isPending || (events.isSuccess && shown.isPending);
  const failed = events.isError && !events.data || shown.isError && !current;
  const isPlaying = Boolean(playing);
  // Die Liste endet bei 50: Dann zählt der Server, und ob etwas spielt, ist ohne Fund darin offen.
  const cut = list.length >= RECENT_LIMIT;
  // Der Status wird seltener geholt als die Liste. Ist er älter als ihre letzte Änderung, gilt nur das sicher Gesehene.
  const listed = events.data ? [playing?.seq, ...queued.map((item) => item.seq)].join() : null;
  const [change, setChange] = useState({ listed, at: events.dataUpdatedAt });
  if (change.listed !== listed) setChange({ listed, at: events.dataUpdatedAt });
  const stale = cut && status.dataUpdatedAt < change.at;
  const { refetch } = status;
  // Ein Nachladen je Änderung; scheitert es, bleibt der Stand unbekannt.
  useEffect(() => { if (active && stale) void refetch(); }, [active, stale, change.at, refetch]);
  const waiting = cut && !stale ? Math.max(status.data?.queue_size ?? 0, queued.length) : queued.length;
  const known = events.data && (isPlaying || !cut || (!stale && waiting === 0));
  return <section className="lv-stage" aria-label="Bühne">
    <div className="lv-screen">
      {/* Immer 16:9 wie die Szene, sonst läge der Alert falsch. */}
      <div className="lv-frame">
        {/* Nur die Fläche ist das Bild: Was in einem Bild steht, lesen Vorleser nicht vor. */}
        <div className="lv-area" style={chosen ? areaStyle(chosen) : undefined}
          {...(current && drawn ? { role: "img", "aria-label": `Alert-Vorschau: ${who(current.item)}` } : {})}
          data-outline={chosen && Math.abs(chosen.w / chosen.h - 16 / 9) > .01 ? true : undefined}>
          <div className="lv-canvas" ref={canvasRef} />
        </div>
        {!drawn && <div className="lv-blank">
          {failed ? <>
            <p>Die Bühne konnte nicht geladen werden.</p>
            <button type="button" className="lv-link" onClick={() => { void events.refetch(); void shown.refetch(); }}>Neu laden</button>
          </> : <p>{loading ? "Bühne wird geladen …"
            : current ? "Wo der Alert in dieser Szene lag, ist nicht mehr lesbar."
              : sceneKey !== null && played.length > 0 ? "In dieser Szene lief zuletzt nichts."
                : "Noch nichts gespielt. Sende unten einen Test."}</p>}
        </div>}
        {closed && <p className="lv-closed" role="status">Diese Szene ist nicht geöffnet.</p>}
      </div>
      {current && <p className="lv-last" data-ev={eventLine(current.item.type)}>
        <Glyph name={eventLine(current.item.type)} />
        <span>
          <strong>{isRunning(current.item) ? "Spielt" : "Zuletzt"}: {current.item.rule_name
            ? String(current.item.rule_name) : eventTypeLabel(current.item.type)}</strong>
          <span>{who(current.item)}, {eventClockTime(current.item.received_at)}{current.item.is_test ? " · Test" : ""}</span>
        </span>
      </p>}
      {offline && <div className="lv-offline" role="status">
        <strong>{offline}</strong>
        <button type="button" className="lv-link" onClick={onOpenConnection}>Zur Verbindung</button>
      </div>}
    </div>
    <div className="lv-state">
      <p title={queued.map(who).join(", ")}>
        <strong data-playing={isPlaying}>{known ? isPlaying ? "Spielt" : "Ruhe" : "Stand unbekannt"}</strong>
        {/* „wartet“ statt „als Nächstes“: Den Vorrang liefert der Server nicht, die Reihenfolge ist nicht sicher. */}
        {waiting > 0 && <>
          <span className="lv-queued">Warteschlange: {waiting}</span>
          {queued.length > 0 && <span className="lv-waiting">wartet: {queued.map(who).join(", ")}</span>}
        </>}
      </p>
      <button type="button" className="lv-link" disabled={!current || replayWrite.isPending}
        aria-describedby={many ? reachId : undefined}
        onClick={() => { if (current) void replayWrite.run(current.item.seq).catch(() => undefined); }}>Nochmal abspielen</button>
    </div>
    {chosen && <div className="lv-scene">
      <label><span aria-hidden="true">Szene</span><select aria-label="Szene auf der Bühne" value={chosen.key}
        onChange={(event) => choose(event.currentTarget.value)}>
        {scenes.map((scene) => <option key={scene.key} value={scene.key}>{scene.name}</option>)}
      </select></label>
      <span id={reachId}>spielt in allen Szenen des Alerts</span>
    </div>}
  </section>;
}

function who(item: EventItem): string {
  const type = eventTypeLabel(item.type);
  return item.user_name ? `${type} von ${String(item.user_name)}` : type;
}
