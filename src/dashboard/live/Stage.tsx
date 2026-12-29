import { useEffect, useState } from "react";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ResolvedScene } from "../../shared/types";
import { request } from "../data/api";
import { keys } from "../data/keys";
import { useWrite } from "../data/writes";
import { eventClockTime, eventTypeLabel, replayErrorMessage } from "../event-log/codes";
import { eventLine, Glyph } from "../event-log/icons";
import { useStaticScene } from "../sections/AlertPreview";
import { overlayState, useConnectionStatus } from "../sections/connection-data";
import { toast } from "../shell/toast";
import { RECENT_LIMIT, useRecentEvents, type EventItem } from "./events";

/** So viele Ereignisse werden höchstens nach einer gespeicherten Szene durchsucht. */
const SCENE_CANDIDATES = 6;

interface EventDetail { playback?: { scene?: ResolvedScene | null; tts_text?: string | null } }

export function Stage({ channelId, active, onOpenConnection }: {
  channelId: string; active: boolean; onOpenConnection: () => void;
}) {
  const queryClient = useQueryClient();
  const events = useRecentEvents(channelId, active);
  const list = events.data?.events ?? [];
  // `still_playing`: fertig, aber eine andere Szene hält die Bühne noch.
  const playing = list.find((item) => item.status === "playing" || item.still_playing === true);
  const queued = list.filter((item) => item.status === "queued").reverse();
  const candidates = [...(playing ? [playing] : []),
    ...list.filter((item) => item !== playing && (item.status === "done" || item.status === "failed"))].slice(0, SCENE_CANDIDATES);

  // Die Liste sagt nicht, welches Ereignis einen Alert hatte: erst die Einzelheiten haben die Szene.
  const shown = useQuery({
    // Status und Phase gehören dazu: Die Szene wird erst beim Senden gespeichert, die Nummern ändern sich dabei nicht.
    queryKey: keys.channel(channelId, "desk-stage",
      candidates.map((item) => `${String(item.seq)}:${String(item.status)}:${String(item.phase)}:${String(item.still_playing)}`).join()),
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
        if (detail.playback?.scene) return { item, scene: detail.playback.scene, speaks: Boolean(detail.playback.tts_text) };
      }
      return null;
    },
    enabled: active && events.isSuccess,
    placeholderData: keepPreviousData
  });
  const current = shown.data ?? null;
  const canvasRef = useStaticScene(current?.scene ?? null, current?.speaks ?? false);

  // Liest nur mit: abgefragt wird der Status vom Kopf.
  const status = useConnectionStatus(channelId, { enabled: false });
  const disconnected = status.data !== undefined && overlayState(status.data.overlay_socket, status.isError) === "disconnected";

  const replayWrite = useWrite<number, unknown>({
    ask: "test",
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
      <div className="lv-frame" {...(current ? { role: "img", "aria-label": `Alert-Vorschau: ${who(current.item)}` } : {})}>
        <div className="lv-canvas" ref={canvasRef} />
        {!current && <div className="lv-blank">
          {failed ? <>
            <p>Die Bühne konnte nicht geladen werden.</p>
            <button type="button" className="lv-link" onClick={() => { void events.refetch(); void shown.refetch(); }}>Neu laden</button>
          </> : <p>{loading ? "Bühne wird geladen …" : "Noch nichts gespielt. Sende unten einen Test."}</p>}
        </div>}
      </div>
      {current && <p className="lv-last" data-ev={eventLine(current.item.type)}>
        <Glyph name={eventLine(current.item.type)} />
        <span>
          <strong>{current.item.status === "playing" || current.item.still_playing === true ? "Spielt" : "Zuletzt"}: {current.item.rule_name
            ? String(current.item.rule_name) : eventTypeLabel(current.item.type)}</strong>
          <span>{who(current.item)}, {eventClockTime(current.item.received_at)}{current.item.is_test ? " · Test" : ""}</span>
        </span>
      </p>}
      {disconnected && <div className="lv-offline" role="status">
        <strong>Kein Overlay verbunden</strong>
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
        onClick={() => { if (current) void replayWrite.run(current.item.seq).catch(() => undefined); }}>Nochmal abspielen</button>
    </div>
  </section>;
}

function who(item: EventItem): string {
  const type = eventTypeLabel(item.type);
  return item.user_name ? `${type} von ${String(item.user_name)}` : type;
}
