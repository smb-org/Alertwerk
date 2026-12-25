import { useQuery } from "@tanstack/react-query";
import { request } from "../data/api";
import { keys } from "../data/keys";
import { counterApi, useCounterSteps, type Counter } from "../sections/counter-steps";
import { CounterGoalBar, CounterSteps } from "../sections/CounterControls";
import { toast } from "../shell/toast";

const SHOWN = 4;
const number = new Intl.NumberFormat("de-DE");

export function LiveCounters({ channelId, active, onOpenCounters }: {
  channelId: string; active: boolean; onOpenCounters: () => void;
}) {
  const query = useQuery({
    queryKey: keys.counters(channelId),
    queryFn: ({ signal }) => request<{ counters: Counter[] }>(counterApi(channelId, "/counters"), { signal }),
    enabled: active,
    staleTime: 0,
    refetchInterval: active ? 5_000 : false
  });
  const { step, shownValue } = useCounterSteps(channelId,
    () => toast("Die Zähleränderung konnte nicht gespeichert werden.", "error"));
  const counters = query.data?.counters ?? [];
  // Eine Rangfolge kennt der Server nicht: Zähler mit Ziel stehen vorn, sonst gilt seine Reihenfolge.
  const shown = [...counters].sort((a, b) => Number(b.goal !== null) - Number(a.goal !== null)).slice(0, SHOWN);

  return <section className="lv-counters" aria-labelledby="lv-counters-title">
    <header>
      <h2 id="lv-counters-title">Zähler</h2>
      <button type="button" className="lv-link" onClick={onOpenCounters}>
        {counters.length > 0 ? `Alle ${String(counters.length)} Zähler` : query.data ? "Zähler anlegen" : "Alle Zähler"}</button>
    </header>
    {shown.length > 0 ? <ul>
      {shown.map((counter) => <li key={counter.name}>
        <span className="lv-counter-name" title={counter.label}>{counter.label}</span>
        <p><strong>{number.format(shownValue(counter))}</strong>
          {counter.goal !== null && <span>von {number.format(counter.goal)}</span>}</p>
        <CounterSteps counter={counter} onStep={step} />
        <CounterGoalBar counter={counter} value={shownValue(counter)} />
      </li>)}
    </ul> : <div className="lv-counters-empty">
      {query.isPending ? <p>Zähler werden geladen …</p> : query.isError ? <>
        <p>Zähler konnten nicht geladen werden.</p>
        <button type="button" className="lv-link" onClick={() => { void query.refetch(); }}>Neu laden</button>
      </> : <p>Noch kein Zähler.</p>}
    </div>}
  </section>;
}
