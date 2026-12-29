import { useState } from "react";
import { widgetKindInfo, type WidgetKind, type WidgetView } from "../../shared/widgets";
import { toastDeleted } from "../changes/restore";
import { closeDetailsOnEscape } from "../shell/close-details";
import { discardDraft } from "../shell/drafts";
import { confirmLive } from "../shell/live-ask";
import { toast } from "../shell/toast";
import { HotWordsForm, useHotWordsDraft } from "./HotWordsForm";
import { useWidgets, useWidgetWrites } from "./widget-data";
import { kindTakenText, widgetErrorText, widgetGoneText } from "./widget-texts";
import { WidgetSwitch } from "./WidgetSwitch";
import "../styles/widgets.css";

const noWidgets: WidgetView[] = [];
/** Als `Record`, damit eine neue Art hier nicht vergessen wird. */
const kinds = Object.keys({ hot_words: true, text_image: true } satisfies Record<WidgetKind, true>)
  .map((kind) => widgetKindInfo(kind)!).filter(({ available }) => available);

export function WidgetsSection({ channelId, active, role, onPlaceInScene = () => undefined }: {
  channelId: string;
  active: boolean;
  role: string;
  onPlaceInScene?: (id: number) => void;
}) {
  const query = useWidgets(channelId, { enabled: active, poll: true });
  const { createWidget, deleteWidget } = useWidgetWrites(channelId);
  const [addError, setAddError] = useState("");
  const widgets = query.data ?? noWidgets;
  const widget = widgets.find(({ kind }) => kind === "hot_words");
  const editor = useHotWordsDraft(channelId, widget);
  /** Auch ohne Widget, wenn es während einer Eingabe verschwunden ist. */
  const isFormShown = widget !== undefined || editor.draft !== null;
  if (isFormShown && addError) setAddError("");
  // Jede weitere Abfrage steht ohne Daten wieder auf „lädt“, die Meldung soll dabei stehen bleiben.
  const hasFailed = !query.data && (query.isError || query.errorUpdateCount > 0);

  async function add(kind: string): Promise<void> {
    setAddError("");
    try {
      if (!await createWidget.run({ kind })) return;
      toast("Widget angelegt.");
      window.requestAnimationFrame(() => document.querySelector<HTMLElement>("[data-widget-name]")?.focus({ preventScroll: true }));
    } catch (error) { setAddError(widgetErrorText(error)); }
  }

  async function remove({ id, record_id, revision, name }: WidgetView): Promise<void> {
    const ok = confirmLive("delete", `Widget „${name}“ löschen?`);
    if (ok !== true && !(await ok)) return;
    try {
      const deleted = await deleteWidget.run({ id, expected_revision: revision, expected_record_id: record_id }, true);
      if (deleted === undefined) return;
      discardDraft("widgets");
      toastDeleted(channelId, "Widget gelöscht.", { kind: "widget", key: record_id });
    } catch { /* The write hook reports the conflict or error. */ }
  }

  const addMenu = <AddWidget widgets={widgets} isPending={createWidget.isPending} onAdd={(kind) => { void add(kind); }} />;

  return <div className="mt-page">
    <div className="wg-head">
      <h1 className="panel-title" data-panel-heading="widgets">Widgets</h1>
      {isFormShown && addMenu}
    </div>
    {isFormShown ? <article className="wg-widget">
      <div className="mt-title">
        <h2>{widget?.name ?? editor.draft?.name}</h2>
        {widget && <>
          <button type="button" className="mt-link mt-push" onClick={() => onPlaceInScene(widget.id)}>In der Szene platzieren</button>
          <button type="button" className="mt-link mt-danger" disabled={deleteWidget.isPending}
            onClick={() => { void remove(widget); }}>Widget löschen</button>
        </>}
      </div>
      {widget
        ? <WidgetSwitch channelId={channelId} widget={widget} canRetry={role === "owner" || role === "admin"} />
        : <p className="wg-switch" role="status">{widgetGoneText}</p>}
      <HotWordsForm editor={editor} />
    </article> : hasFailed ? <section className="mt-state" role="alert">
      <h2>Widgets konnten nicht geladen werden.</h2>
      <button type="button" className="btn-small" onClick={() => { void query.refetch(); }}>Neu laden</button>
    </section> : !query.data ? <section className="mt-state" aria-busy="true">
      <h2 className="sr-only">Widgets werden geladen</h2>
      <span className="mt-skeleton" aria-hidden="true" />
      <span className="mt-skeleton" aria-hidden="true" />
    </section> : <section className="mt-state">
      <p>Noch kein Widget.</p>
      {addMenu}
      <p className="mt-feedback" data-kind={addError ? "error" : "ok"} aria-live="polite">{addError}</p>
    </section>}
  </div>;
}

/** Die Arten, die es gibt. Eine, von der schon so viele da sind, wie gehen, bleibt mit Grund gesperrt. */
function AddWidget({ widgets, isPending, onAdd }: { widgets: WidgetView[]; isPending: boolean; onAdd: (kind: string) => void }) {
  return <details className="wg-add" onKeyDown={closeDetailsOnEscape} onBlur={(event) => {
    if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false;
  }}>
    <summary className="float-trigger">Widget hinzufügen</summary>
    {/* Safari fokussiert Knöpfe beim Klick nicht: ohne preventDefault schließt das Menü, bevor der Klick ankommt. */}
    <div className="float float-menu" onMouseDown={(event) => event.preventDefault()}>
      {kinds.map(({ kind, label, max }) => {
        const isTaken = widgets.filter((widget) => widget.kind === kind).length >= max;
        return <button type="button" key={kind} disabled={isTaken || isPending} onClick={(event) => {
          event.currentTarget.closest("details")!.open = false;
          onAdd(kind);
        }}>{label}{isTaken && <small>{kindTakenText}</small>}</button>;
      })}
    </div>
  </details>;
}
