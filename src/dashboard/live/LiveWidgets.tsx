import { useScenes } from "../scenes/scene-data";
import { useWidgets } from "../widgets/widget-data";
import { WidgetSwitch } from "../widgets/WidgetSwitch";

/**
 * Zeile „Widgets“ im Pult. Abgefragt wird wie bei den Zählern, weil auch `!hotwords` im Chat umschaltet. Ohne Widget
 * fehlt sie ganz, ebenso beim ersten Laden.
 */
export function LiveWidgets({ channelId, active, canRetry, onPlaceInScene }: {
  channelId: string; active: boolean; canRetry: boolean; onPlaceInScene: (id: number) => void;
}) {
  const query = useWidgets(channelId, { enabled: active, poll: true });
  const widgets = query.data ?? [];
  // Nur für die Namen: Ohne sie bleibt alles bedienbar.
  // Zugleich mit der Bühne, damit beide dieselbe Abfrage nutzen.
  const scenes = useScenes(channelId, { enabled: active }).data;
  // Jede weitere Abfrage steht ohne Daten wieder auf „lädt“, die Meldung soll dabei stehen bleiben.
  const hasFailed = !query.data && (query.isError || query.errorUpdateCount > 0);
  if (widgets.length === 0 && !hasFailed) return null;

  return <section className="lv-widgets" aria-labelledby="lv-widgets-title">
    <h2 id="lv-widgets-title">Widgets</h2>
    {hasFailed ? <div className="lv-widgets-failed">
      <p>Widgets konnten nicht geladen werden.</p>
      <button type="button" className="lv-link" onClick={() => { void query.refetch(); }}>Neu laden</button>
    </div> : <ul>
      {widgets.map((widget) => <li key={widget.id}>
        <span className="lv-widget-name" title={widget.name}>{widget.name}</span>
        <WidgetSwitch channelId={channelId} widget={widget} canRetry={canRetry} scenes={scenes}
          onPlace={() => onPlaceInScene(widget.id)} />
      </li>)}
    </ul>}
  </section>;
}
