import { useWidgets } from "../widgets/widget-data";
import { WidgetSwitch } from "../widgets/WidgetSwitch";

/**
 * Zeile „Widgets“ im Pult. Abgefragt wird wie bei den Zählern, weil auch `!hotwords` im Chat umschaltet. Ohne Widget
 * fehlt sie ganz.
 */
export function LiveWidgets({ channelId, active, canRetry }: { channelId: string; active: boolean; canRetry: boolean }) {
  const widgets = useWidgets(channelId, { enabled: active, poll: true }).data ?? [];
  if (widgets.length === 0) return null;

  return <section className="lv-widgets" aria-labelledby="lv-widgets-title">
    <h2 id="lv-widgets-title">Widgets</h2>
    <ul>
      {widgets.map((widget) => <li key={widget.id}>
        <span className="lv-widget-name" title={widget.name}>{widget.name}</span>
        <WidgetSwitch channelId={channelId} widget={widget} canRetry={canRetry} />
      </li>)}
    </ul>
  </section>;
}
