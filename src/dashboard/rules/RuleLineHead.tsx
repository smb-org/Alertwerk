import type { ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import type { RuleEventType } from "../../shared/types";
import { request } from "../data/api";
import { keys } from "../data/keys";
import { hashOf } from "../shell/views";
import { EventTabs, KindSwitch } from "./EventTabs";
import { familyOf } from "./rule-line";

/** Kopf einer Linie: Linienreiter, Art innerhalb der Linie, rechts der Test. */
export function RuleLineHead({ channelId, active, eventType, visibleEventTypes, counts, onSwitch, onShowPlan, test }: {
  channelId: string; active: boolean; eventType: RuleEventType; visibleEventTypes: readonly RuleEventType[];
  counts: Record<string, number> | undefined; onSwitch: (next: RuleEventType) => void; onShowPlan: () => void;
  test: ReactNode;
}) {
  return <>
    <div className="panel-head rules-line"><div className="rules-tabs">
      <button type="button" className="rules-back" data-show-plan onClick={onShowPlan}>Linienplan</button>
      <EventTabs eventType={eventType} visibleEventTypes={visibleEventTypes} counts={counts} onSwitch={onSwitch} />
    </div></div>
    {/* Eigene Zeile neben dem Kopf, damit „In OBS abspielen“ beim Rollen stehen bleibt. */}
    <div className="line-title">
      <h1 className="panel-title" data-panel-heading="rules">Linie {familyOf(eventType).label}</h1>
      <KindSwitch eventType={eventType} visibleEventTypes={visibleEventTypes} onSwitch={onSwitch} />
      {test}
    </div>
    <p className="panel-intro sr-only">Die Regeln werden von oben nach unten geprüft. Die erste passende Regel spielt, sonst greift „Sonst“.</p>
    {eventType === "alertwerk.follow_wave" && <FollowWave channelId={channelId} active={active} />}
  </>;
}

/** Schwelle und Zeitfenster nur lesend; eingestellt werden sie unter „Kanal“. */
function FollowWave({ channelId, active }: { channelId: string; active: boolean }) {
  const config = useQuery<{ config?: { follow_wave?: { threshold?: number; window_s?: number } } }>({
    queryKey: keys.config(channelId),
    queryFn: ({ signal }) => request(`/api/c/${encodeURIComponent(channelId)}/config`, { signal }),
    enabled: active
  });
  // Vorgaben wie in der Auswertung (src/channel/evaluation.ts).
  const wave = config.data?.config?.follow_wave;
  return <div className="wave">
    <p className="wave-values" data-wave-values>{config.data
      ? `Eine Welle beginnt bei mehr als ${String(wave?.threshold ?? 10)} Follows in ${String(wave?.window_s ?? 60)} Sekunden.`
      : config.isError ? "Die Schwelle konnte nicht geladen werden." : "Schwelle wird geladen …"}
      {" "}<a href={hashOf("connection")}>Unter „Kanal“ ändern</a></p>
    <p className="wave-note">Während der Welle lösen einzelne Follows nichts aus, danach kommt ein Alert für alle weiteren.</p>
  </div>;
}
