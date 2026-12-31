import type { JumpTarget } from "../shell/jump";
import { useLiveSince } from "../shell/LiveBlock";
import { followView } from "../shell/Rail";
import { hashOf, type ViewId } from "../shell/views";
import { EventStream } from "./EventStream";
import { LiveCounters } from "./LiveCounters";
import { LiveWidgets } from "./LiveWidgets";
import { widgetTarget } from "../scenes/scene-geometry";
import { Stage } from "./Stage";
import { TestDesk } from "./TestDesk";
import { useWidgets } from "../widgets/widget-data";
import "../styles/live.css";

/** Mehr Zeilen nähmen dem Ereignisstrom in niedrigen Fenstern die Höhe. */
const WIDGETS_BESIDE = 2;

export function LiveDesk({ channelId, active, onOpenEvent, onOpenView, admin = false, onJump = () => undefined }: {
  channelId: string; active: boolean; onOpenEvent: (seq: number) => void; onOpenView: (view: ViewId) => void;
  admin?: boolean; onJump?: (target: JumpTarget) => void;
}) {
  // Liest nur mit: abgefragt wird der Status vom Kopf.
  const { since, failed, status } = useLiveSince(channelId, false);
  // Abgefragt werden sie in `LiveWidgets`.
  const isWide = (useWidgets(channelId, { enabled: active }).data?.length ?? 0) > WIDGETS_BESIDE;
  const widgets = <LiveWidgets channelId={channelId} active={active} onPlaceInScene={(id) => onJump({ kind: "scene", target: widgetTarget({ id }) })} />;
  const openConnection = () => onOpenView("connection");

  return <div className="lv-root">
    <h1 className="panel-title" data-panel-heading="desk">Pult</h1>
    <p className="lv-note">
      <span className="lv-keys">{since !== null || failed || status.isPending
        ? "Tasten 1 bis 9 fragen erst nach." : "Tasten 1 bis 9 senden einen Test."}</span>
      <a href={hashOf("connection")} onClick={(event) => followView(event, openConnection)}>OBS-Hilfe</a>
    </p>
    <div className="lv-grid">
      <div className="lv-main">
        <Stage channelId={channelId} active={active} onOpenConnection={openConnection} />
        <TestDesk channelId={channelId} active={active} onOpenAlerts={() => onOpenView("alerts")}
          onShowInScene={(target, scene) => onJump({ kind: "scene", target, scene })} />
      </div>
      <div className="lv-side">
        <LiveCounters channelId={channelId} active={active} onOpenCounters={() => onOpenView("counters")} />
        <EventStream channelId={channelId} active={active} onOpenEvent={onOpenEvent} admin={admin} onJump={onJump} />
        {!isWide && widgets}
      </div>
    </div>
    {isWide && widgets}
  </div>;
}
